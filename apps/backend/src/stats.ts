/**
 * Přehled spotřeby a latence pro administraci (`GET /status`, PROTOCOL.md oddíl 9).
 * Jen počty a časy, žádné přepisy ani audio. Jen v paměti procesu, den podle UTC.
 */
import type {
  BackendStatus,
  ClientKind,
  ClientSeen,
  ErrorCode,
  LatencyMetric,
  LatencySummary,
  Metrics,
  ResponseEndReason,
} from '@guineaipig/protocol';

export const LATENCY_SAMPLE = 50;
const MAX_CLIENTS = 20;
const LATENCY_METRICS: readonly LatencyMetric[] = [
  'totalMs',
  'firstAudioMs',
  'sttMs',
  'llmMs',
  'ttsMs',
];

export interface ExchangeOutcome {
  reason: ResponseEndReason;
  errorCode?: ErrorCode;
  /** Vyřízeno lokálním zvukem (příkaz), bez LLM a TTS. */
  command?: boolean;
  /** Délka přijatého audia promluvy. */
  utteranceMs: number;
  metrics?: Metrics;
}

type Today = BackendStatus['today'];

function emptyDay(date: string): Omit<Today, 'budgetUsed'> {
  return {
    date,
    completed: 0,
    cancelled: 0,
    errors: 0,
    commands: 0,
    errorsByCode: {},
    audioInS: 0,
    audioOutS: 0,
  };
}

/** Percentil z vzestupně seřazených hodnot (nejbližší pořadí). */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}

export function summarize(values: readonly number[]): LatencySummary | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: percentile(sorted, 50),
    p90: percentile(sorted, 90),
    max: sorted[sorted.length - 1] ?? 0,
  };
}

interface ClientEntry {
  kind: ClientKind;
  version: string;
  lastSeenAt: number;
  sessions: number;
}

export class UsageStats {
  private day: Omit<Today, 'budgetUsed'>;
  private readonly recent: Metrics[] = [];
  private readonly clients = new Map<string, ClientEntry>();

  constructor(private readonly now: () => number = Date.now) {
    this.day = emptyDay(this.today());
  }

  private today(): string {
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  private roll(): void {
    const date = this.today();
    if (date !== this.day.date) this.day = emptyDay(date);
  }

  recordExchange(outcome: ExchangeOutcome): void {
    this.roll();
    const day = this.day;
    day.audioInS += outcome.utteranceMs / 1000;
    if (outcome.reason === 'completed') {
      day.completed++;
      if (outcome.command) day.commands++;
      if (outcome.metrics) {
        day.audioOutS += (outcome.metrics.responseAudioMs ?? 0) / 1000;
        this.recent.push(outcome.metrics);
        if (this.recent.length > LATENCY_SAMPLE) this.recent.shift();
      }
    } else if (outcome.reason === 'cancelled') {
      day.cancelled++;
    } else {
      day.errors++;
      if (outcome.errorCode) {
        day.errorsByCode[outcome.errorCode] = (day.errorsByCode[outcome.errorCode] ?? 0) + 1;
      }
    }
  }

  clientConnected(id: string, kind: ClientKind, version: string): void {
    const entry = this.clients.get(id);
    this.clients.delete(id); // znovu vložit = nejnovější na konci
    this.clients.set(id, {
      kind,
      version,
      lastSeenAt: this.now(),
      sessions: (entry?.sessions ?? 0) + 1,
    });
    while (this.clients.size > MAX_CLIENTS) {
      const oldest = [...this.clients].find(([, c]) => c.sessions === 0);
      if (!oldest) break;
      this.clients.delete(oldest[0]);
    }
  }

  clientDisconnected(id: string): void {
    const entry = this.clients.get(id);
    if (!entry) return;
    entry.sessions = Math.max(0, entry.sessions - 1);
    entry.lastSeenAt = this.now();
  }

  snapshot(
    budgetUsed: number,
  ): Pick<BackendStatus, 'today' | 'latency' | 'latencySample' | 'clients'> {
    this.roll();
    const latency: BackendStatus['latency'] = {};
    for (const metric of LATENCY_METRICS) {
      const values = this.recent.flatMap((m) => (m[metric] === undefined ? [] : [m[metric]]));
      const summary = summarize(values);
      if (summary) latency[metric] = summary;
    }
    const clients: ClientSeen[] = [...this.clients]
      .map(([id, c]) => ({
        id,
        kind: c.kind,
        version: c.version,
        lastSeenAt: new Date(c.lastSeenAt).toISOString(),
        connected: c.sessions > 0,
      }))
      .sort((a, b) => (a.lastSeenAt < b.lastSeenAt ? 1 : a.lastSeenAt > b.lastSeenAt ? -1 : 0));
    return {
      today: {
        ...this.day,
        errorsByCode: { ...this.day.errorsByCode },
        audioInS: Math.round(this.day.audioInS * 10) / 10,
        audioOutS: Math.round(this.day.audioOutS * 10) / 10,
        budgetUsed,
      },
      latency,
      latencySample: this.recent.length,
      clients,
    };
  }
}
