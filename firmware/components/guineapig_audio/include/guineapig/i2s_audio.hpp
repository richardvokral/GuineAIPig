// Audio adaptér (ports.hpp: AudioPort) nad I2S v režimu std: mikrofon i reproduktor přes kodek
// ES8311, zesilovač zapínaný pinem PA.
//
// Stav (fáze 4): přehrávání přes I2S a zesilovač na desce hrálo, dokud byl kodek nastavený
// z továrního firmwaru. Inicializace ES8311 přes I2C (Es8311Codec, ovladač z esp_codec_dev)
// je ověřená jen překladem; mikrofon, hlasitost, zesílení a časování PA NEJSOU NA DESCE
// VYZKOUŠENÉ.
#pragma once

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <functional>

#include "driver/gpio.h"
#include "driver/i2s_std.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "guineapig/constants.hpp"
#include "guineapig/ports.hpp"

struct audio_codec_if_t;

namespace guineapig {

/** Piny audia desky (hodnoty v main/board.hpp). */
struct AudioPins {
  gpio_num_t mclk;
  gpio_num_t bclk;
  gpio_num_t ws;
  /** Data z ESP do kodeku (reproduktor). */
  gpio_num_t dout;
  /** Data z kodeku do ESP (mikrofon). */
  gpio_num_t din;
  /** Zapnutí zesilovače reproduktoru. */
  gpio_num_t paEnable;
  gpio_num_t i2cSda;
  gpio_num_t i2cScl;
};

/** Úrovně kodeku (hodnoty z NVS, výchozí z Kconfig v main). */
struct AudioLevels {
  /** Hlasitost reproduktoru 0–10 (0 = ticho, 8 = 0 dB v kodeku, krok 3 dB). */
  int volumeLevel = kDefaultVolumeLevel;
  /** Zesílení mikrofonu v dB, kodek umí kroky po 6 dB od 0 do 42. */
  float micGainDb = 24.0F;
};

/** Kodek ES8311: řízení přes I2C, ovladač z komponenty espressif/esp_codec_dev. */
class Es8311Codec {
 public:
  Es8311Codec(const AudioPins& pins, const AudioLevels& levels) : pins_(pins), levels_(levels) {}
  /**
   * Založí sběrnici I2C a nastaví kodek (slave, MCLK z ESP, 16 bitů, DAC i ADC).
   * Hodiny I2S už musí běžet. false = kodek neodpovídá nebo nastavení selhalo.
   */
  bool init(int sampleRate);
  /** Hlasitost reproduktoru 0–10 za běhu. false = kodek není nastavený nebo zápis selhal. */
  bool setVolumeLevel(int level);

 private:
  AudioPins pins_;
  AudioLevels levels_;
  const audio_codec_if_t* codec_ = nullptr;
};

struct AudioCallbacks {
  /** Zachycené vzorky (volá se z úlohy mikrofonu, data platí jen během volání). */
  std::function<void(const int16_t* samples, std::size_t count)> captured;
  /** Fronta přehrávání dohrála. `generation` porovnej s I2sAudio::isCurrent(). */
  std::function<void(uint32_t generation)> playbackDone;
  /**
   * Zvuk z mikrofonu mimo výměnu (pro detektor wake-up slova); volá se z úlohy mikrofonu.
   * Nevolá se během přehrávání a 300 ms po něm. `resumed` = před tímto blokem byla pauza
   * (výměna, přehrávání), detektor má zahodit rozpracovaný stav. Bez callbacku mikrofon
   * mimo výměnu neběží.
   */
  std::function<void(const int16_t* samples, std::size_t count, bool resumed)> idleAudio;
  /** Čtení z mikrofonu opakovaně selhalo. */
  std::function<void()> captureFailed;
};

class I2sAudio final : public AudioPort {
 public:
  I2sAudio(const AudioPins& pins, const AudioLevels& levels, AudioCallbacks callbacks);
  ~I2sAudio() override;
  I2sAudio(const I2sAudio&) = delete;
  I2sAudio& operator=(const I2sAudio&) = delete;

  /** Založí kanály I2S a úlohy. false = audio nebude k dispozici. */
  bool begin();

  bool startCapture() override;
  void stopCapture() override;
  bool play(const int16_t* samples, std::size_t count) override;
  void stopPlayback() override;
  /** Kolik ms zvuku čeká ve frontě přehrávání (na celé bloky nahoru). */
  int queuedMs() const;

  /** Hlasitost reproduktoru 0–10 za běhu (příkaz „hlasitost 8“). */
  bool setVolumeLevel(int level) { return codec_.setVolumeLevel(level); }

  /** Probudí úlohu mikrofonu po begin(), když je nastavený callback idleAudio. */
  void startIdleListening();

  /** true = hlášení playbackDone patří k aktuálnímu přehrávání (ne k přerušenému). */
  bool isCurrent(uint32_t generation) const { return generation == generation_.load(); }

 private:
  struct Chunk;
  static void captureTask(void* arg);
  static void playbackTask(void* arg);
  void drainQueue();
  void setAmplifier(bool on);

  AudioPins pins_;
  AudioCallbacks callbacks_;
  Es8311Codec codec_;
  i2s_chan_handle_t tx_ = nullptr;
  i2s_chan_handle_t rx_ = nullptr;
  QueueHandle_t playQueue_ = nullptr;
  TaskHandle_t captureTask_ = nullptr;
  TaskHandle_t playbackTask_ = nullptr;
  std::atomic<bool> capturing_{false};
  std::atomic<uint32_t> generation_{0};
  std::atomic<int64_t> idleMutedUntilUs_{0};
};

}  // namespace guineapig
