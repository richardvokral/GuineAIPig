import { z } from 'zod';
import { DEFAULT_LIMITS, type Limits } from '@guineaipig/protocol';
import type { LogLevel } from './logger.js';

const booleanFromEnv = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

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
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  LOG_TRANSCRIPTS: booleanFromEnv,
  MOCK_LATENCY_MS: z.coerce.number().int().min(0).max(10_000).default(300),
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
  };
}
