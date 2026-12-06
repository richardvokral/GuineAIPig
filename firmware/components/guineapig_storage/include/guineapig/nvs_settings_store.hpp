// Nastavení zařízení v NVS (ports.hpp: SettingsStore). Wi-Fi údaje, adresa backendu a token
// jsou jen v NVS konkrétní desky, nikdy v repozitáři.
//
// NELADĚNO, VYŽADUJE DESKU (fáze 4): kostra ověřená jen překladem.
#pragma once

#include <optional>
#include <string>
#include <string_view>

#include "guineapig/ports.hpp"

namespace guineapig {

/** Inicializuje NVS; po změně formátu nebo plném oddílu ho smaže a založí znovu. */
bool initNvs();

class NvsSettingsStore final : public SettingsStore {
 public:
  /** Jmenný prostor NVS (nejvýš 15 znaků). */
  static constexpr const char* kNamespace = "guineapig";

  std::optional<std::string> getString(std::string_view key) override;
  bool setString(std::string_view key, std::string_view value) override;
  bool erase(std::string_view key) override;
};

}  // namespace guineapig
