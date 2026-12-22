// Port packages/client/src/device.ts. Komentáře u přechodů odkazují na DEVICE.md oddíl 5.
#include "guineapig/device.hpp"

#include <array>

#include "guineapig/names.hpp"

namespace guineapig {

namespace {

constexpr std::array<std::string_view, 2> kPowerNames = {"off", "on"};
constexpr std::array<std::string_view, 3> kNetworkNames = {"offline", "standby", "online"};
constexpr std::array<std::string_view, 7> kActivityNames = {
    "idle", "activating", "listening", "processing", "responding", "reacting", "radio",
};
constexpr std::array<std::string_view, 4> kTriggerNames = {"button", "wake_word", "ptt",
                                                           "follow_up"};
constexpr std::array<std::string_view, 4> kStageNames = {"connecting", "listening", "processing",
                                                         "responding"};
constexpr std::array<std::string_view, 22> kEventNames = {
    "power_on",       "power_off",     "network_up",   "network_standby", "network_down",
    "wake_word",      "button",        "ptt_down",     "ptt_up",          "stop",
    "file_sent",      "silence",       "no_speech",    "max_length",      "capture_failed",
    "playback_done",  "response_audio", "local_sound", "response_end",    "watchdog",
    "radio",          "radio_failed",
};
constexpr std::array<std::string_view, 14> kActionNames = {
    "connect",      "disconnect",       "play_sound",     "play_random_sound",
    "stop_playback", "start_capture",   "stop_capture",   "send_audio_start",
    "send_audio_end", "send_cancel",    "arm_watchdog",   "clear_watchdog",
    "play_radio",    "stop_radio",
};
constexpr std::array<std::string_view, 6> kConnectionNames = {
    "disconnected", "connecting", "connected", "reconnecting", "standby", "failed",
};

using Actions = std::vector<DeviceAction>;

/** Konec výměny: smazat údaje o ní (v TypeScriptu EXCHANGE_RESET). */
void resetExchange(DeviceState& s) {
  s.trigger.reset();
  s.simulated = false;
  s.autoEnd = false;
  s.serverDone = false;
}

/** Akce, které ukončí vše rozběhnuté v aktuální aktivitě (bez zprávy backendu). */
Actions teardown(const DeviceState& s) {
  if (s.activity == Activity::radio) return {DeviceAction::of(ActionType::stop_radio)};
  Actions actions;
  if (s.activity == Activity::listening) actions.push_back(DeviceAction::of(ActionType::stop_capture));
  if (s.activity != Activity::idle && s.activity != Activity::reacting) {
    actions.push_back(DeviceAction::of(ActionType::clear_watchdog));
  }
  if (s.playing) actions.push_back(DeviceAction::of(ActionType::stop_playback));
  return actions;
}

Actions concat(Actions first, const Actions& second) {
  first.insert(first.end(), second.begin(), second.end());
  return first;
}

/** Přehraje lokální zvuk mimo výměnu (reakce, signalizace). */
DeviceStep react(DeviceState s, Actions actions, const DeviceAction& sound) {
  resetExchange(s);
  s.activity = Activity::reacting;
  s.playing = true;
  actions.push_back(sound);
  return {s, std::move(actions)};
}

DeviceStep toIdle(DeviceState s, Actions actions) {
  resetExchange(s);
  s.activity = Activity::idle;
  s.playing = false;
  return {s, std::move(actions)};
}

DeviceStep activate(const DeviceState& s, ActivationTrigger trigger, bool autoEnd,
                    bool simulated) {
  if (s.network == Network::offline) {
    // Bez sítě: na wake-up slovo náhodný morčecí zvuk, na tlačítko signál „offline“.
    return trigger == ActivationTrigger::wake_word
               ? react(s, {}, DeviceAction::of(ActionType::play_random_sound))
               : react(s, {}, DeviceAction::playSound(LocalSound::offline));
  }
  DeviceState state = s;
  state.activity = Activity::activating;
  state.trigger = trigger;
  state.simulated = simulated;
  state.autoEnd = autoEnd;
  state.playing = true;
  state.serverDone = false;
  if (s.network == Network::standby) {
    // Úsporný režim: připojit se, zatím hrát signál; poslech začne až po `network_up`.
    return {state,
            {DeviceAction::of(ActionType::connect), DeviceAction::playSound(LocalSound::listening),
             DeviceAction::armWatchdog(WatchdogStage::connecting)}};
  }
  return {state, {DeviceAction::playSound(LocalSound::listening)}};
}

/** Signál dohrál a spojení je navázané: zapnout mikrofon a začít výměnu. */
DeviceStep beginListening(DeviceState s) {
  s.activity = Activity::listening;
  s.playing = false;
  return {s,
          {DeviceAction::of(ActionType::start_capture),
           DeviceAction::sendAudioStart(s.trigger.value_or(ActivationTrigger::button), s.simulated),
           DeviceAction::armWatchdog(WatchdogStage::listening)}};
}

/**
 * Výměna skončila odpovědí. V konverzaci (`followUp`) morče hned poslouchá další otázku bez
 * signálu, jinak se vrátí do čekání. Push-to-talk konverzaci nezačíná (končí ručně).
 */
DeviceStep afterReply(const DeviceState& s, Actions actions, const DeviceOptions& options) {
  if (!options.followUp || !s.autoEnd || s.network == Network::offline) {
    return toIdle(s, std::move(actions));
  }
  DeviceState next = s;
  resetExchange(next);
  next.trigger = ActivationTrigger::follow_up;
  next.autoEnd = true;
  next.playing = false;
  if (s.network == Network::standby) {
    // Spojení se mezitím obnovuje: počkat na něj jako při aktivaci, jen bez signálu.
    next.activity = Activity::activating;
    return {next,
            {DeviceAction::of(ActionType::connect),
             DeviceAction::armWatchdog(WatchdogStage::connecting)}};
  }
  return beginListening(next);
}

DeviceStep endUtterance(DeviceState s, AudioEndReason reason) {
  s.activity = Activity::processing;
  return {s,
          {DeviceAction::of(ActionType::stop_capture), DeviceAction::sendAudioEnd(reason),
           DeviceAction::armWatchdog(WatchdogStage::processing)}};
}

DeviceStep cancelExchange(const DeviceState& s, CancelReason reason) {
  return toIdle(s, concat({DeviceAction::sendCancel(reason)}, teardown(s)));
}

/** Chyba výměny: vše zastavit a ozvat se zvukem `error`. */
DeviceStep failExchange(const DeviceState& s, std::optional<CancelReason> cancel) {
  Actions actions;
  if (cancel) actions.push_back(DeviceAction::sendCancel(*cancel));
  return react(s, concat(std::move(actions), teardown(s)),
               DeviceAction::playSound(LocalSound::error));
}

bool inExchange(Activity a) {
  return a == Activity::listening || a == Activity::processing || a == Activity::responding;
}

}  // namespace

bool operator==(const DeviceState& a, const DeviceState& b) {
  return a.power == b.power && a.network == b.network && a.activity == b.activity &&
         a.trigger == b.trigger && a.simulated == b.simulated && a.autoEnd == b.autoEnd &&
         a.playing == b.playing && a.serverDone == b.serverDone;
}

DeviceAction DeviceAction::of(ActionType type) {
  DeviceAction action;
  action.type = type;
  return action;
}

DeviceAction DeviceAction::playSound(LocalSound sound) {
  DeviceAction action = of(ActionType::play_sound);
  action.sound = sound;
  return action;
}

DeviceAction DeviceAction::sendAudioStart(ActivationTrigger trigger, bool simulated) {
  DeviceAction action = of(ActionType::send_audio_start);
  action.trigger = trigger;
  action.simulated = simulated;
  return action;
}

DeviceAction DeviceAction::sendAudioEnd(AudioEndReason reason) {
  DeviceAction action = of(ActionType::send_audio_end);
  action.endReason = reason;
  return action;
}

DeviceAction DeviceAction::sendCancel(CancelReason reason) {
  DeviceAction action = of(ActionType::send_cancel);
  action.cancelReason = reason;
  return action;
}

DeviceAction DeviceAction::armWatchdog(WatchdogStage stage) {
  DeviceAction action = of(ActionType::arm_watchdog);
  action.stage = stage;
  return action;
}

bool operator==(const DeviceAction& a, const DeviceAction& b) {
  if (a.type != b.type) return false;
  switch (a.type) {
    case ActionType::play_sound:
      return a.sound == b.sound;
    case ActionType::send_audio_start:
      return a.trigger == b.trigger && a.simulated == b.simulated;
    case ActionType::send_audio_end:
      return a.endReason == b.endReason;
    case ActionType::send_cancel:
      return a.cancelReason == b.cancelReason;
    case ActionType::arm_watchdog:
      return a.stage == b.stage;
    default:
      return true;
  }
}

int64_t watchdogMs(WatchdogStage stage, const Limits& limits) {
  switch (stage) {
    case WatchdogStage::connecting:
      return limits.helloTimeoutMs + 5000;
    case WatchdogStage::listening:
      return limits.maxUtteranceMs + 1000;
    case WatchdogStage::processing:
      return limits.processingTimeoutMs + 5000;
    case WatchdogStage::responding:
      return limits.maxResponseMs + limits.processingTimeoutMs;
  }
  return limits.processingTimeoutMs + 5000;
}

EventType networkEvent(ConnectionState previous, ConnectionState next, std::string_view detail) {
  switch (next) {
    case ConnectionState::connected:
      return EventType::network_up;
    case ConnectionState::standby:
      return EventType::network_standby;
    case ConnectionState::connecting:
      // Připojení po zapnutí, z úsporného režimu nebo obnova spojení není výpadek.
      return previous == ConnectionState::disconnected || previous == ConnectionState::standby ||
                     detail == kRenewDetail
                 ? EventType::network_standby
                 : EventType::network_down;
    default:
      return EventType::network_down;
  }
}

DeviceStep deviceStep(const DeviceState& s, const DeviceEvent& event,
                      const DeviceOptions& options) {
  const DeviceStep none{s, {}};

  if (s.power == Power::off) {
    if (event.type != EventType::power_on) return none;
    DeviceState on = kInitialDeviceState;
    on.power = Power::on;
    return {on, {DeviceAction::of(ActionType::connect)}};
  }

  switch (event.type) {
    case EventType::power_on:
      return none;

    case EventType::power_off:
      return {kInitialDeviceState,
              concat(teardown(s), {DeviceAction::of(ActionType::disconnect)})};

    case EventType::network_up: {
      DeviceState online = s;
      online.network = Network::online;
      // Aktivace v úsporném režimu čekala jen na spojení.
      if (s.activity == Activity::activating && !s.playing) return beginListening(online);
      return {online, {}};
    }

    case EventType::network_standby: {
      if (s.network == Network::standby) return none;
      DeviceState standby = s;
      standby.network = Network::standby;
      switch (s.activity) {
        case Activity::activating:
          // Spojení se obnovuje (4006) nebo zavřelo (4005) během signálu: připojit a počkat.
          return {standby,
                  {DeviceAction::of(ActionType::connect),
                   DeviceAction::armWatchdog(WatchdogStage::connecting)}};
        case Activity::listening:
        case Activity::processing:
          return react(standby, teardown(s), DeviceAction::playSound(LocalSound::offline));
        case Activity::responding:
          // Backend už výměnu dokončil, jen se dohrává: nic se neztratilo.
          if (s.serverDone) return {standby, {}};
          return react(standby, teardown(s), DeviceAction::playSound(LocalSound::offline));
        default:
          return {standby, {}};
      }
    }

    case EventType::network_down: {
      if (s.network == Network::offline) return none;
      DeviceState offline = s;
      offline.network = Network::offline;
      // Rádio teče mimo backend: výpadek backendu ho neruší, výpadek streamu hlásí
      // `radio_failed`.
      if (s.activity == Activity::radio) return {offline, {}};
      // Z úsporného režimu je výpadek slyšet jen tehdy, když morče čekalo na spojení.
      if (s.network == Network::standby && s.activity != Activity::activating) {
        return {offline, {}};
      }
      return react(offline, teardown(s), DeviceAction::playSound(LocalSound::offline));
    }

    case EventType::wake_word:
      // Během poslechu a přehrávání se wake-up slovo ignoruje (bez AEC by morče spouštělo
      // samo sebe; přerušení řečí až ve fázi 5).
      return s.activity == Activity::idle
                 ? activate(s, ActivationTrigger::wake_word, true, event.simulated)
                 : none;

    case EventType::button:
      switch (s.activity) {
        case Activity::idle:
          return activate(s, ActivationTrigger::button, true, false);
        case Activity::activating:
        case Activity::reacting:
        case Activity::radio:
          return toIdle(s, teardown(s));
        case Activity::listening:
          return endUtterance(s, AudioEndReason::released);
        case Activity::processing:
        case Activity::responding:
          return cancelExchange(s, CancelReason::button);
      }
      return none;

    case EventType::ptt_down:
      return s.activity == Activity::idle ? activate(s, ActivationTrigger::ptt, false, false)
                                          : none;

    case EventType::ptt_up:
      if (s.trigger != ActivationTrigger::ptt) return none;
      if (s.activity == Activity::activating) return toIdle(s, teardown(s));
      if (s.activity == Activity::listening) return endUtterance(s, AudioEndReason::released);
      return none;

    case EventType::stop:
      switch (s.activity) {
        case Activity::idle:
          return none;
        case Activity::activating:
        case Activity::reacting:
        case Activity::radio:
          return toIdle(s, teardown(s));
        case Activity::listening:
        case Activity::processing:
        case Activity::responding:
          return cancelExchange(s, CancelReason::user);
      }
      return none;

    case EventType::file_sent: {
      // Jen simulátor: promluvu ze souboru už prostředí odeslalo celou.
      if (s.activity != Activity::idle || s.network == Network::offline) return none;
      DeviceState processing = s;
      resetExchange(processing);
      processing.activity = Activity::processing;
      return {processing, {DeviceAction::armWatchdog(WatchdogStage::processing)}};
    }

    case EventType::silence:
      return s.activity == Activity::listening && s.autoEnd
                 ? endUtterance(s, AudioEndReason::silence)
                 : none;

    case EventType::no_speech:
      // Detektor nezaslechl řeč: výměnu zrušit (bez přepisu a placených volání)
      // a krátce kvíknout.
      if (s.activity != Activity::listening || !s.autoEnd) return none;
      return react(s, concat({DeviceAction::sendCancel(CancelReason::no_speech)}, teardown(s)),
                   DeviceAction::playSound(LocalSound::squeak));

    case EventType::max_length:
      return s.activity == Activity::listening ? endUtterance(s, AudioEndReason::max_length)
                                               : none;

    case EventType::capture_failed:
      if (s.activity != Activity::listening) return none;
      return failExchange(s, CancelReason::client_error);

    case EventType::playback_done: {
      DeviceState quiet = s;
      quiet.playing = false;
      switch (s.activity) {
        case Activity::activating:
          // Bez navázaného spojení se čeká na `network_up` (hlídá časovač `connecting`).
          return s.network == Network::online ? beginListening(s) : DeviceStep{quiet, {}};
        case Activity::reacting:
          return toIdle(s, {});
        case Activity::responding:
          return s.serverDone
                     ? afterReply(s, {DeviceAction::of(ActionType::clear_watchdog)}, options)
                     : DeviceStep{quiet, {}};
        case Activity::radio:
          return none;  // stream se jen zadrhl
        default:
          return {quiet, {}};
      }
    }

    case EventType::response_audio:
      if (s.activity == Activity::processing) {
        DeviceState responding = s;
        responding.activity = Activity::responding;
        responding.playing = true;
        return {responding, {DeviceAction::armWatchdog(WatchdogStage::responding)}};
      }
      if (s.activity == Activity::responding) {
        DeviceState playing = s;
        playing.playing = true;
        return {playing, {}};
      }
      return none;

    case EventType::local_sound: {
      if (s.activity != Activity::processing && s.activity != Activity::responding) return none;
      LocalSound sound = kDefaultLocalSound;
      if (!parse(event.sound, sound)) sound = kDefaultLocalSound;
      DeviceState responding = s;
      responding.activity = Activity::responding;
      responding.playing = true;
      return {responding,
              {DeviceAction::playSound(sound),
               DeviceAction::armWatchdog(WatchdogStage::responding)}};
    }

    case EventType::radio: {
      if (s.activity != Activity::processing) return none;
      DeviceState radio = s;
      resetExchange(radio);
      radio.activity = Activity::radio;
      radio.playing = true;
      return {radio,
              {DeviceAction::of(ActionType::clear_watchdog),
               DeviceAction::of(ActionType::play_radio)}};
    }

    case EventType::radio_failed:
      return s.activity == Activity::radio ? failExchange(s, std::nullopt) : none;

    case EventType::response_end:
      if (!inExchange(s.activity)) return none;  // opožděná zpráva ke zrušené výměně
      if (event.reason == ResponseEndReason::error) return failExchange(s, std::nullopt);
      if (event.reason == ResponseEndReason::cancelled) return toIdle(s, teardown(s));
      // completed: dohrát, co už hraje; jinak hned zpět do čekání.
      if (s.activity == Activity::responding) {
        if (s.playing) {
          DeviceState done = s;
          done.serverDone = true;
          return {done, {}};
        }
        return afterReply(s, teardown(s), options);
      }
      return toIdle(s, teardown(s));

    case EventType::watchdog:
      switch (s.activity) {
        case Activity::activating: {
          // Spojení nepřišlo včas: morče je offline.
          DeviceState offline = s;
          offline.network = Network::offline;
          return react(offline, teardown(s), DeviceAction::playSound(LocalSound::offline));
        }
        case Activity::listening:
          return endUtterance(s, AudioEndReason::max_length);
        case Activity::processing:
        case Activity::responding:
          return failExchange(s, CancelReason::client_error);
        default:
          return none;
      }
  }
  return none;
}

std::string_view nameOf(Power value) { return detail::enumName(kPowerNames, value); }
std::string_view nameOf(Network value) { return detail::enumName(kNetworkNames, value); }
std::string_view nameOf(Activity value) { return detail::enumName(kActivityNames, value); }
std::string_view nameOf(ActivationTrigger value) {
  return detail::enumName(kTriggerNames, value);
}
std::string_view nameOf(WatchdogStage value) { return detail::enumName(kStageNames, value); }
std::string_view nameOf(EventType value) { return detail::enumName(kEventNames, value); }
std::string_view nameOf(ActionType value) { return detail::enumName(kActionNames, value); }
std::string_view nameOf(ConnectionState value) {
  return detail::enumName(kConnectionNames, value);
}

bool parse(std::string_view name, Power& out) {
  return detail::parseEnumName(kPowerNames, name, out);
}
bool parse(std::string_view name, Network& out) {
  return detail::parseEnumName(kNetworkNames, name, out);
}
bool parse(std::string_view name, Activity& out) {
  return detail::parseEnumName(kActivityNames, name, out);
}
bool parse(std::string_view name, ActivationTrigger& out) {
  return detail::parseEnumName(kTriggerNames, name, out);
}
bool parse(std::string_view name, WatchdogStage& out) {
  return detail::parseEnumName(kStageNames, name, out);
}
bool parse(std::string_view name, EventType& out) {
  return detail::parseEnumName(kEventNames, name, out);
}
bool parse(std::string_view name, ActionType& out) {
  return detail::parseEnumName(kActionNames, name, out);
}
bool parse(std::string_view name, ConnectionState& out) {
  return detail::parseEnumName(kConnectionNames, name, out);
}

}  // namespace guineapig
