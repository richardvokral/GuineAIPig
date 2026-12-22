// Zprávy protokolu v1 (PROTOCOL.md oddíl 3). Zdroj pravdy pro validaci:
// packages/protocol/src/messages.ts (zod). Tady jen typy; kontrola a převod v codec.hpp.
#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

#include "guineapig/constants.hpp"

namespace guineapig {

enum class ClientKind : uint8_t { simulator, device };
/** `follow_up` = morče po své odpovědi samo poslouchá další otázku (DEVICE.md oddíl 6). */
enum class AudioTrigger : uint8_t { button, wake_word, ptt, file, follow_up };
enum class AudioEndReason : uint8_t { released, silence, max_length, file_end };
/** `no_speech` = klient během poslechu nezaslechl řeč (backend nic nepřepisuje ani neplatí). */
enum class CancelReason : uint8_t { button, user, client_error, no_speech };
enum class ResponseEndReason : uint8_t { completed, cancelled, error };
enum class ServerMode : uint8_t { mock, live };

enum class ErrorCode : uint8_t {
  invalid_message,
  unsupported_protocol,
  unauthorized,
  hello_timeout,
  unknown_exchange,
  unexpected_audio,
  audio_too_short,
  audio_too_long,
  no_speech,
  timeout,
  rate_limited,
  daily_limit_reached,
  stt_failed,
  llm_failed,
  tts_failed,
  internal_error,
};

/** `download` = nešla stáhnout nebo zapsat; `rolled_back` = nenaběhla, běží předchozí. */
enum class UpdateFailureReason : uint8_t { download, rolled_back };

std::string_view nameOf(ClientKind value);
std::string_view nameOf(AudioTrigger value);
std::string_view nameOf(AudioEndReason value);
std::string_view nameOf(CancelReason value);
std::string_view nameOf(ResponseEndReason value);
std::string_view nameOf(ServerMode value);
std::string_view nameOf(ErrorCode value);
std::string_view nameOf(UpdateFailureReason value);

bool parse(std::string_view name, ClientKind& out);
bool parse(std::string_view name, AudioTrigger& out);
bool parse(std::string_view name, AudioEndReason& out);
bool parse(std::string_view name, CancelReason& out);
bool parse(std::string_view name, ResponseEndReason& out);
bool parse(std::string_view name, ServerMode& out);
bool parse(std::string_view name, ErrorCode& out);
bool parse(std::string_view name, UpdateFailureReason& out);

/** Chyby, které vždy ukončují spojení. */
bool isAlwaysFatal(ErrorCode code);

// ---------- klient → backend ----------

struct ClientInfo {
  ClientKind kind = ClientKind::device;
  std::string id;
  std::string version;
};

/** Poslední nepovedená aktualizace firmwaru (PROTOCOL.md 4.7). */
struct FailedUpdate {
  std::string updateId;
  std::string version;
  UpdateFailureReason reason = UpdateFailureReason::download;
};

struct HelloMessage {
  /** Libovolné kladné celé číslo, aby backend mohl odpovědět unsupported_protocol. */
  int64_t protocol = kProtocolVersion;
  ClientInfo client;
  std::optional<std::string> token;
  /** Osobnost uložená v zařízení (PROTOCOL.md 4.5). */
  std::optional<std::string> persona;
  /** Co klient umí navíc, např. "firmware_update". */
  std::optional<std::vector<std::string>> capabilities;
  std::optional<FailedUpdate> failedUpdate;
};

struct AudioStartMessage {
  std::string exchangeId;
  AudioTrigger trigger = AudioTrigger::button;
  std::optional<bool> simulated;
};

struct AudioEndMessage {
  std::string exchangeId;
  AudioEndReason reason = AudioEndReason::released;
};

struct CancelMessage {
  std::string exchangeId;
  CancelReason reason = CancelReason::user;
};

/** `ping` a `pong` mají v obou směrech stejná pole. */
struct PingMessage {
  int64_t id = 0;
  /** Čas odesílatele v ms (může být desetinný). */
  double t = 0;
};

struct PongMessage {
  int64_t id = 0;
  double t = 0;
};

using ClientMessage = std::variant<HelloMessage, AudioStartMessage, AudioEndMessage, CancelMessage,
                                   PingMessage, PongMessage>;

// ---------- backend → klient ----------

struct WelcomeMessage {
  /** Vždy kProtocolVersion (jiná hodnota neprojde validací). */
  int64_t protocol = kProtocolVersion;
  std::string sessionId;
  ServerMode mode = ServerMode::mock;
  std::string serverVersion;
  /** `audio` je vždy pcm_s16le / 16 000 / 1 (jiná hodnota neprojde validací). */
  Limits limits = kDefaultLimits;
};

struct TranscriptMessage {
  std::string exchangeId;
  std::string text;
};

struct ResponseStartMessage {
  std::string exchangeId;
  std::string text;
  /** Nová osobnost; klient si ji uloží a posílá v `hello.persona`. */
  std::optional<std::string> persona;
};

/** Internetové rádio; zvuk si zařízení stahuje samo (PROTOCOL.md 4.8). */
struct PlayRadioMessage {
  std::string exchangeId;
  std::string name;
  /** Vždy `https://`. */
  std::string url;
};

struct PlayLocalSoundMessage {
  std::string exchangeId;
  /** Název zvuku; neznámý (novější) název je platná zpráva, klient ho nahradí `squeak`. */
  std::string sound;
  /** Nová hlasitost zařízení 0–10 (příkaz „hlasitost 8“). */
  std::optional<int64_t> volume;
};

struct Metrics {
  std::optional<int64_t> sttMs;
  std::optional<int64_t> llmMs;
  std::optional<int64_t> ttsMs;
  std::optional<int64_t> firstAudioMs;
  std::optional<int64_t> totalMs;
  std::optional<int64_t> responseAudioMs;
};

struct ResponseEndMessage {
  std::string exchangeId;
  ResponseEndReason reason = ResponseEndReason::completed;
  std::optional<Metrics> metrics;
  /** Celý text odpovědi, když `response_start.text` nesl jen začátek (PROTOCOL.md 4.6). */
  std::optional<std::string> text;
};

/** Potvrzená verze firmwaru; adresu si zařízení skládá samo (guineapig/update.hpp). */
struct FirmwareUpdateMessage {
  std::string updateId;
  std::string version;
};

struct ErrorMessage {
  ErrorCode code = ErrorCode::internal_error;
  std::string message;
  bool fatal = false;
  std::optional<std::string> exchangeId;
};

using ServerMessage =
    std::variant<WelcomeMessage, TranscriptMessage, ResponseStartMessage, PlayLocalSoundMessage,
                 PlayRadioMessage,
                 ResponseEndMessage, FirmwareUpdateMessage, ErrorMessage, PingMessage,
                 PongMessage>;

/** Hodnota `type` dané zprávy. */
std::string_view messageType(const ClientMessage& message);
std::string_view messageType(const ServerMessage& message);

}  // namespace guineapig
