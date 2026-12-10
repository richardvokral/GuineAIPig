/** Verze protokolu. Změna znamená úpravu PROTOCOL.md, schémat i fixtures. */
export const PROTOCOL_VERSION = 1 as const;

/** Formát audia v obou směrech (PCM s16le, mono, 16 kHz). */
export const AUDIO_FORMAT = {
  format: 'pcm_s16le',
  sampleRate: 16_000,
  channels: 1,
} as const;

export const BYTES_PER_SAMPLE = 2;
export const AUDIO_BYTES_PER_SECOND = AUDIO_FORMAT.sampleRate * BYTES_PER_SAMPLE;

export interface Limits {
  helloTimeoutMs: number;
  maxUtteranceMs: number;
  minUtteranceMs: number;
  audioIdleTimeoutMs: number;
  processingTimeoutMs: number;
  maxResponseMs: number;
  pingIntervalMs: number;
  connectionTimeoutMs: number;
  maxExchangesPerMinute: number;
  maxJsonBytes: number;
  maxBinaryBytes: number;
}

export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  helloTimeoutMs: 5_000,
  maxUtteranceMs: 15_000,
  minUtteranceMs: 300,
  audioIdleTimeoutMs: 5_000,
  processingTimeoutMs: 20_000,
  maxResponseMs: 30_000,
  pingIntervalMs: 15_000,
  connectionTimeoutMs: 45_000,
  maxExchangesPerMinute: 10,
  maxJsonBytes: 8_192,
  maxBinaryBytes: 16_384,
});

/** Tolerance nad maxUtteranceMs, než backend vrátí audio_too_long. */
export const UTTERANCE_TOLERANCE_MS = 500;

/** Klient bez pong do této doby spojení zavře a připojí se znovu. */
export const PONG_TIMEOUT_MS = 10_000;

/** Maximální velikost jednoho WebSocket rámce na úrovni knihovny. */
export const MAX_FRAME_BYTES = 65_536;

export const CLOSE_CODES = {
  normal: 1000,
  goingAway: 1001,
  messageTooBig: 1009,
  protocolError: 4000,
  unauthorized: 4001,
  unsupportedProtocol: 4002,
  helloTimeout: 4003,
  idleTimeout: 4004,
  /** Backend ukončil nečinné spojení kvůli úspoře; klient se připojí až při další aktivaci. */
  standby: 4005,
  /** Spojení dosáhlo maximální délky (např. 300 s na Vercelu); klient se připojí hned znovu. */
  renew: 4006,
} as const;

export type CloseCode = (typeof CLOSE_CODES)[keyof typeof CLOSE_CODES];

export const RECONNECT_BASE_DELAY_MS = 500;
export const RECONNECT_MAX_DELAY_MS = 30_000;

/**
 * Prodleva před dalším pokusem o připojení:
 * min(30 s, 0,5 s × 2^attempt) × náhoda(0,5–1).
 */
export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const exp = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** Math.max(0, attempt));
  return Math.round(exp * (0.5 + random() * 0.5));
}

/** Zavírací kódy, po kterých se klient nemá automaticky připojovat znovu. */
export function shouldReconnectAfterClose(code: number): boolean {
  return (
    code !== CLOSE_CODES.normal &&
    code !== CLOSE_CODES.unsupportedProtocol &&
    code !== CLOSE_CODES.standby
  );
}

export function audioBytesToMs(bytes: number): number {
  return Math.round((bytes / AUDIO_BYTES_PER_SECOND) * 1000);
}

export function msToAudioBytes(ms: number): number {
  return Math.round((ms / 1000) * AUDIO_FORMAT.sampleRate) * BYTES_PER_SAMPLE;
}

/**
 * Lokální zvuky zařízení (uložené ve flash, v simulátoru v `assets/sounds/`). Viz PROTOCOL.md 4.4.
 * Neznámý název z `play_local_sound` klient nahradí zvukem DEFAULT_LOCAL_SOUND.
 */
export const LOCAL_SOUNDS = [
  'squeak',
  'squeak_long',
  'purr',
  'listening',
  'error',
  'offline',
  'setup',
] as const;
export type LocalSoundName = (typeof LOCAL_SOUNDS)[number];
export const DEFAULT_LOCAL_SOUND: LocalSoundName = 'squeak';

/**
 * Hlasitost zařízení je stupeň 0–10 (0 = ticho). Příkaz „hlasitost 8“ ji posílá v
 * `play_local_sound.volume`. Na desce je krok 3 dB a stupeň 8 odpovídá 0 dB kodeku.
 */
export const MAX_VOLUME_LEVEL = 10;
export const DEFAULT_VOLUME_LEVEL = 8;

/** Ze kterých zvuků zařízení náhodně vybírá reakci na wake-up slovo bez sítě (PRD 3.3). */
export const OFFLINE_REACTION_SOUNDS = [
  'squeak',
  'squeak_long',
  'purr',
] as const satisfies readonly LocalSoundName[];

export function isLocalSoundName(sound: string): sound is LocalSoundName {
  return (LOCAL_SOUNDS as readonly string[]).includes(sound);
}
