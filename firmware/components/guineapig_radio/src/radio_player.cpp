// Stav ověření viz radio_player.hpp.
#include "guineapig/radio_player.hpp"

#include <algorithm>
#include <cstring>
#include <mutex>
#include <optional>
#include <string_view>
#include <utility>
#include <vector>

#include "esp_aac_dec.h"
#include "esp_audio_simple_dec.h"
#include "esp_crt_bundle.h"
#include "esp_heap_caps.h"
#include "esp_http_client.h"
#include "esp_log.h"
#include "esp_mp3_dec.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "guineapig/constants.hpp"
#include "guineapig/resampler.hpp"

namespace guineapig {

namespace {

constexpr const char* kTag = "radio";
/** Nejvíc potřebuje navázání TLS; dekodéry MP3 a AAC v emulátoru vzaly 2,4 kB. */
constexpr uint32_t kStack = 12288;
/** Pod mikrofonem (5) a reproduktorem (6). */
constexpr UBaseType_t kPriority = 4;
constexpr int kTimeoutMs = 10000;
constexpr std::size_t kReadBytes = 1024;
/** Blok pro frontu přehrávání (stejný jako v i2s_audio.cpp, aby seděl odhad zásoby). */
constexpr std::size_t kBlockSamples = 1024;
/** Zásoba, než začne hrát (na začátku a po zadrhnutí), a nejvyšší zásoba ve frontě. */
constexpr std::size_t kStartSamples = 2 * static_cast<std::size_t>(kAudioSampleRate);
constexpr int kMaxQueuedMs = 8000;
constexpr int kRetryDelayMs = 3000;
/** Pokusy za sebou, když stream ještě nehrál a když vypadl během hraní. */
constexpr int kAttemptsBeforePlaying = 2;
constexpr int kAttemptsAfterPlaying = 6;
/** Tolik zvuku znamená, že spojení fungovalo a pokusy se počítají znovu. */
constexpr int64_t kStableMs = 10000;
constexpr int kMaxDecodeErrors = 20;

esp_err_t onHttpEvent(esp_http_client_event_t* event) {
  if (event->event_id == HTTP_EVENT_ON_HEADER &&
      strcasecmp(event->header_key, "Content-Type") == 0) {
    *static_cast<std::string*>(event->user_data) = event->header_value;
  }
  return ESP_OK;
}

std::optional<esp_audio_simple_dec_type_t> decoderFor(std::string_view contentType) {
  // I „audio/aacp; charset=…“.
  if (contentType.rfind("audio/mpeg", 0) == 0) return ESP_AUDIO_SIMPLE_DEC_TYPE_MP3;
  if (contentType.rfind("audio/aac", 0) == 0) return ESP_AUDIO_SIMPLE_DEC_TYPE_AAC;
  return std::nullopt;
}

}  // namespace

/** Jedno zapnutí rádia. Úloha ho drží, i když mezitím začalo další. */
struct RadioPlayer::Session {
  Session(std::string address, uint32_t number, RadioPlayer& owner)
      : url(std::move(address)),
        id(number),
        audio(owner.audio_),
        queuedMs(owner.queuedMs_),
        failed(owner.failed_) {}

  bool isStopped() {
    const std::lock_guard<std::mutex> lock(mutex);
    return stopped;
  }
  /** Pod zámkem: po stop() se už nic nepřehraje. */
  bool play(const std::vector<int16_t>& samples, std::size_t count) {
    const std::lock_guard<std::mutex> lock(mutex);
    return !stopped && audio.play(samples.data(), count);
  }
  /** Čeká po krátkých úsecích, aby šlo rádio hned vypnout. */
  bool wait(int ms) {
    for (; ms > 0 && !isStopped(); ms -= 50) vTaskDelay(pdMS_TO_TICKS(50));
    return !isStopped();
  }

  const std::string url;
  const uint32_t id;
  AudioPort& audio;
  const std::function<int()> queuedMs;
  const std::function<void(uint32_t)> failed;
  std::mutex mutex;
  bool stopped = false;
};

/** Jedno připojení ke streamu. */
class RadioPlayer::Stream {
 public:
  explicit Stream(Session& session) : session_(session) {}
  ~Stream() {
    if (decoder_ != nullptr) esp_audio_simple_dec_close(decoder_);
    if (http_ != nullptr) esp_http_client_cleanup(http_);
  }

  /** Hraje, dokud stream teče. Vrací, kolik ms zvuku se dekódovalo. */
  int64_t run() {
    if (open()) {
      std::vector<uint8_t> input(kReadBytes);
      while (!session_.isStopped()) {
        const int read = esp_http_client_read(http_, reinterpret_cast<char*>(input.data()),
                                              static_cast<int>(input.size()));
        if (read <= 0) {
          ESP_LOGW(kTag, "stream skoncil (%d)", read);
          break;
        }
        if (!decode(input.data(), static_cast<uint32_t>(read))) break;
      }
    }
    return static_cast<int64_t>(samples_) * 1000 / kAudioSampleRate;
  }

 private:
  bool open() {
    std::string contentType;
    esp_http_client_config_t config = {};
    config.url = session_.url.c_str();
    config.crt_bundle_attach = esp_crt_bundle_attach;
    config.timeout_ms = kTimeoutMs;
    config.buffer_size = 2048;
    config.event_handler = &onHttpEvent;
    config.user_data = &contentType;
    http_ = esp_http_client_init(&config);
    if (http_ == nullptr) return false;
    esp_err_t err = esp_http_client_open(http_, 0);
    if (err != ESP_OK) {
      ESP_LOGW(kTag, "stream nejde otevrit: %s", esp_err_to_name(err));
      return false;
    }
    esp_http_client_fetch_headers(http_);
    esp_http_client_set_user_data(http_, nullptr);
    esp_http_client_set_event_handler(http_, nullptr);
    const int status = esp_http_client_get_status_code(http_);
    const auto type = decoderFor(contentType);
    if (status != 200 || !type) {
      ESP_LOGW(kTag, "stream odpovedel %d, %s", status, contentType.c_str());
      return false;
    }

    esp_aac_dec_cfg_t aac = ESP_AAC_DEC_CONFIG_DEFAULT();
    aac.aac_plus_enable = true;
    esp_audio_simple_dec_cfg_t decoder = {};
    decoder.dec_type = *type;
    if (*type == ESP_AUDIO_SIMPLE_DEC_TYPE_AAC) {
      decoder.dec_cfg = &aac;
      decoder.cfg_size = sizeof aac;
    }
    const esp_audio_err_t opened = esp_audio_simple_dec_open(&decoder, &decoder_);
    if (opened != ESP_AUDIO_ERR_OK) {
      ESP_LOGE(kTag, "dekoder nejde spustit (%d)", static_cast<int>(opened));
      return false;
    }
    return true;
  }

  bool decode(uint8_t* data, uint32_t size) {
    esp_audio_simple_dec_raw_t raw = {};
    raw.buffer = data;
    raw.len = size;
    while (raw.len > 0) {
      esp_audio_simple_dec_out_t frame = {};
      frame.buffer = reinterpret_cast<uint8_t*>(output_.data());
      frame.len = static_cast<uint32_t>(output_.size() * sizeof(int16_t));
      raw.consumed = 0;
      const esp_audio_err_t err = esp_audio_simple_dec_process(decoder_, &raw, &frame);
      if (err == ESP_AUDIO_ERR_BUFF_NOT_ENOUGH && frame.needed_size > frame.len) {
        output_.resize(frame.needed_size / sizeof(int16_t) + 1);
        continue;
      }
      if (err != ESP_AUDIO_ERR_OK) {
        // Stream začíná uprostřed rámce a občas přijde poškozený: přeskočit.
        if (++errors_ > kMaxDecodeErrors) {
          ESP_LOGW(kTag, "zvuk nejde dekodovat (%d)", static_cast<int>(err));
          return false;
        }
        if (raw.consumed == 0) return true;
      } else if (frame.decoded_size > 0) {
        errors_ = 0;
        if (!emit(frame.decoded_size)) return false;
      } else if (raw.consumed == 0) {
        return true;
      }
      raw.buffer += raw.consumed;
      raw.len -= raw.consumed;
    }
    return true;
  }

  /** Převede dekódovaný zvuk na 16 kHz mono a pošle ho do fronty. */
  bool emit(uint32_t bytes) {
    esp_audio_simple_dec_info_t info = {};
    if (esp_audio_simple_dec_get_info(decoder_, &info) != ESP_AUDIO_ERR_OK || info.channel == 0 ||
        info.sample_rate == 0 || info.bits_per_sample != 16) {
      return true;
    }
    const auto rate = static_cast<int>(info.sample_rate);
    if (!resampler_ || resampler_->inputRate() != rate || resampler_->channels() != info.channel) {
      ESP_LOGI(kTag, "zvuk %d Hz, kanaly %d", rate, static_cast<int>(info.channel));
      resampler_.emplace(rate, info.channel);
    }
    const std::size_t before = pending_.size();
    resampler_->process(output_.data(), bytes / sizeof(int16_t) / info.channel, pending_);
    samples_ += pending_.size() - before;

    if (session_.queuedMs() == 0 && !buffering_ && !session_.isStopped()) {
      ESP_LOGW(kTag, "zasoba dosla, cekam na data");
      buffering_ = true;
    }
    if (buffering_ && pending_.size() < kStartSamples) return true;
    buffering_ = false;
    const std::size_t ready = pending_.size() / kBlockSamples * kBlockSamples;
    if (ready == 0) return true;
    // Stream posílá na začátku zvuk napřed: zbytek počká na serveru.
    while (session_.queuedMs() > kMaxQueuedMs) {
      if (!session_.wait(100)) return false;
    }
    const bool played = session_.play(pending_, ready);
    pending_.erase(pending_.begin(), pending_.begin() + static_cast<std::ptrdiff_t>(ready));
    return played;
  }

  Session& session_;
  esp_http_client_handle_t http_ = nullptr;
  esp_audio_simple_dec_handle_t decoder_ = nullptr;
  /** Rámec MP3 stereo má 1152 snímků, AAC 1024 (AAC+ 2048). */
  std::vector<int16_t> output_ = std::vector<int16_t>(2304);
  std::optional<Resampler> resampler_;
  std::vector<int16_t> pending_;
  bool buffering_ = true;
  int errors_ = 0;
  uint64_t samples_ = 0;
};

RadioPlayer::RadioPlayer(AudioPort& audio, std::function<int()> queuedMs,
                         std::function<void(uint32_t)> failed)
    : audio_(audio), queuedMs_(std::move(queuedMs)), failed_(std::move(failed)) {
  // Jen dva dekodéry, ostatní by v obrazu zbytečně zabíraly místo.
  if (esp_mp3_dec_register() != ESP_AUDIO_ERR_OK || esp_aac_dec_register() != ESP_AUDIO_ERR_OK) {
    ESP_LOGE(kTag, "dekodery nejde zaregistrovat");
  }
}

bool RadioPlayer::start(const std::string& url) {
  stop();
  session_ = std::make_shared<Session>(url, ++sessions_, *this);
  auto* argument = new std::shared_ptr<Session>(session_);
  if (xTaskCreate(&RadioPlayer::taskEntry, "radio", kStack, argument, kPriority, nullptr) !=
      pdPASS) {
    ESP_LOGE(kTag, "ulohu nejde zalozit, volno %u B vnitrni pameti",
             static_cast<unsigned>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)));
    delete argument;
    session_.reset();
    return false;
  }
  return true;
}

void RadioPlayer::stop() {
  if (!session_) return;
  {
    const std::lock_guard<std::mutex> lock(session_->mutex);
    session_->stopped = true;
  }
  // Úloha skončí sama, nejpozději po vypršení čtení ze sítě.
  session_.reset();
}

void RadioPlayer::taskEntry(void* arg) {
  {
    auto* argument = static_cast<std::shared_ptr<Session>*>(arg);
    const std::shared_ptr<Session> session = std::move(*argument);
    delete argument;
    ESP_LOGI(kTag, "spoustim %s", session->url.c_str());
    bool played = false;
    int attempts = 0;
    while (!session->isStopped()) {
      const int64_t ms = Stream(*session).run();
      if (session->isStopped()) break;
      played = played || ms > 0;
      attempts = ms >= kStableMs ? 1 : attempts + 1;
      if (attempts >= (played ? kAttemptsAfterPlaying : kAttemptsBeforePlaying)) {
        ESP_LOGW(kTag, "stream nehraje, koncim");
        session->failed(session->id);
        break;
      }
      session->wait(kRetryDelayMs);
    }
    ESP_LOGI(kTag, "konec; volno %u B vnitrni pameti (nejmin %u B), rezerva zasobniku %u B",
             static_cast<unsigned>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)),
             static_cast<unsigned>(heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL)),
             static_cast<unsigned>(uxTaskGetStackHighWaterMark(nullptr)));
  }
  vTaskDelete(nullptr);
}

}  // namespace guineapig
