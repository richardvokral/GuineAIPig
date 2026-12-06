// Čtení lokálních zvuků (assets/sounds/*.wav, ve firmwaru vložené do flash).
#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>

namespace guineapig {

/** Ukazatel na PCM data uvnitř WAV souboru (bez kopie). */
struct PcmView {
  const uint8_t* data = nullptr;
  /** Počet vzorků (bajty / 2). */
  std::size_t samples = 0;

  /** Vzorek little-endian (nezávisle na zarovnání a pořadí bajtů hostitele). */
  int16_t sample(std::size_t index) const {
    const auto low = static_cast<uint16_t>(data[index * 2]);
    const auto high = static_cast<uint16_t>(data[index * 2 + 1]);
    return static_cast<int16_t>(static_cast<uint16_t>(low | (high << 8)));
  }
};

/**
 * Najde PCM data ve WAV (RIFF). Přijme jen formát protokolu: PCM s16le, mono, 16 kHz.
 * Neplatný nebo jiný formát = nullopt.
 */
std::optional<PcmView> parseWav(const uint8_t* data, std::size_t size);

}  // namespace guineapig
