#include "guineapig/constants.hpp"

#include <algorithm>
#include <cmath>

#include "guineapig/names.hpp"

namespace guineapig {

namespace {
constexpr std::array<std::string_view, 7> kLocalSoundNames = {
    "squeak", "squeak_long", "purr", "listening", "error", "offline", "setup",
};
}  // namespace

double jsRound(double value) { return std::floor(value + 0.5); }

int64_t reconnectDelayMs(int attempt, double random) {
  // TypeScript: Math.min(30 000, 500 * 2 ** Math.max(0, attempt)); 2 ** velké = Infinity.
  const double exponential =
      std::min(static_cast<double>(kReconnectMaxDelayMs),
               static_cast<double>(kReconnectBaseDelayMs) * std::pow(2.0, std::max(0, attempt)));
  return static_cast<int64_t>(jsRound(exponential * (0.5 + random * 0.5)));
}

bool shouldReconnectAfterClose(int code) {
  return code != close_code::kNormal && code != close_code::kUnsupportedProtocol &&
         code != close_code::kStandby;
}

int64_t audioBytesToMs(int64_t bytes) {
  return static_cast<int64_t>(
      jsRound(static_cast<double>(bytes) / kAudioBytesPerSecond * 1000.0));
}

int64_t msToAudioBytes(int64_t ms) {
  return static_cast<int64_t>(jsRound(static_cast<double>(ms) / 1000.0 * kAudioSampleRate)) *
         kBytesPerSample;
}

std::string_view nameOf(LocalSound sound) { return detail::enumName(kLocalSoundNames, sound); }

bool parse(std::string_view name, LocalSound& out) {
  return detail::parseEnumName(kLocalSoundNames, name, out);
}

bool isLocalSoundName(std::string_view name) {
  LocalSound ignored{};
  return parse(name, ignored);
}

}  // namespace guineapig
