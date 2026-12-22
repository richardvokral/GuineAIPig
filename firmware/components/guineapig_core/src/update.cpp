#include "guineapig/update.hpp"

#include <utility>

namespace guineapig {

bool isFirmwareVersion(std::string_view version) {
  if (version.size() > 32) return false;
  int parts = 1;
  bool digit = false;
  for (const char c : version) {
    if (c >= '0' && c <= '9') {
      digit = true;
    } else if (c == '.' && digit) {
      ++parts;
      digit = false;
    } else {
      return false;
    }
  }
  return digit && parts == 3;
}

std::string firmwareUrl(std::string_view base, std::string_view version) {
  return std::string(base) + "/firmware-v" + std::string(version) + "/guineapig.bin";
}

UpdateManager::UpdateManager(std::string runningVersion, bool unconfirmed,
                             SettingsStore& settings, FirmwarePort& port,
                             std::function<int64_t()> now,
                             std::function<void(std::string_view)> log)
    : runningVersion_(std::move(runningVersion)),
      unconfirmed_(unconfirmed),
      settings_(settings),
      port_(port),
      now_(std::move(now)),
      log_(std::move(log)) {
  startedAt_ = now_();
  // Klíče se zapisují těsně před přepnutím. Když po startu běží jiná verze, nová nenaběhla.
  const auto id = settings_.getString(settings_key::kUpdateId);
  const auto version = settings_.getString(settings_key::kUpdateVersion);
  if (!id || !version || *version == runningVersion_) return;
  rolledBackId_ = *id;
  failed_ = FailedUpdate{*id, *version, UpdateFailureReason::rolled_back};
  this->log("verze " + *version + " nenabehla, bezi predchozi " + runningVersion_);
}

void UpdateManager::log(const std::string& message) const {
  if (log_) log_("aktualizace: " + message);
}

void UpdateManager::onOffer(const FirmwareUpdateMessage& update) {
  if (update.version == runningVersion_ || !isFirmwareVersion(update.version)) return;
  if (update.updateId == rolledBackId_) {
    log("verzi " + update.version + " znovu nezkousim, uz jednou nenabehla");
    return;
  }
  if (stage_ != Stage::none && update.updateId == update_.updateId) return;
  if (stage_ == Stage::downloading || stage_ == Stage::downloaded) {
    // Správce mezitím potvrdil jinou verzi: rozdělanou zahodit.
    port_.cancelDownload();
  }
  if (stage_ == Stage::downloading) {
    cancelling_ = true;
  } else {
    stage_ = Stage::waiting;
  }
  update_ = update;
  attempts_ = 0;
  notBefore_ = 0;
  log("potvrzena verze " + update.version + ", stahnu ji v klidu");
}

void UpdateManager::onWelcome() {
  if (!unconfirmed_) return;
  unconfirmed_ = false;
  port_.confirmRunning();
  settings_.erase(settings_key::kUpdateId);
  settings_.erase(settings_key::kUpdateVersion);
  log("verze " + runningVersion_ + " funguje, potvrzena");
}

void UpdateManager::onDownload(DownloadResult result) {
  if (stage_ != Stage::downloading) return;
  const bool cancelled = cancelling_ || result == DownloadResult::cancelled;
  cancelling_ = false;
  if (cancelled) {
    if (result == DownloadResult::ok) port_.cancelDownload();
    stage_ = Stage::waiting;
    log("stahovani preruseno, zkusim to pozdeji");
    return;
  }
  if (result == DownloadResult::failed) {
    fail("stazeni selhalo");
    return;
  }
  stage_ = Stage::downloaded;
  log("verze " + update_.version + " stazena");
}

void UpdateManager::fail(std::string_view what) {
  ++attempts_;
  log(std::string(what) + " (pokus " + std::to_string(attempts_) + ")");
  if (attempts_ < kUpdateMaxAttempts) {
    stage_ = Stage::waiting;
    notBefore_ = now_() + kUpdateRetryMs;
    return;
  }
  // Backend verzi nabídne při dalším připojení znovu.
  stage_ = Stage::none;
  failed_ = FailedUpdate{update_.updateId, update_.version, UpdateFailureReason::download};
}

void UpdateManager::tick(bool idle) {
  const int64_t now = now_();
  if (!idle) {
    idleSince_.reset();
    if (stage_ == Stage::downloading && !cancelling_) {
      cancelling_ = true;
      port_.cancelDownload();
    }
    return;
  }
  if (!idleSince_) idleSince_ = now;
  if (unconfirmed_) {
    if (now - startedAt_ >= kUpdateConfirmMs) {
      unconfirmed_ = false;
      log("nova verze se nespojila s backendem, vracim predchozi");
      port_.rollBack();
    }
    return;
  }
  if (now - *idleSince_ < kUpdateIdleMs) return;

  if (stage_ == Stage::waiting && now >= notBefore_) {
    stage_ = Stage::downloading;
    log("stahuji verzi " + update_.version);
    if (!port_.startDownload(update_)) fail("stahovani nejde spustit");
    return;
  }
  if (stage_ != Stage::downloaded) return;
  // Bez zápisu by se po nepovedeném startu nepoznalo, že se verze nemá zkoušet znovu.
  const bool stored = settings_.setString(settings_key::kUpdateId, update_.updateId) &&
                      settings_.setString(settings_key::kUpdateVersion, update_.version);
  if (stored && port_.activate()) {
    log("restart do verze " + update_.version);
    stage_ = Stage::none;
    port_.restart();
    return;
  }
  settings_.erase(settings_key::kUpdateId);
  settings_.erase(settings_key::kUpdateVersion);
  if (!stored) port_.cancelDownload();
  fail(stored ? "stazeny firmware je vadny" : "nastaveni nejde ulozit");
}

}  // namespace guineapig
