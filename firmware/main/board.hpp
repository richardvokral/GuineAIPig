// Piny M5Stack Atom VoiceS3R (ESP32-S3-PICO-1-N8R8). Zdroje: tabulka pinů na
// docs.m5stack.com a konfigurace desky atom-echos3r ve firmwaru XiaoZhi (jen fakta o pinech,
// žádný převzatý kód), podrobnosti ve firmware/README.md. NEOVĚŘENO NA DESCE (fáze 4).
#pragma once

#include "driver/gpio.h"
#include "guineapig/i2s_audio.hpp"

namespace board {

/** Tlačítko; předpoklad: stisk = log. 0, interní pull-up. */
inline constexpr gpio_num_t kButton = GPIO_NUM_41;

inline constexpr guineapig::AudioPins kAudioPins = {
    /*mclk=*/GPIO_NUM_11,
    /*bclk=*/GPIO_NUM_17,
    /*ws=*/GPIO_NUM_3,
    /*dout=*/GPIO_NUM_48,  // ESP → ES8311 (reproduktor)
    /*din=*/GPIO_NUM_4,    // ES8311 → ESP (mikrofon)
    /*paEnable=*/GPIO_NUM_18,
    /*i2cSda=*/GPIO_NUM_45,
    /*i2cScl=*/GPIO_NUM_0,
};

}  // namespace board
