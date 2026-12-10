// Konstanty protokolu v1. Zdroj pravdy: packages/protocol/src/constants.ts a PROTOCOL.md.
// Čisté C++17 bez ESP-IDF, stejné na desce i v hostových testech.
#pragma once

#include <array>
#include <cstdint>
#include <optional>
#include <string_view>

namespace guineapig {

/** Verze protokolu na drátě. */
inline constexpr int kProtocolVersion = 1;

/** Formát audia v obou směrech (PCM s16le, mono, 16 kHz). */
inline constexpr std::string_view kAudioFormatName = "pcm_s16le";
inline constexpr int kAudioSampleRate = 16000;
inline constexpr int kAudioChannels = 1;
inline constexpr int kBytesPerSample = 2;
inline constexpr int kAudioBytesPerSecond = kAudioSampleRate * kBytesPerSample;

/** Limity z `welcome.limits` (PROTOCOL.md oddíl 5). Celá čísla v ms nebo bajtech. */
struct Limits {
  int64_t helloTimeoutMs;
  int64_t maxUtteranceMs;
  int64_t minUtteranceMs;
  int64_t audioIdleTimeoutMs;
  int64_t processingTimeoutMs;
  int64_t maxResponseMs;
  int64_t pingIntervalMs;
  int64_t connectionTimeoutMs;
  int64_t maxExchangesPerMinute;
  int64_t maxJsonBytes;
  int64_t maxBinaryBytes;
};

inline constexpr Limits kDefaultLimits = {
    /*helloTimeoutMs=*/5000,
    /*maxUtteranceMs=*/15000,
    /*minUtteranceMs=*/300,
    /*audioIdleTimeoutMs=*/5000,
    /*processingTimeoutMs=*/20000,
    /*maxResponseMs=*/30000,
    /*pingIntervalMs=*/15000,
    /*connectionTimeoutMs=*/45000,
    /*maxExchangesPerMinute=*/10,
    /*maxJsonBytes=*/8192,
    /*maxBinaryBytes=*/16384,
};

/** Tolerance nad maxUtteranceMs, než backend vrátí audio_too_long. */
inline constexpr int64_t kUtteranceToleranceMs = 500;
/** Klient bez pong do této doby spojení zavře a připojí se znovu. */
inline constexpr int64_t kPongTimeoutMs = 10000;
/** Maximální velikost jednoho WebSocket rámce na úrovni knihovny. */
inline constexpr int64_t kMaxFrameBytes = 65536;

/** Kódy zavření WebSocketu (PROTOCOL.md oddíl 6). */
namespace close_code {
inline constexpr int kNormal = 1000;
inline constexpr int kGoingAway = 1001;
inline constexpr int kMessageTooBig = 1009;
inline constexpr int kProtocolError = 4000;
inline constexpr int kUnauthorized = 4001;
inline constexpr int kUnsupportedProtocol = 4002;
inline constexpr int kHelloTimeout = 4003;
inline constexpr int kIdleTimeout = 4004;
/** Backend ukončil nečinné spojení kvůli úspoře; klient se připojí až při další aktivaci. */
inline constexpr int kStandby = 4005;
/** Spojení dosáhlo maximální délky; klient se připojí hned znovu. */
inline constexpr int kRenew = 4006;
}  // namespace close_code

inline constexpr int64_t kReconnectBaseDelayMs = 500;
inline constexpr int64_t kReconnectMaxDelayMs = 30000;

/**
 * Prodleva před dalším pokusem o připojení: min(30 s, 0,5 s × 2^attempt) × náhoda(0,5–1).
 * `random` je číslo z intervalu [0, 1) (v TypeScriptu Math.random()).
 */
int64_t reconnectDelayMs(int attempt, double random);

/** Zavírací kódy, po kterých se klient nemá automaticky připojovat znovu. */
bool shouldReconnectAfterClose(int code);

int64_t audioBytesToMs(int64_t bytes);
int64_t msToAudioBytes(int64_t ms);

/** Zaokrouhlení jako JavaScriptové Math.round (polovina nahoru). */
double jsRound(double value);

/** Lokální zvuky zařízení ve flash (PROTOCOL.md 4.4). */
enum class LocalSound : uint8_t { squeak, squeak_long, purr, listening, error, offline, setup };

inline constexpr std::array<LocalSound, 7> kLocalSounds = {
    LocalSound::squeak,    LocalSound::squeak_long, LocalSound::purr,  LocalSound::listening,
    LocalSound::error,     LocalSound::offline,     LocalSound::setup,
};

/** Neznámý název z `play_local_sound` klient nahradí tímto zvukem. */
inline constexpr LocalSound kDefaultLocalSound = LocalSound::squeak;

/** Hlasitost zařízení je stupeň 0–10 (PROTOCOL.md 4.4): 0 = ticho, krok 3 dB, 8 = 0 dB kodeku. */
inline constexpr int kMaxVolumeLevel = 10;
inline constexpr int kDefaultVolumeLevel = 8;
/** Hlasitost kodeku v dB pro stupeň 1–10; stupeň 0 je ztlumení (volající řeší zvlášť). */
constexpr int volumeLevelToDb(int level) { return (level - kDefaultVolumeLevel) * 3; }

/** Ze kterých zvuků zařízení náhodně vybírá reakci na wake-up slovo bez sítě (PRD 3.3). */
inline constexpr std::array<LocalSound, 3> kOfflineReactionSounds = {
    LocalSound::squeak,
    LocalSound::squeak_long,
    LocalSound::purr,
};

std::string_view nameOf(LocalSound sound);
bool parse(std::string_view name, LocalSound& out);
bool isLocalSoundName(std::string_view name);

}  // namespace guineapig
