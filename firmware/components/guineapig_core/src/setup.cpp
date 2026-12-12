#include "guineapig/setup.hpp"

#include <algorithm>
#include <array>
#include <cstdlib>

namespace guineapig {

namespace {

constexpr std::string_view kSetupPassKey = settings_key::kSetupPassword;

/** Číselné ladicí hodnoty: klíč NVS = název pole formuláře. */
struct NumberField {
  std::string_view key;
  std::string_view label;
  int minimum;
  int maximum;
  std::string_view hint;
};

constexpr std::array<NumberField, 6> kNumberFields = {{
    {settings_key::kVolume, "Hlasitost", 0, 10, "0 = ticho, 9 a 10 mohou zkreslovat"},
    {settings_key::kMicGainDb, "Zesílení mikrofonu (dB)", 0, 42, "kroky po 6"},
    {settings_key::kSpeechThreshold, "Práh řeči (tisíciny)", 5, 100, "vyšší = méně citlivé na ruch"},
    {settings_key::kWakeCutoff, "Práh wake-up slova (tisíciny)", 300, 995,
     "nižší = citlivější, víc falešných spuštění"},
    {settings_key::kSilenceMs, "Ticho, které ukončí promluvu (ms)", 500, 3000, ""},
    {settings_key::kFollowUpMs, "Čekání na další otázku (ms)", 0, 10000, "0 = vypnuto"},
}};

std::string htmlEscape(std::string_view text) {
  std::string out;
  out.reserve(text.size());
  for (const char c : text) {
    switch (c) {
      case '&': out += "&amp;"; break;
      case '<': out += "&lt;"; break;
      case '>': out += "&gt;"; break;
      case '"': out += "&quot;"; break;
      case '\'': out += "&#39;"; break;
      default: out += c;
    }
  }
  return out;
}

int hexValue(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

std::string urlDecode(std::string_view text) {
  std::string out;
  out.reserve(text.size());
  for (std::size_t i = 0; i < text.size(); ++i) {
    const char c = text[i];
    if (c == '+') {
      out += ' ';
    } else if (c == '%' && i + 2 < text.size() && hexValue(text[i + 1]) >= 0 &&
               hexValue(text[i + 2]) >= 0) {
      out += static_cast<char>(hexValue(text[i + 1]) * 16 + hexValue(text[i + 2]));
      i += 2;
    } else {
      out += c;
    }
  }
  return out;
}

std::string trim(std::string_view text) {
  while (!text.empty() && (text.front() == ' ' || text.front() == '\t')) text.remove_prefix(1);
  while (!text.empty() && (text.back() == ' ' || text.back() == '\t' || text.back() == '\r' ||
                           text.back() == '\n')) {
    text.remove_suffix(1);
  }
  return std::string(text);
}

std::optional<std::string> base64Decode(std::string_view text) {
  std::string out;
  uint32_t buffer = 0;
  int bits = 0;
  for (const char c : text) {
    int value = 0;
    if (c >= 'A' && c <= 'Z') value = c - 'A';
    else if (c >= 'a' && c <= 'z') value = c - 'a' + 26;
    else if (c >= '0' && c <= '9') value = c - '0' + 52;
    else if (c == '+') value = 62;
    else if (c == '/') value = 63;
    else if (c == '=') break;
    else return std::nullopt;
    buffer = (buffer << 6) | static_cast<uint32_t>(value);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += static_cast<char>((buffer >> bits) & 0xFF);
    }
  }
  return out;
}

/** Porovnání, jehož doba nezávisí na tom, kde se texty liší. */
bool constantTimeEquals(std::string_view a, std::string_view b) {
  unsigned char diff = a.size() == b.size() ? 0 : 1;
  for (std::size_t i = 0; i < a.size(); ++i) {
    const char other = b.empty() ? '\0' : b[i % b.size()];
    diff = static_cast<unsigned char>(diff | (static_cast<unsigned char>(a[i]) ^
                                              static_cast<unsigned char>(other)));
  }
  return diff == 0;
}

bool hasControlChars(std::string_view text) {
  return std::any_of(text.begin(), text.end(),
                     [](char c) { return static_cast<unsigned char>(c) < 0x20 || c == 0x7F; });
}

std::optional<std::string> field(const FormFields& fields, std::string_view name) {
  for (const auto& [key, value] : fields) {
    if (key == name) return trim(value);
  }
  return std::nullopt;
}

std::string stored(SettingsStore& settings, std::string_view key) {
  return settings.getString(key).value_or("");
}

/** Jedna naplánovaná změna: hodnota, nebo smazání klíče. */
struct Change {
  std::string key;
  std::optional<std::string> value;
};

}  // namespace

std::string wifiSsidKey(int slot) {
  return slot <= 1 ? std::string(settings_key::kWifiSsid)
                   : std::string(settings_key::kWifiSsid) + std::to_string(slot);
}

std::string wifiPasswordKey(int slot) {
  return slot <= 1 ? std::string(settings_key::kWifiPassword)
                   : std::string(settings_key::kWifiPassword) + std::to_string(slot);
}

std::vector<WifiNetwork> loadWifiNetworks(SettingsStore& settings) {
  std::vector<WifiNetwork> networks;
  for (int slot = 1; slot <= kMaxWifiNetworks; ++slot) {
    const std::optional<std::string> ssid = settings.getString(wifiSsidKey(slot));
    if (!ssid || ssid->empty()) continue;
    networks.push_back({*ssid, settings.getString(wifiPasswordKey(slot)).value_or("")});
  }
  return networks;
}

std::optional<std::size_t> chooseWifiNetwork(const std::vector<WifiNetwork>& known,
                                             const std::vector<ScannedNetwork>& scanned,
                                             std::optional<std::size_t> avoid) {
  std::optional<std::size_t> best;
  int bestRssi = 0;
  bool avoidedInRange = false;
  for (std::size_t i = 0; i < known.size(); ++i) {
    for (const ScannedNetwork& seen : scanned) {
      if (seen.ssid != known[i].ssid) continue;
      if (avoid && *avoid == i) {
        avoidedInRange = true;
        continue;
      }
      if (!best || seen.rssi > bestRssi) {
        best = i;
        bestRssi = seen.rssi;
      }
    }
  }
  if (!best && avoidedInRange) return avoid;
  return best;
}

std::optional<std::string> setupPassword(SettingsStore& settings) {
  std::optional<std::string> password = settings.getString(kSetupPassKey);
  if (!password || password->size() < kSetupPasswordMin ||
      password->size() > kSetupPasswordMax) {
    return std::nullopt;
  }
  return password;
}

bool checkBasicAuth(std::string_view authorizationHeader, std::string_view password) {
  constexpr std::string_view prefix = "Basic ";
  if (password.empty() || authorizationHeader.size() <= prefix.size()) return false;
  for (std::size_t i = 0; i < prefix.size(); ++i) {
    const char c = authorizationHeader[i];
    const char lower = (c >= 'A' && c <= 'Z') ? static_cast<char>(c - 'A' + 'a') : c;
    const char expected =
        (prefix[i] >= 'A' && prefix[i] <= 'Z') ? static_cast<char>(prefix[i] - 'A' + 'a')
                                                : prefix[i];
    if (lower != expected) return false;
  }
  const std::optional<std::string> decoded =
      base64Decode(trim(authorizationHeader.substr(prefix.size())));
  if (!decoded) return false;
  const std::size_t colon = decoded->find(':');
  if (colon == std::string::npos) return false;
  return constantTimeEquals(std::string_view(*decoded).substr(colon + 1), password);
}

bool isSameOrigin(std::string_view originHeader, std::string_view hostHeader) {
  if (originHeader.empty()) return true;
  const std::size_t scheme = originHeader.find("://");
  if (scheme == std::string_view::npos || hostHeader.empty()) return false;
  return originHeader.substr(scheme + 3) == hostHeader;
}

FormFields parseForm(std::string_view body) {
  FormFields fields;
  while (!body.empty()) {
    const std::size_t amp = body.find('&');
    const std::string_view pair = body.substr(0, amp);
    body = amp == std::string_view::npos ? std::string_view{} : body.substr(amp + 1);
    if (pair.empty()) continue;
    const std::size_t eq = pair.find('=');
    if (eq == std::string_view::npos) {
      fields.emplace_back(urlDecode(pair), "");
    } else {
      fields.emplace_back(urlDecode(pair.substr(0, eq)), urlDecode(pair.substr(eq + 1)));
    }
  }
  return fields;
}

std::string renderSetupPage(SettingsStore& settings, const SetupDefaults& defaults,
                            const SetupInfo& info) {
  std::string html;
  html.reserve(8192);
  html +=
      "<!doctype html><html lang=\"cs\"><head><meta charset=\"utf-8\">"
      "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
      "<title>Morče – nastavení</title><style>"
      "body{font-family:system-ui,sans-serif;margin:0;padding:16px;max-width:560px;"
      "margin-inline:auto;background:#faf6ef;color:#2b2118}"
      "h1{font-size:1.4rem}h2{font-size:1.1rem;margin-top:1.6rem}"
      "label{display:block;margin-top:.8rem;font-weight:600}"
      "small{display:block;font-weight:400;color:#6b5d4f}"
      "input,select{width:100%;box-sizing:border-box;padding:.6rem;font-size:1rem;"
      "border:1px solid #b9a98f;border-radius:8px;background:#fff;color:inherit}"
      "fieldset{border:1px solid #d8cbb5;border-radius:10px;margin:.8rem 0;padding:.4rem .8rem .9rem}"
      "legend{font-weight:600}"
      "button{margin-top:1.4rem;width:100%;padding:.9rem;font-size:1.05rem;border:0;"
      "border-radius:10px;background:#8a5a2b;color:#fff;font-weight:600}"
      ".info{background:#fff;border:1px solid #d8cbb5;border-radius:10px;padding:.6rem .8rem}"
      "@media(prefers-color-scheme:dark){body{background:#1f1a15;color:#f1e8da}"
      "input,select,.info{background:#2b241d;border-color:#5c4f40}small{color:#b8a995}"
      "fieldset{border-color:#5c4f40}}"
      "</style></head><body><h1>Morče – nastavení</h1><div class=\"info\">";
  html += "Zařízení: " + htmlEscape(info.clientId) + ", firmware " + htmlEscape(info.version) +
          "<br>";
  if (info.connectedSsid.empty()) {
    html += "Wi-Fi: nepřipojeno";
  } else {
    html += "Wi-Fi: " + htmlEscape(info.connectedSsid) + ", adresa " +
            htmlEscape(info.ipAddress);
  }
  if (!info.hotspotSsid.empty()) {
    html += "<br>Vlastní hotspot: " + htmlEscape(info.hotspotSsid);
  }
  html += "</div><form method=\"post\" action=\"/save\">";

  html += "<h2>Wi-Fi sítě</h2><small>Jen 2,4 GHz. Morče se připojí k té známé síti, která je "
          "v dosahu a má nejsilnější signál. Prázdný název síť smaže; prázdné heslo "
          "u nezměněného názvu znamená beze změny.</small><datalist id=\"sites\">";
  for (const std::string& ssid : info.visibleSsids) {
    html += "<option value=\"" + htmlEscape(ssid) + "\">";
  }
  html += "</datalist>";
  for (int slot = 1; slot <= kMaxWifiNetworks; ++slot) {
    const std::string number = std::to_string(slot);
    const std::string ssid = stored(settings, wifiSsidKey(slot));
    html += "<fieldset><legend>Síť " + number + "</legend><label>Název<input name=\"ssid" +
            number + "\" list=\"sites\" maxlength=\"32\" autocapitalize=\"none\" value=\"" +
            htmlEscape(ssid) + "\"></label><label>Heslo<input name=\"pass" + number +
            "\" type=\"password\" maxlength=\"63\" autocomplete=\"off\" placeholder=\"" +
            (ssid.empty() ? "" : "(beze změny)") + "\"></label></fieldset>";
  }

  html += "<h2>Zvuk a poslech</h2>";
  const std::string wakeWord = stored(settings, settings_key::kWakeWord);
  html += "<label>Wake-up slovo<select name=\"wake_word\">";
  const std::array<std::pair<std::string_view, std::string>, 3> wakeOptions = {{
      {"", "výchozí (" + defaults.wakeWord + ")"},
      {"ahoj_morce", "Ahoj morče"},
      {"ahoj", "Ahoj (záloha, víc falešných spuštění)"},
  }};
  for (const auto& [value, label] : wakeOptions) {
    html += "<option value=\"" + std::string(value) + "\"";
    if (wakeWord == value) html += " selected";
    html += ">" + htmlEscape(label) + "</option>";
  }
  html += "</select></label>";
  const std::array<int, 6> fallbacks = {defaults.volume,     defaults.micGainDb,
                                        defaults.speechThreshold, defaults.wakeCutoff,
                                        defaults.silenceMs,  defaults.followUpMs};
  for (std::size_t i = 0; i < kNumberFields.size(); ++i) {
    const NumberField& number = kNumberFields[i];
    std::string placeholder = "výchozí " + std::to_string(fallbacks[i]);
    if (number.key == settings_key::kWakeCutoff) {
      placeholder += " (Ahoj morče), " + std::to_string(defaults.wakeCutoffAhoj) + " (Ahoj)";
    }
    html += "<label>" + std::string(number.label) + "<small>" + std::to_string(number.minimum) +
            " až " + std::to_string(number.maximum) +
            (number.hint.empty() ? "" : ", " + std::string(number.hint)) +
            "</small><input name=\"" + std::string(number.key) +
            "\" inputmode=\"numeric\" placeholder=\"" + placeholder + "\" value=\"" +
            htmlEscape(stored(settings, number.key)) + "\"></label>";
  }
  html += "<label>Osobnost<small>např. babicka; prázdné = výchozí</small><input "
          "name=\"persona\" maxlength=\"32\" autocapitalize=\"none\" value=\"" +
          htmlEscape(stored(settings, settings_key::kPersona)) + "\"></label>";

  html += "<h2>Spojení a přístup</h2>";
  html += "<label>Adresa backendu<small>wss://…/ws</small><input name=\"backend_url\" "
          "autocapitalize=\"none\" maxlength=\"200\" value=\"" +
          htmlEscape(stored(settings, settings_key::kBackendUrl)) + "\"></label>";
  html += "<label>Token zařízení<small>prázdné = beze změny</small><input "
          "name=\"device_token\" type=\"password\" autocomplete=\"off\" maxlength=\"600\" "
          "placeholder=\"" +
          std::string(stored(settings, settings_key::kDeviceToken).empty() ? "(není nastaven)"
                                                                           : "(beze změny)") +
          "\"></label>";
  html += "<label>Heslo nastavení a hotspotu<small>8 až 63 znaků; prázdné = beze "
          "změny</small><input name=\"setup_pass\" type=\"password\" autocomplete=\"off\" "
          "maxlength=\"63\" placeholder=\"(beze změny)\"></label>";
  html += "<button type=\"submit\">Uložit a restartovat morče</button></form></body></html>";
  return html;
}

std::string renderSetupResult(const std::vector<std::string>& errors) {
  std::string html =
      "<!doctype html><html lang=\"cs\"><head><meta charset=\"utf-8\">"
      "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
      "<title>Morče – nastavení</title><style>body{font-family:system-ui,sans-serif;"
      "padding:16px;max-width:560px;margin-inline:auto}</style></head><body>";
  if (errors.empty()) {
    html += "<h1>Uloženo</h1><p>Morče se teď restartuje. Když se změnila Wi-Fi, najdeš ho "
            "za chvíli v nové síti.</p>";
  } else {
    html += "<h1>Neuloženo</h1><p>Nic se nezměnilo. Oprav tyto položky:</p><ul>";
    for (const std::string& error : errors) html += "<li>" + htmlEscape(error) + "</li>";
    html += "</ul><p><a href=\"/\">Zpět na nastavení</a></p>";
  }
  html += "</body></html>";
  return html;
}

std::vector<std::string> applySetupForm(SettingsStore& settings, const FormFields& fields) {
  std::vector<std::string> errors;
  std::vector<Change> changes;

  // Wi-Fi sítě.
  for (int slot = 1; slot <= kMaxWifiNetworks; ++slot) {
    const std::string number = std::to_string(slot);
    const std::optional<std::string> ssid = field(fields, "ssid" + number);
    if (!ssid) continue;  // pole ve formuláři nebylo
    const std::string password = field(fields, "pass" + number).value_or("");
    if (ssid->empty()) {
      changes.push_back({wifiSsidKey(slot), std::nullopt});
      changes.push_back({wifiPasswordKey(slot), std::nullopt});
      continue;
    }
    if (ssid->size() > 32 || hasControlChars(*ssid)) {
      errors.push_back("Síť " + number + ": název může mít nejvýš 32 znaků.");
      continue;
    }
    if (!password.empty() && (password.size() < 8 || password.size() > 63)) {
      errors.push_back("Síť " + number + ": heslo musí mít 8 až 63 znaků.");
      continue;
    }
    const bool renamed = stored(settings, wifiSsidKey(slot)) != *ssid;
    changes.push_back({wifiSsidKey(slot), *ssid});
    if (!password.empty()) {
      changes.push_back({wifiPasswordKey(slot), password});
    } else if (renamed) {
      // Nová síť bez hesla = otevřená síť.
      changes.push_back({wifiPasswordKey(slot), std::nullopt});
    }
  }

  // Číselné hodnoty: prázdné = výchozí.
  for (const NumberField& number : kNumberFields) {
    const std::optional<std::string> text = field(fields, number.key);
    if (!text) continue;
    if (text->empty()) {
      changes.push_back({std::string(number.key), std::nullopt});
      continue;
    }
    char* end = nullptr;
    const long value = std::strtol(text->c_str(), &end, 10);
    if (*end != '\0' || value < number.minimum || value > number.maximum) {
      errors.push_back(std::string(number.label) + ": číslo " + std::to_string(number.minimum) +
                       " až " + std::to_string(number.maximum) + ".");
      continue;
    }
    changes.push_back({std::string(number.key), std::to_string(value)});
  }

  if (const auto wakeWord = field(fields, settings_key::kWakeWord)) {
    if (wakeWord->empty()) {
      changes.push_back({std::string(settings_key::kWakeWord), std::nullopt});
    } else if (*wakeWord == "ahoj_morce" || *wakeWord == "ahoj") {
      changes.push_back({std::string(settings_key::kWakeWord), *wakeWord});
    } else {
      errors.emplace_back("Wake-up slovo: neznámá hodnota.");
    }
  }

  if (const auto persona = field(fields, settings_key::kPersona)) {
    const bool valid = persona->size() <= 32 &&
                       std::all_of(persona->begin(), persona->end(), [](char c) {
                         return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_';
                       });
    if (!valid) {
      errors.emplace_back("Osobnost: jen malá písmena bez diakritiky, číslice a podtržítko.");
    } else if (persona->empty()) {
      changes.push_back({std::string(settings_key::kPersona), std::nullopt});
    } else {
      changes.push_back({std::string(settings_key::kPersona), *persona});
    }
  }

  if (const auto url = field(fields, settings_key::kBackendUrl)) {
    if (url->empty()) {
      changes.push_back({std::string(settings_key::kBackendUrl), std::nullopt});
    } else if (url->size() > 200 || hasControlChars(*url) ||
               (url->rfind("ws://", 0) != 0 && url->rfind("wss://", 0) != 0)) {
      errors.emplace_back("Adresa backendu musí začínat ws:// nebo wss://.");
    } else {
      changes.push_back({std::string(settings_key::kBackendUrl), *url});
    }
  }

  // Tajné hodnoty: prázdné pole = beze změny.
  if (const auto token = field(fields, settings_key::kDeviceToken); token && !token->empty()) {
    if (token->size() > 600 || hasControlChars(*token) ||
        token->find(' ') != std::string::npos) {
      errors.emplace_back("Token zařízení: nejvýš 600 znaků bez mezer.");
    } else {
      changes.push_back({std::string(settings_key::kDeviceToken), *token});
    }
  }
  if (const auto password = field(fields, kSetupPassKey); password && !password->empty()) {
    if (password->size() < kSetupPasswordMin || password->size() > kSetupPasswordMax ||
        hasControlChars(*password)) {
      errors.emplace_back("Heslo nastavení musí mít 8 až 63 znaků.");
    } else {
      changes.push_back({std::string(kSetupPassKey), *password});
    }
  }

  if (!errors.empty()) return errors;
  for (const Change& change : changes) {
    const bool ok = change.value ? settings.setString(change.key, *change.value)
                                 : settings.erase(change.key);
    if (!ok) errors.push_back("Nejde uložit " + change.key + ".");
  }
  return errors;
}

}  // namespace guineapig
