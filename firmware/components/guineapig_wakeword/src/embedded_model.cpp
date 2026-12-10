// Model „Ahoj morče" vložený do firmwaru (EMBED_FILES v CMakeLists.txt). Jen pro ESP-IDF.
#include "guineapig/embedded_wake_word.hpp"

extern const uint8_t ahoj_morce_start[] asm("_binary_ahoj_morce_tflite_start");
extern const uint8_t ahoj_morce_end[] asm("_binary_ahoj_morce_tflite_end");

namespace guineapig {

EmbeddedModel embeddedWakeWordModel() {
  return {ahoj_morce_start, static_cast<std::size_t>(ahoj_morce_end - ahoj_morce_start)};
}

}  // namespace guineapig
