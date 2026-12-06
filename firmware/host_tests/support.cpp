#include "support.hpp"

#include <algorithm>
#include <dirent.h>
#include <fstream>
#include <sstream>

#include <doctest/doctest.h>

namespace test {

std::string readFile(const std::string& path) {
  std::ifstream file(path, std::ios::binary);
  if (!file) {
    FAIL_CHECK("cannot read " << path);
    return {};
  }
  std::ostringstream content;
  content << file.rdbuf();
  return content.str();
}

Json readJson(const std::string& path) {
  const std::string text = readFile(path);
  Json json(cJSON_Parse(text.c_str()));
  if (!json) FAIL_CHECK("invalid JSON in " << path);
  return json;
}

std::vector<std::string> jsonFiles(const std::string& directory) {
  std::vector<std::string> files;
  if (DIR* dir = opendir(directory.c_str())) {
    while (const dirent* entry = readdir(dir)) {
      const std::string name = entry->d_name;
      if (name.size() > 5 && name.compare(name.size() - 5, 5, ".json") == 0) {
        files.push_back(name);
      }
    }
    closedir(dir);
  } else {
    FAIL_CHECK("cannot open directory " << directory);
  }
  std::sort(files.begin(), files.end());
  return files;
}

std::string fixturesDir() { return GUINEAPIG_FIXTURES_DIR; }
std::string soundsDir() { return GUINEAPIG_SOUNDS_DIR; }

std::string print(const cJSON* json) {
  if (json == nullptr) return "(null)";
  char* printed = cJSON_PrintUnformatted(json);
  std::string out = printed != nullptr ? printed : "(unprintable)";
  cJSON_free(printed);
  return out;
}

}  // namespace test
