import { z } from 'zod';
import { AUDIO_FORMAT, MAX_VOLUME_LEVEL, PROTOCOL_VERSION } from './constants.js';

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export const IdSchema = z.string().min(1).max(64).regex(ID_PATTERN);
export const ExchangeIdSchema = IdSchema;
export const ClientKindSchema = z.enum(['simulator', 'device']);
export const AudioTriggerSchema = z.enum(['button', 'wake_word', 'ptt', 'file', 'follow_up']);
export const AudioEndReasonSchema = z.enum(['released', 'silence', 'max_length', 'file_end']);
export const CancelReasonSchema = z.enum(['button', 'user', 'client_error', 'no_speech']);
export const ResponseEndReasonSchema = z.enum(['completed', 'cancelled', 'error']);
export const ServerModeSchema = z.enum(['mock', 'live']);
export const LocalSoundSchema = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[a-z0-9_]+$/);

/** Identifikátor osobnosti morčete; významy zná jen backend. */
export const PersonaSchema = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[a-z0-9_]+$/);

/** Co klient umí navíc: `firmware_update`, `radio`. Neznámé hodnoty backend ignoruje. */
export const CapabilitySchema = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[a-z0-9_]+$/);

/** Verze vydaného firmwaru, např. `0.2.0` (PROTOCOL.md 4.7). */
export const FirmwareVersionSchema = z
  .string()
  .max(32)
  .regex(/^[0-9]+\.[0-9]+\.[0-9]+$/);

/** `download` = nešla stáhnout nebo zapsat; `rolled_back` = nenaběhla, běží předchozí verze. */
export const UpdateFailureReasonSchema = z.enum(['download', 'rolled_back']);

export const FailedUpdateSchema = z.object({
  /** `updateId` z `firmware_update`. */
  updateId: IdSchema,
  version: FirmwareVersionSchema,
  reason: UpdateFailureReasonSchema,
});

export const ErrorCodeSchema = z.enum([
  'invalid_message',
  'unsupported_protocol',
  'unauthorized',
  'hello_timeout',
  'unknown_exchange',
  'unexpected_audio',
  'audio_too_short',
  'audio_too_long',
  'no_speech',
  'timeout',
  'rate_limited',
  'daily_limit_reached',
  'stt_failed',
  'llm_failed',
  'tts_failed',
  'internal_error',
]);

const PingFields = {
  id: z.number().int().nonnegative(),
  t: z.number().nonnegative(),
};

// ---------- klient → backend ----------

export const HelloSchema = z.object({
  type: z.literal('hello'),
  // Libovolné celé číslo, aby backend mohl odpovědět unsupported_protocol místo invalid_message.
  protocol: z.number().int().positive(),
  client: z.object({
    kind: ClientKindSchema,
    id: IdSchema,
    version: z.string().min(1).max(32),
  }),
  token: z.string().min(1).max(2048).optional(),
  /** Osobnost uložená v klientovi (z dřívějšího `response_start.persona`). */
  persona: PersonaSchema.optional(),
  /** Bez uvedené schopnosti backend příslušnou zprávu neposílá. */
  capabilities: z.array(CapabilitySchema).max(16).optional(),
  /** Poslední aktualizace, která se nepovedla. */
  failedUpdate: FailedUpdateSchema.optional(),
});

export const AudioStartSchema = z.object({
  type: z.literal('audio_start'),
  exchangeId: ExchangeIdSchema,
  trigger: AudioTriggerSchema,
  simulated: z.boolean().optional(),
});

export const AudioEndSchema = z.object({
  type: z.literal('audio_end'),
  exchangeId: ExchangeIdSchema,
  reason: AudioEndReasonSchema,
});

export const CancelSchema = z.object({
  type: z.literal('cancel'),
  exchangeId: ExchangeIdSchema,
  reason: CancelReasonSchema,
});

export const PingSchema = z.object({ type: z.literal('ping'), ...PingFields });
export const PongSchema = z.object({ type: z.literal('pong'), ...PingFields });

export const ClientMessageSchema = z.discriminatedUnion('type', [
  HelloSchema,
  AudioStartSchema,
  AudioEndSchema,
  CancelSchema,
  PingSchema,
  PongSchema,
]);

// ---------- backend → klient ----------

export const LimitsSchema = z.object({
  helloTimeoutMs: z.number().int().positive(),
  maxUtteranceMs: z.number().int().positive(),
  minUtteranceMs: z.number().int().nonnegative(),
  audioIdleTimeoutMs: z.number().int().positive(),
  processingTimeoutMs: z.number().int().positive(),
  maxResponseMs: z.number().int().positive(),
  pingIntervalMs: z.number().int().positive(),
  connectionTimeoutMs: z.number().int().positive(),
  maxExchangesPerMinute: z.number().int().positive(),
  maxJsonBytes: z.number().int().positive(),
  maxBinaryBytes: z.number().int().positive(),
});

export const AudioFormatSchema = z.object({
  format: z.literal(AUDIO_FORMAT.format),
  sampleRate: z.literal(AUDIO_FORMAT.sampleRate),
  channels: z.literal(AUDIO_FORMAT.channels),
});

export const WelcomeSchema = z.object({
  type: z.literal('welcome'),
  protocol: z.literal(PROTOCOL_VERSION),
  sessionId: IdSchema,
  mode: ServerModeSchema,
  serverVersion: z.string().min(1).max(32),
  audio: AudioFormatSchema,
  limits: LimitsSchema,
});

export const TranscriptSchema = z.object({
  type: z.literal('transcript'),
  exchangeId: ExchangeIdSchema,
  text: z.string().max(4000),
});

export const ResponseStartSchema = z.object({
  type: z.literal('response_start'),
  exchangeId: ExchangeIdSchema,
  /** Text odpovědi; při odpovědi po částech jen její začátek (zbytek v `response_end.text`). */
  text: z.string().max(4000),
  /** Nová osobnost („já jsem babička“); klient si ji uloží a posílá v `hello.persona`. */
  persona: PersonaSchema.optional(),
});

export const PlayLocalSoundSchema = z.object({
  type: z.literal('play_local_sound'),
  exchangeId: ExchangeIdSchema,
  sound: LocalSoundSchema,
  /** Nová hlasitost zařízení 0–10 (příkaz „hlasitost 8“); klient ji nastaví a uloží. */
  volume: z.number().int().min(0).max(MAX_VOLUME_LEVEL).optional(),
});

/** Internetové rádio (PROTOCOL.md 4.8). Zvuk si klient stahuje sám, ne přes backend. */
export const PlayRadioSchema = z.object({
  type: z.literal('play_radio'),
  exchangeId: ExchangeIdSchema,
  /** Název stanice pro zobrazení a log. */
  name: z.string().min(1).max(64),
  /** Stream MP3 nebo AAC (ADTS); jen HTTPS. */
  url: z
    .string()
    .max(512)
    .regex(/^https:\/\/[!-~]+$/),
});

/** Potvrzená verze firmwaru. Adresu si zařízení skládá samo, backend ji neurčuje. */
export const FirmwareUpdateSchema = z.object({
  type: z.literal('firmware_update'),
  /** Mění se s každým potvrzením; verzi se stejným ID zařízení po návratu znovu nezkouší. */
  updateId: IdSchema,
  version: FirmwareVersionSchema,
});

const DurationMs = z.number().int().nonnegative();

export const MetricsSchema = z.object({
  sttMs: DurationMs.optional(),
  llmMs: DurationMs.optional(),
  ttsMs: DurationMs.optional(),
  firstAudioMs: DurationMs.optional(),
  totalMs: DurationMs.optional(),
  responseAudioMs: DurationMs.optional(),
});

export const ResponseEndSchema = z.object({
  type: z.literal('response_end'),
  exchangeId: ExchangeIdSchema,
  reason: ResponseEndReasonSchema,
  metrics: MetricsSchema.optional(),
  /** Celý text odpovědi, když `response_start.text` nesl jen její začátek. */
  text: z.string().max(4000).optional(),
});

export const ErrorSchema = z.object({
  type: z.literal('error'),
  code: ErrorCodeSchema,
  message: z.string().max(500),
  fatal: z.boolean(),
  exchangeId: ExchangeIdSchema.optional(),
});

export const ServerMessageSchema = z.discriminatedUnion('type', [
  WelcomeSchema,
  TranscriptSchema,
  ResponseStartSchema,
  PlayLocalSoundSchema,
  PlayRadioSchema,
  ResponseEndSchema,
  FirmwareUpdateSchema,
  ErrorSchema,
  PingSchema,
  PongSchema,
]);

// ---------- typy ----------

export type ClientKind = z.infer<typeof ClientKindSchema>;
export type AudioTrigger = z.infer<typeof AudioTriggerSchema>;
export type AudioEndReason = z.infer<typeof AudioEndReasonSchema>;
export type CancelReason = z.infer<typeof CancelReasonSchema>;
export type ResponseEndReason = z.infer<typeof ResponseEndReasonSchema>;
export type ServerMode = z.infer<typeof ServerModeSchema>;
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;
export type Metrics = z.infer<typeof MetricsSchema>;

export type UpdateFailureReason = z.infer<typeof UpdateFailureReasonSchema>;
export type FailedUpdate = z.infer<typeof FailedUpdateSchema>;

export type HelloMessage = z.infer<typeof HelloSchema>;
export type AudioStartMessage = z.infer<typeof AudioStartSchema>;
export type AudioEndMessage = z.infer<typeof AudioEndSchema>;
export type CancelMessage = z.infer<typeof CancelSchema>;
export type PingMessage = z.infer<typeof PingSchema>;
export type PongMessage = z.infer<typeof PongSchema>;
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

export type WelcomeMessage = z.infer<typeof WelcomeSchema>;
export type TranscriptMessage = z.infer<typeof TranscriptSchema>;
export type ResponseStartMessage = z.infer<typeof ResponseStartSchema>;
export type PlayLocalSoundMessage = z.infer<typeof PlayLocalSoundSchema>;
export type PlayRadioMessage = z.infer<typeof PlayRadioSchema>;
export type ResponseEndMessage = z.infer<typeof ResponseEndSchema>;
export type FirmwareUpdateMessage = z.infer<typeof FirmwareUpdateSchema>;
export type ErrorMessage = z.infer<typeof ErrorSchema>;
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

/** Chyby, které vždy ukončují spojení. */
export const FATAL_ERROR_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'unsupported_protocol',
  'unauthorized',
  'hello_timeout',
]);
