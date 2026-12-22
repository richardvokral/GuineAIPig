// Rozhraní adaptérů (síť, audio, úložiště). Jádro zná jen tato rozhraní; implementace pro
// ESP-IDF jsou v komponentách guineapig_network, guineapig_audio a guineapig_storage,
// v hostových testech falešné implementace.
#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

namespace guineapig {

/**
 * Jedno WebSocket spojení s backendem. Volá ho jen jedno vlákno (smyčka DeviceController).
 * Výsledky (otevření, zprávy, zavření) hlásí adaptér zpět do smyčky, která je předá
 * ProtocolClient::handleOpen / handleText / handleBinary / handleClosed.
 * Po `close()` už adaptér o tomto spojení nic nehlásí.
 */
class Transport {
 public:
  virtual ~Transport() = default;
  /** Začne se připojovat (asynchronně). false = pokus nejde ani začít (např. chybí Wi-Fi). */
  virtual bool open() = 0;
  virtual void close(int code, std::string_view reason) = 0;
  virtual bool isOpen() const = 0;
  virtual bool sendText(std::string_view text) = 0;
  virtual bool sendBinary(const uint8_t* data, std::size_t size) = 0;
};

/**
 * Mikrofon a reproduktor, PCM s16le mono 16 kHz. Zachycené audio a konec přehrávání hlásí
 * adaptér do smyčky (DeviceController::onCaptured, onPlaybackDone, onCaptureFailed).
 */
class AudioPort {
 public:
  virtual ~AudioPort() = default;
  virtual bool startCapture() = 0;
  virtual void stopCapture() = 0;
  /** Zařadí vzorky do fronty přehrávání (kopie). Po dohrání celé fronty přijde playback_done. */
  virtual bool play(const int16_t* samples, std::size_t count) = 0;
  /** Okamžitě umlčí reproduktor a zahodí frontu (bez playback_done). */
  virtual void stopPlayback() = 0;
};

/** Trvalé nastavení zařízení (na desce NVS). Hodnoty jsou jen v zařízení, ne v repozitáři. */
class SettingsStore {
 public:
  virtual ~SettingsStore() = default;
  virtual std::optional<std::string> getString(std::string_view key) = 0;
  virtual bool setString(std::string_view key, std::string_view value) = 0;
  virtual bool erase(std::string_view key) = 0;
};

/** Klíče nastavení (NVS: nejvýš 15 znaků). */
namespace settings_key {
inline constexpr std::string_view kWifiSsid = "wifi_ssid";
inline constexpr std::string_view kWifiPassword = "wifi_pass";
// Další sítě: wifi_ssid2 až wifi_ssid5 a wifi_pass2 až wifi_pass5 (guineapig/setup.hpp).
/** Heslo stránky nastavení a vlastního hotspotu (8–63 znaků); bez něj obojí neběží. */
inline constexpr std::string_view kSetupPassword = "setup_pass";
/** Přepíše adresu backendu z Kconfig (CONFIG_GUINEAPIG_BACKEND_URL). */
inline constexpr std::string_view kBackendUrl = "backend_url";
/** Token zařízení pro `hello.token` (tokeny zařízení doplní fáze 4). */
inline constexpr std::string_view kDeviceToken = "device_token";
/** Osobnost morčete (PROTOCOL.md 4.5), např. "babicka". Přepisuje ji věta „já jsem babička“. */
inline constexpr std::string_view kPersona = "persona";
/** Aktualizace firmwaru, do které se zařízení naposledy přepnulo (guineapig/update.hpp). */
inline constexpr std::string_view kUpdateId = "update_id";
inline constexpr std::string_view kUpdateVersion = "update_ver";
// Ladicí hodnoty: celé číslo zapsané jako text; bez klíče platí výchozí hodnota z Kconfig.
/** Hlasitost reproduktoru 0–10. Přepisuje ji i hlasový příkaz „hlasitost 8“. */
inline constexpr std::string_view kVolume = "volume";
/** Zesílení mikrofonu v dB (0–42, kroky po 6). */
inline constexpr std::string_view kMicGainDb = "mic_gain_db";
/** Práh řeči v tisícinách plného rozsahu (5–100). */
inline constexpr std::string_view kSpeechThreshold = "speech_thr";
/** Wake-up slovo: "ahoj_morce" (výchozí) nebo záložní "ahoj". */
inline constexpr std::string_view kWakeWord = "wake_word";
/** Práh wake-up slova v tisícinách (300–995), nižší = citlivější. */
inline constexpr std::string_view kWakeCutoff = "wake_cutoff";
/** Ticho, které ukončí promluvu, v ms (500–3000). */
inline constexpr std::string_view kSilenceMs = "silence_ms";
/** Čekání na další otázku v ms (0–10000, 0 = vypnuto). */
inline constexpr std::string_view kFollowUpMs = "follow_up_ms";
}  // namespace settings_key

}  // namespace guineapig
