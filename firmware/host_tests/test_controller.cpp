// Řadič zařízení s falešnými adaptéry: automat + klient protokolu + audio dohromady,
// tak jak je zapojí smyčka na desce (main/main.cpp).
#include <doctest/doctest.h>

#include <string>
#include <vector>

#include "fakes.hpp"
#include "guineapig/controller.hpp"

using namespace guineapig;

namespace {

struct Harness {
  explicit Harness(bool backendConfigured = true)
      : controller(config(backendConfigured), transport, audio, sounds, [this] { return now; },
                   [this] { return random; }, [this](std::string_view line) {
                     log.emplace_back(line);
                   }) {}

  static ControllerConfig config(bool backendConfigured) {
    ControllerConfig c;
    c.backendConfigured = backendConfigured;
    c.clientId = "atom-1";
    c.clientVersion = "test";
    return c;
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
