// Lokální zvuky z assets/sounds/*.wav vložené do firmwaru (EMBED_FILES v CMakeLists.txt).
#pragma once

#include <optional>

#include "guineapig/controller.hpp"

namespace guineapig {

class EmbeddedSoundBank final : public SoundBank {
 public:
  std::optional<PcmView> sound(LocalSound sound) override;
};

}  // namespace guineapig
