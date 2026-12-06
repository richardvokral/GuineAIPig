// Pomůcky pro hostové testy: čtení sdílených fixtures a JSON.
#pragma once

#include <memory>
#include <string>
#include <vector>

#include "cJSON.h"

namespace test {

struct JsonDeleter {
  void operator()(cJSON* json) const { cJSON_Delete(json); }
};
using Json = std::unique_ptr<cJSON, JsonDeleter>;

/** Celý soubor jako text; při chybě prázdný řetězec a selhání testu. */
std::string readFile(const std::string& path);

/** Načte JSON soubor (selže test, když nejde načíst). */
Json readJson(const std::string& path);

/** Seřazené názvy souborů *.json v adresáři. */
std::vector<std::string> jsonFiles(const std::string& directory);

std::string fixturesDir();
std::string soundsDir();

/** Kompaktní JSON pro výpisy v chybách. */
std::string print(const cJSON* json);

}  // namespace test
