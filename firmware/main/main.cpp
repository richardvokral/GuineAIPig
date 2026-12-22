// Firmware morčete: zapojení jádra (guineapig_core) a adaptérů do jedné smyčky událostí.
//
// Smyčka běží v hlavní úloze a je jediná, kdo volá DeviceController a ProtocolClient.
// Ostatní úlohy (tlačítko, Wi-Fi, WebSocket, mikrofon, reproduktor) jen posílají AppEvent
// do fronty. Časovače (reconnect, ping, hlídací časovač automatu) se vyhodnocují v tick()
// podle nextDeadline().
//
// NELADĚNO, VYŽADUJE DESKU (fáze 4): ověřeno jen překladem a hostovými testy jádra.
#include <algorithm>
#include <cinttypes>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "board.hpp"
#include "driver/gpio.h"
#include "esp_app_desc.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "guineapig/controller.hpp"
#include "guineapig/embedded_wake_word.hpp"
#include "guineapig/firmware_updater.hpp"
#include "guineapig/i2s_audio.hpp"
#include "guineapig/nvs_settings_store.hpp"
#include "guineapig/radio_player.hpp"
#include "guineapig/setup.hpp"
#include "guineapig/setup_server.hpp"
#include "guineapig/update.hpp"
#include "guineapig/wake_word.hpp"
#include "guineapig/websocket_transport.hpp"
#include "guineapig/wifi_station.hpp"
#include "sdkconfig.h"
#include "sound_bank.hpp"

namespace {

using namespace guineapig;

constexpr const char* kTag = "guineapig";
constexpr UBaseType_t kQueueLength = 64;
/** Nejdelší čekání smyčky, i když žádný časovač neběží. */
constexpr int64_t kMaxIdleMs = 100;
constexpr TickType_t kButtonPoll = pdMS_TO_TICKS(10);
/** Kolik po sobě jdoucích stejných čtení tlačítka znamená změnu (odskok kontaktu). */
constexpr int kButtonStableReads = 3;
/** Jak dlouho držet tlačítko, aby morče zapnulo vlastní hotspot pro nastavení (PRD 3.4). */
constexpr int64_t kSetupHoldMs = 5000;

/** Událost z jiné úlohy pro smyčku aplikace. */
struct AppEvent {
  enum class Kind : uint8_t {
    button,
    wake_word,
    transport,
    captured,
    playback_done,
    capture_failed,
    wifi_up,
    setup_hotspot,
    firmware,
    radio_failed
  };
  Kind kind = Kind::button;
  TransportEvent transport;
  std::vector<int16_t> samples;
  uint32_t generation = 0;
  DownloadResult download = DownloadResult::failed;
};

QueueHandle_t gQueue = nullptr;

void post(std::unique_ptr<AppEvent> event, TickType_t wait = 0) {
  AppEvent* raw = event.release();
  if (xQueueSend(gQueue, &raw, wait) != pdTRUE) {
    delete raw;
    ESP_LOGW(kTag, "fronta smyčky je plná, událost zahozena");
  }
}

void post(AppEvent::Kind kind) {
  auto event = std::make_unique<AppEvent>();
  event->kind = kind;
  post(std::move(event));
}

int64_t nowMs() { return esp_timer_get_time() / 1000; }

void logLine(std::string_view line) {
  ESP_LOGI(kTag, "%.*s", static_cast<int>(line.size()), line.data());
}

double randomUnit() { return static_cast<double>(esp_random()) / 4294967296.0; }

/** Identifikátor zařízení z MAC adresy (vyhovuje IdSchema: [A-Za-z0-9_-]). */
std::string clientId() {
  uint8_t mac[6] = {};
  esp_read_mac(mac, ESP_MAC_WIFI_STA);
  char id[32];
  std::snprintf(id, sizeof id, "atom-%02x%02x%02x%02x%02x%02x", mac[0], mac[1], mac[2], mac[3],
                mac[4], mac[5]);
  return id;
}

/** Název vlastního hotspotu: „Morce-“ a konec MAC adresy, aby se dva kusy nepletly. */
std::string hotspotName() {
  uint8_t mac[6] = {};
  esp_read_mac(mac, ESP_MAC_WIFI_STA);
  char name[16];
  std::snprintf(name, sizeof name, "Morce-%02X%02X", mac[4], mac[5]);
  return name;
}

/**
 * Tlačítko (G41) čtené dotazováním s ošetřením odskoku. Stisk = událost `button`;
 * držení 5 s navíc `setup_hotspot`.
 */
void buttonTask(void* /*arg*/) {
  gpio_config_t io = {};
  io.pin_bit_mask = 1ULL << static_cast<unsigned>(board::kButton);
  io.mode = GPIO_MODE_INPUT;
  io.pull_up_en = GPIO_PULLUP_ENABLE;
  gpio_config(&io);
  bool pressed = false;
  bool holdReported = false;
  int64_t pressedAtMs = 0;
  int stable = 0;
  for (;;) {
    vTaskDelay(kButtonPoll);
    const bool down = gpio_get_level(board::kButton) == 0;
    if (down == pressed) {
      stable = 0;
      if (pressed && !holdReported && nowMs() - pressedAtMs >= kSetupHoldMs) {
        holdReported = true;
        post(AppEvent::Kind::setup_hotspot);
      }
      continue;
    }
    if (++stable < kButtonStableReads) continue;
    pressed = down;
    stable = 0;
    if (pressed) {
      pressedAtMs = nowMs();
      holdReported = false;
      post(AppEvent::Kind::button);
    }
  }
}

void handleTransport(const TransportEvent& event, WebSocketTransport& transport,
                     ProtocolClient& client) {
  if (!transport.accept(event)) return;  // starší spojení
  switch (event.type) {
    case TransportEvent::Type::opened:
      client.handleOpen();
      break;
    case TransportEvent::Type::text:
      client.handleText(event.payload);
      break;
    case TransportEvent::Type::binary:
      client.handleBinary(reinterpret_cast<const uint8_t*>(event.payload.data()),
                          event.payload.size());
      break;
    case TransportEvent::Type::closed:
      client.handleClosed(event.closeCode, "");
      break;
  }
}

/**
 * Ladicí hodnota z NVS (celé číslo zapsané jako text). Bez klíče nebo s hodnotou mimo rozsah
 * platí výchozí hodnota z Kconfig.
 */
int intSetting(SettingsStore& settings, std::string_view key, int fallback, int minimum,
               int maximum) {
  const std::optional<std::string> stored = settings.getString(key);
  if (!stored) return fallback;
  char* end = nullptr;
  const long value = std::strtol(stored->c_str(), &end, 10);
  if (stored->empty() || *end != '\0' || value < minimum || value > maximum) {
    ESP_LOGW(kTag, "nastavení %.*s=\"%s\" není číslo %d až %d, platí výchozí %d",
             static_cast<int>(key.size()), key.data(), stored->c_str(), minimum, maximum,
             fallback);
    return fallback;
  }
  ESP_LOGI(kTag, "nastavení z NVS: %.*s=%ld", static_cast<int>(key.size()), key.data(), value);
  return static_cast<int>(value);
}

/** Stavový signál pro hledání závad: `count` základních kvíknutí za sebou. */
void playStatusSqueaks(AudioPort& audio, SoundBank& sounds, int count) {
  const std::optional<PcmView> pcm = sounds.sound(LocalSound::squeak);
  if (!pcm || pcm->samples == 0) return;
  const std::size_t gap = kAudioSampleRate / 5;  // 200 ms ticha mezi kvíknutími
  std::vector<int16_t> samples;
  samples.reserve(static_cast<std::size_t>(count) * (pcm->samples + gap));
  for (int i = 0; i < count; ++i) {
    if (i > 0) samples.insert(samples.end(), gap, 0);
    for (std::size_t s = 0; s < pcm->samples; ++s) samples.push_back(pcm->sample(s));
  }
  audio.play(samples.data(), samples.size());
}

TickType_t waitTicks(const std::optional<int64_t>& deadline) {
  int64_t waitMs = kMaxIdleMs;
  if (deadline) waitMs = std::clamp<int64_t>(*deadline - nowMs(), 0, kMaxIdleMs);
  return pdMS_TO_TICKS(static_cast<uint32_t>(waitMs));
}

}  // namespace

extern "C" void app_main(void) {
  gQueue = xQueueCreate(kQueueLength, sizeof(AppEvent*));
  if (gQueue == nullptr) {
    ESP_LOGE(kTag, "nelze založit frontu smyčky");
    return;
  }

  // ---------- nastavení (jen z NVS desky a z Kconfig, nic z repozitáře) ----------
  if (!initNvs()) ESP_LOGE(kTag, "NVS nejde inicializovat, nastavení nebude k dispozici");
  NvsSettingsStore settings;
  std::string backendUrl = CONFIG_GUINEAPIG_BACKEND_URL;
  if (auto stored = settings.getString(settings_key::kBackendUrl)) backendUrl = *stored;
  if (backendUrl.empty()) {
    ESP_LOGW(kTag, "adresa backendu není nastavená, morče zůstane offline");
  }

  // ---------- síť ----------
  // Až pět uložených sítí; bez známé sítě v dosahu vlastní hotspot se stránkou nastavení.
  // Hotspot i stránka potřebují heslo setup_pass, bez něj neběží.
  static WifiStation wifi;
  const std::optional<std::string> setupPass = setupPassword(settings);
  std::vector<WifiNetwork> networks = loadWifiNetworks(settings);
  if (networks.empty() && !setupPass) {
    ESP_LOGW(kTag, "Wi-Fi není nastavené a chybí setup_pass: morče zůstane offline, "
                   "nastavení jde zapsat jen přes USB");
  } else if (!wifi.start(std::move(networks), hotspotName(), setupPass.value_or(""),
                         [](bool connected) {
                           if (connected) post(AppEvent::Kind::wifi_up);
                         })) {
    ESP_LOGE(kTag, "Wi-Fi nejde spustit");
  } else if (setupPass) {
    SetupServerConfig server;
    server.settings = &settings;
    server.defaults.volume = CONFIG_GUINEAPIG_VOLUME_LEVEL;
    server.defaults.micGainDb = CONFIG_GUINEAPIG_MIC_GAIN_DB;
    server.defaults.speechThreshold = CONFIG_GUINEAPIG_SPEECH_THRESHOLD_PERMILLE;
    server.defaults.silenceMs = CONFIG_GUINEAPIG_SILENCE_MS;
    server.defaults.followUpMs = CONFIG_GUINEAPIG_FOLLOW_UP_MS;
#if CONFIG_GUINEAPIG_WAKE_WORD
    server.defaults.wakeCutoff = CONFIG_GUINEAPIG_WAKE_WORD_CUTOFF_PERMILLE;
    server.defaults.wakeCutoffAhoj = CONFIG_GUINEAPIG_WAKE_WORD_AHOJ_CUTOFF_PERMILLE;
#if CONFIG_GUINEAPIG_WAKE_WORD_DEFAULT_AHOJ
    server.defaults.wakeWord = "ahoj";
#endif
#endif
    server.info = [] {
      const WifiStatus status = wifi.status();
      SetupInfo info;
      info.clientId = clientId();
      info.version = esp_app_get_description()->version;
      info.connectedSsid = status.connectedSsid;
      info.ipAddress = status.ipAddress;
      info.hotspotSsid = status.hotspotSsid;
      info.visibleSsids = status.visibleSsids;
      return info;
    };
    startSetupServer(std::move(server));
  }
  WebSocketTransport transport(
      backendUrl, [] { return wifi.isConnected(); },
      [](TransportEvent&& event) {
        auto app = std::make_unique<AppEvent>();
        app->kind = AppEvent::Kind::transport;
        app->transport = std::move(event);
        post(std::move(app));
      });

  // ---------- audio ----------
  AudioCallbacks callbacks;
  callbacks.captured = [](const int16_t* samples, std::size_t count) {
    auto app = std::make_unique<AppEvent>();
    app->kind = AppEvent::Kind::captured;
    app->samples.assign(samples, samples + count);
    post(std::move(app));
  };
  callbacks.playbackDone = [](uint32_t generation) {
    auto app = std::make_unique<AppEvent>();
    app->kind = AppEvent::Kind::playback_done;
    app->generation = generation;
    post(std::move(app));
  };
  callbacks.captureFailed = [] { post(AppEvent::Kind::capture_failed); };

  // ---------- wake-up slovo ----------
#if CONFIG_GUINEAPIG_WAKE_WORD
  static WakeWordDetector wakeWord;
  {
    // Model podle klíče wake_word v NVS; neznámá hodnota = výchozí z Kconfig.
#if CONFIG_GUINEAPIG_WAKE_WORD_DEFAULT_AHOJ
    WakeWordModel wakeWordModel = WakeWordModel::ahoj;
#else
    WakeWordModel wakeWordModel = WakeWordModel::ahoj_morce;
#endif
    if (const auto stored = settings.getString(settings_key::kWakeWord)) {
      if (const auto parsed = wakeWordModelFromName(*stored)) {
        wakeWordModel = *parsed;
      } else {
        ESP_LOGW(kTag, "nastavení wake_word=\"%s\" neznám (ahoj_morce, ahoj), platí výchozí",
                 stored->c_str());
      }
    }
    EmbeddedModel model = embeddedWakeWordModel(wakeWordModel);
    // Formát modelu (FlatBuffers) čte čísla přímo z paměti a čeká zarovnání; vložený soubor
    // ho nezaručuje, v tom případě se model zkopíruje do zarovnané paměti.
    if (reinterpret_cast<uintptr_t>(model.data) % 16 != 0) {
      void* copy = heap_caps_aligned_alloc(16, model.size, MALLOC_CAP_DEFAULT);
      if (copy != nullptr) {
        std::memcpy(copy, model.data, model.size);
        model.data = static_cast<const uint8_t*>(copy);
      }
    }
    WakeWordOptions options;
    options.model = model.data;
    options.modelSize = model.size;
    const int cutoff = intSetting(settings, settings_key::kWakeCutoff,
                                  wakeWordModel == WakeWordModel::ahoj
                                      ? CONFIG_GUINEAPIG_WAKE_WORD_AHOJ_CUTOFF_PERMILLE
                                      : CONFIG_GUINEAPIG_WAKE_WORD_CUTOFF_PERMILLE,
                                  300, 995);
    options.cutoff = cutoff / 1000.0;
    // Okno podle manifestu modelu (wakeword/models/*.json): krátké „Ahoj“ potřebuje delší.
    options.slidingWindow = wakeWordModel == WakeWordModel::ahoj ? 10 : 7;
    if (wakeWord.begin(options)) {
      ESP_LOGI(kTag, "wake-up slovo: %s, model %u B, tenzory %u B, prah %d promile",
               wakeWordModelName(wakeWordModel).data(), static_cast<unsigned>(model.size),
               static_cast<unsigned>(wakeWord.arenaUsed()), cutoff);
      // Běží v úloze mikrofonu; smyčce jde jen událost.
      callbacks.idleAudio = [](const int16_t* samples, std::size_t count, bool resumed) {
        static int64_t lastReportMs = 0;
        static int64_t slowestUs = 0;
        static int blocks = 0;
        if (resumed) wakeWord.reset();
        const int64_t startedUs = esp_timer_get_time();
        const bool detected = wakeWord.process(samples, count);
        slowestUs = std::max(slowestUs, esp_timer_get_time() - startedUs);
        // Jednou po startu: stíhá se zpracování? Blok má 20 ms zvuku.
        if (++blocks == 500) {
          ESP_LOGI(kTag, "wake-up slovo: nejpomalejsi blok %d ms z 20 ms",
                   static_cast<int>(slowestUs / 1000));
        }
        if (detected) {
          ESP_LOGI(kTag, "wake-up slovo: DETEKCE");
          wakeWord.takePeak();
          post(AppEvent::Kind::wake_word);
          return;
        }
        // Ladění prahu: nejvýš jednou za sekundu ohlásit, že to bylo blízko.
        if (nowMs() - lastReportMs >= 1000) {
          lastReportMs = nowMs();
          const double peak = wakeWord.takePeak();
          if (peak >= 0.3) {
            ESP_LOGI(kTag, "wake-up slovo: skoro, p=%d promile", static_cast<int>(peak * 1000));
          }
        }
      };
    } else {
      ESP_LOGE(kTag, "wake-up slovo: model nejde načíst, funguje jen tlačítko");
    }
  }
#endif
  AudioLevels levels;
  levels.volumeLevel = intSetting(settings, settings_key::kVolume, CONFIG_GUINEAPIG_VOLUME_LEVEL,
                                  0, kMaxVolumeLevel);
  levels.micGainDb = static_cast<float>(
      intSetting(settings, settings_key::kMicGainDb, CONFIG_GUINEAPIG_MIC_GAIN_DB, 0, 42));
  I2sAudio audio(board::kAudioPins, levels, std::move(callbacks));
  if (!audio.begin()) ESP_LOGE(kTag, "audio nejde spustit");
  audio.startIdleListening();
  EmbeddedSoundBank sounds;
  // Restart kvůli aktualizaci přijde bez cizího přičinění, třeba v noci: ten je potichu.
  const bool afterUpdate = FirmwareUpdater::runningUnconfirmed();
  // Hledání závad: jedno kvíknutí = firmware běží a zvuk funguje.
  if (!afterUpdate) playStatusSqueaks(audio, sounds, 1);

  // ---------- aktualizace firmwaru ----------
  FirmwareUpdater updater(CONFIG_GUINEAPIG_FIRMWARE_URL, [](DownloadResult result) {
    auto app = std::make_unique<AppEvent>();
    app->kind = AppEvent::Kind::firmware;
    app->download = result;
    post(std::move(app), portMAX_DELAY);  // bez výsledku by aktualizace zůstala viset
  });
  UpdateManager updates(esp_app_get_description()->version, afterUpdate, settings, updater, &nowMs,
                        &logLine);

  // ---------- rádio ----------
  RadioPlayer radio(audio, [&audio] { return audio.queuedMs(); }, [](uint32_t session) {
    auto app = std::make_unique<AppEvent>();
    app->kind = AppEvent::Kind::radio_failed;
    app->generation = session;
    post(std::move(app), portMAX_DELAY);  // bez zprávy by morče zůstalo tiše „hrát“
  });

  // ---------- řadič ----------
  ControllerConfig config;
  config.backendConfigured = !backendUrl.empty();
  config.clientId = clientId();
  config.clientVersion = esp_app_get_description()->version;
  config.getToken = [&settings] { return settings.getString(settings_key::kDeviceToken); };
  config.followUpMs =
      intSetting(settings, settings_key::kFollowUpMs, CONFIG_GUINEAPIG_FOLLOW_UP_MS, 0, 10000);
  config.silenceMs =
      intSetting(settings, settings_key::kSilenceMs, CONFIG_GUINEAPIG_SILENCE_MS, 500, 3000);
  config.speechThreshold = intSetting(settings, settings_key::kSpeechThreshold,
                                      CONFIG_GUINEAPIG_SPEECH_THRESHOLD_PERMILLE, 5, 100) /
                           1000.0;
  // Osobnost si pamatuje zařízení: posílá ji v hello a ukládá, když ji backend změní.
  config.getPersona = [&settings] { return settings.getString(settings_key::kPersona); };
  config.setPersona = [&settings](std::string_view persona) {
    const bool stored = settings.setString(settings_key::kPersona, persona);
    ESP_LOGI(kTag, "osobnost %.*s: %s", static_cast<int>(persona.size()), persona.data(),
             stored ? "ulozena" : "NEJDE ULOZIT");
  };
  // Hlasový příkaz „hlasitost 8“: nastavit hned a uložit, aby vydržel i po vypnutí.
  config.setVolume = [&audio, &settings](int level) {
    const bool applied = audio.setVolumeLevel(level);
    const bool stored = settings.setString(settings_key::kVolume, std::to_string(level));
    ESP_LOGI(kTag, "hlasitost %d: %s, %s", level, applied ? "nastavena" : "NEJDE NASTAVIT",
             stored ? "ulozena" : "NEJDE ULOZIT");
  };
  config.startRadio = [&radio](const std::string& url) { return radio.start(url); };
  config.stopRadio = [&radio] { radio.stop(); };
  config.capabilities.emplace_back("radio");
  if (FirmwareUpdater::supported()) {
    config.capabilities.emplace_back("firmware_update");
  } else {
    ESP_LOGW(kTag, "chybi oddil ota_1: aktualizace na dalku nejde, nahrat pres USB cely firmware");
  }
  config.getFailedUpdate = [&updates] { return updates.failedUpdate(); };
  config.onFirmwareUpdate = [&updates](const FirmwareUpdateMessage& u) { updates.onOffer(u); };
  config.onWelcome = [&updates] { updates.onWelcome(); };
  DeviceController controller(std::move(config), transport, audio, sounds, &nowMs, &randomUnit,
                              &logLine);
  ESP_LOGI(kTag, "morče %s (verze %s)", clientId().c_str(), esp_app_get_description()->version);

  if (xTaskCreate(&buttonTask, "button", 3072, nullptr, 5, nullptr) != pdPASS) {
    ESP_LOGE(kTag, "nelze spustit úlohu tlačítka");
  }
  controller.dispatch(DeviceEvent::of(EventType::power_on));

  // ---------- smyčka událostí ----------
  bool wifiAnnounced = afterUpdate;
  for (;;) {
    AppEvent* raw = nullptr;
    if (xQueueReceive(gQueue, &raw, waitTicks(controller.nextDeadline())) == pdTRUE) {
      const std::unique_ptr<AppEvent> event(raw);
      switch (event->kind) {
        case AppEvent::Kind::button:
          controller.dispatch(DeviceEvent::of(EventType::button));
          break;
        case AppEvent::Kind::wake_word:
          controller.dispatch(DeviceEvent::wakeWord(false));
          break;
        case AppEvent::Kind::transport:
          handleTransport(event->transport, transport, controller.client());
          break;
        case AppEvent::Kind::captured:
          controller.onCaptured(event->samples.data(), event->samples.size());
          break;
        case AppEvent::Kind::playback_done:
          // Hlášení z přehrávání přerušeného stop_playback se ignoruje.
          if (audio.isCurrent(event->generation)) controller.onPlaybackDone();
          break;
        case AppEvent::Kind::capture_failed:
          controller.onCaptureFailed();
          break;
        case AppEvent::Kind::wifi_up:
          // Hledání závad: dvě kvíknutí = Wi-Fi je připojená. Jen jednou po zapnutí a jen
          // v klidu, aby signál nevstoupil do rozhovoru.
          if (!wifiAnnounced && controller.state().activity == Activity::idle &&
              !controller.state().playing) {
            wifiAnnounced = true;
            playStatusSqueaks(audio, sounds, 2);
          }
          break;
        case AppEvent::Kind::firmware:
          updates.onDownload(event->download);
          break;
        case AppEvent::Kind::radio_failed:
          if (radio.isCurrent(event->generation)) {
            controller.dispatch(DeviceEvent::of(EventType::radio_failed));
          }
          break;
        case AppEvent::Kind::setup_hotspot:
          // Tlačítko držené 5 s: vlastní hotspot se stránkou nastavení, do restartu.
          if (wifi.startHotspot()) {
            ESP_LOGI(kTag, "hotspot pro nastavení zapnutý tlačítkem");
            if (controller.state().activity == Activity::idle && !controller.state().playing) {
              if (const auto pcm = sounds.sound(LocalSound::setup); pcm && pcm->samples > 0) {
                std::vector<int16_t> samples;
                samples.reserve(pcm->samples);
                for (std::size_t i = 0; i < pcm->samples; ++i) samples.push_back(pcm->sample(i));
                audio.play(samples.data(), samples.size());
              }
            }
          }
          break;
      }
    }
    controller.tick();
    updates.tick(controller.state().activity == Activity::idle && !controller.state().playing);
  }
}
