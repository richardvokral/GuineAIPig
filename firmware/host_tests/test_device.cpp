// Stavový automat proti sdíleným scénářům packages/protocol/fixtures/device/*.json.
// Stejná pravidla jako packages/client/test/device.test.ts: JSON null = „žádná hodnota“,
// stav kroku se porovnává částečně (jen uvedená pole), akce přesně a v pořadí. Volitelné pole
// `options` scénáře přepisuje výchozí nastavení automatu (kDefaultDeviceOptions).
#include <doctest/doctest.h>

#include <set>
#include <string>

#include "guineapig/device.hpp"
#include "support.hpp"

using namespace guineapig;

namespace {

std::string deviceDir() { return test::fixturesDir() + "/device/"; }

cJSON* stateToJson(const DeviceState& s) {
  cJSON* json = cJSON_CreateObject();
  cJSON_AddStringToObject(json, "power", std::string(nameOf(s.power)).c_str());
  cJSON_AddStringToObject(json, "network", std::string(nameOf(s.network)).c_str());
  cJSON_AddStringToObject(json, "activity", std::string(nameOf(s.activity)).c_str());
  if (s.trigger) {
    cJSON_AddStringToObject(json, "trigger", std::string(nameOf(*s.trigger)).c_str());
  } else {
    cJSON_AddNullToObject(json, "trigger");
  }
  cJSON_AddBoolToObject(json, "simulated", s.simulated);
  cJSON_AddBoolToObject(json, "autoEnd", s.autoEnd);
  cJSON_AddBoolToObject(json, "playing", s.playing);
  cJSON_AddBoolToObject(json, "serverDone", s.serverDone);
  return json;
}

cJSON* actionToJson(const DeviceAction& a) {
  cJSON* json = cJSON_CreateObject();
  cJSON_AddStringToObject(json, "type", std::string(nameOf(a.type)).c_str());
  switch (a.type) {
    case ActionType::play_sound:
      cJSON_AddStringToObject(json, "sound", std::string(nameOf(a.sound)).c_str());
      break;
    case ActionType::play_random_sound:
      cJSON_AddStringToObject(json, "from", "offline_reaction");
      break;
    case ActionType::send_audio_start:
      cJSON_AddStringToObject(json, "trigger", std::string(nameOf(a.trigger)).c_str());
      cJSON_AddBoolToObject(json, "simulated", a.simulated);
      break;
    case ActionType::send_audio_end:
      cJSON_AddStringToObject(json, "reason", std::string(nameOf(a.endReason)).c_str());
      break;
    case ActionType::send_cancel:
      cJSON_AddStringToObject(json, "reason", std::string(nameOf(a.cancelReason)).c_str());
      break;
    case ActionType::arm_watchdog:
      cJSON_AddStringToObject(json, "stage", std::string(nameOf(a.stage)).c_str());
      break;
    default:
      break;
  }
  return json;
}

cJSON* actionsToJson(const std::vector<DeviceAction>& actions) {
  cJSON* array = cJSON_CreateArray();
  for (const DeviceAction& action : actions) cJSON_AddItemToArray(array, actionToJson(action));
  return array;
}

/** Počáteční stav: výchozí stav přepsaný poli ze scénáře. */
DeviceState initialState(const cJSON* initial) {
  DeviceState s = kInitialDeviceState;
  for (const cJSON* field = initial->child; field != nullptr; field = field->next) {
    const std::string key = field->string;
    const std::string value = cJSON_IsString(field) ? field->valuestring : "";
    bool ok = true;
    if (key == "power") {
      ok = parse(value, s.power);
    } else if (key == "network") {
      ok = parse(value, s.network);
    } else if (key == "activity") {
      ok = parse(value, s.activity);
    } else if (key == "trigger") {
      if (cJSON_IsNull(field)) {
        s.trigger.reset();
      } else {
        ActivationTrigger trigger{};
        ok = parse(value, trigger);
        s.trigger = trigger;
      }
    } else if (key == "simulated") {
      s.simulated = cJSON_IsTrue(field);
    } else if (key == "autoEnd") {
      s.autoEnd = cJSON_IsTrue(field);
    } else if (key == "playing") {
      s.playing = cJSON_IsTrue(field);
    } else if (key == "serverDone") {
      s.serverDone = cJSON_IsTrue(field);
    } else {
      ok = false;
    }
    if (!ok) FAIL_CHECK("unknown initial state field " << test::print(field));
  }
  return s;
}

/** Nastavení automatu: výchozí přepsané polem `options` ze scénáře (když ho scénář má). */
DeviceOptions scenarioOptions(const cJSON* options) {
  DeviceOptions o = kDefaultDeviceOptions;
  if (options == nullptr) return o;
  if (!cJSON_IsObject(options)) {
    FAIL_CHECK("options must be an object: " << test::print(options));
    return o;
  }
  for (const cJSON* field = options->child; field != nullptr; field = field->next) {
    const std::string key = field->string;
    if (key == "followUp" && cJSON_IsBool(field)) {
      o.followUp = cJSON_IsTrue(field);
    } else {
      FAIL_CHECK("unknown option " << test::print(field));
    }
  }
  return o;
}

DeviceEvent parseEvent(const cJSON* json) {
  DeviceEvent event;
  for (const cJSON* field = json->child; field != nullptr; field = field->next) {
    const std::string key = field->string;
    bool ok = true;
    if (key == "type") {
      ok = cJSON_IsString(field) && parse(field->valuestring, event.type);
    } else if (key == "simulated") {
      ok = cJSON_IsBool(field);
      event.simulated = cJSON_IsTrue(field);
    } else if (key == "sound") {
      ok = cJSON_IsString(field);
      if (ok) event.sound = field->valuestring;
    } else if (key == "reason") {
      ok = cJSON_IsString(field) && parse(field->valuestring, event.reason);
    } else {
      ok = false;
    }
    if (!ok) FAIL_CHECK("unknown event field " << test::print(json));
  }
  return event;
}

const std::set<std::string> kAllEvents = {
    "power_on",       "power_off",      "network_up",   "network_standby", "network_down",
    "wake_word",      "button",         "ptt_down",     "ptt_up",          "stop",
    "file_sent",      "silence",        "no_speech",    "max_length",      "capture_failed",
    "playback_done",  "response_audio", "local_sound",  "response_end",    "watchdog",
};

const std::set<std::string> kAllActions = {
    "connect",       "disconnect",   "play_sound",       "play_random_sound",
    "stop_playback", "start_capture", "stop_capture",    "send_audio_start",
    "send_audio_end", "send_cancel", "arm_watchdog",     "clear_watchdog",
};

}  // namespace

TEST_CASE("device state machine scenarios (packages/protocol/fixtures/device)") {
  const std::vector<std::string> files = test::jsonFiles(deviceDir());
  REQUIRE(files.size() >= 9);
  for (const std::string& file : files) {
    SUBCASE(file.c_str()) {
      const test::Json scenario = test::readJson(deviceDir() + file);
      REQUIRE(scenario);
      const cJSON* initial = cJSON_GetObjectItemCaseSensitive(scenario.get(), "initial");
      const cJSON* steps = cJSON_GetObjectItemCaseSensitive(scenario.get(), "steps");
      REQUIRE(cJSON_IsObject(initial));
      REQUIRE(cJSON_IsArray(steps));
      DeviceState state = initialState(initial);
      const DeviceOptions options =
          scenarioOptions(cJSON_GetObjectItemCaseSensitive(scenario.get(), "options"));
      int index = 0;
      for (const cJSON* step = steps->child; step != nullptr; step = step->next) {
        ++index;
        const cJSON* eventJson = cJSON_GetObjectItemCaseSensitive(step, "event");
        const cJSON* expectedActions = cJSON_GetObjectItemCaseSensitive(step, "actions");
        const cJSON* expectedState = cJSON_GetObjectItemCaseSensitive(step, "state");
        REQUIRE(eventJson != nullptr);
        REQUIRE(cJSON_IsArray(expectedActions));
        REQUIRE(cJSON_IsObject(expectedState));
        INFO(file << " step " << index << ": " << test::print(eventJson));

        const DeviceStep result = deviceStep(state, parseEvent(eventJson), options);

        const test::Json actions(actionsToJson(result.actions));
        CHECK_MESSAGE(cJSON_Compare(actions.get(), expectedActions, 1),
                      "actions " << test::print(actions.get()) << " != expected "
                                 << test::print(expectedActions));

        const test::Json actual(stateToJson(result.state));
        for (const cJSON* field = expectedState->child; field != nullptr; field = field->next) {
          const cJSON* value = cJSON_GetObjectItemCaseSensitive(actual.get(), field->string);
          CHECK_MESSAGE(value != nullptr, "unknown state field " << field->string);
          if (value != nullptr) {
            CHECK_MESSAGE(cJSON_Compare(value, field, 1),
                          "state." << field->string << " = " << test::print(value)
                                   << ", expected " << test::print(field));
          }
        }
        state = result.state;
      }
    }
  }
}

TEST_CASE("scenarios cover every event and action type") {
  std::set<std::string> events;
  std::set<std::string> actions;
  for (const std::string& file : test::jsonFiles(deviceDir())) {
    const test::Json scenario = test::readJson(deviceDir() + file);
    REQUIRE(scenario);
    const cJSON* steps = cJSON_GetObjectItemCaseSensitive(scenario.get(), "steps");
    const cJSON* step = nullptr;
    cJSON_ArrayForEach(step, steps) {
      const cJSON* event = cJSON_GetObjectItemCaseSensitive(step, "event");
      events.insert(cJSON_GetObjectItemCaseSensitive(event, "type")->valuestring);
      const cJSON* action = nullptr;
      cJSON_ArrayForEach(action, cJSON_GetObjectItemCaseSensitive(step, "actions")) {
        actions.insert(cJSON_GetObjectItemCaseSensitive(action, "type")->valuestring);
      }
    }
  }
  for (const std::string& name : kAllEvents) CHECK_MESSAGE(events.count(name) == 1, name);
  for (const std::string& name : kAllActions) CHECK_MESSAGE(actions.count(name) == 1, name);
  // Názvy v C++ odpovídají názvům ve scénářích.
  for (const std::string& name : kAllEvents) {
    EventType type{};
    CHECK_MESSAGE(parse(name, type), name);
    CHECK(nameOf(type) == name);
  }
  for (const std::string& name : kAllActions) {
    ActionType type{};
    CHECK_MESSAGE(parse(name, type), name);
    CHECK(nameOf(type) == name);
  }
}

TEST_CASE("stop always returns the device to idle") {
  const Activity activities[] = {Activity::idle,       Activity::activating, Activity::listening,
                                 Activity::processing, Activity::responding, Activity::reacting};
  const Network networks[] = {Network::online, Network::standby, Network::offline};
  for (const Activity activity : activities) {
    for (const Network network : networks) {
      DeviceState state = kInitialDeviceState;
      state.power = Power::on;
      state.network = network;
      state.activity = activity;
      state.trigger = ActivationTrigger::ptt;
      state.playing = activity != Activity::idle && activity != Activity::listening &&
                      activity != Activity::processing;
      const DeviceStep stopped = deviceStep(state, DeviceEvent::of(EventType::stop));
      CHECK_MESSAGE(stopped.state.activity == Activity::idle,
                    nameOf(activity) << "/" << nameOf(network));
    }
  }
}

TEST_CASE("networkEvent maps client connection states as in DEVICE.md section 2") {
  using C = ConnectionState;
  CHECK(networkEvent(C::connecting, C::connected) == EventType::network_up);
  CHECK(networkEvent(C::connected, C::standby, "idle") == EventType::network_standby);
  CHECK(networkEvent(C::disconnected, C::connecting) == EventType::network_standby);
  CHECK(networkEvent(C::standby, C::connecting) == EventType::network_standby);
  CHECK(networkEvent(C::connected, C::connecting, kRenewDetail) == EventType::network_standby);
  CHECK(networkEvent(C::reconnecting, C::connecting) == EventType::network_down);
  CHECK(networkEvent(C::connected, C::reconnecting) == EventType::network_down);
  CHECK(networkEvent(C::connecting, C::failed) == EventType::network_down);
  CHECK(networkEvent(C::connected, C::disconnected) == EventType::network_down);
}

TEST_CASE("watchdogMs follows DEVICE.md section 4") {
  const Limits& l = kDefaultLimits;
  CHECK(watchdogMs(WatchdogStage::connecting, l) == l.helloTimeoutMs + 5000);
  CHECK(watchdogMs(WatchdogStage::listening, l) == l.maxUtteranceMs + 1000);
  CHECK(watchdogMs(WatchdogStage::processing, l) == l.processingTimeoutMs + 5000);
  CHECK(watchdogMs(WatchdogStage::responding, l) == l.maxResponseMs + l.processingTimeoutMs);
  Limits custom = l;
  custom.maxUtteranceMs = 3000;
  CHECK(watchdogMs(WatchdogStage::listening, custom) == 4000);
}

TEST_CASE("power off ignores everything but power_on") {
  const DeviceStep step = deviceStep(kInitialDeviceState, DeviceEvent::of(EventType::button));
  CHECK(step.state == kInitialDeviceState);
  CHECK(step.actions.empty());
}
