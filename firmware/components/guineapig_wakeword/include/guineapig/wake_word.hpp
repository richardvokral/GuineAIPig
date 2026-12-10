// Detektor wake-up slova ve formátu microWakeWord (model TFLite se stavem, příznaky
// microfrontend 40 pásem po 10 ms). Postup odpovídá komponentě micro_wake_word v ESPHome
// a knihovně pymicro-wakeword, kterou používá wakeword/listen.py; kód je vlastní.
//
// Bez ESP-IDF: překládá se i v hostových testech (firmware/host_tests), kde běží nad
// nahrávkami z wakeword/fixtures. Na desce (mikrofon Atomu) NEVYZKOUŠENO.
#pragma once

#include <cstddef>
#include <cstdint>
#include <memory>

namespace guineapig {

struct WakeWordOptions {
  /** Model .tflite; paměť musí žít po celou dobu detektoru, zarovnaná aspoň na 4 bajty. */
  const uint8_t* model = nullptr;
  std::size_t modelSize = 0;
  /** Průměr pravděpodobností v okně, od kterého je to detekce (manifest: 0,97). */
  double cutoff = 0.97;
  /** Počet posledních inferencí v okně (manifest: 7). */
  int slidingWindow = 7;
  /** Paměť pro tenzory modelu v bajtech (manifest odhaduje 45 000). */
  std::size_t arenaSize = 64 * 1024;
};

class WakeWordDetector {
 public:
  WakeWordDetector();
  ~WakeWordDetector();
  WakeWordDetector(const WakeWordDetector&) = delete;
  WakeWordDetector& operator=(const WakeWordDetector&) = delete;

  /** Načte model a připraví zpracování zvuku. false = detektor nepůjde použít. */
  bool begin(const WakeWordOptions& options);

  /** Zpracuje blok PCM 16 kHz mono; true = v tomto bloku zaznělo wake-up slovo. */
  bool process(const int16_t* samples, std::size_t count);

  /** Zahodí rozpracovaný zvuk a okno (po detekci a po pauze v poslechu). */
  void reset();

  /** Nejvyšší průměr okna od posledního volání (0–1) a jeho vynulování; pro ladění. */
  double takePeak();

  /** Kolik paměti pro tenzory model skutečně použil (po begin). */
  std::size_t arenaUsed() const;

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace guineapig
