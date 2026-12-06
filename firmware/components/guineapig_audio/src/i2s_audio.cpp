// NELADĚNO, VYŽADUJE DESKU (fáze 4). Viz i2s_audio.hpp.
#include "guineapig/i2s_audio.hpp"

#include <algorithm>
#include <cstdlib>
#include <cstring>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "guineapig/constants.hpp"

namespace guineapig {

namespace {

constexpr const char* kTag = "audio";
/** 20 ms mikrofonu při 16 kHz. */
constexpr std::size_t kCaptureSamples = 320;
/** 64 ms přehrávání v jednom bloku fronty. */
constexpr std::size_t kPlayChunkSamples = 1024;
/** Fronta na ~32 s audia (odpověď smí mít nejvýš maxResponseMs = 30 s). */
constexpr UBaseType_t kPlayQueueLength = 512;
/** Bez dalšího bloku po tuto dobu se fronta považuje za dohranou. */
constexpr TickType_t kDrainedAfter = pdMS_TO_TICKS(30);
constexpr int kMaxCaptureErrors = 5;

}  // namespace

struct I2sAudio::Chunk {
  uint32_t generation;
  std::size_t count;
  int16_t samples[kPlayChunkSamples];
};

bool Es8311Codec::init(int sampleRate) {
  ESP_LOGW(kTag,
           "ES8311 (I2C SDA %d, SCL %d, %d Hz): inicializace kodeku není implementovaná "
           "(fáze 4, vyžaduje desku); reproduktor ani mikrofon zatím nefungují",
           static_cast<int>(pins_.i2cSda), static_cast<int>(pins_.i2cScl), sampleRate);
  return false;
}

I2sAudio::I2sAudio(const AudioPins& pins, AudioCallbacks callbacks)
    : pins_(pins), callbacks_(std::move(callbacks)), codec_(pins) {}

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
      xTaskCreate(&I2sAudio::captureTask, "mic", 4096, this, 5, &captureTask_) != pdPASS ||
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

void I2sAudio::drainQueue() {
  Chunk* chunk = nullptr;
  while (xQueueReceive(playQueue_, &chunk, 0) == pdTRUE) std::free(chunk);
}

void I2sAudio::setAmplifier(bool on) {
  if (pins_.paEnable != GPIO_NUM_NC) gpio_set_level(pins_.paEnable, on ? 1 : 0);
}

void I2sAudio::captureTask(void* arg) {
  auto* self = static_cast<I2sAudio*>(arg);
  int16_t buffer[kCaptureSamples];
  int errors = 0;
  for (;;) {
    if (!self->capturing_.load()) {
      ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
      errors = 0;
      continue;
    }
    std::size_t bytes = 0;
    const esp_err_t err =
        i2s_channel_read(self->rx_, buffer, sizeof buffer, &bytes, pdMS_TO_TICKS(200));
    if (err != ESP_OK) {
      if (++errors >= kMaxCaptureErrors && self->capturing_.exchange(false)) {
        ESP_LOGE(kTag, "čtení z mikrofonu selhává: %s", esp_err_to_name(err));
        if (self->callbacks_.captureFailed) self->callbacks_.captureFailed();
      }
      continue;
    }
    errors = 0;
    if (self->capturing_.load() && bytes > 0 && self->callbacks_.captured) {
      self->callbacks_.captured(buffer, bytes / sizeof(int16_t));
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
    }
    activeGeneration = chunk->generation;
    std::size_t written = 0;
    i2s_channel_write(self->tx_, chunk->samples, chunk->count * sizeof(int16_t), &written,
                      portMAX_DELAY);
    std::free(chunk);
  }
}

}  // namespace guineapig
