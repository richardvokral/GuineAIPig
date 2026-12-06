// Jednoduchá detekce řeči podle hlasitosti (PRD 3.3: konec promluvy po ~1 s ticha).
// Port apps/web/lib/vad.ts se stejným chováním; nejde o skutečný VAD model.
// Práh hlasitosti je zatím vyzkoušený jen v simulátoru, ne s mikrofonem desky.
#pragma once

#include <cstddef>
#include <cstdint>

namespace guineapig {

/** Výchozí čekání na řeč po aktivaci (wake-up slovo, tlačítko). */
inline constexpr int64_t kNoSpeechTimeoutMs = 5000;
/** Výchozí ticho po řeči, které ukončí promluvu. */
inline constexpr int64_t kDefaultSilenceMs = 1000;
/** Výchozí práh řeči (RMS 0–1). */
inline constexpr double kDefaultSpeechThreshold = 0.02;

struct SilenceDetectorOptions {
  /** RMS (0–1), nad kterým je blok považován za řeč. */
  double speechThreshold = kDefaultSpeechThreshold;
  /** Ticho po řeči, které ukončí promluvu. */
  int64_t silenceMs = kDefaultSilenceMs;
  /** Když řeč do této doby vůbec nezačne, poslech skončí bez promluvy. */
  int64_t noSpeechTimeoutMs = kNoSpeechTimeoutMs;
};

/**
 * `silence` = promluva skončila tichem; `no_speech` = řeč vůbec nezačala; `none` = poslouchat
 * dál (v TypeScriptu `undefined`).
 */
enum class SilenceResult : uint8_t { none, silence, no_speech };

class SilenceDetector {
 public:
  explicit SilenceDetector(const SilenceDetectorOptions& options = {});

  /** Zpracuje blok audia; vrátí, jestli má poslech skončit a proč. */
  SilenceResult push(double rms, double durationMs);

 private:
  bool speechSeen_ = false;
  double silenceMs_ = 0;
  double elapsedMs_ = 0;
  double threshold_;
  double silenceLimitMs_;
  double noSpeechTimeoutMs_;
};

/** Hlasitost bloku PCM s16le jako RMS 0–1 (vzorek / 32 768, jako float audio v simulátoru). */
double pcmRms(const int16_t* samples, std::size_t count);

}  // namespace guineapig
