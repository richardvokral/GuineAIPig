// Klient protokolu v1 (PROTOCOL.md oddíly 2, 4, 8). Port packages/client/src/client.ts:
// spojení s reconnectem a backoffem, kódy zavření 4001/4002/4005/4006, ping/pong s timeoutem,
// stav jedné výměny a zahazování audia zrušené výměny.
//
// Bez vláken a skutečných časovačů: síť je za rozhraním Transport, čas dodává `now()`
// a časovače se vyhodnocují v tick(). Volat jen z jednoho vlákna.
#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "guineapig/constants.hpp"
#include "guineapig/device.hpp"
#include "guineapig/messages.hpp"
#include "guineapig/ports.hpp"

namespace guineapig {

/** Stav výměny z pohledu protokolu. Přehrávání řeší přehrávač zvlášť. */
enum class ExchangeState : uint8_t { idle, listening, processing, responding };

/** Jak výměna skončila: důvod z `response_end`, nebo ztráta spojení. */
enum class ExchangeEnd : uint8_t { completed, cancelled, error, connection_lost };

struct ExchangeEvent {
  enum class Type : uint8_t {
    started,
    audio_ended,
    transcript,
    response_start,
    local_sound,
    radio,
    ended,
    error,
  };
  Type type = Type::started;
  // radio
  std::string stationName;
  std::string url;
  /** Prázdné jen u `error` bez výměny. */
  std::string exchangeId;
  // started
  AudioTrigger trigger = AudioTrigger::button;
  bool simulated = false;
  // audio_ended
  AudioEndReason endReason = AudioEndReason::released;
  int64_t durationMs = 0;
  // transcript, response_start (text), local_sound (sound)
  std::string text;
  std::string sound;
  /** response_start: nová osobnost, když ji backend poslal (uložit a posílat v hello). */
  std::optional<std::string> persona;
  /** local_sound: nová hlasitost zařízení 0–10, když ji backend poslal. */
  std::optional<int> volume;
  // ended
  ExchangeEnd end = ExchangeEnd::completed;
  std::optional<Metrics> metrics;
  /** Čas od konce promluvy do prvního přijatého audia, měřený u klienta. */
  std::optional<int64_t> clientFirstAudioMs;
  // error
  std::optional<ErrorMessage> error;
};

/** Posluchač událostí klienta. Výchozí implementace nic nedělají. */
class ClientListener {
 public:
  virtual ~ClientListener() = default;
  virtual void onConnection(ConnectionState /*state*/, std::string_view /*detail*/,
                            std::optional<int64_t> /*retryInMs*/) {}
  virtual void onWelcome(const WelcomeMessage& /*welcome*/) {}
  virtual void onExchange(const ExchangeEvent& /*event*/) {}
  /** Blok audia odpovědi (PCM s16le 16 kHz, little-endian bajty) pro aktuální výměnu. */
  virtual void onAudio(std::string_view /*exchangeId*/, const uint8_t* /*data*/,
                       std::size_t /*size*/) {}
  /** Backend nabízí potvrzenou verzi firmwaru (PROTOCOL.md 4.7). */
  virtual void onFirmwareUpdate(const FirmwareUpdateMessage& /*update*/) {}
  virtual void onRtt(int64_t /*ms*/) {}
};

struct ClientOptions {
  std::string clientId;
  std::string clientVersion;
  ClientKind clientKind = ClientKind::device;
  /** Token pro `hello` před každým připojením (nullopt = bez tokenu). */
  std::function<std::optional<std::string>()> getToken;
  /** Uložená osobnost pro `hello.persona` (nullopt = výchozí). */
  std::function<std::optional<std::string>()> getPersona;
  /** Pro `hello.capabilities`. */
  std::vector<std::string> capabilities;
  /** Pro `hello.failedUpdate`. */
  std::function<std::optional<FailedUpdate>()> getFailedUpdate;
  /** Čas v ms (monotónní stačí). */
  std::function<int64_t()> now;
  /** Náhodné číslo z [0, 1) pro rozptyl prodlevy reconnectu. */
  std::function<double()> random;
  int64_t pongTimeoutMs = kPongTimeoutMs;
};

class ProtocolClient {
 public:
  ProtocolClient(ClientOptions options, Transport& transport, ClientListener& listener);

  // ---------- spojení ----------

  void connect();
  void disconnect();

  // ---------- události z transportu ----------

  void handleOpen();
  void handleText(std::string_view raw);
  void handleBinary(const uint8_t* data, std::size_t size);
  void handleClosed(int code, std::string_view reason);

  /** Vyhodnotí časovače (reconnect, ping, timeout pongu). Volat pravidelně. */
  void tick();
  /** Nejbližší čas, kdy má smyčka zavolat tick(). */
  std::optional<int64_t> nextDeadline() const;

  // ---------- výměna ----------

  /** Začne promluvu. Běžící výměnu backend sám zruší (PROTOCOL.md 4.2). */
  std::optional<std::string> startUtterance(AudioTrigger trigger, bool simulated = false);
  /**
   * Pošle audio z mikrofonu. Při dosažení maxUtteranceMs promluvu sám ukončí s důvodem
   * max_length a vrátí false.
   */
  bool sendAudio(const int16_t* samples, std::size_t count);
  void endUtterance(AudioEndReason reason = AudioEndReason::released);
  /** Okamžitě zruší výměnu (nečeká na backend) a zahodí další audio odpovědi. */
  void cancel(CancelReason reason = CancelReason::user);

  // ---------- stav ----------

  ConnectionState connection() const { return connectionState_; }
  ExchangeState exchangeState() const { return exchangeState_; }
  const std::optional<std::string>& exchangeId() const { return exchangeId_; }
  const std::optional<WelcomeMessage>& welcome() const { return welcome_; }
  const Limits& limits() const { return welcome_ ? welcome_->limits : kDefaultLimits; }
  bool isReady() const { return connectionState_ == ConnectionState::connected && welcome_; }

 private:
  void open(std::string_view detail = {});
  void closedInternal(int code, std::string_view reason);
  void scheduleReconnect(const std::string& detail);
  void teardownConnection();
  void setConnection(ConnectionState state, std::string_view detail = {},
                     std::optional<int64_t> retryInMs = std::nullopt);
  bool send(const ClientMessage& message);
  void startPing(int64_t intervalMs);
  void pingTick();
  void resetExchange();
  void emit(const ExchangeEvent& event);
  std::string newExchangeId();

  ClientOptions options_;
  Transport& transport_;
  ClientListener& listener_;

  ConnectionState connectionState_ = ConnectionState::disconnected;
  /** Spojení je otevřené nebo se otevírá (v TypeScriptu `this.ws`). */
  bool socket_ = false;
  bool wanted_ = false;
  int attempt_ = 0;
  int unauthorizedCount_ = 0;
  std::optional<int64_t> reconnectAt_;
  std::optional<int64_t> pingIntervalMs_;
  std::optional<int64_t> nextPingAt_;
  std::optional<int64_t> pongDeadline_;
  int64_t pingSeq_ = 0;
  std::optional<int64_t> outstandingPing_;
  std::optional<WelcomeMessage> welcome_;
  /** Token pro `hello` aktuálního pokusu o připojení. */
  std::optional<std::string> pendingToken_;

  ExchangeState exchangeState_ = ExchangeState::idle;
  std::optional<std::string> exchangeId_;
  int64_t sentAudioBytes_ = 0;
  int64_t audioEndAt_ = 0;
  std::optional<int64_t> firstAudioAt_;
  /** Výměna, jejíž audio od backendu právě přijímáme (po response_start). */
  std::optional<std::string> receivingAudioFor_;
  uint32_t exchangeCounter_ = 0;
};

/** Maximální počet po sobě jdoucích zavření 4001, než to klient vzdá. */
inline constexpr int kMaxUnauthorized = 2;

std::string_view nameOf(ExchangeState value);
std::string_view nameOf(ExchangeEnd value);

}  // namespace guineapig
