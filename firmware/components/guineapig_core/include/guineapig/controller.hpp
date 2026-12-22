// Řadič zařízení: spojuje stavový automat (device.hpp), klienta protokolu (client.hpp)
// a adaptéry (ports.hpp). Stejná role jako apps/web/lib/simulator-controller.ts v simulátoru:
// hlásí automatu události a provádí jeho akce. Žádná vlastní logika chování.
//
// Vše se volá z jednoho vlákna (smyčka v main/). Adaptéry z jiných vláken posílají události
// do fronty smyčky, ne sem přímo.
#pragma once

#include <cstddef>
#include <cstdint>
#include <deque>
#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "guineapig/client.hpp"
#include "guineapig/device.hpp"
#include "guineapig/ports.hpp"
#include "guineapig/vad.hpp"
#include "guineapig/wav.hpp"

namespace guineapig {

/** Lokální zvuky uložené v zařízení (na desce vložené do flash). */
class SoundBank {
 public:
  virtual ~SoundBank() = default;
  virtual std::optional<PcmView> sound(LocalSound sound) = 0;
};

struct ControllerConfig {
  /** false = adresa backendu není nastavená: akce `connect` nic neudělá, morče zůstane offline. */
  bool backendConfigured = false;
  std::string clientId;
  std::string clientVersion;
  std::function<std::optional<std::string>()> getToken;
  /**
   * Konverzace (DEVICE.md oddíl 6): jak dlouho morče po odpovědi poslouchá další otázku.
   * 0 = vypnuto, po odpovědi rovnou čeká na wake-up slovo nebo tlačítko.
   */
  int64_t followUpMs = 5000;
  /** Ticho po řeči, které ukončí promluvu (PRD 3.3: zhruba 1 s). */
  int64_t silenceMs = kDefaultSilenceMs;
  /** Hlasitost mikrofonu (RMS 0–1), od které se blok počítá jako řeč. */
  double speechThreshold = kDefaultSpeechThreshold;
  /** Jak dlouho čekat na řeč po aktivaci (wake-up slovo, tlačítko). */
  int64_t noSpeechMs = kNoSpeechTimeoutMs;
  /**
   * Příkaz „hlasitost 8“ (play_local_sound.volume, 0–10): nastavit a uložit hlasitost.
   * Volá se před přehráním potvrzujícího zvuku.
   */
  std::function<void(int level)> setVolume;
  /** Osobnost uložená v zařízení pro `hello.persona` (PROTOCOL.md 4.5). */
  std::function<std::optional<std::string>()> getPersona;
  /** „Já jsem babička“ (response_start.persona): uložit novou osobnost. */
  std::function<void(std::string_view persona)> setPersona;
  /**
   * Internetové rádio: začít hrát stream (false = nejde) a okamžitě přestat stahovat. Umlčení
   * reproduktoru dělá řadič. Když stream dlouho nehraje, prostředí pošle `radio_failed`.
   */
  std::function<bool(const std::string& url)> startRadio;
  std::function<void()> stopRadio;
  /** Co zařízení umí navíc (`hello.capabilities`). */
  std::vector<std::string> capabilities;
  /** Aktualizace firmwaru (guineapig/update.hpp); `onWelcome` při každém navázání spojení. */
  std::function<std::optional<FailedUpdate>()> getFailedUpdate;
  std::function<void(const FirmwareUpdateMessage& update)> onFirmwareUpdate;
  std::function<void()> onWelcome;
};

/** Po téhle době bez spojení se zařízení v klidu samo připojí (nová verze firmwaru). */
inline constexpr int64_t kDailyCheckMs = 24 * 60 * 60'000;

using LogFn = std::function<void(std::string_view)>;

class DeviceController : private ClientListener {
 public:
  DeviceController(ControllerConfig config, Transport& transport, AudioPort& audio,
                   SoundBank& sounds, std::function<int64_t()> now,
                   std::function<double()> random, LogFn log = {});

  /** Nastavení řadiče; callbacky jde doplnit i po vytvoření. */
  ControllerConfig& config() { return config_; }

  /** Předá událost automatu a provede vrácené akce. Události z akcí se zařadí do fronty. */
  void dispatch(const DeviceEvent& event);

  /** Audio z mikrofonu (PCM 16 kHz mono). */
  void onCaptured(const int16_t* samples, std::size_t count);
  void onPlaybackDone() { dispatch(DeviceEvent::of(EventType::playback_done)); }
  void onCaptureFailed() { dispatch(DeviceEvent::of(EventType::capture_failed)); }

  /** Události transportu se předávají klientovi: client().handleOpen() atd. */
  ProtocolClient& client() { return client_; }
  const ProtocolClient& client() const { return client_; }

  /** Časovače klienta a hlídací časovač automatu. Volat pravidelně. */
  void tick();
  std::optional<int64_t> nextDeadline() const;

  const DeviceState& state() const { return device_; }
  std::optional<int64_t> watchdogDeadline() const { return watchdogDeadline_; }

 private:
  // ClientListener
  void onConnection(ConnectionState state, std::string_view detail,
                    std::optional<int64_t> retryInMs) override;
  void onWelcome(const WelcomeMessage& welcome) override;
  void onFirmwareUpdate(const FirmwareUpdateMessage& update) override;
  void onExchange(const ExchangeEvent& event) override;
  void onAudio(std::string_view exchangeId, const uint8_t* data, std::size_t size) override;

  void run(const DeviceAction& action);
  void playSound(LocalSound sound);
  void armWatchdog(WatchdogStage stage);
  void sendAudioStart(ActivationTrigger trigger, bool simulated);
  void resetDetector();
  void log(const std::string& message) const;

  ControllerConfig config_;
  AudioPort& audio_;
  SoundBank& sounds_;
  std::function<int64_t()> now_;
  std::function<double()> random_;
  LogFn log_;
  ProtocolClient client_;

  DeviceState device_;
  std::deque<DeviceEvent> queue_;
  bool dispatching_ = false;
  ConnectionState connection_ = ConnectionState::disconnected;
  std::optional<int64_t> watchdogDeadline_;
  /** Stream z poslední zprávy `play_radio`. */
  std::string radioUrl_;
  /** Kdy bylo naposledy navázané spojení (kvůli kontrole aktualizace jednou denně). */
  int64_t lastWelcomeAt_ = 0;
  std::optional<WatchdogStage> watchdogStage_;
  /** Detektor ticha aktuálního poslechu (nový při každém start_capture). */
  SilenceDetector detector_;
  /** Výměna, kterou začal tento řadič (zprávy k jiným výměnám se ignorují). */
  std::optional<std::string> exchangeId_;
};

}  // namespace guineapig
