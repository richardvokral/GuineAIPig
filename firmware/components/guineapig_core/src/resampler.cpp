#include "guineapig/resampler.hpp"

#include <algorithm>
#include <cmath>

#include "guineapig/constants.hpp"

namespace guineapig {

namespace {

constexpr uint32_t kOutputRate = static_cast<uint32_t>(kAudioSampleRate);
/** Dílčí posunutí mezi dvěma vstupními vzorky; víc = méně šumu, víc paměti. */
constexpr uint32_t kPhases = 128;
/** Délka filtru: průchodů nulou na každou stranu. */
constexpr float kZeroCrossings = 14.0F;
/** Konec propustného pásma jako podíl poloviny nižší z obou frekvencí. */
constexpr float kPassband = 0.9F;
constexpr float kPi = 3.14159265F;

}  // namespace

Resampler::Resampler(int inputRate, int channels)
    : inputRate_(std::max(inputRate, 1)), channels_(std::max(channels, 1)) {
  const float ratio =
      std::max(1.0F, static_cast<float>(inputRate_) / static_cast<float>(kOutputRate));
  const float cutoff = kPassband / ratio;  // 1 = polovina vstupní frekvence
  const float half = std::ceil(kZeroCrossings * ratio);
  taps_ = static_cast<std::size_t>(half) * 2;
  filter_.resize(kPhases * taps_);
  for (uint32_t phase = 0; phase < kPhases; ++phase) {
    float* row = &filter_[phase * taps_];
    const float shift = static_cast<float>(phase) / static_cast<float>(kPhases);
    float sum = 0;
    for (std::size_t i = 0; i < taps_; ++i) {
      const float t = static_cast<float>(i) - (half - 1.0F) - shift;
      const float x = kPi * cutoff * t;
      const float sinc = std::fabs(x) < 1e-4F ? 1.0F : std::sin(x) / x;
      // Blackmanovo okno.
      const float w = kPi * t / half;
      const float window =
          std::fabs(t) >= half ? 0.0F : 0.42F + 0.5F * std::cos(w) + 0.08F * std::cos(2.0F * w);
      row[i] = sinc * window;
      sum += row[i];
    }
    for (std::size_t i = 0; i < taps_; ++i) row[i] /= sum;
  }
}

void Resampler::process(const int16_t* samples, std::size_t frames, std::vector<int16_t>& out) {
  const auto channels = static_cast<std::size_t>(channels_);
  history_.reserve(history_.size() + frames);
  for (std::size_t i = 0; i < frames; ++i) {
    int32_t sum = 0;
    for (std::size_t c = 0; c < channels; ++c) sum += samples[i * channels + c];
    history_.push_back(static_cast<float>(sum) / static_cast<float>(channels));
  }

  while (position_ + taps_ <= history_.size()) {
    const float* row = &filter_[remainder_ * kPhases / kOutputRate * taps_];
    const float* input = &history_[position_];
    float value = 0;
    for (std::size_t i = 0; i < taps_; ++i) value += row[i] * input[i];
    out.push_back(static_cast<int16_t>(std::lround(std::clamp(value, -32768.0F, 32767.0F))));
    remainder_ += static_cast<uint32_t>(inputRate_);
    position_ += remainder_ / kOutputRate;
    remainder_ %= kOutputRate;
  }

  const std::size_t used = std::min(position_, history_.size());
  history_.erase(history_.begin(), history_.begin() + static_cast<std::ptrdiff_t>(used));
  position_ -= used;
}

}  // namespace guineapig
