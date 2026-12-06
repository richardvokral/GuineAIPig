/**
 * HTTP rozhraní backendu vedle WebSocketu (PROTOCOL.md oddíl 9): `/healthz` pro kontrolu
 * dostupnosti, `/status` pro administraci webu. Typy sdílí backend i web.
 */
import type { Limits } from './constants.js';
import type { ClientKind, ErrorCode, Metrics, ServerMode } from './messages.js';

/** `GET /healthz`: veřejné, bez citlivých údajů. */
export interface HealthResponse {
  status: 'ok';
  mode: ServerMode;
  version: string;
  uptimeS: number;
  sessions: number;
  authRequired: boolean;
}

export interface LatencySummary {
  count: number;
  p50: number;
  p90: number;
  max: number;
}

export type LatencyMetric = Exclude<keyof Metrics, 'responseAudioMs'>;

export interface ClientSeen {
  id: string;
  kind: ClientKind;
  version: string;
  /** ISO 8601. */
  lastSeenAt: string;
  connected: boolean;
}

/** `GET /status`: jen s tokenem `admin` (pokud má backend `SESSION_TOKEN_SECRET`). Bez přepisů. */
export interface BackendStatus {
  mode: ServerMode;
  version: string;
  uptimeS: number;
  authRequired: boolean;
  limits: Limits;
  dailyExchangeLimit: number;
  /** Poskytovatelé a modely, např. `elevenlabs:scribe_v3` (v mocku `mock-*`). */
  providers: { stt: string; llm: string; tts: string };
  /** Úsporný režim (4005) a obnova spojení (4006) v ms; 0 = vypnuto (PROTOCOL.md 6). */
  connection: { idleDisconnectMs: number; maxConnectionMs: number };
  /** Spotřeba za aktuální den (UTC). Jen v paměti, restart ji vynuluje. */
  today: {
    date: string;
    /** Výměny započtené do `dailyExchangeLimit`. */
    budgetUsed: number;
    completed: number;
    cancelled: number;
    errors: number;
    /** Z dokončených: příkazy vyřízené lokálním zvukem (bez LLM a TTS). */
    commands: number;
    errorsByCode: Partial<Record<ErrorCode, number>>;
    /** Délka přijatého a odeslaného audia v sekundách (podklad pro odhad nákladů). */
    audioInS: number;
    audioOutS: number;
  };
  /** Latence posledních `latencySample` dokončených výměn (ms). */
  latency: Partial<Record<LatencyMetric, LatencySummary>>;
  latencySample: number;
  /** Naposledy viděné klienty, nejnovější první. */
  clients: ClientSeen[];
}
