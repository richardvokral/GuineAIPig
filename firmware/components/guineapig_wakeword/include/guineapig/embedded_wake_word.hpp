// Modely wake-up slova vložené do firmwaru (wakeword/models/*.tflite).
#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string_view>

namespace guineapig {

/** Který model poslouchá: hlavní „Ahoj morče“, nebo záložní „Ahoj“ (víc falešných spuštění). */
enum class WakeWordModel { ahoj_morce, ahoj };

/** Hodnota klíče `wake_word` v NVS → model; neznámý text = nullopt. */
inline std::optional<WakeWordModel> wakeWordModelFromName(std::string_view name) {
  if (name == "ahoj_morce") return WakeWordModel::ahoj_morce;
  if (name == "ahoj") return WakeWordModel::ahoj;
  return std::nullopt;
}

inline std::string_view wakeWordModelName(WakeWordModel model) {
  return model == WakeWordModel::ahoj ? "ahoj" : "ahoj_morce";
}

struct EmbeddedModel {
  const uint8_t* data;
  std::size_t size;
};

EmbeddedModel embeddedWakeWordModel(WakeWordModel model);

}  // namespace guineapig
