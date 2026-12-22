#include "guineapig/codec.hpp"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <type_traits>
#include <utility>

#include "cJSON.h"
#include "guineapig/update.hpp"

namespace guineapig {

namespace {

// ---------- přísná kontrola JSON (jako JSON.parse) ----------

bool isValidUtf8(std::string_view s) {
  std::size_t i = 0;
  while (i < s.size()) {
    const auto c = static_cast<unsigned char>(s[i]);
    if (c < 0x80) {
      ++i;
      continue;
    }
    std::size_t length = 0;
    uint32_t codePoint = 0;
    if ((c & 0xE0) == 0xC0) {
      length = 2;
      codePoint = c & 0x1F;
    } else if ((c & 0xF0) == 0xE0) {
      length = 3;
      codePoint = c & 0x0F;
    } else if ((c & 0xF8) == 0xF0) {
      length = 4;
      codePoint = c & 0x07;
    } else {
      return false;
    }
    if (i + length > s.size()) return false;
    for (std::size_t k = 1; k < length; ++k) {
      const auto next = static_cast<unsigned char>(s[i + k]);
      if ((next & 0xC0) != 0x80) return false;
      codePoint = (codePoint << 6) | (next & 0x3F);
    }
    const bool overlong = (length == 2 && codePoint < 0x80) ||
                          (length == 3 && codePoint < 0x800) ||
                          (length == 4 && codePoint < 0x10000);
    if (overlong || codePoint > 0x10FFFF || (codePoint >= 0xD800 && codePoint <= 0xDFFF)) {
      return false;
    }
    i += length;
  }
  return true;
}

bool isDigit(char c) { return c >= '0' && c <= '9'; }

bool isNumberChar(char c) {
  return isDigit(c) || c == '-' || c == '+' || c == '.' || c == 'e' || c == 'E';
}

/** -?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)? */
bool isJsonNumber(std::string_view s) {
  std::size_t i = 0;
  const auto digits = [&]() {
    const std::size_t start = i;
    while (i < s.size() && isDigit(s[i])) ++i;
    return i > start;
  };
  if (i < s.size() && s[i] == '-') ++i;
  if (i >= s.size()) return false;
  if (s[i] == '0') {
    ++i;
  } else if (!digits()) {
    return false;
  }
  if (i < s.size() && s[i] == '.') {
    ++i;
    if (!digits()) return false;
  }
  if (i < s.size() && (s[i] == 'e' || s[i] == 'E')) {
    ++i;
    if (i < s.size() && (s[i] == '+' || s[i] == '-')) ++i;
    if (!digits()) return false;
  }
  return i == s.size();
}

/**
 * To, co JSON.parse odmítne a cJSON by přijal: neplatné UTF-8, řídicí znaky, znaky mimo ASCII
 * mimo řetězce, čísla mimo gramatiku JSON. Navíc `\u0000`, který cJSON neumí uložit.
 */
bool isStrictJson(std::string_view raw) {
  if (!isValidUtf8(raw)) return false;
  bool inString = false;
  for (std::size_t i = 0; i < raw.size(); ++i) {
    const auto c = static_cast<unsigned char>(raw[i]);
    if (inString) {
      if (c < 0x20) return false;
      if (c == '\\') {
        if (i + 1 >= raw.size()) return false;
        if (raw[i + 1] == 'u' && raw.substr(i + 2, 4) == "0000") return false;
        ++i;  // escapovaný znak přeskočit; platnost escape sekvence ověří cJSON
      } else if (c == '"') {
        inString = false;
      }
      continue;
    }
    if (c == '"') {
      inString = true;
    } else if (c >= 0x80) {
      return false;
    } else if (c < 0x20 && c != ' ' && c != '\t' && c != '\n' && c != '\r') {
      return false;
    } else if (c == '-' || isDigit(static_cast<char>(c))) {
      const std::size_t start = i;
      while (i < raw.size() && isNumberChar(raw[i])) ++i;
      if (!isJsonNumber(raw.substr(start, i - start))) return false;
      --i;
    }
  }
  return true;
}

struct JsonDeleter {
  void operator()(cJSON* json) const { cJSON_Delete(json); }
};
using JsonPtr = std::unique_ptr<cJSON, JsonDeleter>;

/** Parsuje celý text; smetí za koncem je chyba (JSON.parse). */
JsonPtr parseJson(std::string_view raw) {
  if (!isStrictJson(raw)) return nullptr;
  const std::string text(raw);  // cJSON potřebuje řetězec ukončený nulou
  const char* end = nullptr;
  JsonPtr root(cJSON_ParseWithOpts(text.c_str(), &end, 0));
  if (!root || end == nullptr) return nullptr;
  const char* const last = text.c_str() + text.size();
  while (end < last && (*end == ' ' || *end == '\t' || *end == '\n' || *end == '\r')) ++end;
  if (end != last) return nullptr;
  return root;
}

/** Poslední člen objektu s daným klíčem (JSON.parse: duplicitní klíč přepíše předchozí). */
const cJSON* member(const cJSON* object, const char* key) {
  const cJSON* found = nullptr;
  for (const cJSON* child = object->child; child != nullptr; child = child->next) {
    if (child->string != nullptr && std::strcmp(child->string, key) == 0) found = child;
  }
  return found;
}

// ---------- validace polí (zod schémata z messages.ts) ----------

constexpr double kMaxSafeInteger = 9007199254740991.0;  // Number.MAX_SAFE_INTEGER

enum class Pattern { any, id, localSound };

bool matches(std::string_view text, Pattern pattern) {
  for (const char c : text) {
    const bool lower = c >= 'a' && c <= 'z';
    const bool upper = c >= 'A' && c <= 'Z';
    switch (pattern) {
      case Pattern::any:
        return true;
      case Pattern::id:  // ^[A-Za-z0-9_-]+$
        if (!(lower || upper || isDigit(c) || c == '_' || c == '-')) return false;
        break;
      case Pattern::localSound:  // ^[a-z0-9_]+$
        if (!(lower || isDigit(c) || c == '_')) return false;
        break;
    }
  }
  return true;
}

class Fields {
 public:
  Fields(const cJSON* json, std::string prefix, std::string& error)
      : json_(json), prefix_(std::move(prefix)), error_(error) {}

  bool string(const char* key, std::size_t minLength, std::size_t maxLength, std::string& out,
              Pattern pattern = Pattern::any) {
    const cJSON* item = member(json_, key);
    if (item == nullptr) return fail(key, "required");
    return readString(key, item, minLength, maxLength, out, pattern);
  }

  bool optionalString(const char* key, std::size_t minLength, std::size_t maxLength,
                      std::optional<std::string>& out, Pattern pattern = Pattern::any) {
    const cJSON* item = member(json_, key);
    if (item == nullptr) return true;
    std::string value;
    if (!readString(key, item, minLength, maxLength, value, pattern)) return false;
    out = std::move(value);
    return true;
  }

  bool id(const char* key, std::string& out) { return string(key, 1, 64, out, Pattern::id); }

  bool optionalId(const char* key, std::optional<std::string>& out) {
    const cJSON* item = member(json_, key);
    if (item == nullptr) return true;
    std::string value;
    if (!readString(key, item, 1, 64, value, Pattern::id)) return false;
    out = std::move(value);
    return true;
  }

  template <typename Enum>
  bool enumeration(const char* key, Enum& out) {
    const cJSON* item = member(json_, key);
    if (item == nullptr) return fail(key, "required");
    if (!cJSON_IsString(item)) return fail(key, "expected string");
    if (!parse(item->valuestring, out)) return fail(key, "invalid option");
    return true;
  }

  /** Celé číslo (bezpečné v JavaScriptu) ≥ minimum. */
  bool integer(const char* key, int64_t minimum, int64_t& out) {
    const cJSON* item = member(json_, key);
    if (item == nullptr) return fail(key, "required");
    return readInteger(key, item, minimum, out);
  }

  bool optionalInteger(const char* key, int64_t minimum, std::optional<int64_t>& out,
                       int64_t maximum = INT64_MAX) {
    const cJSON* item = member(json_, key);
    if (item == nullptr) return true;
    int64_t value = 0;
    if (!readInteger(key, item, minimum, value)) return false;
    if (value > maximum) return fail(key, "too large");
    out = value;
    return true;
  }

  bool nonNegativeNumber(const char* key, double& out) {
    const cJSON* item = member(json_, key);
    if (item == nullptr) return fail(key, "required");
    if (!cJSON_IsNumber(item) || !std::isfinite(item->valuedouble)) {
      return fail(key, "expected number");
    }
    if (item->valuedouble < 0) return fail(key, "too small");
    out = item->valuedouble;
    return true;
  }

  bool boolean(const char* key, bool& out) {
    const cJSON* item = member(json_, key);
    if (item == nullptr) return fail(key, "required");
    if (!cJSON_IsBool(item)) return fail(key, "expected boolean");
    out = cJSON_IsTrue(item);
    return true;
  }

  bool optionalBoolean(const char* key, std::optional<bool>& out) {
    const cJSON* item = member(json_, key);
    if (item == nullptr) return true;
    if (!cJSON_IsBool(item)) return fail(key, "expected boolean");
    out = cJSON_IsTrue(item) != 0;
    return true;
  }

  bool numberLiteral(const char* key, double expected) {
    const cJSON* item = member(json_, key);
    if (item == nullptr) return fail(key, "required");
    if (!cJSON_IsNumber(item) || item->valuedouble != expected) return fail(key, "invalid literal");
    return true;
  }

  bool stringLiteral(const char* key, std::string_view expected) {
    const cJSON* item = member(json_, key);
    if (item == nullptr) return fail(key, "required");
    if (!cJSON_IsString(item) || item->valuestring != expected) return fail(key, "invalid literal");
    return true;
  }

  /** Vnořený objekt; nullptr = chybí nebo není objekt (chyba je zapsaná). */
  const cJSON* object(const char* key) {
    const cJSON* item = member(json_, key);
    if (item == nullptr) {
      fail(key, "required");
      return nullptr;
    }
    if (!cJSON_IsObject(item)) {
      fail(key, "expected object");
      return nullptr;
    }
    return item;
  }

  /** Volitelný vnořený objekt: nullptr a true = chybí. */
  bool optionalObject(const char* key, const cJSON*& out) {
    out = member(json_, key);
    if (out == nullptr) return true;
    if (!cJSON_IsObject(out)) {
      out = nullptr;
      return fail(key, "expected object");
    }
    return true;
  }

  /** Volitelný seznam názvů `[a-z0-9_]` po 1–32 znacích. */
  bool optionalNames(const char* key, std::size_t maxCount,
                     std::optional<std::vector<std::string>>& out) {
    const cJSON* list = member(json_, key);
    if (list == nullptr) return true;
    if (!cJSON_IsArray(list)) return fail(key, "expected array");
    std::vector<std::string> names;
    for (const cJSON* item = list->child; item != nullptr; item = item->next) {
      if (names.size() == maxCount) return fail(key, "too many items");
      std::string name;
      if (!readString(key, item, 1, 32, name, Pattern::localSound)) return false;
      names.push_back(std::move(name));
    }
    out = std::move(names);
    return true;
  }

  /** `https://` a dál jen viditelné znaky ASCII bez mezer. */
  bool httpsUrl(const char* key, std::size_t max, std::string& out) {
    constexpr std::string_view scheme = "https://";
    if (!string(key, scheme.size() + 1, max, out)) return false;
    bool valid = out.compare(0, scheme.size(), scheme) == 0;
    for (const char c : out) valid = valid && c >= '!' && c <= '~';
    return valid || fail(key, "invalid format");
  }

  bool firmwareVersion(const char* key, std::string& out) {
    if (!string(key, 1, 32, out)) return false;
    return isFirmwareVersion(out) || fail(key, "invalid format");
  }

  Fields nested(const cJSON* json, const char* key) const {
    return Fields(json, prefix_ + key + ".", error_);
  }

 private:
  bool fail(const char* key, std::string_view what) {
    if (error_.empty()) error_ = prefix_ + key + ": " + std::string(what);
    return false;
  }

  bool readString(const char* key, const cJSON* item, std::size_t minLength,
                  std::size_t maxLength, std::string& out, Pattern pattern) {
    if (!cJSON_IsString(item)) return fail(key, "expected string");
    const std::string_view value(item->valuestring);
    const std::size_t length = codePointLength(value);
    if (length < minLength) return fail(key, "too short");
    if (length > maxLength) return fail(key, "too long");
    if (!matches(value, pattern)) return fail(key, "invalid format");
    out.assign(value.data(), value.size());
    return true;
  }

  bool readInteger(const char* key, const cJSON* item, int64_t minimum, int64_t& out) {
    if (!cJSON_IsNumber(item) || !std::isfinite(item->valuedouble)) {
      return fail(key, "expected number");
    }
    const double value = item->valuedouble;
    if (std::floor(value) != value || std::fabs(value) > kMaxSafeInteger) {
      return fail(key, "expected integer");
    }
    if (value < static_cast<double>(minimum)) return fail(key, "too small");
    out = static_cast<int64_t>(value);
    return true;
  }

  const cJSON* json_;
  std::string prefix_;
  std::string& error_;
};

// ---------- klient → backend ----------

/** Identifikátor osobnosti má stejný tvar jako název lokálního zvuku: 1–32 znaků [a-z0-9_]. */
bool readPersona(Fields& f, std::optional<std::string>& out) {
  return f.optionalString("persona", 1, 32, out, Pattern::localSound);
}

bool readFailedUpdate(Fields& f, std::optional<FailedUpdate>& out) {
  const cJSON* json = nullptr;
  if (!f.optionalObject("failedUpdate", json)) return false;
  if (json == nullptr) return true;
  Fields u = f.nested(json, "failedUpdate");
  FailedUpdate update;
  if (!u.id("updateId", update.updateId) || !u.firmwareVersion("version", update.version) ||
      !u.enumeration("reason", update.reason)) {
    return false;
  }
  out = std::move(update);
  return true;
}

bool readHello(Fields& f, HelloMessage& m) {
  if (!f.integer("protocol", 1, m.protocol)) return false;
  const cJSON* client = f.object("client");
  if (client == nullptr) return false;
  Fields c = f.nested(client, "client");
  return c.enumeration("kind", m.client.kind) && c.id("id", m.client.id) &&
         c.string("version", 1, 32, m.client.version) &&
         f.optionalString("token", 1, 2048, m.token) && readPersona(f, m.persona) &&
         f.optionalNames("capabilities", 16, m.capabilities) && readFailedUpdate(f, m.failedUpdate);
}

bool readAudioStart(Fields& f, AudioStartMessage& m) {
  return f.id("exchangeId", m.exchangeId) && f.enumeration("trigger", m.trigger) &&
         f.optionalBoolean("simulated", m.simulated);
}

bool readAudioEnd(Fields& f, AudioEndMessage& m) {
  return f.id("exchangeId", m.exchangeId) && f.enumeration("reason", m.reason);
}

bool readCancel(Fields& f, CancelMessage& m) {
  return f.id("exchangeId", m.exchangeId) && f.enumeration("reason", m.reason);
}

template <typename PingLike>
bool readPing(Fields& f, PingLike& m) {
  return f.integer("id", 0, m.id) && f.nonNegativeNumber("t", m.t);
}

// ---------- backend → klient ----------

bool readLimits(Fields& f, Limits& l) {
  return f.integer("helloTimeoutMs", 1, l.helloTimeoutMs) &&
         f.integer("maxUtteranceMs", 1, l.maxUtteranceMs) &&
         f.integer("minUtteranceMs", 0, l.minUtteranceMs) &&
         f.integer("audioIdleTimeoutMs", 1, l.audioIdleTimeoutMs) &&
         f.integer("processingTimeoutMs", 1, l.processingTimeoutMs) &&
         f.integer("maxResponseMs", 1, l.maxResponseMs) &&
         f.integer("pingIntervalMs", 1, l.pingIntervalMs) &&
         f.integer("connectionTimeoutMs", 1, l.connectionTimeoutMs) &&
         f.integer("maxExchangesPerMinute", 1, l.maxExchangesPerMinute) &&
         f.integer("maxJsonBytes", 1, l.maxJsonBytes) &&
         f.integer("maxBinaryBytes", 1, l.maxBinaryBytes);
}

bool readWelcome(Fields& f, WelcomeMessage& m) {
  if (!f.numberLiteral("protocol", kProtocolVersion)) return false;
  m.protocol = kProtocolVersion;
  if (!f.id("sessionId", m.sessionId) || !f.enumeration("mode", m.mode) ||
      !f.string("serverVersion", 1, 32, m.serverVersion)) {
    return false;
  }
  const cJSON* audio = f.object("audio");
  if (audio == nullptr) return false;
  Fields a = f.nested(audio, "audio");
  if (!a.stringLiteral("format", kAudioFormatName) ||
      !a.numberLiteral("sampleRate", kAudioSampleRate) ||
      !a.numberLiteral("channels", kAudioChannels)) {
    return false;
  }
  const cJSON* limits = f.object("limits");
  if (limits == nullptr) return false;
  Fields l = f.nested(limits, "limits");
  return readLimits(l, m.limits);
}

bool readTextMessage(Fields& f, std::string& exchangeId, std::string& text) {
  return f.id("exchangeId", exchangeId) && f.string("text", 0, 4000, text);
}

bool readPlayLocalSound(Fields& f, PlayLocalSoundMessage& m) {
  return f.id("exchangeId", m.exchangeId) &&
         f.string("sound", 1, 32, m.sound, Pattern::localSound) &&
         f.optionalInteger("volume", 0, m.volume, kMaxVolumeLevel);
}

bool readPlayRadio(Fields& f, PlayRadioMessage& m) {
  return f.id("exchangeId", m.exchangeId) && f.string("name", 1, 64, m.name) &&
         f.httpsUrl("url", 512, m.url);
}

bool readResponseEnd(Fields& f, ResponseEndMessage& m) {
  if (!f.id("exchangeId", m.exchangeId) || !f.enumeration("reason", m.reason) ||
      !f.optionalString("text", 0, 4000, m.text)) {
    return false;
  }
  const cJSON* metrics = nullptr;
  if (!f.optionalObject("metrics", metrics)) return false;
  if (metrics == nullptr) return true;
  Fields x = f.nested(metrics, "metrics");
  Metrics out;
  if (!x.optionalInteger("sttMs", 0, out.sttMs) || !x.optionalInteger("llmMs", 0, out.llmMs) ||
      !x.optionalInteger("ttsMs", 0, out.ttsMs) ||
      !x.optionalInteger("firstAudioMs", 0, out.firstAudioMs) ||
      !x.optionalInteger("totalMs", 0, out.totalMs) ||
      !x.optionalInteger("responseAudioMs", 0, out.responseAudioMs)) {
    return false;
  }
  m.metrics = out;
  return true;
}

bool readFirmwareUpdate(Fields& f, FirmwareUpdateMessage& m) {
  return f.id("updateId", m.updateId) && f.firmwareVersion("version", m.version);
}

bool readError(Fields& f, ErrorMessage& m) {
  return f.enumeration("code", m.code) && f.string("message", 0, 500, m.message) &&
         f.boolean("fatal", m.fatal) && f.optionalId("exchangeId", m.exchangeId);
}

template <typename Variant, typename Message, typename Reader>
DecodeResult<Variant> readAs(Fields& fields, std::string& error, Reader reader) {
  Message message;
  if (!reader(fields, message)) return {std::nullopt, error};
  return {Variant(std::move(message)), {}};
}

template <typename Variant>
DecodeResult<Variant> fail(std::string error) {
  return {std::nullopt, std::move(error)};
}

/** Kroky před validací schématu, společné pro oba směry. */
template <typename Variant, typename Dispatch>
DecodeResult<Variant> decode(std::string_view raw, int64_t maxBytes, Dispatch dispatch) {
  if (static_cast<int64_t>(raw.size()) > maxBytes) {
    return fail<Variant>("message larger than " + std::to_string(maxBytes) + " bytes");
  }
  const JsonPtr root = parseJson(raw);
  if (!root) return fail<Variant>("not valid JSON");
  if (!cJSON_IsObject(root.get())) return fail<Variant>("message must be a JSON object");
  const cJSON* type = member(root.get(), "type");
  if (type == nullptr || !cJSON_IsString(type)) return fail<Variant>("type: invalid input");
  std::string error;
  Fields fields(root.get(), "", error);
  return dispatch(std::string_view(type->valuestring), fields, error);
}

// ---------- kódování ----------

/** Číslo jako v JSON.stringify: celá čísla bez exponentu, jinak nejkratší přesný zápis. */
std::string formatNumber(double value) {
  if (!std::isfinite(value)) return "null";
  if (std::floor(value) == value && std::fabs(value) <= kMaxSafeInteger) {
    return std::to_string(static_cast<long long>(value));
  }
  char buffer[32];
  for (int precision = 15; precision <= 17; ++precision) {
    std::snprintf(buffer, sizeof buffer, "%.*g", precision, value);
    if (std::strtod(buffer, nullptr) == value) break;
  }
  return buffer;
}

class Writer {
 public:
  Writer() : root_(cJSON_CreateObject()) {}
  explicit Writer(cJSON* object) : root_(object), owned_(false) {}
  Writer(const Writer&) = delete;
  Writer& operator=(const Writer&) = delete;
  ~Writer() {
    if (owned_) cJSON_Delete(root_);
  }

  Writer& str(const char* key, std::string_view value) {
    cJSON_AddStringToObject(root_, key, std::string(value).c_str());
    return *this;
  }
  Writer& num(const char* key, double value) {
    cJSON_AddRawToObject(root_, key, formatNumber(value).c_str());
    return *this;
  }
  Writer& boolean(const char* key, bool value) {
    cJSON_AddBoolToObject(root_, key, value ? 1 : 0);
    return *this;
  }
  Writer& names(const char* key, const std::vector<std::string>& values) {
    cJSON* list = cJSON_AddArrayToObject(root_, key);
    for (const std::string& value : values) {
      cJSON_AddItemToArray(list, cJSON_CreateString(value.c_str()));
    }
    return *this;
  }
  Writer object(const char* key) { return Writer(cJSON_AddObjectToObject(root_, key)); }

  std::string print() const {
    char* printed = cJSON_PrintUnformatted(root_);
    if (printed == nullptr) return {};
    std::string out(printed);
    cJSON_free(printed);
    return out;
  }

 private:
  cJSON* root_;
  bool owned_ = true;
};

void write(Writer& w, const HelloMessage& m) {
  w.str("type", "hello").num("protocol", static_cast<double>(m.protocol));
  w.object("client")
      .str("kind", nameOf(m.client.kind))
      .str("id", m.client.id)
      .str("version", m.client.version);
  if (m.token) w.str("token", *m.token);
  if (m.persona) w.str("persona", *m.persona);
  if (m.capabilities) w.names("capabilities", *m.capabilities);
  if (m.failedUpdate) {
    w.object("failedUpdate")
        .str("updateId", m.failedUpdate->updateId)
        .str("version", m.failedUpdate->version)
        .str("reason", nameOf(m.failedUpdate->reason));
  }
}

void write(Writer& w, const AudioStartMessage& m) {
  w.str("type", "audio_start").str("exchangeId", m.exchangeId).str("trigger", nameOf(m.trigger));
  if (m.simulated) w.boolean("simulated", *m.simulated);
}

void write(Writer& w, const AudioEndMessage& m) {
  w.str("type", "audio_end").str("exchangeId", m.exchangeId).str("reason", nameOf(m.reason));
}

void write(Writer& w, const CancelMessage& m) {
  w.str("type", "cancel").str("exchangeId", m.exchangeId).str("reason", nameOf(m.reason));
}

void write(Writer& w, const PingMessage& m) {
  w.str("type", "ping").num("id", static_cast<double>(m.id)).num("t", m.t);
}

void write(Writer& w, const PongMessage& m) {
  w.str("type", "pong").num("id", static_cast<double>(m.id)).num("t", m.t);
}

void write(Writer& w, const WelcomeMessage& m) {
  w.str("type", "welcome")
      .num("protocol", static_cast<double>(m.protocol))
      .str("sessionId", m.sessionId)
      .str("mode", nameOf(m.mode))
      .str("serverVersion", m.serverVersion);
  w.object("audio")
      .str("format", kAudioFormatName)
      .num("sampleRate", kAudioSampleRate)
      .num("channels", kAudioChannels);
  const Limits& l = m.limits;
  w.object("limits")
      .num("helloTimeoutMs", static_cast<double>(l.helloTimeoutMs))
      .num("maxUtteranceMs", static_cast<double>(l.maxUtteranceMs))
      .num("minUtteranceMs", static_cast<double>(l.minUtteranceMs))
      .num("audioIdleTimeoutMs", static_cast<double>(l.audioIdleTimeoutMs))
      .num("processingTimeoutMs", static_cast<double>(l.processingTimeoutMs))
      .num("maxResponseMs", static_cast<double>(l.maxResponseMs))
      .num("pingIntervalMs", static_cast<double>(l.pingIntervalMs))
      .num("connectionTimeoutMs", static_cast<double>(l.connectionTimeoutMs))
      .num("maxExchangesPerMinute", static_cast<double>(l.maxExchangesPerMinute))
      .num("maxJsonBytes", static_cast<double>(l.maxJsonBytes))
      .num("maxBinaryBytes", static_cast<double>(l.maxBinaryBytes));
}

void write(Writer& w, const TranscriptMessage& m) {
  w.str("type", "transcript").str("exchangeId", m.exchangeId).str("text", m.text);
}

void write(Writer& w, const ResponseStartMessage& m) {
  w.str("type", "response_start").str("exchangeId", m.exchangeId).str("text", m.text);
  if (m.persona) w.str("persona", *m.persona);
}

void write(Writer& w, const PlayLocalSoundMessage& m) {
  w.str("type", "play_local_sound").str("exchangeId", m.exchangeId).str("sound", m.sound);
  if (m.volume) w.num("volume", static_cast<double>(*m.volume));
}

void write(Writer& w, const ResponseEndMessage& m) {
  w.str("type", "response_end").str("exchangeId", m.exchangeId).str("reason", nameOf(m.reason));
  if (m.text) w.str("text", *m.text);
  if (!m.metrics) return;
  Writer metrics = w.object("metrics");
  const auto put = [&metrics](const char* key, const std::optional<int64_t>& value) {
    if (value) metrics.num(key, static_cast<double>(*value));
  };
  put("sttMs", m.metrics->sttMs);
  put("llmMs", m.metrics->llmMs);
  put("ttsMs", m.metrics->ttsMs);
  put("firstAudioMs", m.metrics->firstAudioMs);
  put("totalMs", m.metrics->totalMs);
  put("responseAudioMs", m.metrics->responseAudioMs);
}

void write(Writer& w, const PlayRadioMessage& m) {
  w.str("type", "play_radio")
      .str("exchangeId", m.exchangeId)
      .str("name", m.name)
      .str("url", m.url);
}

void write(Writer& w, const FirmwareUpdateMessage& m) {
  w.str("type", "firmware_update").str("updateId", m.updateId).str("version", m.version);
}

void write(Writer& w, const ErrorMessage& m) {
  w.str("type", "error")
      .str("code", nameOf(m.code))
      .str("message", m.message)
      .boolean("fatal", m.fatal);
  if (m.exchangeId) w.str("exchangeId", *m.exchangeId);
}

template <typename Variant>
std::string encode(const Variant& message) {
  Writer writer;
  std::visit([&writer](const auto& m) { write(writer, m); }, message);
  return writer.print();
}

}  // namespace

std::size_t codePointLength(std::string_view utf8) {
  std::size_t count = 0;
  for (const char c : utf8) {
    if ((static_cast<unsigned char>(c) & 0xC0) != 0x80) ++count;
  }
  return count;
}

DecodeResult<ClientMessage> decodeClientMessage(std::string_view raw, int64_t maxBytes) {
  using V = ClientMessage;
  return decode<V>(raw, maxBytes,
                   [](std::string_view type, Fields& f, std::string& error) -> DecodeResult<V> {
                     if (type == "hello") return readAs<V, HelloMessage>(f, error, readHello);
                     if (type == "audio_start") {
                       return readAs<V, AudioStartMessage>(f, error, readAudioStart);
                     }
                     if (type == "audio_end") {
                       return readAs<V, AudioEndMessage>(f, error, readAudioEnd);
                     }
                     if (type == "cancel") return readAs<V, CancelMessage>(f, error, readCancel);
                     if (type == "ping") {
                       return readAs<V, PingMessage>(f, error, readPing<PingMessage>);
                     }
                     if (type == "pong") {
                       return readAs<V, PongMessage>(f, error, readPing<PongMessage>);
                     }
                     return fail<V>("type: unknown message type");
                   });
}

DecodeResult<ServerMessage> decodeServerMessage(std::string_view raw, int64_t maxBytes) {
  using V = ServerMessage;
  return decode<V>(
      raw, maxBytes, [](std::string_view type, Fields& f, std::string& error) -> DecodeResult<V> {
        if (type == "welcome") return readAs<V, WelcomeMessage>(f, error, readWelcome);
        if (type == "transcript") {
          return readAs<V, TranscriptMessage>(f, error, [](Fields& x, TranscriptMessage& m) {
            return readTextMessage(x, m.exchangeId, m.text);
          });
        }
        if (type == "response_start") {
          return readAs<V, ResponseStartMessage>(f, error, [](Fields& x, ResponseStartMessage& m) {
            return readTextMessage(x, m.exchangeId, m.text) && readPersona(x, m.persona);
          });
        }
        if (type == "play_local_sound") {
          return readAs<V, PlayLocalSoundMessage>(f, error, readPlayLocalSound);
        }
        if (type == "play_radio") {
          return readAs<V, PlayRadioMessage>(f, error, readPlayRadio);
        }
        if (type == "response_end") {
          return readAs<V, ResponseEndMessage>(f, error, readResponseEnd);
        }
        if (type == "firmware_update") {
          return readAs<V, FirmwareUpdateMessage>(f, error, readFirmwareUpdate);
        }
        if (type == "error") return readAs<V, ErrorMessage>(f, error, readError);
        if (type == "ping") return readAs<V, PingMessage>(f, error, readPing<PingMessage>);
        if (type == "pong") return readAs<V, PongMessage>(f, error, readPing<PongMessage>);
        return fail<V>("type: unknown message type");
      });
}

std::string encodeMessage(const ClientMessage& message) { return encode(message); }
std::string encodeMessage(const ServerMessage& message) { return encode(message); }

}  // namespace guineapig
