import { z } from 'zod';
import { DEFAULT_LIMITS, type Limits } from '@guineaipig/protocol';
import type { LogLevel } from './logger.js';

const booleanFromEnv = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

/** Celé číslo v mezích; prázdná proměnná = nenastaveno (výchozí hodnota podle prostředí). */
const optionalInt = (min: number, max: number) =>
  z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.coerce.number().int().min(min).max(max).optional(),
  );

/** Text; prázdná proměnná = nenastaveno. */
const optionalText = (max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().max(max).optional(),
  );

const EnvSchema = z.object({
  PORT: z.coerce.number().int().min(0).max(65535).default(8787),
  HOST: z.string().default('0.0.0.0'),
  AI_MODE: z.enum(['mock', 'live']).default('mock'),
  SESSION_TOKEN_SECRET: z
    .string()
    .optional()
    .transform((v) => (v === '' ? undefined : v))
    .refine((v) => v === undefined || v.length >= 32, {
      message: 'SESSION_TOKEN_SECRET must be at least 32 characters',
    }),
  ALLOWED_ORIGINS: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  DAILY_EXCHANGE_LIMIT: z.coerce.number().int().positive().default(200),
  MAX_UTTERANCE_MS: z.coerce
    .number()
    .int()
    .min(3_000)
    .max(30_000)
    .default(DEFAULT_LIMITS.maxUtteranceMs),
  MAX_RESPONSE_MS: z.coerce
    .number()
    .int()
    .min(5_000)
    .max(60_000)
    .default(DEFAULT_LIMITS.maxResponseMs),
  MAX_EXCHANGES_PER_MINUTE: z.coerce
    .number()
    .int()
    .positive()
    .default(DEFAULT_LIMITS.maxExchangesPerMinute),
  IDLE_DISCONNECT_MS: optionalInt(0, 3_600_000),
  MAX_CONNECTION_MS: optionalInt(0, 86_400_000),
  // Skutečná AI (AI_MODE=live). Klíče jen v proměnných prostředí, nikdy v repozitáři.
  STT_PROVIDER: z.enum(['elevenlabs', 'openai']).default('elevenlabs'),
  LLM_PROVIDER: z.enum(['openai']).default('openai'),
  TTS_PROVIDER: z.enum(['elevenlabs', 'openai']).default('elevenlabs'),
  STT_MODEL: optionalText(100),
  LLM_MODEL: optionalText(100),
  TTS_MODEL: optionalText(100),
  TTS_VOICE: optionalText(100),
  TTS_SPEED: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.coerce.number().min(0.7).max(1.2).optional(),
  ),
  LLM_REASONING_EFFORT: z
    .enum(['none', 'minimal', 'low', 'medium', 'high', 'omit'])
    .default('none'),
  LLM_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(16).max(4000).default(400),
  // Zrychlený režim OpenAI: stejný model, dvojnásobná cena. `false` = běžná rychlost.
  LLM_FAST_MODE: z
    .enum(['true', 'false', '1', '0', ''])
    .optional()
    .transform((v) => v !== 'false' && v !== '0'),
  REPLY_MAX_CHARS: z.coerce.number().int().min(50).max(2000).default(400),
  // Odpověď po částech (PROTOCOL.md 4.6). `false` = původní chování: celá odpověď najednou.
  REPLY_STREAMING: z
    .enum(['true', 'false', '1', '0', ''])
    .optional()
    .transform((v) => v !== 'false' && v !== '0'),
  PIG_NAME: optionalText(40),
  PERSONA: optionalText(1500),
  OPENAI_API_KEY: optionalText(500),
  ELEVENLABS_API_KEY: optionalText(500),
  // Neon Postgres pro trvalé nastavení (PRD 3.6). Bez ní jen v paměti procesu.
  DATABASE_URL: optionalText(1000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  LOG_TRANSCRIPTS: booleanFromEnv,
  MOCK_LATENCY_MS: z.coerce.number().int().min(0).max(10_000).default(300),
});

/** Úsporný režim a obnova spojení (PROTOCOL.md 6, kódy 4005 a 4006). 0 = vypnuto. */
export interface ConnectionPolicy {
  /** Zavřít spojení, když tak dlouho neběží výměna (4005). */
  idleDisconnectMs: number;
  /** Obnovit spojení, když je otevřené tak dlouho (4006, mezi výměnami). */
  maxConnectionMs: number;
}

/**
 * Výchozí hodnoty na Vercelu: funkce smí běžet nejvýš 300 s a platí se za dobu otevřeného
 * spojení (docs/DECISIONS.md). Jinde (Railway, lokálně) je obojí vypnuté.
 */
export const VERCEL_CONNECTION_POLICY: Readonly<ConnectionPolicy> = Object.freeze({
  idleDisconnectMs: 120_000,
  maxConnectionMs: 200_000,
});

export type SttProvider = 'elevenlabs' | 'openai';
export type TtsProvider = 'elevenlabs' | 'openai';

/** Výchozí modely poskytovatelů (ověřeno v dokumentaci, docs/DECISIONS.md). */
export const DEFAULT_MODELS = {
  stt: { elevenlabs: 'scribe_v3', openai: 'gpt-transcribe' },
  llm: { openai: 'gpt-6-luna' },
  tts: { elevenlabs: 'eleven_flash_v2_5', openai: 'gpt-4o-mini-tts' },
} as const;

/** Výchozí hlas OpenAI (doporučený v dokumentaci). */
export const DEFAULT_OPENAI_VOICE = 'marin';

/**
 * Dočasný výchozí hlas ElevenLabs: „Jessica“ (premade). ElevenLabs výchozí hlasy vypíná
 * 31. 12. 2026 a mají je jen účty založené před březnem 2026; trvalé řešení je vlastní hlas
 * (Voice Design) v `TTS_VOICE` (docs/DEPLOYMENT.md).
 */
export const DEFAULT_ELEVENLABS_VOICE = 'cgSgspJ2msm6clMCkdW9';

const DEFAULT_VOICES = { elevenlabs: DEFAULT_ELEVENLABS_VOICE, openai: DEFAULT_OPENAI_VOICE };

export interface AiConfig {
  stt: { provider: SttProvider; model: string };
  llm: {
    provider: 'openai';
    model: string;
    /** `omit` = parametr se neposílá (modely bez reasoning). */
    reasoningEffort: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'omit';
    maxOutputTokens: number;
    /** Zrychlený režim (`service_tier: fast`). */
    fastMode: boolean;
  };
  tts: { provider: TtsProvider; model: string; voice: string; speed?: number };
  /** Nejdelší odpověď ve znacích (zobrazí se i přečte stejná). */
  replyMaxChars: number;
  /** První větu odpovědi poslat do TTS hned, zbytek za ní (PROTOCOL.md 4.6). */
  replyStreaming: boolean;
  persona: { name: string | undefined; personality: string | undefined };
  keys: { openai: string | undefined; elevenlabs: string | undefined };
}

export interface Config {
  port: number;
  host: string;
  mode: 'mock' | 'live';
  /** undefined = autentizace vypnutá (jen v režimu mock). */
  tokenSecret: string | undefined;
  allowedOrigins: string[];
  /** undefined = trvalé nastavení jen v paměti procesu. */
  databaseUrl: string | undefined;
  dailyExchangeLimit: number;
  limits: Limits;
  logLevel: LogLevel;
  logTranscripts: boolean;
  mockLatencyMs: number;
  /** Jak dlouho backend drží krátkodobý kontext konverzace podle client.id. */
  historyTtlMs: number;
  /** Maximální počet zpráv (uživatel + morče) v kontextu. */
  historyMaxTurns: number;
  connection: ConnectionPolicy;
  ai: AiConfig;
}

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new ConfigError(`Invalid configuration: ${details}`);
  }
  const e = parsed.data;
  if (e.AI_MODE === 'live' && !e.SESSION_TOKEN_SECRET) {
    // PRD 5: žádný veřejný anonymní placený AI endpoint.
    throw new ConfigError(
      'AI_MODE=live requires SESSION_TOKEN_SECRET (no anonymous paid endpoint)',
    );
  }
  // Nasazený backend nikdy neběží bez tokenů a bez seznamu povolených originů, ani v režimu
  // mock (PRD 5). Railway nastavuje RAILWAY_ENVIRONMENT_ID, Vercel VERCEL_ENV.
  const deployedBy = env.RAILWAY_ENVIRONMENT_ID
    ? 'RAILWAY_ENVIRONMENT_ID'
    : env.VERCEL_ENV === 'production' || env.VERCEL_ENV === 'preview'
      ? 'VERCEL_ENV'
      : undefined;
  if (deployedBy) {
    if (!e.SESSION_TOKEN_SECRET) {
      throw new ConfigError(`Deployed backend (${deployedBy}) requires SESSION_TOKEN_SECRET`);
    }
    if (e.ALLOWED_ORIGINS.length === 0) {
      throw new ConfigError(`Deployed backend (${deployedBy}) requires ALLOWED_ORIGINS`);
    }
  }
  const onVercel = Boolean(env.VERCEL);
  const connection: ConnectionPolicy = {
    idleDisconnectMs:
      e.IDLE_DISCONNECT_MS ?? (onVercel ? VERCEL_CONNECTION_POLICY.idleDisconnectMs : 0),
    maxConnectionMs:
      e.MAX_CONNECTION_MS ?? (onVercel ? VERCEL_CONNECTION_POLICY.maxConnectionMs : 0),
  };
  if (connection.idleDisconnectMs > 0 && connection.idleDisconnectMs < 10_000) {
    throw new ConfigError('IDLE_DISCONNECT_MS must be 0 (off) or at least 10000');
  }
  if (connection.maxConnectionMs > 0 && connection.maxConnectionMs < 60_000) {
    throw new ConfigError('MAX_CONNECTION_MS must be 0 (off) or at least 60000');
  }
  const ai: AiConfig = {
    stt: { provider: e.STT_PROVIDER, model: e.STT_MODEL ?? DEFAULT_MODELS.stt[e.STT_PROVIDER] },
    llm: {
      provider: e.LLM_PROVIDER,
      model: e.LLM_MODEL ?? DEFAULT_MODELS.llm[e.LLM_PROVIDER],
      reasoningEffort: e.LLM_REASONING_EFFORT,
      maxOutputTokens: e.LLM_MAX_OUTPUT_TOKENS,
      fastMode: e.LLM_FAST_MODE,
    },
    tts: {
      provider: e.TTS_PROVIDER,
      model: e.TTS_MODEL ?? DEFAULT_MODELS.tts[e.TTS_PROVIDER],
      voice: e.TTS_VOICE ?? DEFAULT_VOICES[e.TTS_PROVIDER],
      ...(e.TTS_SPEED !== undefined ? { speed: e.TTS_SPEED } : {}),
    },
    replyMaxChars: e.REPLY_MAX_CHARS,
    replyStreaming: e.REPLY_STREAMING,
    persona: { name: e.PIG_NAME, personality: e.PERSONA },
    keys: { openai: e.OPENAI_API_KEY, elevenlabs: e.ELEVENLABS_API_KEY },
  };
  if (e.AI_MODE === 'live') checkLiveAi(ai);
  return {
    port: e.PORT,
    host: e.HOST,
    mode: e.AI_MODE,
    tokenSecret: e.SESSION_TOKEN_SECRET,
    allowedOrigins: e.ALLOWED_ORIGINS,
    databaseUrl: e.DATABASE_URL,
    dailyExchangeLimit: e.DAILY_EXCHANGE_LIMIT,
    limits: {
      ...DEFAULT_LIMITS,
      maxUtteranceMs: e.MAX_UTTERANCE_MS,
      maxResponseMs: e.MAX_RESPONSE_MS,
      maxExchangesPerMinute: e.MAX_EXCHANGES_PER_MINUTE,
    },
    logLevel: e.LOG_LEVEL,
    logTranscripts: e.LOG_TRANSCRIPTS,
    mockLatencyMs: e.MOCK_LATENCY_MS,
    historyTtlMs: 5 * 60_000,
    historyMaxTurns: 10,
    connection,
    ai,
  };
}

/** Živý režim: vybraní poskytovatelé musí mít klíč. */
function checkLiveAi(ai: AiConfig): void {
  const used = new Set([ai.stt.provider, ai.llm.provider, ai.tts.provider]);
  if (used.has('openai') && !ai.keys.openai) {
    throw new ConfigError('AI_MODE=live with an OpenAI provider requires OPENAI_API_KEY');
  }
  if (used.has('elevenlabs') && !ai.keys.elevenlabs) {
    throw new ConfigError('AI_MODE=live with an ElevenLabs provider requires ELEVENLABS_API_KEY');
  }
}

/** Text varování do logu, když živý režim mluví dočasným výchozím hlasem ElevenLabs. */
export function temporaryVoiceWarning(config: Config): string | undefined {
  const { tts } = config.ai;
  if (config.mode !== 'live' || tts.provider !== 'elevenlabs') return undefined;
  if (tts.voice !== DEFAULT_ELEVENLABS_VOICE) return undefined;
  return 'TTS_VOICE není nastaven: dočasný hlas Jessica, ElevenLabs ho vypíná 31. 12. 2026';
}
