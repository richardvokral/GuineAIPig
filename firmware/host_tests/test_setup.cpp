// Nastavení z mobilu: výběr Wi-Fi sítě, ověření hesla a formulář stránky nastavení.
#include <doctest/doctest.h>

#include <map>
#include <string>

#include "guineapig/setup.hpp"

using namespace guineapig;

namespace {

/** Nastavení v paměti místo NVS. */
class MemorySettings : public SettingsStore {
 public:
  std::optional<std::string> getString(std::string_view key) override {
    const auto it = values.find(std::string(key));
    if (it == values.end()) return std::nullopt;
    return it->second;
  }
  bool setString(std::string_view key, std::string_view value) override {
    values[std::string(key)] = std::string(value);
    return true;
  }
  bool erase(std::string_view key) override {
    values.erase(std::string(key));
    return true;
  }
  std::map<std::string, std::string> values;
};

bool contains(const std::string& text, std::string_view part) {
  return text.find(part) != std::string::npos;
}

}  // namespace

TEST_CASE("Wi-Fi networks are read from numbered settings slots") {
  MemorySettings settings;
  CHECK(loadWifiNetworks(settings).empty());
  settings.values = {{"wifi_ssid", "Doma"},   {"wifi_pass", "heslo-doma"},
                     {"wifi_ssid3", "Babicka"}, {"wifi_pass3", "heslo-babi"},
                     {"wifi_ssid4", ""},        {"wifi_ssid5", "Otevrena"}};
  const auto networks = loadWifiNetworks(settings);
  REQUIRE(networks.size() == 3);
  CHECK(networks[0].ssid == "Doma");
  CHECK(networks[0].password == "heslo-doma");
  CHECK(networks[1].ssid == "Babicka");
  CHECK(networks[2].ssid == "Otevrena");
  CHECK(networks[2].password.empty());
  CHECK(wifiSsidKey(1) == "wifi_ssid");
  CHECK(wifiPasswordKey(5) == "wifi_pass5");
}

TEST_CASE("the strongest known network in range is chosen") {
  const std::vector<WifiNetwork> known = {{"Doma", "a"}, {"Babicka", "b"}, {"Chata", "c"}};
  CHECK_FALSE(chooseWifiNetwork(known, {}).has_value());
  CHECK_FALSE(chooseWifiNetwork(known, {{"Soused", -40}}).has_value());
  CHECK(chooseWifiNetwork(known, {{"Soused", -30}, {"Babicka", -70}}) == 1);
  CHECK(chooseWifiNetwork(known, {{"Doma", -80}, {"Chata", -55}, {"Doma", -60}}) == 2);
  // Síť, ke které se nepodařilo připojit, se bere až jako poslední možnost.
  CHECK(chooseWifiNetwork(known, {{"Doma", -80}, {"Chata", -55}}, 2) == 0);
  CHECK(chooseWifiNetwork(known, {{"Chata", -55}}, 2) == 2);
}

TEST_CASE("setup password must be 8 to 63 characters") {
  MemorySettings settings;
  CHECK_FALSE(setupPassword(settings).has_value());
  settings.values["setup_pass"] = "kratke";
  CHECK_FALSE(setupPassword(settings).has_value());
  settings.values["setup_pass"] = "morcatko1";
  CHECK(setupPassword(settings) == "morcatko1");
  settings.values["setup_pass"] = std::string(64, 'a');
  CHECK_FALSE(setupPassword(settings).has_value());
}

TEST_CASE("basic auth accepts any user name with the right password") {
  // "morce:morcatko1" a "x:morcatko1" v base64.
  CHECK(checkBasicAuth("Basic bW9yY2U6bW9yY2F0a28x", "morcatko1"));
  CHECK(checkBasicAuth("basic eDptb3JjYXRrbzE=", "morcatko1"));
  CHECK_FALSE(checkBasicAuth("Basic bW9yY2U6bW9yY2F0a28x", "morcatko2"));
  CHECK_FALSE(checkBasicAuth("Basic bW9yY2U6bW9yY2F0a28x", "morcatko"));
  CHECK_FALSE(checkBasicAuth("Basic bW9yY2U6bW9yY2F0a28x", ""));
  CHECK_FALSE(checkBasicAuth("Bearer bW9yY2U6bW9yY2F0a28x", "morcatko1"));
  CHECK_FALSE(checkBasicAuth("Basic !!!", "morcatko1"));
  CHECK_FALSE(checkBasicAuth("Basic bW9yY2F0a28x", "morcatko1"));  // bez dvojtečky
  CHECK_FALSE(checkBasicAuth("", "morcatko1"));
}

TEST_CASE("forms from another origin are refused") {
  CHECK(isSameOrigin("", "morce.local"));
  CHECK(isSameOrigin("http://morce.local", "morce.local"));
  CHECK(isSameOrigin("http://192.168.4.1", "192.168.4.1"));
  CHECK_FALSE(isSameOrigin("https://zla-stranka.example", "morce.local"));
  CHECK_FALSE(isSameOrigin("null", "morce.local"));
  CHECK_FALSE(isSameOrigin("http://morce.local", ""));
}

TEST_CASE("form bodies are URL-decoded") {
  const FormFields fields = parseForm("ssid1=Moje+s%C3%AD%C5%A5&pass1=a%26b%3Dc&volume=&x");
  REQUIRE(fields.size() == 4);
  CHECK(fields[0].first == "ssid1");
  CHECK(fields[0].second == "Moje síť");
  CHECK(fields[1].second == "a&b=c");
  CHECK(fields[2].second.empty());
  CHECK(fields[3].first == "x");
  CHECK(parseForm("").empty());
  CHECK(parseForm("a=100%").front().second == "100%");
}

TEST_CASE("setup page shows settings but never secrets") {
  MemorySettings settings;
  settings.values = {{"wifi_ssid", "Doma <1>"},     {"wifi_pass", "tajne-heslo-wifi"},
                     {"device_token", "gp1.tajny"}, {"setup_pass", "morcatko1"},
                     {"volume", "6"},               {"wake_word", "ahoj"}};
  SetupInfo info;
  info.clientId = "atom-001122334455";
  info.version = "0.1.0";
  info.connectedSsid = "Doma <1>";
  info.ipAddress = "192.168.1.50";
  info.visibleSsids = {"Soused\"s"};
  const std::string html = renderSetupPage(settings, SetupDefaults{}, info);
  CHECK(contains(html, "atom-001122334455"));
  CHECK(contains(html, "192.168.1.50"));
  CHECK(contains(html, "value=\"Doma &lt;1&gt;\""));
  CHECK(contains(html, "Soused&quot;s"));
  CHECK(contains(html, "name=\"volume\" inputmode=\"numeric\" placeholder=\"výchozí 8\" value=\"6\""));
  CHECK(contains(html, "<option value=\"ahoj\" selected>"));
  CHECK(contains(html, "name=\"ssid5\""));
  CHECK_FALSE(contains(html, "tajne-heslo-wifi"));
  CHECK_FALSE(contains(html, "gp1.tajny"));
  CHECK_FALSE(contains(html, "morcatko1"));
  CHECK_FALSE(contains(html, "Doma <1>"));
}

TEST_CASE("a valid form is stored") {
  MemorySettings settings;
  settings.values = {{"wifi_ssid", "Doma"},       {"wifi_pass", "heslo-doma"},
                     {"wifi_ssid2", "Stara"},     {"wifi_pass2", "heslo-stare"},
                     {"device_token", "gp1.puvodni"}, {"setup_pass", "morcatko1"},
                     {"volume", "6"},             {"persona", "babicka"}};
  const auto errors = applySetupForm(
      settings,
      parseForm("ssid1=Doma&pass1=&ssid2=&pass2=&ssid3=Babicka&pass3=heslo-babi&ssid4=Kavarna"
                "&pass4=&volume=&wake_word=ahoj&wake_cutoff=850&persona=&backend_url="
                "wss%3A%2F%2Fmorce.example%2Fws&device_token=&setup_pass="));
  CHECK(errors.empty());
  // Síť 1 beze změny hesla, síť 2 smazaná, síť 3 nová s heslem, síť 4 nová otevřená.
  CHECK(settings.values.at("wifi_pass") == "heslo-doma");
  CHECK(settings.values.count("wifi_ssid2") == 0);
  CHECK(settings.values.count("wifi_pass2") == 0);
  CHECK(settings.values.at("wifi_ssid3") == "Babicka");
  CHECK(settings.values.at("wifi_pass3") == "heslo-babi");
  CHECK(settings.values.at("wifi_ssid4") == "Kavarna");
  CHECK(settings.values.count("wifi_pass4") == 0);
  // Prázdné číslo a osobnost = výchozí; prázdné tajné hodnoty = beze změny.
  CHECK(settings.values.count("volume") == 0);
  CHECK(settings.values.count("persona") == 0);
  CHECK(settings.values.at("wake_word") == "ahoj");
  CHECK(settings.values.at("wake_cutoff") == "850");
  CHECK(settings.values.at("backend_url") == "wss://morce.example/ws");
  CHECK(settings.values.at("device_token") == "gp1.puvodni");
  CHECK(settings.values.at("setup_pass") == "morcatko1");
}

TEST_CASE("renaming a network without a password makes it an open network") {
  MemorySettings settings;
  settings.values = {{"wifi_ssid", "Doma"}, {"wifi_pass", "heslo-doma"}};
  CHECK(applySetupForm(settings, parseForm("ssid1=Jina&pass1=")).empty());
  CHECK(settings.values.at("wifi_ssid") == "Jina");
  CHECK(settings.values.count("wifi_pass") == 0);
}

TEST_CASE("an invalid form changes nothing and lists every problem") {
  MemorySettings settings;
  settings.values = {{"wifi_ssid", "Doma"}, {"volume", "6"}};
  const auto before = settings.values;
  const auto errors = applySetupForm(
      settings, parseForm("ssid1=Nova&pass1=kratke&volume=11&wake_cutoff=abc&wake_word=hej"
                          "&persona=Babi%C4%8Dka&backend_url=http%3A%2F%2Fx&device_token=a+b"
                          "&setup_pass=1234567&silence_ms=1000"));
  CHECK(errors.size() == 8);
  CHECK(settings.values == before);
  CHECK(contains(renderSetupResult(errors), "Neuloženo"));
  CHECK(contains(renderSetupResult({}), "Uloženo"));
}

TEST_CASE("secrets can be replaced from the form") {
  MemorySettings settings;
  CHECK(applySetupForm(settings, parseForm("device_token=gp1.novy&setup_pass=nove-heslo-9"))
            .empty());
  CHECK(settings.values.at("device_token") == "gp1.novy");
  CHECK(setupPassword(settings) == "nove-heslo-9");
}
