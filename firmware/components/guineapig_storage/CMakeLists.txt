# Úložiště nastavení v NVS.
idf_component_register(
  SRCS src/nvs_settings_store.cpp
  INCLUDE_DIRS include
  REQUIRES guineapig_core
  PRIV_REQUIRES nvs_flash log
)
