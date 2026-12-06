// Konstanty, prodleva reconnectu, kódy zavření, převody audia a lokální zvuky.
#include <doctest/doctest.h>

#include <string>

#include "guineapig/constants.hpp"
#include "guineapig/messages.hpp"
#include "guineapig/wav.hpp"
#include "support.hpp"

using namespace guineapig;

TEST_CASE("reconnectDelayMs: min(30 s, 0.5 s * 2^attempt) * random(0.5-1)") {
  CHECK(reconnectDelayMs(0, 1.0) == 500);
  CHECK(reconnectDelayMs(1, 1.0) == 1000);
  CHECK(reconnectDelayMs(2, 1.0) == 2000);
  CHECK(reconnectDelayMs(5, 1.0) == 16000);
  CHECK(reconnectDelayMs(6, 1.0) == 30000);
  CHECK(reconnectDelayMs(1000, 1.0) == 30000);
  CHECK(reconnectDelayMs(-3, 1.0) == 500);
  CHECK(reconnectDelayMs(0, 0.0) == 250);
  CHECK(reconnectDelayMs(3, 0.5) == 3000);
  // Math.round: polovina nahoru (500 * 0.625 = 312.5 → 313).
  CHECK(reconnectDelayMs(0, 0.25) == 313);
  for (int attempt = 0; attempt < 12; ++attempt) {
    for (const double r : {0.0, 0.25, 0.999999}) {
      const int64_t delay = reconnectDelayMs(attempt, r);
      CHECK(delay >= 250);
      CHECK(delay <= kReconnectMaxDelayMs);
    }
  }
}

TEST_CASE("shouldReconnectAfterClose follows PROTOCOL.md section 6") {
  CHECK_FALSE(shouldReconnectAfterClose(close_code::kNormal));
  CHECK_FALSE(shouldReconnectAfterClose(close_code::kUnsupportedProtocol));
  CHECK_FALSE(shouldReconnectAfterClose(close_code::kStandby));
  CHECK(shouldReconnectAfterClose(close_code::kGoingAway));
  CHECK(shouldReconnectAfterClose(close_code::kMessageTooBig));
  CHECK(shouldReconnectAfterClose(close_code::kProtocolError));
  CHECK(shouldReconnectAfterClose(close_code::kUnauthorized));
  CHECK(shouldReconnectAfterClose(close_code::kHelloTimeout));
  CHECK(shouldReconnectAfterClose(close_code::kIdleTimeout));
  CHECK(shouldReconnectAfterClose(close_code::kRenew));
  CHECK(shouldReconnectAfterClose(1006));
}

TEST_CASE("constants match packages/protocol/src/constants.ts") {
  CHECK(kProtocolVersion == 1);
  CHECK(kAudioFormatName == "pcm_s16le");
  CHECK(kAudioSampleRate == 16000);
  CHECK(kAudioChannels == 1);
  CHECK(kAudioBytesPerSecond == 32000);
  CHECK(kDefaultLimits.helloTimeoutMs == 5000);
  CHECK(kDefaultLimits.maxUtteranceMs == 15000);
  CHECK(kDefaultLimits.minUtteranceMs == 300);
  CHECK(kDefaultLimits.audioIdleTimeoutMs == 5000);
  CHECK(kDefaultLimits.processingTimeoutMs == 20000);
  CHECK(kDefaultLimits.maxResponseMs == 30000);
  CHECK(kDefaultLimits.pingIntervalMs == 15000);
  CHECK(kDefaultLimits.connectionTimeoutMs == 45000);
  CHECK(kDefaultLimits.maxExchangesPerMinute == 10);
  CHECK(kDefaultLimits.maxJsonBytes == 8192);
  CHECK(kDefaultLimits.maxBinaryBytes == 16384);
  CHECK(kUtteranceToleranceMs == 500);
  CHECK(kPongTimeoutMs == 10000);
  CHECK(close_code::kStandby == 4005);
  CHECK(close_code::kRenew == 4006);
}

TEST_CASE("audio byte and millisecond conversions") {
  CHECK(audioBytesToMs(32000) == 1000);
  CHECK(audioBytesToMs(3200) == 100);
  CHECK(audioBytesToMs(16) == 1);  // 0.5 ms → 1 (Math.round)
  CHECK(msToAudioBytes(100) == 3200);
  CHECK(msToAudioBytes(15000) == 480000);
  CHECK(msToAudioBytes(1) == 32);
}

TEST_CASE("local sound names and fallback") {
  const char* names[] = {"squeak", "squeak_long", "purr", "listening", "error", "offline", "setup"};
  for (const char* name : names) {
    LocalSound sound{};
    CHECK_MESSAGE(parse(name, sound), name);
    CHECK(nameOf(sound) == name);
  }
  CHECK_FALSE(isLocalSoundName("meow"));
  CHECK(kDefaultLocalSound == LocalSound::squeak);
  CHECK(isAlwaysFatal(ErrorCode::unauthorized));
  CHECK_FALSE(isAlwaysFatal(ErrorCode::timeout));
}

TEST_CASE("local sounds in assets/sounds are PCM 16 kHz mono and parse") {
  for (const LocalSound sound : kLocalSounds) {
    const std::string path = test::soundsDir() + "/" + std::string(nameOf(sound)) + ".wav";
    INFO(path);
    const std::string bytes = test::readFile(path);
    const auto pcm = parseWav(reinterpret_cast<const uint8_t*>(bytes.data()), bytes.size());
    REQUIRE(pcm.has_value());
    CHECK(pcm->samples > 0);
    CHECK(pcm->samples * 2 <= bytes.size());
  }
  const uint8_t garbage[] = {'R', 'I', 'F', 'F', 0, 0, 0, 0, 'W', 'A', 'V', 'E'};
  CHECK_FALSE(parseWav(garbage, sizeof garbage).has_value());
  CHECK_FALSE(parseWav(nullptr, 0).has_value());
}
