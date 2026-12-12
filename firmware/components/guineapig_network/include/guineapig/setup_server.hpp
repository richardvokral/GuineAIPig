// Stránka nastavení morčete na portu 80 (formulář z guineapig/setup.hpp) a jméno
// morce.local. Dostupná z domácí Wi-Fi i z vlastního hotspotu (192.168.4.1), vždy jen
// s heslem `setup_pass` (HTTP Basic, jméno libovolné). Po uložení se zařízení restartuje.
//
// Spojení není šifrované (obyčejné HTTP v místní síti): heslo i formulář může odposlechnout,
// kdo je ve stejné síti. NA DESCE NEVYZKOUŠENO, ověřeno jen překladem.
#pragma once

#include <functional>
#include <string>

#include "guineapig/ports.hpp"
#include "guineapig/setup.hpp"

namespace guineapig {

struct SetupServerConfig {
  SettingsStore* settings = nullptr;
  SetupDefaults defaults;
  /** Aktuální údaje o zařízení a síti pro záhlaví stránky. */
  std::function<SetupInfo()> info;
};

/** Spustí server; false = neběží (chybí heslo nastavení nebo server nejde spustit). */
bool startSetupServer(SetupServerConfig config);

}  // namespace guineapig
