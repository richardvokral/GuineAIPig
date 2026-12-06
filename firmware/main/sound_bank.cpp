#include "sound_bank.hpp"

#include <cstddef>
#include <cstdint>

// Symboly vytváří ESP-IDF pro každý soubor z EMBED_FILES.
#define GUINEAPIG_EMBEDDED_WAV(name)                                    \
  extern const uint8_t name##_start[] asm("_binary_" #name "_wav_start"); \
  extern const uint8_t name##_end[] asm("_binary_" #name "_wav_end");

GUINEAPIG_EMBEDDED_WAV(squeak)
GUINEAPIG_EMBEDDED_WAV(squeak_long)
GUINEAPIG_EMBEDDED_WAV(purr)
GUINEAPIG_EMBEDDED_WAV(listening)
GUINEAPIG_EMBEDDED_WAV(error)
GUINEAPIG_EMBEDDED_WAV(offline)
GUINEAPIG_EMBEDDED_WAV(setup)

namespace guineapig {

namespace {

std::optional<PcmView> view(const uint8_t* start, const uint8_t* end) {
  return parseWav(start, static_cast<std::size_t>(end - start));
}

}  // namespace

std::optional<PcmView> EmbeddedSoundBank::sound(LocalSound sound) {
  switch (sound) {
    case LocalSound::squeak:
      return view(squeak_start, squeak_end);
    case LocalSound::squeak_long:
      return view(squeak_long_start, squeak_long_end);
    case LocalSound::purr:
      return view(purr_start, purr_end);
    case LocalSound::listening:
      return view(listening_start, listening_end);
    case LocalSound::error:
      return view(error_start, error_end);
    case LocalSound::offline:
      return view(offline_start, offline_end);
    case LocalSound::setup:
      return view(setup_start, setup_end);
  }
  return std::nullopt;
}

}  // namespace guineapig
