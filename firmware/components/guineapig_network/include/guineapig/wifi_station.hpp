// Wi-Fi: až pět uložených sítí, vlastní hotspot pro nastavení a opakované připojování.
//
// Po startu morče hledá sítě a připojí se k té uložené, která je v dosahu a má nejsilnější
// signál. Když žádnou nenajde (nebo žádná uložená není), zapne vlastní hotspot se stránkou
// nastavení (setup_server.hpp) a dál hledá. Přihlašovací údaje se čtou z NVS zařízení,
// nikdy z repozitáře.
//
// NA DESCE NEVYZKOUŠENO: více sítí a hotspot jsou ověřené jen překladem; výběr sítě
// (chooseWifiNetwork) hostovými testy.
#pragma once

#include <atomic>
#include <cstdint>
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "guineapig/setup.hpp"

namespace guineapig {

struct WifiStatus {
  /** Síť, ke které jsme připojení; prázdné = nepřipojeno. */
  std::string connectedSsid;
  std::string ipAddress;
  /** Název vlastního hotspotu, když běží. */
  std::string hotspotSsid;
  /** Názvy sítí z posledního hledání, od nejsilnější. */
  std::vector<std::string> visibleSsids;
};

class WifiStation {
 public:
  /** Volá se z úlohy událostí ESP-IDF při změně stavu (true = máme IP adresu). */
  using StatusFn = std::function<void(bool connected)>;

  WifiStation() = default;
  WifiStation(const WifiStation&) = delete;
  WifiStation& operator=(const WifiStation&) = delete;

  /**
   * Spustí Wi-Fi. `hotspotPassword` prázdné = hotspot se nikdy nezapne (heslo nastavení
   * chybí); s heslem se zapne sám, když není v dosahu žádná známá síť.
   */
  bool start(std::vector<WifiNetwork> networks, std::string hotspotSsid,
             std::string hotspotPassword, StatusFn onStatus);
  /** Zapne hotspot na žádost (dlouhý stisk tlačítka); zůstane do restartu. */
  bool startHotspot();
  bool isConnected() const { return connected_.load(); }
  WifiStatus status();

 private:
  enum class TimerAction : uint8_t { connect, scan };

  static void onEvent(void* arg, const char* base, int32_t id, void* data);
  static void onTimer(void* arg);
  void startScan();
  void onScanDone();
  void connectTo(std::size_t index);
  void schedule(TimerAction action, uint64_t delayMs);
  bool enableHotspot(bool requested);
  void disableHotspotIfIdle();

  std::vector<WifiNetwork> networks_;
  std::string hotspotSsid_;
  std::string hotspotPassword_;
  StatusFn onStatus_;
  std::atomic<bool> connected_{false};
  std::atomic<TimerAction> timerAction_{TimerAction::scan};
  void* timer_ = nullptr;
  /** Síť, ke které se právě připojujeme nebo jsme připojení. */
  std::optional<std::size_t> current_;
  /** Síť, ke které se naposledy nepodařilo připojit. */
  std::optional<std::size_t> failed_;
  uint32_t attempts_ = 0;
  uint32_t emptyScans_ = 0;
  bool scanning_ = false;
  bool hotspotActive_ = false;
  bool hotspotRequested_ = false;

  std::mutex mutex_;  // chrání status_
  WifiStatus status_;
};

}  // namespace guineapig
