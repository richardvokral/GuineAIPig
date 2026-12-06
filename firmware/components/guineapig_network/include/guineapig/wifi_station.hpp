// Wi-Fi stanice (STA) s jednoduchým opakovaným připojením.
//
// NELADĚNO, VYŽADUJE DESKU (fáze 4): kostra ověřená jen překladem. Přihlašovací údaje se
// čtou z NVS zařízení, nikdy z repozitáře. Provisioning portál tu není (fáze 4).
#pragma once

#include <atomic>
#include <cstdint>
#include <functional>
#include <string>
#include <string_view>

namespace guineapig {

class WifiStation {
 public:
  /** Volá se z úlohy událostí ESP-IDF při změně stavu (true = máme IP adresu). */
  using StatusFn = std::function<void(bool connected)>;

  WifiStation() = default;
  WifiStation(const WifiStation&) = delete;
  WifiStation& operator=(const WifiStation&) = delete;

  /** Inicializuje netif, výchozí smyčku událostí a Wi-Fi a začne se připojovat. */
  bool start(std::string_view ssid, std::string_view password, StatusFn onStatus);
  bool isConnected() const { return connected_.load(); }

 private:
  static void onEvent(void* arg, const char* base, int32_t id, void* data);
  void scheduleRetry();

  std::atomic<bool> connected_{false};
  StatusFn onStatus_;
  void* retryTimer_ = nullptr;
  uint32_t failures_ = 0;
};

}  // namespace guineapig
