# Internetové rádio: stahování streamu (esp_http_client) a dekódování (esp_audio_codec).
idf_component_register(
  SRCS src/radio_player.cpp
  INCLUDE_DIRS include
  REQUIRES guineapig_core
  PRIV_REQUIRES esp_http_client mbedtls esp_timer log
)
