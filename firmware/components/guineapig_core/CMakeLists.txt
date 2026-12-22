# Jádro firmwaru: čisté C++17 bez ESP-IDF. Stejné zdrojáky se překládají jako komponenta
# ESP-IDF (firmware) i jako obyčejná knihovna (host_tests/).
set(GUINEAPIG_CORE_SOURCES
    src/client.cpp
    src/codec.cpp
    src/constants.cpp
    src/controller.cpp
    src/device.cpp
    src/messages.cpp
    src/resampler.cpp
    src/setup.cpp
    src/update.cpp
    src/vad.cpp
    src/wav.cpp
)

if(ESP_PLATFORM)
  # cJSON z registru komponent (espressif/cjson, viz idf_component.yml).
  idf_component_register(
    SRCS ${GUINEAPIG_CORE_SOURCES}
    INCLUDE_DIRS include
  )
  target_compile_features(${COMPONENT_LIB} PUBLIC cxx_std_17)
else()
  # Hostový build: cíl `cjson` dodává host_tests/CMakeLists.txt.
  add_library(guineapig_core STATIC ${GUINEAPIG_CORE_SOURCES})
  target_include_directories(guineapig_core PUBLIC include)
  target_link_libraries(guineapig_core PUBLIC cjson)
  target_compile_features(guineapig_core PUBLIC cxx_std_17)
  # Stejné omezení jako ve výchozím ESP-IDF: bez výjimek a RTTI.
  target_compile_options(guineapig_core PRIVATE -fno-exceptions -fno-rtti -Wall -Wextra -Wpedantic
                                                -Wshadow -Wconversion -Werror)
endif()
