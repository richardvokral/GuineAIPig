// Internetové rádio: převod zvuku na 16 kHz mono a řízení z DeviceController.
#include <doctest/doctest.h>

#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

#include "fakes.hpp"
#include "guineapig/controller.hpp"
#include "guineapig/resampler.hpp"

using namespace guineapig;

namespace {

/** Sinus `hz` o amplitudě 10000 v obou kanálech, 1 s. */
std::vector<int16_t> tone(int rate, int channels, double hz) {
  std::vector<int16_t> samples;
  for (int i = 0; i < rate; ++i) {
    const double value = 10000.0 * std::sin(2.0 * 3.14159265358979 * hz * i / rate);
    for (int c = 0; c < channels; ++c) samples.push_back(static_cast<int16_t>(value));
  }
  return samples;
}

std::vector<int16_t> resample(const std::vector<int16_t>& input, int rate, int channels,
                              std::size_t block) {
  Resampler resampler(rate, channels);
  std::vector<int16_t> out;
  const auto step = static_cast<std::size_t>(channels);
  const std::size_t frames = input.size() / step;
  for (std::size_t at = 0; at < frames; at += block) {
    resampler.process(&input[at * step], std::min(block, frames - at), out);
  }
  return out;
}

/** Amplituda složky `hz` v signálu 16 kHz (bez náběhu na začátku). */
double amplitude(const std::vector<int16_t>& samples, double hz) {
  double re = 0;
  double im = 0;
  const std::size_t from = 800;
  for (std::size_t i = from; i < samples.size(); ++i) {
    const double phase = 2.0 * 3.14159265358979 * hz * static_cast<double>(i) / 16000.0;
    re += samples[i] * std::cos(phase);
    im += samples[i] * std::sin(phase);
  }
  return 2.0 * std::sqrt(re * re + im * im) / static_cast<double>(samples.size() - from);
}

double peak(const std::vector<int16_t>& samples) {
  double max = 0;
  for (std::size_t i = 800; i < samples.size(); ++i) {
    max = std::max(max, std::fabs(static_cast<double>(samples[i])));
  }
  return max;
}

}  // namespace

TEST_CASE("radio: resampler keeps pitch, loudness and length") {
  for (const int rate : {16000, 22050, 32000, 44100, 48000}) {
    for (const int channels : {1, 2}) {
      CAPTURE(rate);
      CAPTURE(channels);
      const auto out = resample(tone(rate, channels, 1000), rate, channels, 1152);
      CHECK(out.size() > 15900);
      CHECK(out.size() <= 16000);
      CHECK(amplitude(out, 1000) == doctest::Approx(10000).epsilon(0.02));
      CHECK(amplitude(out, 2000) < 50);
    }
  }
}

TEST_CASE("radio: resampler removes tones above 8 kHz instead of folding them back") {
  for (const int rate : {44100, 48000}) {
    for (const double hz : {9000.0, 11000.0, 15000.0}) {
      CAPTURE(rate);
      CAPTURE(hz);
      CHECK(peak(resample(tone(rate, 2, hz), rate, 2, 1152)) < 60);
    }
  }
}

TEST_CASE("radio: resampler does not depend on block size and mixes channels") {
  const auto input = tone(44100, 2, 440);
  const auto whole = resample(input, 44100, 2, 44100);
  CHECK(resample(input, 44100, 2, 1) == whole);
  CHECK(resample(input, 44100, 2, 577) == whole);

  std::vector<int16_t> opposite;
  for (int i = 0; i < 48000; ++i) {
    opposite.push_back(20000);
    opposite.push_back(-20000);
  }
  CHECK(peak(resample(opposite, 48000, 2, 1024)) == 0);
  // Plný rozsah nepřeteče.
  const std::vector<int16_t> loud(48000, 32767);
  CHECK(peak(resample(loud, 48000, 1, 1024)) >= 32700);
}

TEST_CASE("radio: controller starts the stream, ignores gaps and stops it with the button") {
  int64_t now = 5000;
  test::FakeTransport transport;
  test::FakeAudio audio;
  test::FakeSounds sounds;
  std::vector<std::string> urls;
  int stops = 0;
  bool startWorks = true;
  ControllerConfig config;
  config.backendConfigured = true;
  config.clientId = "atom-1";
  config.clientVersion = "0.3.0";
  config.capabilities = {"radio"};
  config.startRadio = [&](const std::string& url) {
    urls.push_back(url);
    return startWorks;
  };
  config.stopRadio = [&] { ++stops; };
  DeviceController controller(config, transport, audio, sounds, [&] { return now; },
                              [] { return 0.0; });
  controller.dispatch(DeviceEvent::of(EventType::power_on));
  transport.isOpenNow = true;
  controller.client().handleOpen();
  controller.client().handleText(test::welcomeJson(1000000));

  const auto askForRadio = [&] {
    controller.dispatch(DeviceEvent::of(EventType::button));
    controller.dispatch(DeviceEvent::of(EventType::playback_done));
    controller.dispatch(DeviceEvent::of(EventType::button));
    REQUIRE(controller.state().activity == Activity::processing);
    const std::string id = controller.client().exchangeId().value_or("");
    controller.client().handleText(
        R"({"type":"play_radio","exchangeId":"other","name":"X","url":"https://x.example/"})");
    controller.client().handleText(R"({"type":"play_radio","exchangeId":")" + id +
                                   R"(","name":"Beat","url":"https://radio.example/beat"})");
    controller.client().handleText(R"({"type":"response_end","exchangeId":")" + id +
                                   R"(","reason":"completed"})");
  };

  askForRadio();
  CHECK(urls == std::vector<std::string>{"https://radio.example/beat"});
  CHECK(controller.state().activity == Activity::radio);
  // Hodiny rádia: nezastaví ho hlídací časovač, zadrhnutí ani úsporný režim.
  controller.dispatch(DeviceEvent::of(EventType::playback_done));
  controller.client().handleClosed(close_code::kStandby, "idle");
  now += 3 * kDailyCheckMs;
  controller.tick();
  CHECK(controller.state().activity == Activity::radio);
  CHECK(transport.opened == 1);
  CHECK(stops == 0);

  const int stoppedBefore = audio.stopped;
  controller.dispatch(DeviceEvent::of(EventType::button));
  CHECK(controller.state().activity == Activity::idle);
  CHECK(stops == 1);
  CHECK(audio.stopped == stoppedBefore + 1);

  // Stream nejde spustit: zvuk chyby a zpět do čekání.
  controller.client().connect();
  transport.isOpenNow = true;
  controller.client().handleOpen();
  controller.client().handleText(test::welcomeJson(1000000));
  startWorks = false;
  askForRadio();
  CHECK(controller.state().activity == Activity::reacting);
  CHECK(audio.played.back().size() == test::FakeSounds::samplesOf(LocalSound::error));
}
