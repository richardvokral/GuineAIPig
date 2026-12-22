// Internetové rádio (PROTOCOL.md 4.8): stáhne stream MP3 nebo AAC, dekóduje ho, převede na
// 16 kHz mono a předává po blocích do fronty přehrávání, která slouží i jako zásoba proti
// výpadkům.
//
// Na desce nevyzkoušeno (stav ověření: firmware/README.md).
#pragma once

#include <cstdint>
#include <functional>
#include <memory>
#include <string>

#include "guineapig/ports.hpp"

namespace guineapig {

class RadioPlayer {
 public:
  /**
   * `queuedMs` = zvuk čekající ve frontě přehrávání. `failed` se volá z úlohy rádia, když
   * stream nehraje ani po opakovaných pokusech; číslo porovnat s isCurrent().
   */
  RadioPlayer(AudioPort& audio, std::function<int()> queuedMs,
              std::function<void(uint32_t session)> failed);
  ~RadioPlayer() { stop(); }
  RadioPlayer(const RadioPlayer&) = delete;
  RadioPlayer& operator=(const RadioPlayer&) = delete;

  /** Začne hrát na pozadí. false = úlohu nejde založit. Volat ze smyčky aplikace. */
  bool start(const std::string& url);
  /** Po návratu už do fronty nic nepřibude (co v ní je, zahodí AudioPort::stopPlayback). */
  void stop();
  bool isCurrent(uint32_t session) const { return session_ != nullptr && session == sessions_; }

 private:
  struct Session;
  class Stream;
  static void taskEntry(void* arg);

  AudioPort& audio_;
  std::function<int()> queuedMs_;
  std::function<void(uint32_t)> failed_;
  std::shared_ptr<Session> session_;
  uint32_t sessions_ = 0;
};

}  // namespace guineapig
