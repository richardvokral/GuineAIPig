#include "guineapig/messages.hpp"

#include <array>
#include <type_traits>

#include "guineapig/names.hpp"

namespace guineapig {

namespace {
constexpr std::array<std::string_view, 2> kClientKindNames = {"simulator", "device"};
constexpr std::array<std::string_view, 5> kAudioTriggerNames = {"button", "wake_word", "ptt",
                                                                "file", "follow_up"};
constexpr std::array<std::string_view, 4> kAudioEndReasonNames = {"released", "silence",
                                                                  "max_length", "file_end"};
constexpr std::array<std::string_view, 4> kCancelReasonNames = {"button", "user", "client_error",
                                                                "no_speech"};
constexpr std::array<std::string_view, 3> kResponseEndReasonNames = {"completed", "cancelled",
                                                                     "error"};
constexpr std::array<std::string_view, 2> kUpdateFailureReasonNames = {"download",
                                                                       "rolled_back"};
constexpr std::array<std::string_view, 2> kServerModeNames = {"mock", "live"};
constexpr std::array<std::string_view, 16> kErrorCodeNames = {
    "invalid_message", "unsupported_protocol", "unauthorized",        "hello_timeout",
    "unknown_exchange", "unexpected_audio",    "audio_too_short",     "audio_too_long",
    "no_speech",        "timeout",             "rate_limited",        "daily_limit_reached",
    "stt_failed",       "llm_failed",          "tts_failed",          "internal_error",
};
}  // namespace

std::string_view nameOf(ClientKind value) { return detail::enumName(kClientKindNames, value); }
std::string_view nameOf(AudioTrigger value) {
  return detail::enumName(kAudioTriggerNames, value);
}
std::string_view nameOf(AudioEndReason value) {
  return detail::enumName(kAudioEndReasonNames, value);
}
std::string_view nameOf(CancelReason value) {
  return detail::enumName(kCancelReasonNames, value);
}
std::string_view nameOf(ResponseEndReason value) {
  return detail::enumName(kResponseEndReasonNames, value);
}
std::string_view nameOf(ServerMode value) { return detail::enumName(kServerModeNames, value); }
std::string_view nameOf(ErrorCode value) { return detail::enumName(kErrorCodeNames, value); }
std::string_view nameOf(UpdateFailureReason value) {
  return detail::enumName(kUpdateFailureReasonNames, value);
}

bool parse(std::string_view name, ClientKind& out) {
  return detail::parseEnumName(kClientKindNames, name, out);
}
bool parse(std::string_view name, AudioTrigger& out) {
  return detail::parseEnumName(kAudioTriggerNames, name, out);
}
bool parse(std::string_view name, AudioEndReason& out) {
  return detail::parseEnumName(kAudioEndReasonNames, name, out);
}
bool parse(std::string_view name, CancelReason& out) {
  return detail::parseEnumName(kCancelReasonNames, name, out);
}
bool parse(std::string_view name, ResponseEndReason& out) {
  return detail::parseEnumName(kResponseEndReasonNames, name, out);
}
bool parse(std::string_view name, ServerMode& out) {
  return detail::parseEnumName(kServerModeNames, name, out);
}
bool parse(std::string_view name, ErrorCode& out) {
  return detail::parseEnumName(kErrorCodeNames, name, out);
}
bool parse(std::string_view name, UpdateFailureReason& out) {
  return detail::parseEnumName(kUpdateFailureReasonNames, name, out);
}

bool isAlwaysFatal(ErrorCode code) {
  return code == ErrorCode::unsupported_protocol || code == ErrorCode::unauthorized ||
         code == ErrorCode::hello_timeout;
}

namespace {
template <typename T>
constexpr std::string_view typeName() {
  if constexpr (std::is_same_v<T, HelloMessage>) return "hello";
  if constexpr (std::is_same_v<T, AudioStartMessage>) return "audio_start";
  if constexpr (std::is_same_v<T, AudioEndMessage>) return "audio_end";
  if constexpr (std::is_same_v<T, CancelMessage>) return "cancel";
  if constexpr (std::is_same_v<T, PingMessage>) return "ping";
  if constexpr (std::is_same_v<T, PongMessage>) return "pong";
  if constexpr (std::is_same_v<T, WelcomeMessage>) return "welcome";
  if constexpr (std::is_same_v<T, TranscriptMessage>) return "transcript";
  if constexpr (std::is_same_v<T, ResponseStartMessage>) return "response_start";
  if constexpr (std::is_same_v<T, PlayLocalSoundMessage>) return "play_local_sound";
  if constexpr (std::is_same_v<T, PlayRadioMessage>) return "play_radio";
  if constexpr (std::is_same_v<T, ResponseEndMessage>) return "response_end";
  if constexpr (std::is_same_v<T, FirmwareUpdateMessage>) return "firmware_update";
  if constexpr (std::is_same_v<T, ErrorMessage>) return "error";
  return {};
}
}  // namespace

std::string_view messageType(const ClientMessage& message) {
  return std::visit([](const auto& m) { return typeName<std::decay_t<decltype(m)>>(); }, message);
}

std::string_view messageType(const ServerMessage& message) {
  return std::visit([](const auto& m) { return typeName<std::decay_t<decltype(m)>>(); }, message);
}

}  // namespace guineapig
