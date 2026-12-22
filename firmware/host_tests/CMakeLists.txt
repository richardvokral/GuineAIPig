# Hostové testy jádra firmwaru (bez ESP-IDF a bez desky).
#
#   cmake -S firmware/host_tests -B firmware/host_tests/build -G Ninja
#   cmake --build firmware/host_tests/build
#   ctest --test-dir firmware/host_tests/build --output-on-failure
#
# Fixtures se čtou za běhu přímo z packages/protocol/fixtures (žádné kopie).
cmake_minimum_required(VERSION 3.16)
project(guineapig_host_tests LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

include(FetchContent)

# doctest (MIT), připnuto na vydání v2.5.3.
FetchContent_Declare(
  doctest
  GIT_REPOSITORY https://github.com/doctest/doctest.git
  GIT_TAG v2.5.3
  GIT_SHALLOW TRUE
)

# cJSON (MIT), připnuto na vydání v1.7.19; stejná verze jako espressif/cjson 1.7.19~2 ve firmwaru.
# SOURCE_SUBDIR bez CMakeLists.txt: stáhnout, ale nepřidávat vlastní build cJSON.
FetchContent_Declare(
  cjson_src
  GIT_REPOSITORY https://github.com/DaveGamble/cJSON.git
  GIT_TAG v1.7.19
  GIT_SHALLOW TRUE
  SOURCE_SUBDIR do-not-build
)

# Detektor wake-up slova: stejné balíky jako ve firmwaru (registr komponent ESP-IDF, verze
# z components/guineapig_wakeword/idf_component.yml), obojí Apache-2.0. Na PC se TensorFlow
# Lite Micro překládá s referenčními jádry místo optimalizovaných pro ESP (esp-nn).
FetchContent_Declare(
  tflite_micro_src
  URL https://components-file.espressif.com/components/espressif/esp-tflite-micro/1.4.4/espressif__esp-tflite-micro-v1.4.4.zip
  URL_HASH SHA256=ffe90fa9cabceb1143d5b5759dca5e4af376978030700bb0c0232fea9fa5abc2
  DOWNLOAD_EXTRACT_TIMESTAMP FALSE
  SOURCE_SUBDIR do-not-build
)
FetchContent_Declare(
  speech_features_src
  URL https://components-file.espressif.com/components/esphome/esp-micro-speech-features/1.2.3/esphome__esp-micro-speech-features-v1.2.3.zip
  URL_HASH SHA256=052a8f32e7a82f49593bfdc067638a8cee6542443726d1a7e5b01b3bd9d67eac
  DOWNLOAD_EXTRACT_TIMESTAMP FALSE
  SOURCE_SUBDIR do-not-build
)

FetchContent_MakeAvailable(doctest cjson_src tflite_micro_src speech_features_src)

set(TFLM ${tflite_micro_src_SOURCE_DIR})
file(GLOB TFLM_KERNELS ${TFLM}/tensorflow/lite/micro/kernels/*.cc)
# Vzory jen na název souboru: cesta k build adresáři může obsahovat „host_tests“.
list(FILTER TFLM_KERNELS EXCLUDE REGEX "/[^/]*(_test|kernel_runner|ethosu)[^/]*$")
file(GLOB TFLM_CORE
  ${TFLM}/tensorflow/lite/micro/*.cc
  ${TFLM}/tensorflow/lite/micro/memory_planner/*.cc
  ${TFLM}/tensorflow/lite/micro/arena_allocator/*.cc
  ${TFLM}/tensorflow/lite/micro/kernels/internal/*.cc
)
list(FILTER TFLM_CORE EXCLUDE REGEX "/[^/]*(_test|test_helper|fake_micro|mock_micro|hexdump)[^/]*$")
add_library(tflite_micro STATIC ${TFLM_KERNELS} ${TFLM_CORE})
target_include_directories(tflite_micro SYSTEM PUBLIC
  ${TFLM} ${TFLM}/third_party/flatbuffers/include ${TFLM}/third_party/kissfft)
target_compile_definitions(tflite_micro PUBLIC TF_LITE_STATIC_MEMORY)
target_compile_options(tflite_micro PRIVATE -w -O2)

file(GLOB SPEECH_FEATURES ${speech_features_src_SOURCE_DIR}/src/*.c)
add_library(speech_features STATIC ${SPEECH_FEATURES})
target_include_directories(speech_features SYSTEM PUBLIC ${speech_features_src_SOURCE_DIR}/include)
target_include_directories(speech_features PRIVATE ${speech_features_src_SOURCE_DIR}/src)
target_compile_options(speech_features PRIVATE -w -O2)

add_library(guineapig_wakeword STATIC ../components/guineapig_wakeword/src/wake_word.cpp)
target_include_directories(guineapig_wakeword PUBLIC ../components/guineapig_wakeword/include)
target_link_libraries(guineapig_wakeword PRIVATE tflite_micro speech_features)
target_compile_options(guineapig_wakeword PRIVATE
  -fno-exceptions -fno-rtti -Wall -Wextra -Wpedantic -Wshadow -Werror)

add_library(cjson STATIC ${cjson_src_SOURCE_DIR}/cJSON.c)
target_include_directories(cjson SYSTEM PUBLIC ${cjson_src_SOURCE_DIR})

add_subdirectory(../components/guineapig_core guineapig_core)

get_filename_component(REPO_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/../.." ABSOLUTE)

add_executable(guineapig_host_tests
  test_main.cpp
  support.cpp
  test_client.cpp
  test_codec.cpp
  test_constants.cpp
  test_controller.cpp
  test_device.cpp
  test_radio.cpp
  test_setup.cpp
  test_update.cpp
  test_vad.cpp
  test_wake_word.cpp
)
target_link_libraries(guineapig_host_tests PRIVATE
  guineapig_core guineapig_wakeword cjson doctest::doctest)
target_compile_options(guineapig_host_tests PRIVATE -Wall -Wextra -Werror)
target_compile_definitions(guineapig_host_tests PRIVATE
  GUINEAPIG_FIXTURES_DIR="${REPO_ROOT}/packages/protocol/fixtures"
  GUINEAPIG_SOUNDS_DIR="${REPO_ROOT}/assets/sounds"
  GUINEAPIG_WAKEWORD_DIR="${REPO_ROOT}/wakeword"
)

enable_testing()
include(${doctest_SOURCE_DIR}/scripts/cmake/doctest.cmake)
doctest_discover_tests(guineapig_host_tests)
