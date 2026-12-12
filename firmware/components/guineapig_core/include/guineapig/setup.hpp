// Nastavení morčete z mobilu: seznam známých Wi-Fi sítí a stránka nastavení, kterou
// zařízení samo servíruje (docs/FIRST_FLASH.md, oddíl 9). Čisté C++ bez ESP-IDF: HTTP
// server a Wi-Fi jsou v guineapig_network, tady je jen logika ověřená hostovými testy.
#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "guineapig/ports.hpp"

namespace guineapig {

/** Kolik Wi-Fi sítí si morče pamatuje. */
inline constexpr int kMaxWifiNetworks = 5;
/** Heslo stránky nastavení a hotspotu: WPA2 chce 8 až 63 znaků. */
inline constexpr std::size_t kSetupPasswordMin = 8;
inline constexpr std::size_t kSetupPasswordMax = 63;

struct WifiNetwork {
  std::string ssid;
  std::string password;
};

/** Síť nalezená při hledání (RSSI v dBm, vyšší = silnější). */
struct ScannedNetwork {
  std::string ssid;
  int rssi = -127;
};

/** Klíč NVS pro síť číslo `slot` (1 až kMaxWifiNetworks): wifi_ssid, wifi_ssid2 … */
std::string wifiSsidKey(int slot);
std::string wifiPasswordKey(int slot);

/** Uložené sítě v pořadí slotů; prázdné sloty se vynechají. */
std::vector<WifiNetwork> loadWifiNetworks(SettingsStore& settings);

/**
 * Vybere uloženou síť, která je v dosahu a má nejsilnější signál. `avoid` je index sítě,
 * ke které se právě nepodařilo připojit: vybere se jen tehdy, když není jiná možnost.
 * Vrací index do `known`, nebo nullopt, když žádná známá síť v dosahu není.
 */
std::optional<std::size_t> chooseWifiNetwork(const std::vector<WifiNetwork>& known,
                                             const std::vector<ScannedNetwork>& scanned,
                                             std::optional<std::size_t> avoid = std::nullopt);

/** Heslo nastavení z NVS; nullopt, když chybí nebo nemá 8 až 63 znaků. */
std::optional<std::string> setupPassword(SettingsStore& settings);

/** Ověří hlavičku `Authorization: Basic …`; jméno je libovolné, heslo musí sedět. */
bool checkBasicAuth(std::string_view authorizationHeader, std::string_view password);

/**
 * Ochrana proti cizí stránce, která by formulář odeslala za uživatele: hlavička Origin
 * buď chybí, nebo ukazuje na stejnou adresu jako hlavička Host.
 */
bool isSameOrigin(std::string_view originHeader, std::string_view hostHeader);

/** Tělo formuláře `application/x-www-form-urlencoded` → dvojice název, hodnota. */
using FormFields = std::vector<std::pair<std::string, std::string>>;
FormFields parseForm(std::string_view body);

/** Výchozí hodnoty z Kconfig, které stránka ukazuje u prázdných polí. */
struct SetupDefaults {
  int volume = 8;
  int micGainDb = 36;
  int speechThreshold = 20;
  std::string wakeWord = "ahoj_morce";
  int wakeCutoff = 700;
  int wakeCutoffAhoj = 800;
  int silenceMs = 1000;
  int followUpMs = 5000;
};

/** Co stránka ukazuje o zařízení. */
struct SetupInfo {
  std::string clientId;
  std::string version;
  /** Síť, ke které je morče připojené; prázdné = nepřipojeno. */
  std::string connectedSsid;
  std::string ipAddress;
  /** Název vlastního hotspotu, když běží; jinak prázdné. */
  std::string hotspotSsid;
  /** Sítě z posledního hledání (nabídka u pole s názvem sítě). */
  std::vector<std::string> visibleSsids;
};

/** Stránka s formulářem (HTML, UTF-8). Hesla a token se v ní nikdy neukazují. */
std::string renderSetupPage(SettingsStore& settings, const SetupDefaults& defaults,
                            const SetupInfo& info);

/** Stránka po uložení nebo s chybami. */
std::string renderSetupResult(const std::vector<std::string>& errors);

/**
 * Zkontroluje a uloží odeslaný formulář. Při jakékoli chybě se neuloží nic a vrátí se
 * seznam chyb česky; prázdný seznam = uloženo (zařízení se má restartovat).
 */
std::vector<std::string> applySetupForm(SettingsStore& settings, const FormFields& fields);

}  // namespace guineapig
