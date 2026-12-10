// Řadič zařízení s falešnými adaptéry: automat + klient protokolu + audio dohromady,
// tak jak je zapojí smyčka na desce (main/main.cpp).
#include <doctest/doctest.h>

#include <string>
#include <vector>

#include "fakes.hpp"
#include "guineapig/controller.hpp"

using namespace guineapig;

namespace {

/** Blok 100 ms z mikrofonu (16 kHz) s danou amplitudou; 3000 je řeč, 0 ticho. */
std::vector<int16_t> block(int16_t amplitude) { return std::vector<int16_t>(1600, amplitude); }

constexpr int16_t kLoud = 3000;  // RMS ~0,09 > výchozí práh 0,02
constexpr int16_t kQuiet = 0;

struct Harness {
  /**
   * Konverzace (followUpMs) je v testech ve výchozím stavu vypnutá, aby výměna končila v idle;
   * zapínají ji jen testy konverzace.
   */
  explicit Harness(bool backendConfigured = true, int64_t followUpMs = 0)
      : controller(config(backendConfigured, followUpMs), transport, audio, sounds,
                   [this] { return now; }, [this] { return random; },
                   [this](std::string_view line) { log.emplace_back(line); }) {}

  static ControllerConfig config(bool backendConfigured, int64_t followUpMs) {
    ControllerConfig c;
    c.backendConfigured = backendConfigured;
    c.clientId = "atom-1";
    c.clientVersion = "test";
    c.followUpMs = followUpMs;
    return c;
  }

  /** Pošle `count` bloků po 100 ms z mikrofonu. */
  void capture(int16_t amplitude, int count = 1) {
    const std::vector<int16_t> pcm = block(amplitude);
    for (int i = 0; i < count; ++i) controller.onCaptured(pcm.data(), pcm.size());
  }

  /** Odpověď backendu na právě ukončenou promluvu: response_start, audio, response_end. */
  void answer() {
    const auto* end = transport.last<AudioEndMessage>();
    REQUIRE(end != nullptr);
    const std::string id = end->exchangeId;
    controller.client().handleText(R"({"type":"response_start","exchangeId":")" + id +
                                   R"(","text":"Kvík"})");
    const uint8_t frame[] = {1, 0, 2, 0};
    controller.client().handleBinary(frame, sizeof frame);
    controller.client().handleText(R"({"type":"response_end","exchangeId":")" + id +
                                   R"(","reason":"completed"})");
  }

  std::size_t countSent(std::string_view type) const {
    std::size_t count = 0;
    for (const auto& message : transport.json()) count += messageType(message) == type ? 1 : 0;
    return count;
  }

  /** Zapnutí, otevření spojení a welcome (ping jen jednou za 1000 s, první pong hned). */
  void powerOnline() {
    controller.dispatch(DeviceEvent::of(EventType::power_on));
    transport.isOpenNow = true;
    controller.client().handleOpen();
    controller.client().handleText(test::welcomeJson(1000000));
    controller.client().handleText(R"({"type":"pong","id":0,"t":0})");
  }

  void advance(int64_t ms) {
    now += ms;
    controller.tick();
  }

  std::vector<std::string> sentTypes() const {
    std::vector<std::string> types;
    for (const auto& message : transport.json()) types.emplace_back(messageType(message));
    return types;
  }

  const DeviceState& state() const { return controller.state(); }

  int64_t now = 5000;
  double random = 0.0;
  std::vector<std::string> log;
  test::FakeTransport transport;
  test::FakeAudio audio;
  test::FakeSounds sounds;
  DeviceController controller;
};

}  // namespace

TEST_CASE("controller: button exchange from power on to the end of the answer") {
  Harness h;
  h.powerOnline();
  CHECK(h.state().power == Power::on);
  CHECK(h.state().network == Network::online);
  CHECK(h.transport.opened == 1);

  h.controller.dispatch(DeviceEvent::of(EventType::button));
  CHECK(h.state().activity == Activity::activating);
  REQUIRE(h.audio.played.size() == 1);
  CHECK(h.audio.played[0].size() == test::FakeSounds::samplesOf(LocalSound::listening));

  h.controller.onPlaybackDone();
  CHECK(h.state().activity == Activity::listening);
  CHECK(h.audio.capturing);
  CHECK(h.sentTypes().back() == "audio_start");
  CHECK(h.controller.watchdogDeadline() == h.now + kDefaultLimits.maxUtteranceMs + 1000);

  const std::vector<int16_t> pcm(1600, 7);
  h.controller.onCaptured(pcm.data(), pcm.size());
  CHECK(h.transport.binaryBytes() == 3200);

  h.controller.dispatch(DeviceEvent::of(EventType::button));
  CHECK(h.state().activity == Activity::processing);
  CHECK_FALSE(h.audio.capturing);
  const auto* end = h.transport.last<AudioEndMessage>();
  REQUIRE(end != nullptr);
  CHECK(end->reason == AudioEndReason::released);
  const std::string id = end->exchangeId;

  h.controller.client().handleText(R"({"type":"response_start","exchangeId":")" + id +
                                   R"(","text":"Kvík"})");
  const uint8_t frame[] = {1, 0, 2, 0};
  h.controller.client().handleBinary(frame, sizeof frame);
  CHECK(h.state().activity == Activity::responding);
  REQUIRE(h.audio.played.size() == 2);
  CHECK(h.audio.played[1] == std::vector<int16_t>{1, 2});

  h.controller.client().handleText(R"({"type":"response_end","exchangeId":")" + id +
                                   R"(","reason":"completed"})");
  CHECK(h.state().serverDone);
  h.controller.onPlaybackDone();
  CHECK(h.state().activity == Activity::idle);
  CHECK_FALSE(h.controller.watchdogDeadline().has_value());
  CHECK(h.sentTypes() ==
        std::vector<std::string>{"hello", "ping", "audio_start", "audio_end"});
}

TEST_CASE("controller: volume command sets the volume before the confirming sound") {
  Harness h;
  std::vector<int> volumes;
  std::size_t playedWhenSet = 0;
  h.controller.config().setVolume = [&](int level) {
    volumes.push_back(level);
    playedWhenSet = h.audio.played.size();
  };
  h.powerOnline();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  h.controller.onPlaybackDone();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  const std::string id = h.transport.last<AudioEndMessage>()->exchangeId;
  // Zpráva cizí výměny hlasitost nemění.
  h.controller.client().handleText(
      R"({"type":"play_local_sound","exchangeId":"other","sound":"squeak","volume":2})");
  CHECK(volumes.empty());
  h.controller.client().handleText(R"({"type":"play_local_sound","exchangeId":")" + id +
                                   R"(","sound":"squeak","volume":8})");
  CHECK(volumes == std::vector<int>{8});
  CHECK(h.audio.played.size() == playedWhenSet + 1);
  CHECK(volumeLevelToDb(8) == 0);
  CHECK(volumeLevelToDb(10) == 6);
  CHECK(volumeLevelToDb(1) == -21);
}

TEST_CASE("controller: a new persona from response_start is stored") {
  Harness h;
  std::vector<std::string> personas;
  h.controller.config().setPersona = [&](std::string_view persona) {
    personas.emplace_back(persona);
  };
  h.powerOnline();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  h.controller.onPlaybackDone();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  const std::string id = h.transport.last<AudioEndMessage>()->exchangeId;
  h.controller.client().handleText(
      R"({"type":"response_start","exchangeId":"other","text":"Ahoj","persona":"babicka"})");
  CHECK(personas.empty());
  h.controller.client().handleText(R"({"type":"response_start","exchangeId":")" + id +
                                   R"(","text":"Ahoj, babičko!","persona":"babicka"})");
  CHECK(personas == std::vector<std::string>{"babicka"});
}

TEST_CASE("controller: command answered with a local sound") {
  Harness h;
  h.powerOnline();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  h.controller.onPlaybackDone();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  const std::string id = h.transport.last<AudioEndMessage>()->exchangeId;
  h.controller.client().handleText(R"({"type":"play_local_sound","exchangeId":")" + id +
                                   R"(","sound":"purr"})");
  CHECK(h.state().activity == Activity::responding);
  CHECK(h.audio.played.back().size() == test::FakeSounds::samplesOf(LocalSound::purr));
  h.controller.client().handleText(R"({"type":"response_end","exchangeId":")" + id +
                                   R"(","reason":"completed"})");
  h.controller.onPlaybackDone();
  CHECK(h.state().activity == Activity::idle);
}

TEST_CASE("controller: the processing watchdog cancels a silent backend") {
  Harness h;
  h.powerOnline();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  h.controller.onPlaybackDone();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  CHECK(h.state().activity == Activity::processing);
  h.advance(kDefaultLimits.processingTimeoutMs + 5000 - 1);
  CHECK(h.state().activity == Activity::processing);
  h.advance(1);
  CHECK(h.state().activity == Activity::reacting);
  const auto* cancel = h.transport.last<CancelMessage>();
  REQUIRE(cancel != nullptr);
  CHECK(cancel->reason == CancelReason::client_error);
  CHECK(h.audio.played.back().size() == test::FakeSounds::samplesOf(LocalSound::error));
  h.controller.onPlaybackDone();
  CHECK(h.state().activity == Activity::idle);
}

TEST_CASE("controller: without a backend URL the guinea pig stays offline and reacts locally") {
  Harness h(false);
  h.controller.dispatch(DeviceEvent::of(EventType::power_on));
  CHECK(h.transport.opened == 0);
  CHECK(h.state().network == Network::offline);

  h.controller.dispatch(DeviceEvent::of(EventType::button));
  CHECK(h.state().activity == Activity::reacting);
  CHECK(h.audio.played.back().size() == test::FakeSounds::samplesOf(LocalSound::offline));
  h.controller.onPlaybackDone();

  h.random = 0.99;
  h.controller.dispatch(DeviceEvent::wakeWord(false));
  CHECK(h.audio.played.back().size() == test::FakeSounds::samplesOf(LocalSound::purr));
  h.controller.onPlaybackDone();
  CHECK(h.state().activity == Activity::idle);
  CHECK(h.transport.text().empty());
}

TEST_CASE("controller: a connection drop while listening ends the exchange with the offline sound") {
  Harness h;
  h.powerOnline();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  h.controller.onPlaybackDone();
  CHECK(h.audio.capturing);
  h.transport.isOpenNow = false;
  h.controller.client().handleClosed(1006, "");
  CHECK(h.state().network == Network::offline);
  CHECK(h.state().activity == Activity::reacting);
  CHECK_FALSE(h.audio.capturing);
  CHECK(h.audio.played.back().size() == test::FakeSounds::samplesOf(LocalSound::offline));
  CHECK(h.controller.client().connection() == ConnectionState::reconnecting);
  // Reconnect po prodlevě a znovu online.
  h.advance(500);
  CHECK(h.transport.opened == 2);
  h.transport.isOpenNow = true;
  h.controller.client().handleOpen();
  h.controller.client().handleText(test::welcomeJson(1000000));
  CHECK(h.state().network == Network::online);
}

TEST_CASE("controller: standby (4005) connects on activation and listens after welcome") {
  Harness h;
  h.powerOnline();
  h.transport.isOpenNow = false;
  h.controller.client().handleClosed(close_code::kStandby, "");
  CHECK(h.state().network == Network::standby);
  CHECK(h.state().activity == Activity::idle);
  CHECK(h.audio.played.empty());

  h.controller.dispatch(DeviceEvent::of(EventType::button));
  CHECK(h.state().activity == Activity::activating);
  CHECK(h.transport.opened == 2);
  CHECK(h.controller.watchdogDeadline() == h.now + kDefaultLimits.helloTimeoutMs + 5000);

  h.controller.onPlaybackDone();
  CHECK(h.state().activity == Activity::activating);
  h.transport.isOpenNow = true;
  h.controller.client().handleOpen();
  h.controller.client().handleText(test::welcomeJson(1000000));
  CHECK(h.state().activity == Activity::listening);
  // Poslech začne hned po welcome, první ping odejde až potom.
  const std::vector<std::string> sent = h.sentTypes();
  REQUIRE(sent.size() >= 2);
  CHECK(sent[sent.size() - 2] == "audio_start");
  CHECK(sent.back() == "ping");
}

TEST_CASE("controller: the connecting watchdog makes the guinea pig offline") {
  Harness h;
  h.powerOnline();
  h.transport.isOpenNow = false;
  h.controller.client().handleClosed(close_code::kStandby, "");
  h.controller.dispatch(DeviceEvent::of(EventType::wake_word));
  h.controller.onPlaybackDone();
  h.advance(kDefaultLimits.helloTimeoutMs + 5000);
  CHECK(h.state().network == Network::offline);
  CHECK(h.state().activity == Activity::reacting);
  CHECK(h.audio.played.back().size() == test::FakeSounds::samplesOf(LocalSound::offline));
}

TEST_CASE("controller: a failing microphone ends the exchange with the error sound") {
  Harness h;
  h.audio.captureWorks = false;
  h.powerOnline();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  h.controller.onPlaybackDone();
  CHECK(h.state().activity == Activity::reacting);
  CHECK(h.transport.last<CancelMessage>() != nullptr);
  CHECK(h.audio.played.back().size() == test::FakeSounds::samplesOf(LocalSound::error));
}

TEST_CASE("controller: silence after speech ends the utterance") {
  Harness h;
  h.powerOnline();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  h.controller.onPlaybackDone();
  REQUIRE(h.state().activity == Activity::listening);

  h.capture(kLoud, 3);
  h.capture(kQuiet, 5);
  h.capture(kLoud);  // řeč pokračuje: ticho se počítá znovu
  h.capture(kQuiet, 9);
  CHECK(h.state().activity == Activity::listening);
  CHECK(h.audio.capturing);
  h.capture(kQuiet);
  CHECK(h.state().activity == Activity::processing);
  CHECK_FALSE(h.audio.capturing);
  const auto* end = h.transport.last<AudioEndMessage>();
  REQUIRE(end != nullptr);
  CHECK(end->reason == AudioEndReason::silence);
  CHECK(h.transport.binaryBytes() == 19 * 3200);

  // Po konci promluvy se další audio z mikrofonu neposílá.
  h.capture(kQuiet);
  CHECK(h.transport.binaryBytes() == 19 * 3200);
  CHECK(h.countSent("audio_end") == 1);
}

TEST_CASE("controller: no speech after activation cancels the exchange with a squeak") {
  Harness h;
  h.powerOnline();
  h.controller.dispatch(DeviceEvent::of(EventType::wake_word));
  h.controller.onPlaybackDone();
  REQUIRE(h.state().activity == Activity::listening);
  const std::size_t played = h.audio.played.size();

  h.capture(kQuiet, 49);  // 4,9 s
  CHECK(h.state().activity == Activity::listening);
  h.capture(kQuiet);  // 5 s (noSpeechMs)
  CHECK(h.state().activity == Activity::reacting);
  CHECK_FALSE(h.audio.capturing);
  CHECK_FALSE(h.controller.watchdogDeadline().has_value());
  const auto* cancel = h.transport.last<CancelMessage>();
  REQUIRE(cancel != nullptr);
  CHECK(cancel->reason == CancelReason::no_speech);
  CHECK(h.countSent("audio_end") == 0);
  REQUIRE(h.audio.played.size() == played + 1);
  CHECK(h.audio.played.back().size() == test::FakeSounds::samplesOf(LocalSound::squeak));

  h.controller.onPlaybackDone();
  CHECK(h.state().activity == Activity::idle);
}

TEST_CASE("controller: conversation listens for a follow-up question after the answer") {
  Harness h(true, 3000);
  h.powerOnline();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  h.controller.onPlaybackDone();
  h.capture(kLoud, 5);
  h.capture(kQuiet, 10);
  REQUIRE(h.state().activity == Activity::processing);
  h.answer();
  CHECK(h.state().activity == Activity::responding);
  CHECK(h.state().serverDone);
  const std::size_t played = h.audio.played.size();

  // Odpověď dohrála: morče bez signálu poslouchá další otázku.
  h.controller.onPlaybackDone();
  CHECK(h.state().activity == Activity::listening);
  CHECK(h.state().trigger == ActivationTrigger::follow_up);
  CHECK(h.audio.capturing);
  CHECK(h.audio.played.size() == played);
  const auto* start = h.transport.last<AudioStartMessage>();
  REQUIRE(start != nullptr);
  CHECK(start->trigger == AudioTrigger::follow_up);
  CHECK_FALSE(start->simulated.has_value());
  CHECK(h.countSent("audio_start") == 2);
  CHECK(h.controller.watchdogDeadline() == h.now + kDefaultLimits.maxUtteranceMs + 1000);

  // Další otázka: řeč a ticho ji ukončí, odpověď vede k další otázce.
  h.capture(kLoud, 2);
  h.capture(kQuiet, 10);
  CHECK(h.state().activity == Activity::processing);
  CHECK(h.transport.last<AudioEndMessage>()->reason == AudioEndReason::silence);
  h.answer();
  h.controller.onPlaybackDone();
  CHECK(h.state().activity == Activity::listening);
  CHECK(h.countSent("audio_start") == 3);

  // Nikdo nemluví: čekání na další otázku je followUpMs (3 s), ne noSpeechMs (5 s).
  h.capture(kQuiet, 29);
  CHECK(h.state().activity == Activity::listening);
  h.capture(kQuiet);
  CHECK(h.state().activity == Activity::reacting);
  const auto* cancel = h.transport.last<CancelMessage>();
  REQUIRE(cancel != nullptr);
  CHECK(cancel->reason == CancelReason::no_speech);
  CHECK(h.audio.played.back().size() == test::FakeSounds::samplesOf(LocalSound::squeak));
  h.controller.onPlaybackDone();
  CHECK(h.state().activity == Activity::idle);
  CHECK(h.countSent("audio_start") == 3);
}

TEST_CASE("controller: follow-up also starts when response_end arrives after playback") {
  Harness h(true, 5000);
  h.powerOnline();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  h.controller.onPlaybackDone();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  const std::string id = h.transport.last<AudioEndMessage>()->exchangeId;
  h.controller.client().handleText(R"({"type":"response_start","exchangeId":")" + id +
                                   R"(","text":"Kvík"})");
  const uint8_t frame[] = {1, 0, 2, 0};
  h.controller.client().handleBinary(frame, sizeof frame);
  h.controller.onPlaybackDone();
  CHECK(h.state().activity == Activity::responding);
  CHECK(h.countSent("audio_start") == 1);
  h.controller.client().handleText(R"({"type":"response_end","exchangeId":")" + id +
                                   R"(","reason":"completed"})");
  CHECK(h.state().activity == Activity::listening);
  CHECK(h.state().trigger == ActivationTrigger::follow_up);
  REQUIRE(h.transport.last<AudioStartMessage>() != nullptr);
  CHECK(h.transport.last<AudioStartMessage>()->trigger == AudioTrigger::follow_up);
  CHECK(h.countSent("audio_start") == 2);
}

TEST_CASE("controller: without follow-up (followUpMs = 0) the answer ends the exchange") {
  Harness h(true, 0);
  h.powerOnline();
  h.controller.dispatch(DeviceEvent::of(EventType::button));
  h.controller.onPlaybackDone();
  h.capture(kLoud, 5);
  h.capture(kQuiet, 10);
  REQUIRE(h.state().activity == Activity::processing);
  h.answer();
  h.controller.onPlaybackDone();
  CHECK(h.state().activity == Activity::idle);
  CHECK_FALSE(h.audio.capturing);
  CHECK(h.countSent("audio_start") == 1);
}

TEST_CASE("controller: follow-up is on by default in ControllerConfig") {
  const ControllerConfig config;
  CHECK(config.followUpMs == 5000);
  CHECK(config.silenceMs == 1000);
  CHECK(config.speechThreshold == doctest::Approx(0.02));
  CHECK(config.noSpeechMs == 5000);
}
