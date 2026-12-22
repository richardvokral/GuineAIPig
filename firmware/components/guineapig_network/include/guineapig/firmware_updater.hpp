// Stažení firmwaru z GitHub Releases do druhého oddílu a návrat k předchozí verzi
// (esp_https_ota, esp_ota_ops). Kdy se co stane, rozhoduje guineapig/update.hpp.
//
// Na desce nevyzkoušeno: ověřeno jen překladem.
#pragma once

#include <atomic>
#include <functional>
#include <string>

#include "guineapig/update.hpp"

namespace guineapig {

class FirmwareUpdater : public FirmwarePort {
 public:
  /** `base` = začátek adresy vydání; `done` se volá z úlohy stahování. */
  FirmwareUpdater(std::string base, std::function<void(DownloadResult)> done);

  /** Běží nová verze, kterou bootloader při dalším restartu vrátí? */
  static bool runningUnconfirmed();
  /** Má deska druhý oddíl pro firmware? (Starší nahrání přes USB ho nemá.) */
  static bool supported();

  bool startDownload(const FirmwareUpdateMessage& update) override;
  void cancelDownload() override;
  bool activate() override;
  void restart() override;
  void confirmRunning() override;
  void rollBack() override;

 private:
  static void taskEntry(void* arg);
  DownloadResult download();

  std::string base_;
  std::function<void(DownloadResult)> done_;
  std::string url_;
  std::string version_;
  /** Úloha stahování běží; do jejího konce smyčka na `handle_` nesahá. */
  std::atomic<bool> running_{false};
  std::atomic<bool> cancel_{false};
  /** esp_https_ota_handle_t staženého firmwaru, který čeká na activate(). */
  void* handle_ = nullptr;
};

}  // namespace guineapig
