// Převod zvuku rádia (obvykle 44,1 nebo 48 kHz stereo) na 16 kHz mono, které umí přehrávání.
#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

namespace guineapig {

/**
 * Průběžné převzorkování se slučováním kanálů a dolní propustí. Bez propusti by se výšky nad
 * 8 kHz přeložily do slyšitelného pásma jako rušení.
 */
class Resampler {
 public:
  Resampler(int inputRate, int channels);

  /** Zpracuje `frames` prokládaných snímků a výsledek připojí za `out`. */
  void process(const int16_t* samples, std::size_t frames, std::vector<int16_t>& out);

  int inputRate() const { return inputRate_; }
  int channels() const { return channels_; }

 private:
  int inputRate_;
  int channels_;
  std::size_t taps_;
  /** Koeficienty filtru pro každé dílčí posunutí: kPhases × taps_. */
  std::vector<float> filter_;
  /** Mono vstup, který ještě nepotřebný není. */
  std::vector<float> history_;
  /** Poloha dalšího výstupního vzorku v `history_`: celé vzorky a zbytek v 1/16000. */
  std::size_t position_ = 0;
  uint32_t remainder_ = 0;
};

}  // namespace guineapig
