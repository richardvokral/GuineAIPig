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

FetchContent_MakeAvailable(doctest cjson_src)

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
  test_vad.cpp
)
target_link_libraries(guineapig_host_tests PRIVATE guineapig_core cjson doctest::doctest)
target_compile_options(guineapig_host_tests PRIVATE -Wall -Wextra -Werror)
target_compile_definitions(guineapig_host_tests PRIVATE
  GUINEAPIG_FIXTURES_DIR="${REPO_ROOT}/packages/protocol/fixtures"
  GUINEAPIG_SOUNDS_DIR="${REPO_ROOT}/assets/sounds"
)

enable_testing()
include(${doctest_SOURCE_DIR}/scripts/cmake/doctest.cmake)
doctest_discover_tests(guineapig_host_tests)
