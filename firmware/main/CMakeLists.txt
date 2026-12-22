# Lokální zvuky z assets/sounds (stejné soubory jako v simulátoru) vložené do firmwaru.
set(GUINEAPIG_SOUND_DIR "${CMAKE_CURRENT_LIST_DIR}/../../assets/sounds")
set(GUINEAPIG_SOUNDS squeak squeak_long purr listening error offline setup)
set(GUINEAPIG_SOUND_FILES)
foreach(sound ${GUINEAPIG_SOUNDS})
  list(APPEND GUINEAPIG_SOUND_FILES "${GUINEAPIG_SOUND_DIR}/${sound}.wav")
endforeach()

idf_component_register(
  SRCS main.cpp sound_bank.cpp
  INCLUDE_DIRS .
  PRIV_REQUIRES guineapig_core guineapig_audio guineapig_network guineapig_storage
                guineapig_wakeword guineapig_radio
                esp_app_format esp_driver_gpio esp_hw_support esp_timer log
  EMBED_FILES ${GUINEAPIG_SOUND_FILES}
)
