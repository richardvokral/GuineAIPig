// Stavový automat zařízení (packages/protocol/DEVICE.md). Port referenční implementace
// packages/client/src/device.ts; obě musí projít scénáře packages/protocol/fixtures/device/.
//
// Čistá funkce bez časovačů, zvuku a sítě: dostane stav a událost, vrátí nový stav a akce,
// které má provést prostředí (na desce DeviceController, v testech nic).
#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "guineapig/constants.hpp"
#include "guineapig/messages.hpp"

namespace guineapig {

enum class Power : uint8_t { off, on };

/**
 * `online` = spojení s backendem je navázané (po `welcome`); `standby` = spojení není, ale
 * backend je dostupný na vyžádání (úsporný režim, připojování); `offline` = backend nedostupný.
 */
enum class Network : uint8_t { offline, standby, online };

enum class Activity : uint8_t {
  idle,
  activating,
  listening,
  processing,
  responding,
  reacting,
  radio,
};
/** `follow_up` = další otázka: morče po odpovědi samo poslouchá dál (konverzace). */
enum class ActivationTrigger : uint8_t { button, wake_word, ptt, follow_up };
enum class WatchdogStage : uint8_t { connecting, listening, processing, responding };

struct DeviceState {
  Power power = Power::off;
  Network network = Network::offline;
  Activity activity = Activity::idle;
  /** Čím začala běžící výměna (v TypeScriptu `undefined` = nullopt). */
  std::optional<ActivationTrigger> trigger;
  /** Aktivace byla simulovaná (wake-up slovo v simulátoru). */
  bool simulated = false;
  /** Konec promluvy po tichu (tlačítko, wake-up slovo); push-to-talk končí ručně. */
  bool autoEnd = false;
  /** Hraje nějaký zvuk (signál, odpověď nebo lokální zvuk). */
  bool playing = false;
  /** Backend už výměnu dokončil (`response_end` completed), dohrává se audio. */
  bool serverDone = false;
};

/** Výchozí stav (vypnuto). */
inline constexpr DeviceState kInitialDeviceState{};

bool operator==(const DeviceState& a, const DeviceState& b);
inline bool operator!=(const DeviceState& a, const DeviceState& b) { return !(a == b); }

enum class EventType : uint8_t {
  power_on,
  power_off,
  network_up,
  network_standby,
  network_down,
  wake_word,
  button,
  ptt_down,
  ptt_up,
  stop,
  file_sent,
  silence,
  no_speech,
  max_length,
  capture_failed,
  playback_done,
  response_audio,
  local_sound,
  response_end,
  watchdog,
  radio,
  radio_failed,
};

struct DeviceEvent {
  EventType type = EventType::button;
  /** `wake_word`: aktivace je simulovaná. */
  bool simulated = false;
  /** `local_sound`: název zvuku od backendu (i neznámý). */
  std::string sound;
  /** `response_end`: důvod. */
  ResponseEndReason reason = ResponseEndReason::completed;

  static DeviceEvent of(EventType type) { return DeviceEvent{type, false, {}, {}}; }
  static DeviceEvent wakeWord(bool simulated) {
    return DeviceEvent{EventType::wake_word, simulated, {}, {}};
  }
  static DeviceEvent localSound(std::string sound) {
    return DeviceEvent{EventType::local_sound, false, std::move(sound), {}};
  }
  static DeviceEvent responseEnd(ResponseEndReason reason) {
    return DeviceEvent{EventType::response_end, false, {}, reason};
  }
};

enum class ActionType : uint8_t {
  connect,
  disconnect,
  play_sound,
  play_random_sound,
  stop_playback,
  start_capture,
  stop_capture,
  send_audio_start,
  send_audio_end,
  send_cancel,
  arm_watchdog,
  clear_watchdog,
  play_radio,
  stop_radio,
};

/** Akce pro prostředí. Platná jsou jen pole příslušná k `type`. */
struct DeviceAction {
  ActionType type = ActionType::connect;
  /** `play_sound` */
  LocalSound sound = LocalSound::squeak;
  /** `send_audio_start` */
  ActivationTrigger trigger = ActivationTrigger::button;
  bool simulated = false;
  /** `send_audio_end` */
  AudioEndReason endReason = AudioEndReason::released;
  /** `send_cancel` */
  CancelReason cancelReason = CancelReason::user;
  /** `arm_watchdog` */
  WatchdogStage stage = WatchdogStage::connecting;
  // `play_random_sound` má jediný zdroj `offline_reaction` (kOfflineReactionSounds).

  static DeviceAction of(ActionType type);
  static DeviceAction playSound(LocalSound sound);
  static DeviceAction sendAudioStart(ActivationTrigger trigger, bool simulated);
  static DeviceAction sendAudioEnd(AudioEndReason reason);
  static DeviceAction sendCancel(CancelReason reason);
  static DeviceAction armWatchdog(WatchdogStage stage);
};

bool operator==(const DeviceAction& a, const DeviceAction& b);
inline bool operator!=(const DeviceAction& a, const DeviceAction& b) { return !(a == b); }

struct DeviceStep {
  DeviceState state;
  std::vector<DeviceAction> actions;
};

/** Nastavení chování (ne stav): ve firmwaru z konfigurace (Kconfig), v simulátoru z nastavení. */
struct DeviceOptions {
  /**
   * Konverzace: po odpovědi na promluvu ukončenou tichem (wake-up slovo, tlačítko) morče
   * samo poslouchá další otázku. Jak dlouho čeká na řeč, hlídá prostředí (`no_speech`).
   */
  bool followUp = false;
};

/** Výchozí nastavení (v TypeScriptu DEFAULT_DEVICE_OPTIONS). */
inline constexpr DeviceOptions kDefaultDeviceOptions{};

DeviceStep deviceStep(const DeviceState& state, const DeviceEvent& event,
                      const DeviceOptions& options = kDefaultDeviceOptions);

/** Doba hlídacího časovače pro fázi (DEVICE.md oddíl 4). Limity jsou z `welcome.limits`. */
int64_t watchdogMs(WatchdogStage stage, const Limits& limits);

/** Stav klienta protokolu (ProtocolClient, v TypeScriptu `ConnectionState`). */
enum class ConnectionState : uint8_t {
  disconnected,  // vypnuto uživatelem
  connecting,
  connected,
  reconnecting,  // výpadek, čeká na další pokus
  standby,       // backend zavřel nečinné spojení (4005); připojit až při aktivaci
  failed,        // trvalá chyba (neautorizováno, nepodporovaný protokol)
};

/** `detail` stavu `connecting` při obnově spojení po zavření 4006. */
inline constexpr std::string_view kRenewDetail = "renew";

/** Převod stavu klienta protokolu na síťovou událost automatu (DEVICE.md oddíl 2). */
EventType networkEvent(ConnectionState previous, ConnectionState next,
                       std::string_view detail = {});

std::string_view nameOf(Power value);
std::string_view nameOf(Network value);
std::string_view nameOf(Activity value);
std::string_view nameOf(ActivationTrigger value);
std::string_view nameOf(WatchdogStage value);
std::string_view nameOf(EventType value);
std::string_view nameOf(ActionType value);
std::string_view nameOf(ConnectionState value);

bool parse(std::string_view name, Power& out);
bool parse(std::string_view name, Network& out);
bool parse(std::string_view name, Activity& out);
bool parse(std::string_view name, ActivationTrigger& out);
bool parse(std::string_view name, WatchdogStage& out);
bool parse(std::string_view name, EventType& out);
bool parse(std::string_view name, ActionType& out);
bool parse(std::string_view name, ConnectionState& out);

}  // namespace guineapig
