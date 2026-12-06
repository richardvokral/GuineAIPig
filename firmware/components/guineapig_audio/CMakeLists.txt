# Audio adaptér: I2S (ES8311 + zesilovač NS4150B). Neladěno, vyžaduje desku.
idf_component_register(
  SRCS src/i2s_audio.cpp
  INCLUDE_DIRS include
  REQUIRES guineapig_core esp_driver_i2s esp_driver_gpio
  PRIV_REQUIRES log
)
