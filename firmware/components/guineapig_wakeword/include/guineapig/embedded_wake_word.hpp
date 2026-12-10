// Model wake-up slova vložený do firmwaru (wakeword/models/ahoj_morce.tflite).
#pragma once

#include <cstddef>
#include <cstdint>

namespace guineapig {

struct EmbeddedModel {
  const uint8_t* data;
  std::size_t size;
};

EmbeddedModel embeddedWakeWordModel();

}  // namespace guineapig
