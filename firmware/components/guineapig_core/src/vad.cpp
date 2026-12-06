// Port apps/web/lib/vad.ts (SilenceDetector).
#include "guineapig/vad.hpp"

#include <cmath>

namespace guineapig {

SilenceDetector::SilenceDetector(const SilenceDetectorOptions& options)
    : threshold_(options.speechThreshold),
      silenceLimitMs_(static_cast<double>(options.silenceMs)),
      noSpeechTimeoutMs_(static_cast<double>(options.noSpeechTimeoutMs)) {}

SilenceResult SilenceDetector::push(double rms, double durationMs) {
  elapsedMs_ += durationMs;
  if (rms >= threshold_) {
    speechSeen_ = true;
    silenceMs_ = 0;
    return SilenceResult::none;
  }
  if (!speechSeen_) {
    return elapsedMs_ >= noSpeechTimeoutMs_ ? SilenceResult::no_speech : SilenceResult::none;
  }
  silenceMs_ += durationMs;
  return silenceMs_ >= silenceLimitMs_ ? SilenceResult::silence : SilenceResult::none;
}

double pcmRms(const int16_t* samples, std::size_t count) {
  if (samples == nullptr || count == 0) return 0;
  double sum = 0;
  for (std::size_t i = 0; i < count; ++i) {
    const double value = samples[i] / 32768.0;
    sum += value * value;
  }
  return std::sqrt(sum / static_cast<double>(count));
}

}  // namespace guineapig
