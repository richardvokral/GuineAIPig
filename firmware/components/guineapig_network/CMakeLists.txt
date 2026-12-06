# Síťový adaptér: Wi-Fi stanice a WebSocket (esp_websocket_client). Neladěno, vyžaduje desku.
idf_component_register(
  SRCS src/wifi_station.cpp src/websocket_transport.cpp
  INCLUDE_DIRS include
  REQUIRES guineapig_core
  PRIV_REQUIRES esp_wifi esp_netif esp_event esp_timer mbedtls log
)
