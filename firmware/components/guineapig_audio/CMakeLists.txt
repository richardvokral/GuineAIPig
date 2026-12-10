# Audio adaptér: I2S, kodek ES8311 přes I2C (esp_codec_dev) a zesilovač NS4150B.
idf_component_register(
  SRCS src/i2s_audio.cpp
  INCLUDE_DIRS include
  REQUIRES guineapig_core esp_driver_i2s esp_driver_gpio
  PRIV_REQUIRES log esp_driver_i2c esp_timer
)
