// Kodek protokolu proti packages/protocol/fixtures/messages.*.json a konverzacím
// (stejná pravidla jako packages/protocol/test/messages.test.ts).
#include <doctest/doctest.h>

#include <string>

#include "guineapig/codec.hpp"
#include "support.hpp"

using namespace guineapig;

namespace {

/** Zakóduje zprávu dekódovanou ze `raw` (prázdné při chybě). */
std::string reencode(const std::string& direction, const std::string& raw) {
  if (direction == "client") {
    const auto decoded = decodeClientMessage(raw);
    return decoded.ok() ? encodeMessage(*decoded.message) : std::string();
  }
  const auto decoded = decodeServerMessage(raw);
  return decoded.ok() ? encodeMessage(*decoded.message) : std::string();
}

std::string str(const cJSON* json, const char* key) {
  const cJSON* item = cJSON_GetObjectItemCaseSensitive(json, key);
  return cJSON_IsString(item) ? item->valuestring : "";
}

}  // namespace

TEST_CASE("valid message fixtures decode, keep known fields and round-trip") {
  const test::Json fixtures = test::readJson(test::fixturesDir() + "/messages.valid.json");
  REQUIRE(cJSON_IsArray(fixtures.get()));
  int count = 0;
  const cJSON* fixture = nullptr;
  cJSON_ArrayForEach(fixture, fixtures.get()) {
    ++count;
    const std::string name = str(fixture, "name");
    const std::string direction = str(fixture, "direction");
    const cJSON* message = cJSON_GetObjectItemCaseSensitive(fixture, "message");
    INFO(name);
    REQUIRE(cJSON_IsObject(message));

    const std::string raw = test::print(message);
    if (direction == "client") {
      const auto decoded = decodeClientMessage(raw);
      CHECK_MESSAGE(decoded.ok(), decoded.error);
    } else {
      const auto decoded = decodeServerMessage(raw);
      CHECK_MESSAGE(decoded.ok(), decoded.error);
    }

    // Neznámá pole se zahazují, známá zůstávají beze změny.
    const std::string encoded = reencode(direction, raw);
    REQUIRE_FALSE(encoded.empty());
    const test::Json known(cJSON_Duplicate(message, 1));
    cJSON_DeleteItemFromObjectCaseSensitive(known.get(), "future");
    const test::Json reparsed(cJSON_Parse(encoded.c_str()));
    CHECK_MESSAGE(cJSON_Compare(reparsed.get(), known.get(), 1),
                  encoded << " != " << test::print(known.get()));

    // Znovu zakódovaná zpráva projde stejně.
    CHECK(reencode(direction, encoded) == encoded);
  }
  CHECK(count >= 20);
}

TEST_CASE("invalid message fixtures are rejected with a reason") {
  const test::Json fixtures = test::readJson(test::fixturesDir() + "/messages.invalid.json");
  REQUIRE(cJSON_IsArray(fixtures.get()));
  int count = 0;
  const cJSON* fixture = nullptr;
  cJSON_ArrayForEach(fixture, fixtures.get()) {
    ++count;
    const std::string direction = str(fixture, "direction");
    const std::string raw = str(fixture, "raw");
    INFO(str(fixture, "name") << ": " << raw);
    if (direction == "client") {
      const auto decoded = decodeClientMessage(raw);
      CHECK_FALSE(decoded.ok());
      CHECK_FALSE(decoded.error.empty());
    } else {
      const auto decoded = decodeServerMessage(raw);
      CHECK_FALSE(decoded.ok());
      CHECK_FALSE(decoded.error.empty());
    }
  }
  CHECK(count >= 20);
}

TEST_CASE("client messages in conversation fixtures are valid") {
  const std::string dir = test::fixturesDir() + "/conversations/";
  const std::vector<std::string> files = test::jsonFiles(dir);
  REQUIRE_FALSE(files.empty());
  for (const std::string& file : files) {
    const test::Json conversation = test::readJson(dir + file);
    REQUIRE(conversation);
    const cJSON* step = nullptr;
    cJSON_ArrayForEach(step, cJSON_GetObjectItemCaseSensitive(conversation.get(), "steps")) {
      const cJSON* message = cJSON_GetObjectItemCaseSensitive(step, "message");
      if (str(step, "from") != "client" || message == nullptr) continue;
      INFO(file << ": " << test::print(message));
      CHECK(decodeClientMessage(test::print(message)).ok());
    }
  }
}

TEST_CASE("size limit counts UTF-8 bytes") {
  const std::string padding(static_cast<std::size_t>(kDefaultLimits.maxJsonBytes), 'x');
  const std::string big =
      R"({"type":"cancel","exchangeId":"a1","reason":"button","padding":")" + padding + "\"}";
  const auto result = decodeClientMessage(big);
  CHECK_FALSE(result.ok());
  CHECK(result.error == "message larger than 8192 bytes");

  // „ř“ má v UTF-8 dva bajty.
  std::string text;
  for (int i = 0; i < 60; ++i) text += "ř";
  const std::string raw = R"({"type":"transcript","exchangeId":"a1","text":")" + text + "\"}";
  const auto characters = static_cast<int64_t>(raw.size()) - 60;  // délka v JS (UTF-16)
  CHECK_FALSE(decodeServerMessage(raw, characters).ok());
  CHECK(decodeServerMessage(raw, characters + 60).ok());
}

TEST_CASE("client and server sets are disjoint where expected") {
  CHECK_FALSE(decodeClientMessage(
                  R"({"type":"welcome","protocol":1,"sessionId":"s","mode":"mock","serverVersion":"1"})")
                  .ok());
  CHECK_FALSE(decodeServerMessage(
                  R"({"type":"hello","protocol":1,"client":{"kind":"device","id":"a","version":"1"}})")
                  .ok());
  CHECK(decodeClientMessage(R"({"type":"ping","id":1,"t":5})").ok());
  CHECK(decodeServerMessage(R"({"type":"ping","id":1,"t":5})").ok());
}

TEST_CASE("encoding matches JSON.stringify for typical messages") {
  PongMessage pong;
  pong.id = 1;
  pong.t = 5;
  CHECK(encodeMessage(ServerMessage(pong)) == R"({"type":"pong","id":1,"t":5})");

  PingMessage ping;
  ping.id = 7;
  ping.t = 1765020000000.0;
  CHECK(encodeMessage(ClientMessage(ping)) == R"({"type":"ping","id":7,"t":1765020000000})");
  ping.t = 120034.5;
  CHECK(encodeMessage(ClientMessage(ping)) == R"({"type":"ping","id":7,"t":120034.5})");

  AudioStartMessage start;
  start.exchangeId = "a1";
  start.trigger = AudioTrigger::wake_word;
  CHECK(encodeMessage(ClientMessage(start)) ==
        R"({"type":"audio_start","exchangeId":"a1","trigger":"wake_word"})");
  start.simulated = true;
  CHECK(encodeMessage(ClientMessage(start)) ==
        R"({"type":"audio_start","exchangeId":"a1","trigger":"wake_word","simulated":true})");

  HelloMessage hello;
  hello.client = {ClientKind::device, "atom_01", "0.1.0"};
  CHECK(encodeMessage(ClientMessage(hello)) ==
        R"({"type":"hello","protocol":1,"client":{"kind":"device","id":"atom_01","version":"0.1.0"}})");
}

TEST_CASE("JSON is parsed as strictly as JSON.parse") {
  // Platné varianty.
  CHECK(decodeClientMessage(" \t\r\n{\"type\":\"ping\",\"id\":1,\"t\":0}\n").ok());
  CHECK(decodeClientMessage(R"({"type":"ping","id":1,"t":1.5e3})").ok());
  CHECK(decodeClientMessage(R"({"type":"ping","id":1e2,"t":-0})").ok());
  // Neplatný JSON, který by cJSON sám přijal.
  CHECK_FALSE(decodeClientMessage(R"({"type":"ping","id":01,"t":0})").ok());
  CHECK_FALSE(decodeClientMessage(R"({"type":"ping","id":1.,"t":0})").ok());
  CHECK_FALSE(decodeClientMessage(R"({"type":"ping","id":1,"t":-.5})").ok());
  CHECK_FALSE(decodeClientMessage(R"({"type":"ping","id":1,"t":0} x)").ok());
  CHECK_FALSE(decodeClientMessage(R"({"type":"ping","id":1,"t":0}{})").ok());
  CHECK_FALSE(decodeClientMessage("{\"type\":\"ping\",\"id\":1,\"t\":0}\x01").ok());
  CHECK_FALSE(decodeServerMessage("{\"type\":\"transcript\",\"exchangeId\":\"a\",\"text\":\"a\tb\"}")
                  .ok());
  CHECK_FALSE(decodeClientMessage("\xEF\xBB\xBF{\"type\":\"ping\",\"id\":1,\"t\":0}").ok());
  CHECK_FALSE(decodeServerMessage("{\"type\":\"transcript\",\"exchangeId\":\"a\",\"text\":\"\xC3\"}")
                  .ok());
  CHECK_FALSE(decodeClientMessage(R"({"type":"ping","id":1,"t":1e400})").ok());
  CHECK_FALSE(decodeClientMessage(R"({"type":"ping","id":1,"t":0,})").ok());
  // Prázdný vstup a jiné typy než objekt.
  CHECK(decodeClientMessage("").error == "not valid JSON");
  CHECK(decodeClientMessage("\"ping\"").error == "message must be a JSON object");
}

TEST_CASE("field rules follow the zod schemas") {
  // Duplicitní klíč: platí poslední (JSON.parse).
  CHECK(decodeClientMessage(R"({"type":"dance","type":"ping","id":1,"t":0})").ok());
  CHECK_FALSE(decodeClientMessage(R"({"type":"ping","type":"dance","id":1,"t":0})").ok());
  // Klíče rozlišují velikost písmen.
  CHECK_FALSE(decodeClientMessage(R"({"Type":"ping","id":1,"t":0})").ok());
  // Volitelné pole s null je chyba, celá čísla jen bezpečná v JS.
  CHECK_FALSE(decodeClientMessage(
                  R"({"type":"audio_start","exchangeId":"a","trigger":"button","simulated":null})")
                  .ok());
  CHECK(decodeClientMessage(R"({"type":"ping","id":9007199254740991,"t":0})").ok());
  CHECK_FALSE(decodeClientMessage(R"({"type":"ping","id":9007199254740992,"t":0})").ok());
  // hello.protocol: libovolné kladné celé číslo (backend pak odpoví unsupported_protocol).
  CHECK(decodeClientMessage(
            R"({"type":"hello","protocol":2,"client":{"kind":"device","id":"a","version":"1"}})")
            .ok());
  CHECK_FALSE(decodeClientMessage(
                  R"({"type":"hello","protocol":0,"client":{"kind":"device","id":"a","version":"1"}})")
                  .ok());
  // Délka řetězce v kódových bodech (zod 4): 32 emoji je platná verze, 33 ne.
  std::string emoji32;
  for (int i = 0; i < 32; ++i) emoji32 += "\xF0\x9F\x98\x80";
  CHECK(codePointLength(emoji32) == 32);
  const auto hello = [](const std::string& version) {
    return R"({"type":"hello","protocol":1,"client":{"kind":"device","id":"a","version":")" +
           version + "\"}}";
  };
  CHECK(decodeClientMessage(hello(emoji32)).ok());
  CHECK_FALSE(decodeClientMessage(hello(emoji32 + "x")).ok());
  CHECK_FALSE(decodeClientMessage(hello("")).ok());
  // Neznámý lokální zvuk je platný (klient ho nahradí squeak), velká písmena ne.
  CHECK(decodeServerMessage(R"({"type":"play_local_sound","exchangeId":"a","sound":"meow_2"})").ok());
  CHECK_FALSE(decodeServerMessage(R"({"type":"play_local_sound","exchangeId":"a","sound":"Meow"})")
                  .ok());
  // Hlasitost u lokálního zvuku: celé číslo 0–10.
  const auto loud = decodeServerMessage(
      R"({"type":"play_local_sound","exchangeId":"a","sound":"squeak","volume":10})");
  REQUIRE(loud.ok());
  CHECK(std::get<PlayLocalSoundMessage>(*loud.message).volume == 10);
  CHECK_FALSE(decodeServerMessage(
                  R"({"type":"play_local_sound","exchangeId":"a","sound":"squeak","volume":11})")
                  .ok());
  // Osobnost: 1–32 znaků [a-z0-9_]; response_end může nést celý text odpovědi.
  const auto persona = decodeServerMessage(
      R"({"type":"response_start","exchangeId":"a","text":"Ahoj","persona":"babicka"})");
  REQUIRE(persona.ok());
  CHECK(std::get<ResponseStartMessage>(*persona.message).persona == "babicka");
  CHECK_FALSE(decodeServerMessage(
                  R"({"type":"response_start","exchangeId":"a","text":"Ahoj","persona":"Babi"})")
                  .ok());
  const auto full = decodeServerMessage(
      R"({"type":"response_end","exchangeId":"a","reason":"completed","text":"Celá odpověď."})");
  REQUIRE(full.ok());
  CHECK(std::get<ResponseEndMessage>(*full.message).text == "Celá odpověď.");
  // welcome.protocol je literál 1.
  CHECK_FALSE(decodeServerMessage(
                  R"({"type":"welcome","protocol":2,"sessionId":"s","mode":"mock","serverVersion":"1","audio":{"format":"pcm_s16le","sampleRate":16000,"channels":1},"limits":{}})")
                  .ok());
}

TEST_CASE("decoded welcome carries limits") {
  const std::string raw =
      R"({"type":"welcome","protocol":1,"sessionId":"s_1","mode":"live","serverVersion":"2.0.0",)"
      R"("audio":{"format":"pcm_s16le","sampleRate":16000,"channels":1},)"
      R"("limits":{"helloTimeoutMs":5000,"maxUtteranceMs":9000,"minUtteranceMs":0,)"
      R"("audioIdleTimeoutMs":5000,"processingTimeoutMs":20000,"maxResponseMs":30000,)"
      R"("pingIntervalMs":15000,"connectionTimeoutMs":45000,"maxExchangesPerMinute":10,)"
      R"("maxJsonBytes":8192,"maxBinaryBytes":16384}})";
  const auto decoded = decodeServerMessage(raw);
  REQUIRE(decoded.ok());
  const auto* welcome = std::get_if<WelcomeMessage>(&*decoded.message);
  REQUIRE(welcome != nullptr);
  CHECK(welcome->mode == ServerMode::live);
  CHECK(welcome->limits.maxUtteranceMs == 9000);
  CHECK(welcome->limits.minUtteranceMs == 0);
  CHECK(messageType(*decoded.message) == "welcome");
}
