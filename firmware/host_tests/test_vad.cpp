// Detektor ticha: stejné případy jako SilenceDetector v apps/web/test/lib.test.ts.
#include <doctest/doctest.h>

#include <cstdint>
#include <vector>

#include "guineapig/vad.hpp"

using namespace guineapig;

namespace {

SilenceDetectorOptions withSilence(int64_t silenceMs) {
  SilenceDetectorOptions options;
  options.silenceMs = silenceMs;
  return options;
}

SilenceDetectorOptions withNoSpeechTimeout(int64_t noSpeechTimeoutMs) {
  SilenceDetectorOptions options;
  options.noSpeechTimeoutMs = noSpeechTimeoutMs;
  return options;
}

}  // namespace

TEST_CASE("SilenceDetector ends after 1 s of silence following speech") {
  SilenceDetector d;
  CHECK(d.push(0.1, 100) == SilenceResult::none);
  for (int i = 0; i < 9; ++i) CHECK(d.push(0.001, 100) == SilenceResult::none);
  CHECK(d.push(0.001, 100) == SilenceResult::silence);
}

TEST_CASE("SilenceDetector resets the silence timer when speech resumes") {
  SilenceDetector d(withSilence(300));
  d.push(0.1, 100);
  d.push(0, 200);
  d.push(0.1, 100);
  CHECK(d.push(0, 200) == SilenceResult::none);
  CHECK(d.push(0, 100) == SilenceResult::silence);
}

TEST_CASE("SilenceDetector gives up when nobody speaks") {
  SilenceDetector d(withNoSpeechTimeout(500));
  CHECK(d.push(0, 400) == SilenceResult::none);
  CHECK(d.push(0, 100) == SilenceResult::no_speech);
}

TEST_CASE("SilenceDetector waits 5 s for speech by default, then only silence ends it") {
  SilenceDetector d;
  CHECK(d.push(0, 4900) == SilenceResult::none);
  CHECK(d.push(0.1, 100) == SilenceResult::none);
  CHECK(d.push(0, 900) == SilenceResult::none);
  CHECK(d.push(0, 100) == SilenceResult::silence);
}

TEST_CASE("SilenceDetector uses the configured speech threshold") {
  SilenceDetectorOptions options;
  options.speechThreshold = 0.05;
  options.noSpeechTimeoutMs = 200;
  SilenceDetector d(options);
  CHECK(d.push(0.04, 100) == SilenceResult::none);
  CHECK(d.push(0.04, 100) == SilenceResult::no_speech);
  SilenceDetector speech(options);
  CHECK(speech.push(0.05, 100) == SilenceResult::none);
  CHECK(speech.push(0.04, 100) == SilenceResult::none);
}

TEST_CASE("pcmRms normalises PCM s16le to 0-1") {
  CHECK(pcmRms(nullptr, 0) == 0.0);
  const std::vector<int16_t> silence(160, 0);
  CHECK(pcmRms(silence.data(), silence.size()) == 0.0);
  const std::vector<int16_t> full(160, -32768);
  CHECK(pcmRms(full.data(), full.size()) == doctest::Approx(1.0));
  const std::vector<int16_t> square = {3277, -3277, 3277, -3277};
  CHECK(pcmRms(square.data(), square.size()) == doctest::Approx(0.1).epsilon(0.001));
}
