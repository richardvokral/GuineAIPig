// NELADĚNO, VYŽADUJE DESKU (fáze 4). Viz nvs_settings_store.hpp.
#include "guineapig/nvs_settings_store.hpp"

#include "esp_log.h"
#include "nvs.h"
#include "nvs_flash.h"

namespace guineapig {

namespace {

constexpr const char* kTag = "settings";

/** Otevřený jmenný prostor NVS, zavře se sám. */
class Handle {
 public:
  explicit Handle(nvs_open_mode_t mode) {
    ok_ = nvs_open(NvsSettingsStore::kNamespace, mode, &handle_) == ESP_OK;
  }
  ~Handle() {
    if (ok_) nvs_close(handle_);
  }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  bool ok() const { return ok_; }
  nvs_handle_t get() const { return handle_; }

 private:
  nvs_handle_t handle_ = 0;
  bool ok_ = false;
};

}  // namespace

bool initNvs() {
  esp_err_t err = nvs_flash_init();
  if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
    ESP_LOGW(kTag, "NVS je třeba smazat (%s)", esp_err_to_name(err));
    if (nvs_flash_erase() != ESP_OK) return false;
    err = nvs_flash_init();
  }
  if (err != ESP_OK) ESP_LOGE(kTag, "nvs_flash_init: %s", esp_err_to_name(err));
  return err == ESP_OK;
}

std::optional<std::string> NvsSettingsStore::getString(std::string_view key) {
  const std::string name(key);
  Handle handle(NVS_READONLY);
  if (!handle.ok()) return std::nullopt;  // jmenný prostor ještě neexistuje
  std::size_t size = 0;
  if (nvs_get_str(handle.get(), name.c_str(), nullptr, &size) != ESP_OK || size == 0) {
    return std::nullopt;
  }
  std::string value(size, '\0');
  if (nvs_get_str(handle.get(), name.c_str(), value.data(), &size) != ESP_OK) {
    return std::nullopt;
  }
  value.resize(size - 1);  // bez koncové nuly
  return value;
}

bool NvsSettingsStore::setString(std::string_view key, std::string_view value) {
  const std::string name(key);
  const std::string text(value);
  Handle handle(NVS_READWRITE);
  return handle.ok() && nvs_set_str(handle.get(), name.c_str(), text.c_str()) == ESP_OK &&
         nvs_commit(handle.get()) == ESP_OK;
}

bool NvsSettingsStore::erase(std::string_view key) {
  const std::string name(key);
  Handle handle(NVS_READWRITE);
  if (!handle.ok()) return false;
  const esp_err_t err = nvs_erase_key(handle.get(), name.c_str());
  return (err == ESP_OK || err == ESP_ERR_NVS_NOT_FOUND) && nvs_commit(handle.get()) == ESP_OK;
}

}  // namespace guineapig
