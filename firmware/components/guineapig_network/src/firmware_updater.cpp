// Na desce nevyzkoušeno. Viz firmware_updater.hpp.
#include "guineapig/firmware_updater.hpp"

#include <cinttypes>
#include <cstring>
#include <utility>

#include "esp_app_desc.h"
#include "esp_crt_bundle.h"
#include "esp_heap_caps.h"
#include "esp_http_client.h"
#include "esp_https_ota.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_system.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

namespace guineapig {

namespace {
constexpr const char* kTag = "firmware";
/** Přesměrování na úložiště GitHubu má podepsanou adresu přes 900 znaků. */
constexpr int kHttpBuffer = 4096;
constexpr int kTimeoutMs = 15000;
constexpr uint32_t kStack = 8192;
constexpr UBaseType_t kPriority = 3;
}  // namespace

FirmwareUpdater::FirmwareUpdater(std::string base, std::function<void(DownloadResult)> done)
    : base_(std::move(base)), done_(std::move(done)) {}

bool FirmwareUpdater::runningUnconfirmed() {
  esp_ota_img_states_t state = ESP_OTA_IMG_UNDEFINED;
  return esp_ota_get_state_partition(esp_ota_get_running_partition(), &state) == ESP_OK &&
         state == ESP_OTA_IMG_PENDING_VERIFY;
}

bool FirmwareUpdater::supported() {
  return esp_ota_get_next_update_partition(nullptr) != nullptr;
}

bool FirmwareUpdater::startDownload(const FirmwareUpdateMessage& update) {
  if (running_) return false;
  url_ = firmwareUrl(base_, update.version);
  version_ = update.version;
  cancel_ = false;
  running_ = true;
  if (xTaskCreate(&FirmwareUpdater::taskEntry, "firmware", kStack, this, kPriority, nullptr) !=
      pdPASS) {
    running_ = false;
    return false;
  }
  return true;
}

void FirmwareUpdater::cancelDownload() {
  if (running_) {
    cancel_ = true;
    return;
  }
  if (handle_ != nullptr) esp_https_ota_abort(handle_);
  handle_ = nullptr;
}

void FirmwareUpdater::taskEntry(void* arg) {
  auto* self = static_cast<FirmwareUpdater*>(arg);
  const DownloadResult result = self->download();
  ESP_LOGI(kTag, "volna pamet: vnitrni %u B, nejmin %u B",
           static_cast<unsigned>(heap_caps_get_free_size(MALLOC_CAP_INTERNAL)),
           static_cast<unsigned>(heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL)));
  self->running_ = false;
  self->done_(result);
  vTaskDelete(nullptr);
}

DownloadResult FirmwareUpdater::download() {
  esp_http_client_config_t http = {};
  http.url = url_.c_str();
  http.crt_bundle_attach = esp_crt_bundle_attach;
  http.timeout_ms = kTimeoutMs;
  http.buffer_size = kHttpBuffer;
  http.buffer_size_tx = kHttpBuffer;
  http.keep_alive_enable = true;
  esp_https_ota_config_t config = {};
  config.http_config = &http;

  esp_https_ota_handle_t handle = nullptr;
  esp_err_t err = esp_https_ota_begin(&config, &handle);
  if (err != ESP_OK) {
    ESP_LOGE(kTag, "stahovani nezacalo: %s", esp_err_to_name(err));
    return cancel_ ? DownloadResult::cancelled : DownloadResult::failed;
  }
  // Jiný projekt nebo jiná verze, než správce potvrdil, se do flash nedostane.
  esp_app_desc_t image = {};
  err = esp_https_ota_get_img_desc(handle, &image);
  if (err != ESP_OK || version_ != image.version ||
      std::strcmp(image.project_name, esp_app_get_description()->project_name) != 0) {
    ESP_LOGE(kTag, "soubor neni verze %s", version_.c_str());
    esp_https_ota_abort(handle);
    return DownloadResult::failed;
  }
  do {
    err = esp_https_ota_perform(handle);
  } while (err == ESP_ERR_HTTPS_OTA_IN_PROGRESS && !cancel_);

  if (cancel_ || err != ESP_OK || !esp_https_ota_is_complete_data_received(handle)) {
    const int read = esp_https_ota_get_image_len_read(handle);
    ESP_LOGW(kTag, "stahovani skoncilo po %d B: %s", read,
             cancel_ ? "preruseno" : esp_err_to_name(err));
    esp_https_ota_abort(handle);
    return cancel_ ? DownloadResult::cancelled : DownloadResult::failed;
  }
  handle_ = handle;
  return DownloadResult::ok;
}

bool FirmwareUpdater::activate() {
  if (running_ || handle_ == nullptr) return false;
  // Ověří kontrolní součet celého obrazu a přepne oddíl pro příští start.
  const esp_err_t err = esp_https_ota_finish(std::exchange(handle_, nullptr));
  if (err != ESP_OK) ESP_LOGE(kTag, "stazeny firmware nejde pouzit: %s", esp_err_to_name(err));
  return err == ESP_OK;
}

void FirmwareUpdater::restart() { esp_restart(); }

void FirmwareUpdater::confirmRunning() {
  const esp_err_t err = esp_ota_mark_app_valid_cancel_rollback();
  if (err != ESP_OK) ESP_LOGE(kTag, "verzi nejde potvrdit: %s", esp_err_to_name(err));
}

void FirmwareUpdater::rollBack() {
  // Při úspěchu se nevrátí.
  const esp_err_t err = esp_ota_mark_app_invalid_rollback_and_reboot();
  ESP_LOGE(kTag, "predchozi verzi nejde vratit: %s", esp_err_to_name(err));
}

}  // namespace guineapig
