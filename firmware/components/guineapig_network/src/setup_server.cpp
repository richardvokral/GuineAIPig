// NA DESCE NEVYZKOUŠENO. Viz setup_server.hpp.
#include "guineapig/setup_server.hpp"

#include <optional>
#include <utility>

#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "mdns.h"

namespace guineapig {

namespace {

constexpr const char* kTag = "setup";
constexpr std::size_t kMaxBody = 4096;
constexpr const char* kHostname = "morce";

SetupServerConfig gConfig;

std::string header(httpd_req_t* request, const char* name) {
  const std::size_t length = httpd_req_get_hdr_value_len(request, name);
  if (length == 0 || length > 1024) return "";
  std::string value(length + 1, '\0');
  if (httpd_req_get_hdr_value_str(request, name, value.data(), value.size()) != ESP_OK) return "";
  value.resize(length);
  return value;
}

/** Bez platného hesla odpoví 401 a vrátí false. Heslo se čte při každém požadavku. */
bool authorized(httpd_req_t* request) {
  const std::optional<std::string> password = setupPassword(*gConfig.settings);
  if (password && checkBasicAuth(header(request, "Authorization"), *password)) return true;
  httpd_resp_set_status(request, "401 Unauthorized");
  httpd_resp_set_hdr(request, "WWW-Authenticate", "Basic realm=\"Morce\", charset=\"UTF-8\"");
  httpd_resp_set_type(request, "text/plain; charset=utf-8");
  httpd_resp_sendstr(request, "Zadej heslo nastavení (jméno může být jakékoli).");
  return false;
}

void sendHtml(httpd_req_t* request, const std::string& html) {
  httpd_resp_set_type(request, "text/html; charset=utf-8");
  httpd_resp_set_hdr(request, "Cache-Control", "no-store");
  httpd_resp_send(request, html.data(), static_cast<ssize_t>(html.size()));
}

esp_err_t handlePage(httpd_req_t* request) {
  if (!authorized(request)) return ESP_OK;
  sendHtml(request, renderSetupPage(*gConfig.settings, gConfig.defaults,
                                    gConfig.info ? gConfig.info() : SetupInfo{}));
  return ESP_OK;
}

void restartLater(void* /*arg*/) { esp_restart(); }

esp_err_t handleSave(httpd_req_t* request) {
  if (!authorized(request)) return ESP_OK;
  if (!isSameOrigin(header(request, "Origin"), header(request, "Host"))) {
    httpd_resp_send_err(request, HTTPD_403_FORBIDDEN, "Formular z jine stranky.");
    return ESP_OK;
  }
  if (request->content_len > kMaxBody) {
    httpd_resp_send_err(request, HTTPD_400_BAD_REQUEST, "Formular je prilis velky.");
    return ESP_OK;
  }
  std::string body(request->content_len, '\0');
  std::size_t received = 0;
  while (received < body.size()) {
    const int got = httpd_req_recv(request, body.data() + received, body.size() - received);
    if (got == HTTPD_SOCK_ERR_TIMEOUT) continue;
    if (got <= 0) return ESP_FAIL;
    received += static_cast<std::size_t>(got);
  }
  const std::vector<std::string> errors = applySetupForm(*gConfig.settings, parseForm(body));
  sendHtml(request, renderSetupResult(errors));
  if (errors.empty()) {
    ESP_LOGI(kTag, "nastavení uloženo ze stránky, restart za 1,5 s");
    // Restart až po odeslání odpovědi; nové hodnoty se čtou při startu.
    esp_timer_create_args_t args = {};
    args.callback = &restartLater;
    args.name = "setup_restart";
    esp_timer_handle_t timer = nullptr;
    if (esp_timer_create(&args, &timer) == ESP_OK) esp_timer_start_once(timer, 1500 * 1000);
  } else {
    ESP_LOGW(kTag, "formulář nastavení odmítnut (%u chyb)", static_cast<unsigned>(errors.size()));
  }
  return ESP_OK;
}

}  // namespace

bool startSetupServer(SetupServerConfig config) {
  if (config.settings == nullptr || !setupPassword(*config.settings)) {
    ESP_LOGW(kTag, "stránka nastavení neběží: v nastavení chybí setup_pass (8–63 znaků)");
    return false;
  }
  gConfig = std::move(config);

  httpd_config_t server = HTTPD_DEFAULT_CONFIG();
  server.stack_size = 8192;  // stránka se skládá do std::string
  server.lru_purge_enable = true;
  httpd_handle_t handle = nullptr;
  if (httpd_start(&handle, &server) != ESP_OK) {
    ESP_LOGE(kTag, "HTTP server nejde spustit");
    return false;
  }
  httpd_uri_t page = {};
  page.uri = "/";
  page.method = HTTP_GET;
  page.handler = &handlePage;
  httpd_uri_t save = {};
  save.uri = "/save";
  save.method = HTTP_POST;
  save.handler = &handleSave;
  httpd_register_uri_handler(handle, &page);
  httpd_register_uri_handler(handle, &save);

  // morce.local; když mDNS nenaběhne, stránka jde dál otevřít přes IP adresu.
  if (mdns_init() == ESP_OK && mdns_hostname_set(kHostname) == ESP_OK) {
    mdns_instance_name_set("Morce");
    mdns_service_add(nullptr, "_http", "_tcp", 80, nullptr, 0);
  } else {
    ESP_LOGW(kTag, "mDNS nejde spustit, stránka je jen na IP adrese");
  }
  ESP_LOGI(kTag, "stránka nastavení běží na portu 80");
  return true;
}

}  // namespace guineapig
