# Detektor wake-up slova (microWakeWord): modely „Ahoj morče“ a záložní „Ahoj“ z wakeword/models
# vložené do firmwaru. Zdroják detektoru nezná ESP-IDF, stejný soubor se překládá v hostových testech.
idf_component_register(
  SRCS src/wake_word.cpp src/embedded_model.cpp
  INCLUDE_DIRS include
  EMBED_FILES "${CMAKE_CURRENT_LIST_DIR}/../../../wakeword/models/ahoj_morce.tflite"
              "${CMAKE_CURRENT_LIST_DIR}/../../../wakeword/models/ahoj.tflite"
)
