// Port packages/client/src/client.ts (třída GuineaPigClient) bez tokenu přes síť:
// na zařízení je token (až bude) uložený v NVS a čte se synchronně.
#include "guineapig/client.hpp"

#include <algorithm>
#include <array>
#include <utility>
#include <vector>

#include "guineapig/codec.hpp"
#include "guineapig/names.hpp"

namespace guineapig {

namespace {

constexpr std::array<std::string_view, 4> kExchangeStateNames = {"idle", "listening",
                                                                 "processing", "responding"};
constexpr std::array<std::string_view, 4> kExchangeEndNames = {"completed", "cancelled", "error",
                                                               "connection_lost"};

std::string base36(uint64_t value) {
  constexpr char kDigits[] = "0123456789abcdefghijklmnopqrstuvwxyz";
  std::string out;
  do {
    out.insert(out.begin(), kDigits[value % 36]);
    value /= 36;
  } while (value != 0);
  return out;
}

ExchangeEnd toExchangeEnd(ResponseEndReason reason) {
  switch (reason) {
    case ResponseEndReason::completed:
      return ExchangeEnd::completed;
    case ResponseEndReason::cancelled:
      return ExchangeEnd::cancelled;
    case ResponseEndReason::error:
      return ExchangeEnd::error;
  }
  return ExchangeEnd::error;
}

ExchangeEvent ended(std::string exchangeId, ExchangeEnd end) {
  ExchangeEvent event;
  event.type = ExchangeEvent::Type::ended;
  event.exchangeId = std::move(exchangeId);
  event.end = end;
  return event;
}

}  // namespace

std::string_view nameOf(ExchangeState value) {
  return detail::enumName(kExchangeStateNames, value);
}
std::string_view nameOf(ExchangeEnd value) { return detail::enumName(kExchangeEndNames, value); }

ProtocolClient::ProtocolClient(ClientOptions options, Transport& transport,
                               ClientListener& listener)
    : options_(std::move(options)), transport_(transport), listener_(listener) {
  if (!options_.now) options_.now = [] { return int64_t{0}; };
  if (!options_.random) options_.random = [] { return 0.5; };
}

// ---------- spojení ----------

void ProtocolClient::setConnection(ConnectionState state, std::string_view detail,
                                   std::optional<int64_t> retryInMs) {
  connectionState_ = state;
  listener_.onConnection(state, detail, retryInMs);
}

void ProtocolClient::connect() {
  wanted_ = true;
  attempt_ = 0;
  unauthorizedCount_ = 0;
  reconnectAt_.reset();
  // Už se připojuje (třeba aktivace během prvního připojení): nic dalšího neotvírat.
  if (socket_ || connectionState_ == ConnectionState::connecting) return;
  open();
}

void ProtocolClient::disconnect() {
  wanted_ = false;
  reconnectAt_.reset();
  const bool hadSocket = socket_;
  teardownConnection();
  if (hadSocket) transport_.close(close_code::kNormal, "client disconnect");
  setConnection(ConnectionState::disconnected);
}

void ProtocolClient::open(std::string_view detail) {
  setConnection(ConnectionState::connecting, detail);
  if (!wanted_) return;
  // Nový token před každým pokusem o připojení (jako v TypeScriptu).
  pendingToken_.reset();
  if (options_.getToken) pendingToken_ = options_.getToken();
  socket_ = true;
  if (!transport_.open()) {
    socket_ = false;
    scheduleReconnect("transport unavailable");
  }
}

void ProtocolClient::handleOpen() {
  if (!socket_) return;
  HelloMessage hello;
  hello.protocol = kProtocolVersion;
  hello.client.kind = options_.clientKind;
  hello.client.id = options_.clientId;
  hello.client.version = options_.clientVersion;
  if (pendingToken_ && !pendingToken_->empty()) hello.token = pendingToken_;
  if (options_.getPersona) {
    std::optional<std::string> persona = options_.getPersona();
    if (persona && !persona->empty()) hello.persona = std::move(persona);
  }
  if (!options_.capabilities.empty()) hello.capabilities = options_.capabilities;
  if (options_.getFailedUpdate) hello.failedUpdate = options_.getFailedUpdate();
  send(hello);
}

void ProtocolClient::handleClosed(int code, std::string_view reason) {
  if (!socket_) return;  // spojení, které jsme sami zavřeli
  closedInternal(code, reason);
}

void ProtocolClient::closedInternal(int code, std::string_view reason) {
  teardownConnection();
  if (!wanted_) {
    setConnection(ConnectionState::disconnected);
    return;
  }
  const std::string detail =
      reason.empty() ? "closed with " + std::to_string(code) : std::string(reason);
  if (code == close_code::kStandby) {
    // Úsporný režim: znovu až při další aktivaci (connect()).
    wanted_ = false;
    setConnection(ConnectionState::standby, reason.empty() ? std::string_view("idle") : reason);
    return;
  }
  if (code == close_code::kRenew) {
    // Obnova spojení mezi výměnami: hned znovu, bez backoffu.
    attempt_ = 0;
    open(kRenewDetail);
    return;
  }
  if (code == close_code::kUnauthorized) {
    ++unauthorizedCount_;
    if (unauthorizedCount_ >= kMaxUnauthorized) {
      wanted_ = false;
      setConnection(ConnectionState::failed, "unauthorized");
      return;
    }
  }
  if (!shouldReconnectAfterClose(code)) {
    wanted_ = false;
    setConnection(ConnectionState::failed, detail);
    return;
  }
  scheduleReconnect(detail);
}

void ProtocolClient::scheduleReconnect(const std::string& detail) {
  socket_ = false;
  if (!wanted_) return;
  const int64_t delay = reconnectDelayMs(attempt_++, options_.random());
  reconnectAt_ = options_.now() + delay;
  setConnection(ConnectionState::reconnecting, detail, delay);
}

/** Uklidí stav spojení; běžící výměnu ukončí lokálně. */
void ProtocolClient::teardownConnection() {
  pingIntervalMs_.reset();
  nextPingAt_.reset();
  pongDeadline_.reset();
  outstandingPing_.reset();
  socket_ = false;
  welcome_.reset();
  if (exchangeId_) {
    std::string id = *exchangeId_;
    resetExchange();
    emit(ended(std::move(id), ExchangeEnd::connection_lost));
  }
  receivingAudioFor_.reset();
}

bool ProtocolClient::send(const ClientMessage& message) {
  if (!socket_ || !transport_.isOpen()) return false;
  return transport_.sendText(encodeMessage(message));
}

// ---------- časovače ----------

void ProtocolClient::tick() {
  const int64_t now = options_.now();
  if (reconnectAt_ && now >= *reconnectAt_) {
    reconnectAt_.reset();
    if (wanted_ && !socket_) open();
  }
  if (pongDeadline_ && now >= *pongDeadline_) {
    // Spojení je mrtvé, i když ho síť ještě nezavřela.
    pongDeadline_.reset();
    transport_.close(3001, "pong timeout");
    closedInternal(1006, "pong timeout");
    return;
  }
  if (nextPingAt_ && pingIntervalMs_ && now >= *nextPingAt_) {
    nextPingAt_ = now + *pingIntervalMs_;
    pingTick();
  }
}

std::optional<int64_t> ProtocolClient::nextDeadline() const {
  std::optional<int64_t> next;
  for (const auto& deadline : {reconnectAt_, nextPingAt_, pongDeadline_}) {
    if (deadline && (!next || *deadline < *next)) next = deadline;
  }
  return next;
}

void ProtocolClient::startPing(int64_t intervalMs) {
  pingIntervalMs_ = intervalMs;
  pingTick();  // první měření RTT hned po připojení
  nextPingAt_ = options_.now() + intervalMs;
}

void ProtocolClient::pingTick() {
  if (outstandingPing_) return;
  const int64_t id = pingSeq_++;
  PingMessage ping;
  ping.id = id;
  ping.t = static_cast<double>(options_.now());
  if (!send(ping)) return;
  outstandingPing_ = id;
  pongDeadline_ = options_.now() + options_.pongTimeoutMs;
}

// ---------- příchozí zprávy ----------

void ProtocolClient::handleText(std::string_view raw) {
  if (!socket_) return;
  DecodeResult<ServerMessage> decoded = decodeServerMessage(raw);
  if (!decoded.ok()) {
    ExchangeEvent event;
    event.type = ExchangeEvent::Type::error;
    ErrorMessage error;
    error.code = ErrorCode::invalid_message;
    error.message = "client received invalid message: " + decoded.error;
    error.fatal = false;
    event.error = std::move(error);
    emit(event);
    return;
  }
  ServerMessage& message = *decoded.message;

  if (auto* welcome = std::get_if<WelcomeMessage>(&message)) {
    welcome_ = *welcome;
    attempt_ = 0;
    unauthorizedCount_ = 0;
    setConnection(ConnectionState::connected);
    if (welcome_) listener_.onWelcome(*welcome_);
    if (welcome_) startPing(welcome_->limits.pingIntervalMs);
    return;
  }
  if (const auto* ping = std::get_if<PingMessage>(&message)) {
    PongMessage pong;
    pong.id = ping->id;
    pong.t = ping->t;
    send(pong);
    return;
  }
  if (const auto* pong = std::get_if<PongMessage>(&message)) {
    if (outstandingPing_ && pong->id == *outstandingPing_) {
      outstandingPing_.reset();
      pongDeadline_.reset();
      const auto rtt = static_cast<int64_t>(static_cast<double>(options_.now()) - pong->t);
      listener_.onRtt(std::max<int64_t>(0, rtt));
    }
    return;
  }
  if (const auto* transcript = std::get_if<TranscriptMessage>(&message)) {
    if (exchangeId_ && transcript->exchangeId == *exchangeId_) {
      ExchangeEvent event;
      event.type = ExchangeEvent::Type::transcript;
      event.exchangeId = transcript->exchangeId;
      event.text = transcript->text;
      emit(event);
    }
    return;
  }
  if (const auto* start = std::get_if<ResponseStartMessage>(&message)) {
    if (exchangeId_ && start->exchangeId == *exchangeId_) {
      exchangeState_ = ExchangeState::responding;
      receivingAudioFor_ = start->exchangeId;
      ExchangeEvent event;
      event.type = ExchangeEvent::Type::response_start;
      event.exchangeId = start->exchangeId;
      event.text = start->text;
      event.persona = start->persona;
      emit(event);
    } else {
      receivingAudioFor_.reset();
    }
    return;
  }
  if (const auto* sound = std::get_if<PlayLocalSoundMessage>(&message)) {
    if (exchangeId_ && sound->exchangeId == *exchangeId_) {
      ExchangeEvent event;
      event.type = ExchangeEvent::Type::local_sound;
      event.exchangeId = sound->exchangeId;
      event.sound = sound->sound;
      if (sound->volume) event.volume = static_cast<int>(*sound->volume);
      emit(event);
    }
    return;
  }
  if (const auto* radio = std::get_if<PlayRadioMessage>(&message)) {
    if (exchangeId_ && radio->exchangeId == *exchangeId_) {
      ExchangeEvent event;
      event.type = ExchangeEvent::Type::radio;
      event.exchangeId = radio->exchangeId;
      event.stationName = radio->name;
      event.url = radio->url;
      emit(event);
    }
    return;
  }
  if (const auto* end = std::get_if<ResponseEndMessage>(&message)) {
    if (receivingAudioFor_ && *receivingAudioFor_ == end->exchangeId) receivingAudioFor_.reset();
    if (exchangeId_ && end->exchangeId == *exchangeId_) {
      std::optional<int64_t> clientFirstAudioMs;
      if (firstAudioAt_) clientFirstAudioMs = *firstAudioAt_ - audioEndAt_;
      resetExchange();
      ExchangeEvent event = ended(end->exchangeId, toExchangeEnd(end->reason));
      event.metrics = end->metrics;
      event.clientFirstAudioMs = clientFirstAudioMs;
      emit(event);
    }
    return;
  }
  if (const auto* update = std::get_if<FirmwareUpdateMessage>(&message)) {
    listener_.onFirmwareUpdate(*update);
    return;
  }
  if (auto* error = std::get_if<ErrorMessage>(&message)) {
    ExchangeEvent event;
    event.type = ExchangeEvent::Type::error;
    if (error->exchangeId) event.exchangeId = *error->exchangeId;
    event.error = std::move(*error);
    emit(event);
  }
}

void ProtocolClient::handleBinary(const uint8_t* data, std::size_t size) {
  if (!socket_) return;
  // Zrušené nebo cizí výměny se zahazují.
  if (!receivingAudioFor_ || !exchangeId_ || *receivingAudioFor_ != *exchangeId_) return;
  if (!firstAudioAt_) firstAudioAt_ = options_.now();
  listener_.onAudio(*exchangeId_, data, size);
}

// ---------- výměna ----------

void ProtocolClient::resetExchange() {
  exchangeState_ = ExchangeState::idle;
  exchangeId_.reset();
  sentAudioBytes_ = 0;
  firstAudioAt_.reset();
}

void ProtocolClient::emit(const ExchangeEvent& event) { listener_.onExchange(event); }

std::string ProtocolClient::newExchangeId() {
  exchangeCounter_ = (exchangeCounter_ + 1) % 1000000;
  const int64_t now = options_.now();
  return "ex" + base36(static_cast<uint64_t>(std::max<int64_t>(0, now))) + base36(exchangeCounter_);
}

std::optional<std::string> ProtocolClient::startUtterance(AudioTrigger trigger, bool simulated) {
  if (!isReady()) return std::nullopt;
  if (exchangeId_) {
    std::string previous = *exchangeId_;
    receivingAudioFor_.reset();
    resetExchange();
    emit(ended(std::move(previous), ExchangeEnd::cancelled));
  }
  std::string exchangeId = newExchangeId();
  AudioStartMessage start;
  start.exchangeId = exchangeId;
  start.trigger = trigger;
  if (simulated) start.simulated = true;
  if (!send(start)) return std::nullopt;
  exchangeId_ = exchangeId;
  exchangeState_ = ExchangeState::listening;
  sentAudioBytes_ = 0;
  ExchangeEvent event;
  event.type = ExchangeEvent::Type::started;
  event.exchangeId = exchangeId;
  event.trigger = trigger;
  event.simulated = simulated;
  emit(event);
  return exchangeId;
}

bool ProtocolClient::sendAudio(const int16_t* samples, std::size_t count) {
  if (exchangeState_ != ExchangeState::listening || !socket_) return false;
  const int64_t maxBytes = msToAudioBytes(limits().maxUtteranceMs);
  const int64_t remaining = maxBytes - sentAudioBytes_;
  auto bytes = static_cast<int64_t>(count) * kBytesPerSample;
  if (bytes > remaining) bytes = std::max<int64_t>(0, remaining);

  // PCM s16le bez ohledu na pořadí bajtů hostitele.
  std::vector<uint8_t> pcm(static_cast<std::size_t>(bytes));
  for (std::size_t i = 0; i * 2 + 1 < pcm.size(); ++i) {
    const auto value = static_cast<uint16_t>(samples[i]);
    pcm[i * 2] = static_cast<uint8_t>(value & 0xFF);
    pcm[i * 2 + 1] = static_cast<uint8_t>(value >> 8);
  }
  const int64_t frameBytes = std::min(limits().maxBinaryBytes, msToAudioBytes(100));
  const auto frame = static_cast<std::size_t>(std::max<int64_t>(2, frameBytes - frameBytes % 2));
  for (std::size_t offset = 0; offset < pcm.size(); offset += frame) {
    if (!transport_.isOpen()) return false;
    transport_.sendBinary(pcm.data() + offset, std::min(frame, pcm.size() - offset));
  }
  sentAudioBytes_ += bytes;
  if (sentAudioBytes_ >= maxBytes) {
    endUtterance(AudioEndReason::max_length);
    return false;
  }
  return true;
}

void ProtocolClient::endUtterance(AudioEndReason reason) {
  if (exchangeState_ != ExchangeState::listening || !exchangeId_) return;
  const std::string exchangeId = *exchangeId_;
  AudioEndMessage end;
  end.exchangeId = exchangeId;
  end.reason = reason;
  send(end);
  exchangeState_ = ExchangeState::processing;
  audioEndAt_ = options_.now();
  ExchangeEvent event;
  event.type = ExchangeEvent::Type::audio_ended;
  event.exchangeId = exchangeId;
  event.endReason = reason;
  event.durationMs =
      static_cast<int64_t>(jsRound(static_cast<double>(sentAudioBytes_) / 32000.0 * 1000.0));
  emit(event);
}

void ProtocolClient::cancel(CancelReason reason) {
  if (!exchangeId_) return;
  const std::string exchangeId = *exchangeId_;
  CancelMessage message;
  message.exchangeId = exchangeId;
  message.reason = reason;
  send(message);
  receivingAudioFor_.reset();
  resetExchange();
  emit(ended(exchangeId, ExchangeEnd::cancelled));
}

}  // namespace guineapig
