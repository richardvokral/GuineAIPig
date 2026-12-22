// Aktualizace firmwaru na dálku (PROTOCOL.md 4.7): kdy stáhnout, kdy přepnout a restartovat,
// kdy novou verzi potvrdit a kdy se vrátit. Bez ESP-IDF; stahování a zápis dělá FirmwarePort.
// Volat jen ze smyčky aplikace.
#pragma once

#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <string_view>

#include "guineapig/messages.hpp"
#include "guineapig/ports.hpp"

namespace guineapig {

/** Tvar `číslo.číslo.číslo`, nejvýš 32 znaků. */
bool isFirmwareVersion(std::string_view version);

/** Adresa souboru ve vydání na GitHubu: `<base>/firmware-v<version>/guineapig.bin`. */
std::string firmwareUrl(std::string_view base, std::string_view version);

enum class DownloadResult : uint8_t { ok, failed, cancelled };

class FirmwarePort {
 public:
  virtual ~FirmwarePort() = default;
  /** Začne stahovat na pozadí; výsledek přijde do UpdateManager::onDownload. */
  virtual bool startDownload(const FirmwareUpdateMessage& update) = 0;
  virtual void cancelDownload() = 0;
  /** Ověří stažený firmware a nastaví ho pro příští start. */
  virtual bool activate() = 0;
  virtual void restart() = 0;
  /** Potvrdí běžící firmware, aby ho bootloader nevrátil. */
  virtual void confirmRunning() = 0;
  /** Označí běžící firmware za vadný a restartuje do předchozího. */
  virtual void rollBack() = 0;
};

/** Jak dlouho musí být klid, než začne stahování nebo restart. */
inline constexpr int64_t kUpdateIdleMs = 20'000;
/** Nová verze se do té doby musí spojit s backendem, jinak se vrátí předchozí. */
inline constexpr int64_t kUpdateConfirmMs = 10 * 60'000;
inline constexpr int64_t kUpdateRetryMs = 5 * 60'000;
inline constexpr int kUpdateMaxAttempts = 3;

class UpdateManager {
 public:
  /**
   * `unconfirmed` = běží nová verze, kterou bootloader při dalším restartu vrátí, když ji
   * nikdo nepotvrdí.
   */
  UpdateManager(std::string runningVersion, bool unconfirmed, SettingsStore& settings,
                FirmwarePort& port, std::function<int64_t()> now,
                std::function<void(std::string_view)> log = {});

  /** Backend nabídl potvrzenou verzi. */
  void onOffer(const FirmwareUpdateMessage& update);
  /** Spojení s backendem funguje (`welcome`). */
  void onWelcome();
  void onDownload(DownloadResult result);
  /** `idle` = hračka nic nedělá. Volat pravidelně. */
  void tick(bool idle);

  /** Poslední nepovedená aktualizace pro `hello.failedUpdate`. */
  const std::optional<FailedUpdate>& failedUpdate() const { return failed_; }

 private:
  enum class Stage : uint8_t { none, waiting, downloading, downloaded };

  void fail(std::string_view what);
  void log(const std::string& message) const;

  std::string runningVersion_;
  bool unconfirmed_;
  SettingsStore& settings_;
  FirmwarePort& port_;
  std::function<int64_t()> now_;
  std::function<void(std::string_view)> log_;

  Stage stage_ = Stage::none;
  FirmwareUpdateMessage update_;
  int attempts_ = 0;
  int64_t startedAt_ = 0;
  int64_t notBefore_ = 0;
  std::optional<int64_t> idleSince_;
  bool cancelling_ = false;
  /** Verze, po které se vrátila předchozí; se stejným ID se znovu nezkouší. */
  std::string rolledBackId_;
  std::optional<FailedUpdate> failed_;
};

}  // namespace guineapig
