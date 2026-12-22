// Stav ověření na desce viz i2s_audio.hpp.
#include "guineapig/i2s_audio.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>

#include "driver/i2c_master.h"
#include "es8311_codec.h"
#include "esp_codec_dev_defaults.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "guineapig/constants.hpp"

namespace guineapig {

namespace {

constexpr const char* kTag = "audio";
/** 20 ms mikrofonu při 16 kHz. */
constexpr std::size_t kCaptureSamples = 320;
/**
 * Změřeno na desce (10. 12. 2026): čtení z I2S vrací dva prokládané kanály, i když je slot
 * nastavený jako mono. Sudé vzorky jsou mikrofon, liché to, co kodek právě přehrává (reference
 * pro budoucí AEC). Do protokolu jde jen mikrofon.
 */
constexpr std::size_t kCaptureChannels = 2;
/** Začátek poslechu se zahazuje: stará data ve frontě I2S a doznívající signál poslechu. */
constexpr std::size_t kCaptureSkipSamples = 2400;  // 150 ms
/** 64 ms přehrávání v jednom bloku fronty. */
constexpr std::size_t kPlayChunkSamples = 1024;
/** Fronta na ~32 s audia (odpověď smí mít nejvýš maxResponseMs = 30 s). */
constexpr UBaseType_t kPlayQueueLength = 512;
/** Bez dalšího bloku po tuto dobu se fronta považuje za dohranou. */
constexpr TickType_t kDrainedAfter = pdMS_TO_TICKS(30);
constexpr int kMaxCaptureErrors = 5;
/**
 * Ticho po zapnutí zesilovače, než přijde zvuk. Zesilovač NS4150B po zapnutí chvíli nabíhá
 * a bez prodlevy by spolkl začátek zvuku; u 130ms signálu poslechu to může být většina.
 * Délka je odhad, na desce nezměřeno.
 */
constexpr std::size_t kAmplifierLeadInSamples = kAudioSampleRate / 1000 * 60;
/** Jak dlouho po dohrání se zvuk ještě nedává detektoru wake-up slova (dozvuk). */
constexpr int64_t kIdleMuteAfterPlaybackUs = 300 * 1000;

}  // namespace

struct I2sAudio::Chunk {
  uint32_t generation;
  std::size_t count;
  int16_t samples[kPlayChunkSamples];
};

bool Es8311Codec::init(int sampleRate) {
  i2c_master_bus_config_t busConfig = {};
  busConfig.i2c_port = I2C_NUM_0;
  busConfig.sda_io_num = pins_.i2cSda;
  busConfig.scl_io_num = pins_.i2cScl;
  busConfig.clk_source = I2C_CLK_SRC_DEFAULT;
  busConfig.glitch_ignore_cnt = 7;
  busConfig.flags.enable_internal_pullup = true;
  i2c_master_bus_handle_t bus = nullptr;
  if (i2c_new_master_bus(&busConfig, &bus) != ESP_OK) {
    ESP_LOGE(kTag, "I2C (SDA %d, SCL %d) nejde založit", static_cast<int>(pins_.i2cSda),
             static_cast<int>(pins_.i2cScl));
    return false;
  }
  // Adresa 0x18 (7 bitů); esp_codec_dev ji chce posunutou o bit (0x30).
  if (i2c_master_probe(bus, ES8311_CODEC_DEFAULT_ADDR >> 1, 100) != ESP_OK) {
    ESP_LOGE(kTag, "ES8311 na I2C neodpovídá; reproduktor ani mikrofon nebudou fungovat");
    return false;
  }

  audio_codec_i2c_cfg_t i2cConfig = {};
  i2cConfig.port = I2C_NUM_0;
  i2cConfig.addr = ES8311_CODEC_DEFAULT_ADDR;
  i2cConfig.bus_handle = bus;
  const audio_codec_ctrl_if_t* control = audio_codec_new_i2c_ctrl(&i2cConfig);
  if (control == nullptr) {
    ESP_LOGE(kTag, "řídicí rozhraní kodeku nejde založit");
    return false;
  }

  es8311_codec_cfg_t codecConfig = {};
  codecConfig.ctrl_if = control;
  codecConfig.codec_mode = ESP_CODEC_DEV_WORK_MODE_BOTH;
  codecConfig.pa_pin = -1;  // zesilovač spíná I2sAudio jen po dobu přehrávání
  codecConfig.use_mclk = true;
  const audio_codec_if_t* codec = es8311_codec_new(&codecConfig);
  if (codec == nullptr) {
    ESP_LOGE(kTag, "ES8311 nejde nastavit");
    return false;
  }

  esp_codec_dev_sample_info_t format = {};
  format.bits_per_sample = 16;
  format.channel = 1;
  format.sample_rate = static_cast<uint32_t>(sampleRate);
  int result = codec->set_fs(codec, &format);
  result |= codec->enable(codec, true);
  result |= codec->set_mic_gain(codec, levels_.micGainDb);
  if (result != ESP_CODEC_DEV_OK) {
    ESP_LOGE(kTag, "nastavení ES8311 selhalo (%d)", result);
    return false;
  }
  codec_ = codec;
  if (!setVolumeLevel(levels_.volumeLevel)) return false;
  ESP_LOGI(kTag, "ES8311 nastaven: %d Hz, hlasitost %d z %d, mikrofon %d dB", sampleRate,
           levels_.volumeLevel, kMaxVolumeLevel, static_cast<int>(levels_.micGainDb));
  return true;
}

bool Es8311Codec::setVolumeLevel(int level) {
  if (codec_ == nullptr) return false;
  level = std::clamp(level, 0, kMaxVolumeLevel);
  int result = ESP_CODEC_DEV_OK;
  if (level > 0) result |= codec_->set_vol(codec_, static_cast<float>(volumeLevelToDb(level)));
  result |= codec_->mute(codec_, level == 0);
  if (result != ESP_CODEC_DEV_OK) {
    ESP_LOGE(kTag, "hlasitost %d nejde nastavit (%d)", level, result);
    return false;
  }
  levels_.volumeLevel = level;
  return true;
}

I2sAudio::I2sAudio(const AudioPins& pins, const AudioLevels& levels, AudioCallbacks callbacks)
    : pins_(pins), callbacks_(std::move(callbacks)), codec_(pins, levels) {}

I2sAudio::~I2sAudio() {
  if (captureTask_ != nullptr) vTaskDelete(captureTask_);
  if (playbackTask_ != nullptr) vTaskDelete(playbackTask_);
  if (playQueue_ != nullptr) {
    drainQueue();
    vQueueDelete(playQueue_);
  }
  for (i2s_chan_handle_t channel : {tx_, rx_}) {
    if (channel == nullptr) continue;
    i2s_channel_disable(channel);
    i2s_del_channel(channel);
  }
}

bool I2sAudio::begin() {
  if (pins_.paEnable != GPIO_NUM_NC) {
    gpio_config_t pa = {};
    pa.pin_bit_mask = 1ULL << static_cast<unsigned>(pins_.paEnable);
    pa.mode = GPIO_MODE_OUTPUT;
    gpio_config(&pa);
    setAmplifier(false);
  }

  i2s_chan_config_t channels = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
  channels.auto_clear_after_cb = true;  // bez dat posílá ticho
  if (i2s_new_channel(&channels, &tx_, &rx_) != ESP_OK) {
    ESP_LOGE(kTag, "i2s_new_channel selhal");
    return false;
  }

  i2s_std_config_t config = {};
  config.clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(static_cast<uint32_t>(kAudioSampleRate));
  config.slot_cfg =
      I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO);
  config.gpio_cfg.mclk = pins_.mclk;
  config.gpio_cfg.bclk = pins_.bclk;
  config.gpio_cfg.ws = pins_.ws;
  config.gpio_cfg.dout = pins_.dout;
  config.gpio_cfg.din = pins_.din;
  if (i2s_channel_init_std_mode(tx_, &config) != ESP_OK ||
      i2s_channel_init_std_mode(rx_, &config) != ESP_OK ||
      i2s_channel_enable(tx_) != ESP_OK || i2s_channel_enable(rx_) != ESP_OK) {
    ESP_LOGE(kTag, "inicializace I2S selhala");
    return false;
  }

  codec_.init(kAudioSampleRate);

  playQueue_ = xQueueCreate(kPlayQueueLength, sizeof(Chunk*));
  if (playQueue_ == nullptr ||
      xTaskCreate(&I2sAudio::captureTask, "mic", 12288, this, 5, &captureTask_) != pdPASS ||
      xTaskCreate(&I2sAudio::playbackTask, "speaker", 4096, this, 6, &playbackTask_) != pdPASS) {
    ESP_LOGE(kTag, "nelze založit frontu nebo úlohy audia");
    return false;
  }
  return true;
}

bool I2sAudio::startCapture() {
  if (rx_ == nullptr || captureTask_ == nullptr) return false;
  capturing_ = true;
  xTaskNotifyGive(captureTask_);
  return true;
}

void I2sAudio::stopCapture() { capturing_ = false; }

void I2sAudio::startIdleListening() {
  if (captureTask_ != nullptr) xTaskNotifyGive(captureTask_);
}

bool I2sAudio::play(const int16_t* samples, std::size_t count) {
  if (playQueue_ == nullptr || count == 0) return false;
  const uint32_t generation = generation_.load();
  for (std::size_t offset = 0; offset < count; offset += kPlayChunkSamples) {
    // Bloky v PSRAM (odpověď může mít stovky kB), jinak z běžné haldy.
    void* memory = heap_caps_malloc(sizeof(Chunk), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (memory == nullptr) memory = std::malloc(sizeof(Chunk));
    if (memory == nullptr) {
      ESP_LOGW(kTag, "málo paměti pro přehrávání");
      return offset > 0;
    }
    auto* chunk = static_cast<Chunk*>(memory);
    chunk->generation = generation;
    chunk->count = std::min(kPlayChunkSamples, count - offset);
    std::memcpy(chunk->samples, samples + offset, chunk->count * sizeof(int16_t));
    if (xQueueSend(playQueue_, &chunk, 0) != pdTRUE) {
      std::free(chunk);
      ESP_LOGW(kTag, "fronta přehrávání je plná");
      return offset > 0;
    }
  }
  return true;
}

void I2sAudio::stopPlayback() {
  // Bloky staré generace úloha zahodí a její playbackDone smyčka ignoruje (isCurrent).
  generation_.fetch_add(1);
  drainQueue();
}

int I2sAudio::queuedMs() const {
  if (playQueue_ == nullptr) return 0;
  const auto samples = static_cast<int>(uxQueueMessagesWaiting(playQueue_) * kPlayChunkSamples);
  return samples / (kAudioSampleRate / 1000);
}

void I2sAudio::drainQueue() {
  Chunk* chunk = nullptr;
  while (xQueueReceive(playQueue_, &chunk, 0) == pdTRUE) std::free(chunk);
}

void I2sAudio::setAmplifier(bool on) {
  if (pins_.paEnable != GPIO_NUM_NC) gpio_set_level(pins_.paEnable, on ? 1 : 0);
}

void I2sAudio::captureTask(void* arg) {
  auto* self = static_cast<I2sAudio*>(arg);
  int16_t buffer[kCaptureSamples * kCaptureChannels];
  std::size_t skip = 0;
  int errors = 0;
  bool wasCapturing = false;
  bool idleResumed = true;
  // Diagnostika pro ladění na desce: po každém poslechu jeden řádek se skutečnou rychlostí
  // dat a hlasitostí mikrofonu.
  int64_t startedUs = 0;
  std::size_t total = 0;
  int64_t sumSquares = 0;
  int peak = 0;
  int blockPeakRmsPermille = 0;
  for (;;) {
    const bool capturing = self->capturing_.load();
    if (capturing && !wasCapturing) {
      errors = 0;
      startedUs = esp_timer_get_time();
      total = 0;
      sumSquares = 0;
      peak = 0;
      blockPeakRmsPermille = 0;
      skip = kCaptureSkipSamples;
    }
    if (!capturing && wasCapturing) {
      idleResumed = true;
      if (total > 0) {
        const int64_t elapsedMs = (esp_timer_get_time() - startedUs) / 1000;
        const double rms = std::sqrt(static_cast<double>(sumSquares) / static_cast<double>(total));
        ESP_LOGI(kTag,
                 "mikrofon: %u vzorku za %d ms, RMS %d promile, nejhlasitejsi blok %d promile, "
                 "spicka %d",
                 static_cast<unsigned>(total), static_cast<int>(elapsedMs),
                 static_cast<int>(rms * 1000.0 / 32768.0), blockPeakRmsPermille, peak);
      }
    }
    wasCapturing = capturing;
    if (!capturing && !self->callbacks_.idleAudio) {
      ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
      continue;
    }

    std::size_t bytes = 0;
    const esp_err_t err =
        i2s_channel_read(self->rx_, buffer, sizeof buffer, &bytes, pdMS_TO_TICKS(200));
    if (err != ESP_OK) {
      if (capturing && ++errors >= kMaxCaptureErrors && self->capturing_.exchange(false)) {
        ESP_LOGE(kTag, "čtení z mikrofonu selhává: %s", esp_err_to_name(err));
        if (self->callbacks_.captureFailed) self->callbacks_.captureFailed();
      }
      continue;
    }
    errors = 0;
    const std::size_t count = bytes / sizeof(int16_t) / kCaptureChannels;
    for (std::size_t i = 0; i < count; ++i) buffer[i] = buffer[i * kCaptureChannels];
    if (count == 0) continue;

    if (!capturing) {
      // Klid: zvuk jde detektoru wake-up slova. Během přehrávání a chvíli po něm ne, aby
      // morče neslyšelo samo sebe (AEC není).
      if (esp_timer_get_time() < self->idleMutedUntilUs_.load()) {
        idleResumed = true;
        continue;
      }
      self->callbacks_.idleAudio(buffer, count, idleResumed);
      idleResumed = false;
      continue;
    }

    if (skip > 0) {
      skip -= std::min(skip, count);
      continue;
    }
    int64_t blockSquares = 0;
    for (std::size_t i = 0; i < count; ++i) {
      const int value = buffer[i];
      blockSquares += static_cast<int64_t>(value) * value;
      peak = std::max(peak, std::abs(value));
    }
    sumSquares += blockSquares;
    total += count;
    blockPeakRmsPermille = std::max(
        blockPeakRmsPermille,
        static_cast<int>(std::sqrt(static_cast<double>(blockSquares) /
                                   static_cast<double>(count)) *
                         1000.0 / 32768.0));
    if (self->capturing_.load() && self->callbacks_.captured) {
      self->callbacks_.captured(buffer, count);
    }
  }
}

void I2sAudio::playbackTask(void* arg) {
  auto* self = static_cast<I2sAudio*>(arg);
  bool active = false;
  uint32_t activeGeneration = 0;
  for (;;) {
    Chunk* chunk = nullptr;
    if (xQueueReceive(self->playQueue_, &chunk, active ? kDrainedAfter : portMAX_DELAY) !=
        pdTRUE) {
      // Fronta je prázdná: dohráno (časování PA a doznění DMA nejsou doladěné).
      active = false;
      self->setAmplifier(false);
      self->idleMutedUntilUs_ = esp_timer_get_time() + kIdleMuteAfterPlaybackUs;
      if (self->callbacks_.playbackDone) self->callbacks_.playbackDone(activeGeneration);
      continue;
    }
    if (chunk->generation != self->generation_.load()) {
      std::free(chunk);
      continue;
    }
    if (!active) {
      active = true;
      self->setAmplifier(true);
      static const int16_t silence[kAmplifierLeadInSamples] = {};
      std::size_t ignored = 0;
      i2s_channel_write(self->tx_, silence, sizeof silence, &ignored, portMAX_DELAY);
    }
    self->idleMutedUntilUs_ = INT64_MAX;
    activeGeneration = chunk->generation;
    std::size_t written = 0;
    i2s_channel_write(self->tx_, chunk->samples, chunk->count * sizeof(int16_t), &written,
                      portMAX_DELAY);
    std::free(chunk);
  }
}

}  // namespace guineapig
