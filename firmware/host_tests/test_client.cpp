// Klient protokolu: stejné případy jako packages/client/test/client.test.ts.
#include <doctest/doctest.h>

#include <string>
#include <vector>

#include "fakes.hpp"
#include "guineapig/client.hpp"

using namespace guineapig;

namespace {

struct Recorder : ClientListener {
  struct Connection {
    ConnectionState state;
    std::string detail;
    std::optional<int64_t> retryInMs;
  };
  void onConnection(ConnectionState state, std::string_view detail,
                    std::optional<int64_t> retryInMs) override {
    connections.push_back({state, std::string(detail), retryInMs});
  }
  void onExchange(const ExchangeEvent& event) override { exchanges.push_back(event); }
  void onAudio(std::string_view, const uint8_t* data, std::size_t size) override {
    audio.emplace_back(data, data + size);
  }
  void onRtt(int64_t ms) override { rtts.push_back(ms); }

  std::vector<Connection> connections;
  std::vector<ExchangeEvent> exchanges;
  std::vector<std::vector<uint8_t>> audio;
  std::vector<int64_t> rtts;
};

struct Fixture {
  Fixture() : client(options(), transport, recorder) {}

  ClientOptions options() {
    ClientOptions o;
    o.clientId = "atom-1";
    o.clientVersion = "test";
    o.getToken = [this]() -> std::optional<std::string> {
      if (!withToken) return std::nullopt;
      return "token-" + std::to_string(++tokens);
    };
    o.getPersona = [this] { return persona; };
    o.now = [this] { return now; };
    o.random = [] { return 1.0; };
    return o;
  }

  /** Spojení se otevře a backend pošle welcome. */
  void connectAndWelcome(int64_t pingIntervalMs = 15000, int64_t maxUtteranceMs = 15000) {
    client.connect();
    serverOpens();
    client.handleText(test::welcomeJson(pingIntervalMs, maxUtteranceMs));
  }

  void serverOpens() {
    transport.isOpenNow = true;
    client.handleOpen();
  }

  void drop(int code) {
    transport.isOpenNow = false;
    client.handleClosed(code, "");
  }

  void advance(int64_t ms) {
    now += ms;
    client.tick();
  }

  int64_t now = 1000;
  int tokens = 0;
  bool withToken = true;
  std::optional<std::string> persona;
  test::FakeTransport transport;
  Recorder recorder;
  ProtocolClient client;
};

std::vector<ExchangeEvent::Type> types(const std::vector<ExchangeEvent>& events) {
  std::vector<ExchangeEvent::Type> out;
  for (const auto& e : events) out.push_back(e.type);
  return out;
}

}  // namespace

TEST_CASE("client sends the stored persona in hello and reports a new one") {
  Fixture f;
  f.persona = "babicka";
  f.connectAndWelcome();
  CHECK(f.transport.text()[0] ==
        R"({"type":"hello","protocol":1,"client":{"kind":"device","id":"atom-1","version":"test"},"token":"token-1","persona":"babicka"})");
  const std::optional<std::string> id = f.client.startUtterance(AudioTrigger::button, false);
  REQUIRE(id.has_value());
  f.client.handleText(R"({"type":"response_start","exchangeId":")" + *id +
                      R"(","text":"Ahoj","persona":"default"})");
  REQUIRE_FALSE(f.recorder.exchanges.empty());
  CHECK(f.recorder.exchanges.back().persona == "default");
}

TEST_CASE("client sends hello with a token and becomes connected on welcome") {
  Fixture f;
  f.connectAndWelcome();
  const auto sent = f.transport.json();
  REQUIRE_FALSE(sent.empty());
  const auto* hello = std::get_if<HelloMessage>(&sent[0]);
  REQUIRE(hello != nullptr);
  CHECK(f.transport.text()[0] ==
        R"({"type":"hello","protocol":1,"client":{"kind":"device","id":"atom-1","version":"test"},"token":"token-1"})");
  REQUIRE(f.recorder.connections.size() == 2);
  CHECK(f.recorder.connections[0].state == ConnectionState::connecting);
  CHECK(f.recorder.connections[1].state == ConnectionState::connected);
  CHECK(f.client.isReady());
  REQUIRE(f.client.welcome().has_value());
  CHECK(f.client.welcome()->mode == ServerMode::mock);
}

TEST_CASE("client omits the token when none is available") {
  Fixture f;
  f.withToken = false;
  f.connectAndWelcome();
  const auto* hello = std::get_if<HelloMessage>(&f.transport.json()[0]);
  REQUIRE(hello != nullptr);
  CHECK_FALSE(hello->token.has_value());
}

TEST_CASE("client reconnects with exponential backoff and resets it after welcome") {
  Fixture f;
  f.connectAndWelcome();
  f.drop(1006);
  CHECK(f.client.connection() == ConnectionState::reconnecting);
  CHECK(f.recorder.connections.back().retryInMs == 500);
  f.advance(499);
  CHECK(f.transport.opened == 1);
  f.advance(1);
  CHECK(f.transport.opened == 2);
  // Druhý pokus selže hned: prodleva se zdvojnásobí.
  f.drop(1006);
  CHECK(f.recorder.connections.back().retryInMs == 1000);
  f.advance(1000);
  CHECK(f.transport.opened == 3);
  f.serverOpens();
  CHECK(f.transport.text().back().find("\"token\":\"token-3\"") != std::string::npos);
  f.client.handleText(test::welcomeJson());
  CHECK(f.client.connection() == ConnectionState::connected);
  f.drop(1001);
  CHECK(f.recorder.connections.back().retryInMs == 500);
}

TEST_CASE("client retries when the transport cannot start") {
  Fixture f;
  f.transport.available = false;
  f.client.connect();
  CHECK(f.client.connection() == ConnectionState::reconnecting);
  CHECK(f.recorder.connections.back().detail == "transport unavailable");
  f.transport.available = true;
  f.advance(500);
  CHECK(f.transport.opened == 2);
  CHECK(f.client.connection() == ConnectionState::connecting);
}

TEST_CASE("client gives up after repeated unauthorized closes") {
  Fixture f;
  f.connectAndWelcome();
  f.drop(close_code::kUnauthorized);
  CHECK(f.client.connection() == ConnectionState::reconnecting);
  f.advance(500);
  f.drop(close_code::kUnauthorized);
  CHECK(f.client.connection() == ConnectionState::failed);
  f.advance(60000);
  CHECK(f.transport.opened == 2);
}

TEST_CASE("client does not reconnect after unsupported protocol") {
  Fixture f;
  f.connectAndWelcome();
  f.drop(close_code::kUnsupportedProtocol);
  CHECK(f.client.connection() == ConnectionState::failed);
}

TEST_CASE("client goes to standby after 4005 and reconnects only on connect()") {
  Fixture f;
  f.connectAndWelcome();
  f.drop(close_code::kStandby);
  CHECK(f.client.connection() == ConnectionState::standby);
  CHECK(f.recorder.connections.back().detail == "idle");
  f.advance(60000);
  CHECK(f.transport.opened == 1);
  f.client.connect();
  CHECK(f.transport.opened == 2);
  f.serverOpens();
  f.client.handleText(test::welcomeJson());
  CHECK(f.client.connection() == ConnectionState::connected);
}

TEST_CASE("client renews the connection right away after 4006") {
  Fixture f;
  f.connectAndWelcome();
  f.drop(close_code::kRenew);
  CHECK(f.recorder.connections.back().state == ConnectionState::connecting);
  CHECK(f.recorder.connections.back().detail == kRenewDetail);
  for (const auto& c : f.recorder.connections) CHECK(c.state != ConnectionState::reconnecting);
  CHECK(f.transport.opened == 2);
}

TEST_CASE("connect() while connecting does not open a second connection") {
  Fixture f;
  f.client.connect();
  f.client.connect();
  CHECK(f.transport.opened == 1);
}

TEST_CASE("disconnect stops reconnecting and ignores the late close") {
  Fixture f;
  f.connectAndWelcome();
  f.client.disconnect();
  CHECK(f.transport.closedWith == 1000);
  CHECK(f.client.connection() == ConnectionState::disconnected);
  f.client.handleClosed(1000, "");
  f.advance(60000);
  CHECK(f.transport.opened == 1);
  CHECK(f.client.connection() == ConnectionState::disconnected);
}

TEST_CASE("client answers server pings") {
  Fixture f;
  f.connectAndWelcome();
  f.client.handleText(R"({"type":"ping","id":4,"t":99})");
  CHECK(f.transport.text().back() == R"({"type":"pong","id":4,"t":99})");
}

TEST_CASE("client pings right after welcome and then periodically, reporting RTT") {
  Fixture f;
  f.connectAndWelcome(1000);
  const auto* first = f.transport.last<PingMessage>();
  REQUIRE(first != nullptr);
  CHECK(first->id == 0);
  const double t = first->t;
  f.advance(40);
  f.client.handleText(R"({"type":"pong","id":0,"t":)" + std::to_string(static_cast<int64_t>(t)) +
                      "}");
  CHECK(f.recorder.rtts == std::vector<int64_t>{40});
  f.advance(960);
  const auto* second = f.transport.last<PingMessage>();
  REQUIRE(second != nullptr);
  CHECK(second->id == 1);
  // Pong k jinému id se ignoruje.
  f.client.handleText(R"({"type":"pong","id":99,"t":0})");
  CHECK(f.recorder.rtts.size() == 1);
}

TEST_CASE("a missing pong is a dead connection and the client reconnects") {
  Fixture f;
  f.connectAndWelcome(1000);
  f.advance(9999);
  CHECK(f.client.connection() == ConnectionState::connected);
  f.advance(1);
  CHECK(f.transport.closedWith == 3001);
  CHECK(f.client.connection() == ConnectionState::reconnecting);
  REQUIRE(f.client.nextDeadline().has_value());
}

TEST_CASE("client runs an exchange and forwards response audio") {
  Fixture f;
  f.connectAndWelcome();
  const auto id = f.client.startUtterance(AudioTrigger::ptt);
  REQUIRE(id.has_value());
  CHECK(f.client.exchangeState() == ExchangeState::listening);
  const std::vector<int16_t> pcm(3200, 5);
  CHECK(f.client.sendAudio(pcm.data(), pcm.size()));
  // 200 ms audia v rámcích po 100 ms, little-endian.
  REQUIRE(f.transport.binary.size() == 2);
  CHECK(f.transport.binary[0].size() == 3200);
  CHECK(f.transport.binary[1].size() == 3200);
  CHECK(f.transport.binary[0][0] == 5);
  CHECK(f.transport.binary[0][1] == 0);
  f.client.endUtterance();
  CHECK(f.client.exchangeState() == ExchangeState::processing);
  CHECK(f.transport.text().back() ==
        R"({"type":"audio_end","exchangeId":")" + *id + R"(","reason":"released"})");

  f.client.handleText(R"({"type":"transcript","exchangeId":")" + *id + R"(","text":"Ahoj"})");
  f.client.handleText(R"({"type":"response_start","exchangeId":")" + *id + R"(","text":"Kvík"})");
  CHECK(f.client.exchangeState() == ExchangeState::responding);
  f.now += 120;
  const uint8_t frame[] = {1, 0, 2, 0, 3, 0};
  f.client.handleBinary(frame, sizeof frame);
  f.client.handleText(R"({"type":"response_end","exchangeId":")" + *id +
                      R"(","reason":"completed","metrics":{"totalMs":9}})");

  REQUIRE(f.recorder.audio.size() == 1);
  CHECK(f.recorder.audio[0] == std::vector<uint8_t>(frame, frame + sizeof frame));
  using T = ExchangeEvent::Type;
  CHECK(types(f.recorder.exchanges) ==
        std::vector<T>{T::started, T::audio_ended, T::transcript, T::response_start, T::ended});
  const ExchangeEvent& last = f.recorder.exchanges.back();
  CHECK(last.end == ExchangeEnd::completed);
  REQUIRE(last.metrics.has_value());
  CHECK(last.metrics->totalMs == 9);
  CHECK(last.clientFirstAudioMs == 120);
  CHECK(f.client.exchangeState() == ExchangeState::idle);
}

TEST_CASE("cancel stops immediately and drops audio that is still in flight") {
  Fixture f;
  f.connectAndWelcome();
  const auto id = f.client.startUtterance(AudioTrigger::button);
  REQUIRE(id.has_value());
  const std::vector<int16_t> pcm(8000, 0);
  f.client.sendAudio(pcm.data(), pcm.size());
  f.client.endUtterance();
  f.client.handleText(R"({"type":"response_start","exchangeId":")" + *id + R"(","text":"Kvík"})");
  f.client.cancel(CancelReason::button);
  CHECK(f.transport.text().back() ==
        R"({"type":"cancel","exchangeId":")" + *id + R"(","reason":"button"})");
  CHECK(f.client.exchangeState() == ExchangeState::idle);
  const std::vector<uint8_t> frame(3200, 0);
  f.client.handleBinary(frame.data(), frame.size());
  f.client.handleText(R"({"type":"response_end","exchangeId":")" + *id +
                      R"(","reason":"cancelled"})");
  CHECK(f.recorder.audio.empty());
  int endedCount = 0;
  for (const auto& e : f.recorder.exchanges) endedCount += e.type == ExchangeEvent::Type::ended;
  CHECK(endedCount == 1);
}

TEST_CASE("client ignores audio and messages from a superseded exchange") {
  Fixture f;
  f.connectAndWelcome();
  f.now += 1;
  const auto first = f.client.startUtterance(AudioTrigger::ptt);
  f.client.endUtterance();
  const auto second = f.client.startUtterance(AudioTrigger::ptt);
  REQUIRE(first.has_value());
  REQUIRE(second.has_value());
  CHECK(*first != *second);
  f.client.handleText(R"({"type":"response_start","exchangeId":")" + *first + R"(","text":"old"})");
  const uint8_t frame[] = {0, 0, 0, 0};
  f.client.handleBinary(frame, sizeof frame);
  CHECK(f.recorder.audio.empty());
  CHECK(f.client.exchangeState() == ExchangeState::listening);
  CHECK(f.client.exchangeId() == second);
}

TEST_CASE("client ends the utterance itself at maxUtteranceMs") {
  Fixture f;
  f.connectAndWelcome(15000, 300);
  REQUIRE(f.client.startUtterance(AudioTrigger::ptt).has_value());
  const std::vector<int16_t> pcm(3200, 0);
  CHECK(f.client.sendAudio(pcm.data(), pcm.size()));
  CHECK_FALSE(f.client.sendAudio(pcm.data(), pcm.size()));
  CHECK(f.transport.binaryBytes() == 9600);
  const auto* end = f.transport.last<AudioEndMessage>();
  REQUIRE(end != nullptr);
  CHECK(end->reason == AudioEndReason::max_length);
  CHECK_FALSE(f.client.sendAudio(pcm.data(), 10));
}

TEST_CASE("client marks simulated triggers") {
  Fixture f;
  f.connectAndWelcome();
  f.client.startUtterance(AudioTrigger::wake_word, true);
  const auto* start = f.transport.last<AudioStartMessage>();
  REQUIRE(start != nullptr);
  CHECK(start->trigger == AudioTrigger::wake_word);
  CHECK(start->simulated == true);
}

TEST_CASE("client ends a running exchange locally when the connection drops") {
  Fixture f;
  f.connectAndWelcome();
  const auto id = f.client.startUtterance(AudioTrigger::ptt);
  f.drop(1006);
  REQUIRE_FALSE(f.recorder.exchanges.empty());
  CHECK(f.recorder.exchanges.back().type == ExchangeEvent::Type::ended);
  CHECK(f.recorder.exchanges.back().exchangeId == *id);
  CHECK(f.recorder.exchanges.back().end == ExchangeEnd::connection_lost);
  CHECK(f.client.exchangeState() == ExchangeState::idle);
  CHECK_FALSE(f.client.startUtterance(AudioTrigger::ptt).has_value());
}

TEST_CASE("client reports server errors and invalid server messages") {
  Fixture f;
  f.connectAndWelcome();
  f.client.handleText(
      R"({"type":"error","code":"rate_limited","message":"x","fatal":false,"exchangeId":"a"})");
  f.client.handleText(R"({"type":"nonsense"})");
  REQUIRE(f.recorder.exchanges.size() == 2);
  REQUIRE(f.recorder.exchanges[0].error.has_value());
  CHECK(f.recorder.exchanges[0].error->code == ErrorCode::rate_limited);
  REQUIRE(f.recorder.exchanges[1].error.has_value());
  CHECK(f.recorder.exchanges[1].error->code == ErrorCode::invalid_message);
}

TEST_CASE("client refuses to start an utterance when not connected") {
  Fixture f;
  CHECK_FALSE(f.client.startUtterance(AudioTrigger::ptt).has_value());
  const int16_t pcm[10] = {};
  CHECK_FALSE(f.client.sendAudio(pcm, 10));
}
