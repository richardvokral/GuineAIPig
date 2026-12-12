// NA DESCE NEVYZKOUŠENO (více sítí, hotspot). Viz wifi_station.hpp.
#include "guineapig/wifi_station.hpp"

#include <algorithm>
#include <cstdio>
#include <cstring>

#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"

namespace guineapig {

namespace {

constexpr const char* kTag = "wifi";
/** Pokusů o připojení k jedné síti, než se hledá znovu. */
constexpr uint32_t kAttemptsPerNetwork = 3;
constexpr uint64_t kRetryDelayMs = 2000;
/** Jak často se hledá, když žádná známá síť není v dosahu. */
constexpr uint64_t kRescanDelayMs = 15000;
/** Po kolika hledáních bez známé sítě se zapne hotspot. */
constexpr uint32_t kEmptyScansBeforeHotspot = 2;
constexpr uint16_t kMaxScanRecords = 20;

bool check(esp_err_t err, const char* what) {
  if (err == ESP_OK) return true;
  ESP_LOGE(kTag, "%s: %s", what, esp_err_to_name(err));
  return false;
}

}  // namespace

bool WifiStation::start(std::vector<WifiNetwork> networks, std::string hotspotSsid,
                        std::string hotspotPassword, StatusFn onStatus) {
  networks_ = std::move(networks);
  hotspotSsid_ = std::move(hotspotSsid);
  hotspotPassword_ = std::move(hotspotPassword);
  onStatus_ = std::move(onStatus);
  // Sítě s neplatným názvem nebo heslem se přeskočí (ať jedna chyba neodstaví ostatní).
  networks_.erase(std::remove_if(networks_.begin(), networks_.end(),
                                 [](const WifiNetwork& network) {
                                   const bool bad = network.ssid.empty() ||
                                                    network.ssid.size() > 32 ||
                                                    network.password.size() > 63;
                                   if (bad) ESP_LOGW(kTag, "neplatné SSID nebo heslo v nastavení");
                                   return bad;
                                 }),
                  networks_.end());

  if (!check(esp_netif_init(), "esp_netif_init")) return false;
  const esp_err_t loop = esp_event_loop_create_default();
  if (loop != ESP_ERR_INVALID_STATE && !check(loop, "esp_event_loop_create_default")) return false;
  esp_netif_create_default_wifi_sta();
  esp_netif_create_default_wifi_ap();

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
  timer.callback = &WifiStation::onTimer;
  timer.arg = this;
  timer.name = "wifi_retry";
  esp_timer_handle_t handle = nullptr;
  if (!check(esp_timer_create(&timer, &handle), "esp_timer_create")) return false;
  timer_ = handle;

  if (!check(esp_wifi_set_mode(WIFI_MODE_STA), "esp_wifi_set_mode") ||
      !check(esp_wifi_start(), "esp_wifi_start")) {
    return false;
  }
  ESP_LOGI(kTag, "uložených sítí: %u", static_cast<unsigned>(networks_.size()));
  // Bez uložené sítě není na co čekat: hotspot hned.
  if (networks_.empty()) enableHotspot(false);
  return true;
}

bool WifiStation::startHotspot() { return enableHotspot(true); }

WifiStatus WifiStation::status() {
  const std::lock_guard<std::mutex> lock(mutex_);
  return status_;
}

bool WifiStation::enableHotspot(bool requested) {
  if (requested) hotspotRequested_ = true;
  if (hotspotActive_) return true;
  if (hotspotPassword_.size() < kSetupPasswordMin || hotspotPassword_.size() > kSetupPasswordMax) {
    ESP_LOGW(kTag, "hotspot nejde zapnout: v nastavení chybí heslo setup_pass (8–63 znaků)");
    return false;
  }
  wifi_config_t config;
  std::memset(&config, 0, sizeof config);
  const std::size_t ssidLength = std::min(hotspotSsid_.size(), sizeof config.ap.ssid);
  std::memcpy(config.ap.ssid, hotspotSsid_.data(), ssidLength);
  config.ap.ssid_len = static_cast<uint8_t>(ssidLength);
  std::memcpy(config.ap.password, hotspotPassword_.data(), hotspotPassword_.size());
  config.ap.authmode = WIFI_AUTH_WPA2_PSK;
  config.ap.max_connection = 2;
  config.ap.channel = 1;
  if (!check(esp_wifi_set_mode(WIFI_MODE_APSTA), "esp_wifi_set_mode(APSTA)") ||
      !check(esp_wifi_set_config(WIFI_IF_AP, &config), "esp_wifi_set_config(AP)")) {
    return false;
  }
  hotspotActive_ = true;
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    status_.hotspotSsid = hotspotSsid_;
  }
  ESP_LOGI(kTag, "hotspot \"%s\" zapnutý, nastavení na http://192.168.4.1", hotspotSsid_.c_str());
  return true;
}

void WifiStation::disableHotspotIfIdle() {
  // Hotspot zapnutý tlačítkem zůstává; automatický se vypne, když se k němu nikdo nepřipojil.
  if (!hotspotActive_ || hotspotRequested_) return;
  wifi_sta_list_t clients = {};
  if (esp_wifi_ap_get_sta_list(&clients) == ESP_OK && clients.num > 0) return;
  if (!check(esp_wifi_set_mode(WIFI_MODE_STA), "esp_wifi_set_mode(STA)")) return;
  hotspotActive_ = false;
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    status_.hotspotSsid.clear();
  }
  ESP_LOGI(kTag, "hotspot vypnutý, morče je připojené k Wi-Fi");
}

void WifiStation::schedule(TimerAction action, uint64_t delayMs) {
  auto* timer = static_cast<esp_timer_handle_t>(timer_);
  if (timer == nullptr) return;
  esp_timer_stop(timer);  // případný dřívější plán nahradit
  timerAction_.store(action);
  esp_timer_start_once(timer, delayMs * 1000);
}

void WifiStation::onTimer(void* arg) {
  auto* self = static_cast<WifiStation*>(arg);
  if (self->timerAction_.load() == TimerAction::connect) {
    esp_wifi_connect();
  } else {
    self->startScan();
  }
}

void WifiStation::startScan() {
  if (scanning_ || connected_.load()) return;
  // Hledání na chvíli přeruší hotspot: když je k němu někdo připojený, odložit.
  if (hotspotActive_) {
    wifi_sta_list_t clients = {};
    if (esp_wifi_ap_get_sta_list(&clients) == ESP_OK && clients.num > 0) {
      schedule(TimerAction::scan, kRescanDelayMs);
      return;
    }
  }
  if (esp_wifi_scan_start(nullptr, false) == ESP_OK) {
    scanning_ = true;
  } else {
    schedule(TimerAction::scan, kRescanDelayMs);
  }
}

void WifiStation::onScanDone() {
  scanning_ = false;
  uint16_t count = kMaxScanRecords;
  // Na haldě: běží v úloze událostí s malým zásobníkem, pole záznamů by ho přeteklo.
  std::vector<wifi_ap_record_t> records(kMaxScanRecords);
  if (esp_wifi_scan_get_ap_records(&count, records.data()) != ESP_OK) count = 0;
  std::vector<ScannedNetwork> scanned;
  std::vector<std::string> names;
  for (uint16_t i = 0; i < count; ++i) {
    std::string ssid(reinterpret_cast<const char*>(records[i].ssid));
    if (ssid.empty()) continue;
    if (std::find(names.begin(), names.end(), ssid) == names.end()) names.push_back(ssid);
    scanned.push_back({std::move(ssid), records[i].rssi});
  }
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    status_.visibleSsids = names;
  }
  if (connected_.load()) return;

  const std::optional<std::size_t> choice = chooseWifiNetwork(networks_, scanned, failed_);
  if (choice) {
    emptyScans_ = 0;
    connectTo(*choice);
    return;
  }
  ESP_LOGW(kTag, "žádná uložená síť není v dosahu (nalezeno sítí: %u)",
           static_cast<unsigned>(names.size()));
  failed_.reset();
  if (++emptyScans_ >= kEmptyScansBeforeHotspot) enableHotspot(false);
  if (!networks_.empty()) schedule(TimerAction::scan, kRescanDelayMs);
}

void WifiStation::connectTo(std::size_t index) {
  const WifiNetwork& network = networks_[index];
  wifi_config_t config;
  std::memset(&config, 0, sizeof config);
  std::memcpy(config.sta.ssid, network.ssid.data(), network.ssid.size());
  std::memcpy(config.sta.password, network.password.data(), network.password.size());
  config.sta.threshold.authmode = network.password.empty() ? WIFI_AUTH_OPEN : WIFI_AUTH_WPA2_PSK;
  if (current_ != index) attempts_ = 0;
  current_ = index;
  ESP_LOGI(kTag, "připojuji se k síti číslo %u", static_cast<unsigned>(index + 1));
  if (!check(esp_wifi_set_config(WIFI_IF_STA, &config), "esp_wifi_set_config") ||
      !check(esp_wifi_connect(), "esp_wifi_connect")) {
    schedule(TimerAction::scan, kRescanDelayMs);
  }
}

void WifiStation::onEvent(void* arg, const char* base, int32_t id, void* data) {
  auto* self = static_cast<WifiStation*>(arg);
  if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
    self->startScan();
  } else if (base == WIFI_EVENT && id == WIFI_EVENT_SCAN_DONE) {
    self->onScanDone();
  } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
    const auto* event = static_cast<const wifi_event_sta_disconnected_t*>(data);
    ESP_LOGW(kTag, "odpojeno od Wi-Fi (reason %d)", event != nullptr ? event->reason : -1);
    if (self->connected_.exchange(false)) {
      {
        const std::lock_guard<std::mutex> lock(self->mutex_);
        self->status_.connectedSsid.clear();
        self->status_.ipAddress.clear();
      }
      if (self->onStatus_) self->onStatus_(false);
    }
    if (!self->current_) return;  // odpojení, o které jsme nežádali (např. při hledání)
    if (++self->attempts_ < kAttemptsPerNetwork) {
      self->schedule(TimerAction::connect, kRetryDelayMs);
    } else {
      // Zkusit jinou uloženou síť; tahle přijde na řadu, až když jiná v dosahu není.
      self->failed_ = self->current_;
      self->current_.reset();
      self->attempts_ = 0;
      self->schedule(TimerAction::scan, kRetryDelayMs);
    }
  } else if (base == WIFI_EVENT && id == WIFI_EVENT_AP_STACONNECTED) {
    ESP_LOGI(kTag, "k hotspotu se připojilo zařízení");
  } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
    const auto* event = static_cast<const ip_event_got_ip_t*>(data);
    char address[16] = "";
    if (event != nullptr) {
      std::snprintf(address, sizeof address, IPSTR, IP2STR(&event->ip_info.ip));
    }
    self->attempts_ = 0;
    self->emptyScans_ = 0;
    self->failed_.reset();
    {
      const std::lock_guard<std::mutex> lock(self->mutex_);
      self->status_.connectedSsid = self->current_ ? self->networks_[*self->current_].ssid : "";
      self->status_.ipAddress = address;
    }
    ESP_LOGI(kTag, "připojeno, nastavení na http://%s (nebo http://morce.local)", address);
    self->disableHotspotIfIdle();
    if (!self->connected_.exchange(true) && self->onStatus_) self->onStatus_(true);
  }
}

}  // namespace guineapig
