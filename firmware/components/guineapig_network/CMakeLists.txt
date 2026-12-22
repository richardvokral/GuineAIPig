# Síťový adaptér: Wi-Fi (více sítí, hotspot), WebSocket (esp_websocket_client), stránka
# nastavení (esp_http_server, mDNS) a aktualizace firmwaru (esp_https_ota).
idf_component_register(
  SRCS src/firmware_updater.cpp src/wifi_station.cpp src/websocket_transport.cpp
       src/setup_server.cpp
  INCLUDE_DIRS include
  REQUIRES guineapig_core
  PRIV_REQUIRES esp_wifi esp_netif esp_event esp_timer esp_http_server esp_http_client
                esp_https_ota app_update esp_app_format esp_system mbedtls log
)
