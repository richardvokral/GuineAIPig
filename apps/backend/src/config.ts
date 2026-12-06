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

export interface Config {
  port: number;
  host: string;
  mode: 'mock' | 'live';
  /** undefined = autentizace vypnutá (jen v režimu mock). */
  tokenSecret: string | undefined;
  allowedOrigins: string[];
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
  // Nasazený backend (Railway nastavuje RAILWAY_ENVIRONMENT_ID) nikdy neběží bez tokenů
  // a bez seznamu povolených originů, ani v režimu mock (PRD 5).
  if (env.RAILWAY_ENVIRONMENT_ID) {
    if (!e.SESSION_TOKEN_SECRET) {
      throw new ConfigError(
        'Deployed backend (RAILWAY_ENVIRONMENT_ID) requires SESSION_TOKEN_SECRET',
      );
    }
    if (e.ALLOWED_ORIGINS.length === 0) {
      throw new ConfigError('Deployed backend (RAILWAY_ENVIRONMENT_ID) requires ALLOWED_ORIGINS');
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
  if (e.AI_MODE === 'live') {
    throw new ConfigError(
      'AI_MODE=live is not implemented yet: AI providers are waiting for a decision (docs/STATUS.md)',
    );
  }
  return {
    port: e.PORT,
    host: e.HOST,
    mode: e.AI_MODE,
    tokenSecret: e.SESSION_TOKEN_SECRET,
    allowedOrigins: e.ALLOWED_ORIGINS,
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
  };
}
