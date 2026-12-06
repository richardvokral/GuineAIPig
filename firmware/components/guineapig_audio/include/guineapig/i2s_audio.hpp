// Audio adaptér (ports.hpp: AudioPort) nad I2S v režimu std: mikrofon i reproduktor přes kodek
// ES8311, zesilovač zapínaný pinem PA.
//
// NELADĚNO, VYŽADUJE DESKU (fáze 4): kostra ověřená jen překladem. Inicializace kodeku ES8311
// přes I2C tu záměrně není (Es8311Codec::init jen hlásí, že chybí), takže na desce zatím
// nebude slyšet nic. Vzorkovací frekvence, formát slotů, zesílení a časování PA se musí
// doladit na skutečném hardwaru.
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
#include "guineapig/ports.hpp"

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

/** Kodek ES8311 (I2C). Zatím jen zástupný objekt, viz init(). */
class Es8311Codec {
 public:
  explicit Es8311Codec(const AudioPins& pins) : pins_(pins) {}
  /** Neimplementováno (fáze 4): zaloguje varování a vrátí false. */
  bool init(int sampleRate);

 private:
  AudioPins pins_;
};

struct AudioCallbacks {
  /** Zachycené vzorky (volá se z úlohy mikrofonu, data platí jen během volání). */
  std::function<void(const int16_t* samples, std::size_t count)> captured;
  /** Fronta přehrávání dohrála. `generation` porovnej s I2sAudio::isCurrent(). */
  std::function<void(uint32_t generation)> playbackDone;
  /** Čtení z mikrofonu opakovaně selhalo. */
  std::function<void()> captureFailed;
};

class I2sAudio final : public AudioPort {
 public:
  I2sAudio(const AudioPins& pins, AudioCallbacks callbacks);
  ~I2sAudio() override;
  I2sAudio(const I2sAudio&) = delete;
  I2sAudio& operator=(const I2sAudio&) = delete;

  /** Založí kanály I2S a úlohy. false = audio nebude k dispozici. */
  bool begin();

  bool startCapture() override;
  void stopCapture() override;
  bool play(const int16_t* samples, std::size_t count) override;
  void stopPlayback() override;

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
};

}  // namespace guineapig
