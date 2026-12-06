// NELADĚNO, VYŽADUJE DESKU (fáze 4). Viz wifi_station.hpp.
#include "guineapig/wifi_station.hpp"

#include <algorithm>
#include <cstring>

#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"

namespace guineapig {

namespace {

constexpr const char* kTag = "wifi";
constexpr uint64_t kRetryBaseMs = 1000;
constexpr uint64_t kRetryMaxMs = 30000;

void retryConnect(void* /*arg*/) { esp_wifi_connect(); }

bool check(esp_err_t err, const char* what) {
  if (err == ESP_OK) return true;
  ESP_LOGE(kTag, "%s: %s", what, esp_err_to_name(err));
  return false;
}

}  // namespace

bool WifiStation::start(std::string_view ssid, std::string_view password, StatusFn onStatus) {
  wifi_config_t config;
  std::memset(&config, 0, sizeof config);
  if (ssid.empty() || ssid.size() > sizeof config.sta.ssid ||
      password.size() >= sizeof config.sta.password) {
    ESP_LOGW(kTag, "neplatné SSID nebo heslo v nastavení");
    return false;
  }
  onStatus_ = std::move(onStatus);

  if (!check(esp_netif_init(), "esp_netif_init")) return false;
  const esp_err_t loop = esp_event_loop_create_default();
  if (loop != ESP_ERR_INVALID_STATE && !check(loop, "esp_event_loop_create_default")) return false;
  esp_netif_create_default_wifi_sta();

  wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
  if (!check(esp_wifi_init(&init), "esp_wifi_init")) return false;
  if (!check(esp_event_handler_instance_register(WIFI_EVENT, ESP_EVENT_ANY_ID,
                                                 &WifiStation::onEvent, this, nullptr),
             "register WIFI_EVENT") ||
      !check(esp_event_handler_instance_register(IP_EVENT, IP_EVENT_STA_GOT_IP,
                                                 &WifiStation::onEvent, this, nullptr),
             "register IP_EVENT")) {
    return false;
  }

  esp_timer_create_args_t timer = {};
  timer.callback = &retryConnect;
  timer.arg = this;
  timer.name = "wifi_retry";
  esp_timer_handle_t handle = nullptr;
  if (!check(esp_timer_create(&timer, &handle), "esp_timer_create")) return false;
  retryTimer_ = handle;

  std::memcpy(config.sta.ssid, ssid.data(), ssid.size());
  std::memcpy(config.sta.password, password.data(), password.size());
  config.sta.threshold.authmode = password.empty() ? WIFI_AUTH_OPEN : WIFI_AUTH_WPA2_PSK;

  return check(esp_wifi_set_mode(WIFI_MODE_STA), "esp_wifi_set_mode") &&
         check(esp_wifi_set_config(WIFI_IF_STA, &config), "esp_wifi_set_config") &&
         check(esp_wifi_start(), "esp_wifi_start");
}

void WifiStation::onEvent(void* arg, const char* base, int32_t id, void* data) {
  auto* self = static_cast<WifiStation*>(arg);
  if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
    esp_wifi_connect();
  } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
    const auto* event = static_cast<const wifi_event_sta_disconnected_t*>(data);
    ESP_LOGW(kTag, "odpojeno od Wi-Fi (reason %d)", event != nullptr ? event->reason : -1);
    if (self->connected_.exchange(false) && self->onStatus_) self->onStatus_(false);
    self->scheduleRetry();
  } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
    ESP_LOGI(kTag, "připojeno, máme IP adresu");
    self->failures_ = 0;
    if (!self->connected_.exchange(true) && self->onStatus_) self->onStatus_(true);
  }
}

void WifiStation::scheduleRetry() {
  // Prodleva 1 s, 2 s, 4 s … nejvýš 30 s. Bez ladění na skutečné síti.
  const uint32_t shift = std::min<uint32_t>(failures_, 5);
  const uint64_t delayMs = std::min(kRetryMaxMs, kRetryBaseMs << shift);
  ++failures_;
  auto* timer = static_cast<esp_timer_handle_t>(retryTimer_);
  if (timer != nullptr && !esp_timer_is_active(timer)) {
    esp_timer_start_once(timer, delayMs * 1000);
  }
}

}  // namespace guineapig
