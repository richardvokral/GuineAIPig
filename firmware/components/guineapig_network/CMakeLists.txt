# Síťový adaptér: Wi-Fi (více sítí, hotspot), WebSocket (esp_websocket_client) a stránka
# nastavení (esp_http_server, mDNS). Více sítí, hotspot a stránka: na desce nevyzkoušeno.
idf_component_register(
  SRCS src/wifi_station.cpp src/websocket_transport.cpp src/setup_server.cpp
  INCLUDE_DIRS include
  REQUIRES guineapig_core
  PRIV_REQUIRES esp_wifi esp_netif esp_event esp_timer esp_http_server esp_system mbedtls log
)
