# Detektor wake-up slova „Ahoj morče“ (microWakeWord): model z wakeword/models vložený do
# firmwaru. Zdroják detektoru nezná ESP-IDF, stejný soubor se překládá v hostových testech.
idf_component_register(
  SRCS src/wake_word.cpp src/embedded_model.cpp
  INCLUDE_DIRS include
  EMBED_FILES "${CMAKE_CURRENT_LIST_DIR}/../../../wakeword/models/ahoj_morce.tflite"
)
