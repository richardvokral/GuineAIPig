// Transport (ports.hpp) nad esp_websocket_client z registru komponent ESP-IDF.
//
// NELADĚNO, VYŽADUJE DESKU (fáze 4): kostra ověřená jen překladem.
//
// Vlákna: open/close/send volá jen smyčka aplikace. Knihovna hlásí události ze své úlohy;
// adaptér z nich udělá TransportEvent a předá je do `Sink` (ten je zařadí do fronty smyčky).
// Smyčka každou událost nejdřív předá accept(): události starého spojení (po close() nebo
// novém open()) vrátí false a zahodí se, takže klient po close() už nic nedostane.
#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <string_view>

#include "guineapig/ports.hpp"

namespace guineapig {

struct TransportEvent {
  enum class Type : uint8_t { opened, text, binary, closed };
  Type type = Type::opened;
  /** Pořadové číslo spojení, ke kterému událost patří. */
  uint32_t connection = 0;
  /** Text nebo bajty binární zprávy. */
  std::string payload;
  /** Kód zavření (1006 = spojení spadlo bez zavíracího rámce). */
  int closeCode = 0;
};

class WebSocketTransport final : public Transport {
 public:
  /** Volá se z úlohy esp_websocket_client; musí být vláknově bezpečný a rychlý. */
  using Sink = std::function<void(TransportEvent&& event)>;

  /**
   * @param url adresa backendu (ws:// nebo wss://); prázdná = transport nejde otevřít
   * @param networkReady false = není síť, open() hned vrátí false
   */
  WebSocketTransport(std::string url, std::function<bool()> networkReady, Sink sink);
  ~WebSocketTransport() override;
  WebSocketTransport(const WebSocketTransport&) = delete;
  WebSocketTransport& operator=(const WebSocketTransport&) = delete;

  bool open() override;
  void close(int code, std::string_view reason) override;
  bool isOpen() const override { return open_; }
  bool sendText(std::string_view text) override;
  bool sendBinary(const uint8_t* data, std::size_t size) override;

  /**
   * Zpracuje událost ve smyčce aplikace. false = událost patří ke starému spojení a má se
   * zahodit. Po `closed` uvolní prostředky spojení.
   */
  bool accept(const TransportEvent& event);

 private:
  struct Connection;
  static void onEvent(void* arg, const char* base, int32_t id, void* data);
  void release();

  std::string url_;
  std::function<bool()> networkReady_;
  Sink sink_;
  std::unique_ptr<Connection> connection_;
  uint32_t nextId_ = 1;
  bool open_ = false;
};

}  // namespace guineapig
