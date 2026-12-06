// Převod zpráv protokolu z/do JSON (cJSON) se stejnou validací jako zod schémata
// v packages/protocol/src/messages.ts. Testy: packages/protocol/fixtures/messages.*.json.
//
// Shoda s TypeScriptem (JSON.parse + zod 4):
// - text delší než maxBytes (v bajtech UTF-8) se odmítne před parsováním,
// - JSON se kontroluje přísně jako JSON.parse (cJSON sám toleruje např. „01“, „1.“, řídicí
//   znaky a smetí za koncem),
// - u duplicitního klíče platí poslední výskyt, neznámá pole se ignorují,
// - délky řetězců se počítají v kódových bodech Unicode (zod 4), celá čísla jen v rozsahu
//   bezpečných celých čísel JavaScriptu (±2^53 − 1).
// Známé odchylky (na drátě nepravděpodobné): řetězec s `\u0000` nebo s osamělou náhradní
// polovinou (`\ud800`) a zanoření hlubší než 1000 úrovní C++ odmítne, TypeScript přijme.
#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

#include "guineapig/messages.hpp"

namespace guineapig {

template <typename T>
struct DecodeResult {
  std::optional<T> message;
  /** Popis chyby pro log (prázdný při úspěchu). */
  std::string error;

  bool ok() const { return message.has_value(); }
};

DecodeResult<ClientMessage> decodeClientMessage(std::string_view raw,
                                                int64_t maxBytes = kDefaultLimits.maxJsonBytes);
DecodeResult<ServerMessage> decodeServerMessage(std::string_view raw,
                                                int64_t maxBytes = kDefaultLimits.maxJsonBytes);

/** JSON bez mezer; pořadí polí jako v PROTOCOL.md. Zprávu nevaliduje (jako JSON.stringify). */
std::string encodeMessage(const ClientMessage& message);
std::string encodeMessage(const ServerMessage& message);

/** Počet kódových bodů Unicode v platném UTF-8 (tak měří délku řetězce zod 4). */
std::size_t codePointLength(std::string_view utf8);

}  // namespace guineapig
