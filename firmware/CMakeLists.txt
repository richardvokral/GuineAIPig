# Firmware AI morčete pro M5Stack Atom VoiceS3R (ESP32-S3). Verze ESP-IDF: esp-idf-version.txt.
cmake_minimum_required(VERSION 3.22)

# Zvýšení verze v main vydá firmware na GitHubu (.github/workflows/ci.yml); do hračky se
# dostane až po potvrzení v administraci. Jen číslo.číslo.číslo.
set(PROJECT_VER "0.2.0")

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
# Překládat jen komponenty, které main skutečně potřebuje.
idf_build_set_property(MINIMAL_BUILD ON)
project(guineapig)
