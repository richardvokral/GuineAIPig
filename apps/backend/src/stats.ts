/**
 * Přehled spotřeby pro administraci (`GET /status`, PROTOCOL.md oddíl 9).
 * Jen počty a časy, žádné přepisy ani audio. Jen v paměti procesu, den podle UTC.
 */
import type {
  BackendStatus,
  ClientKind,
  ClientSeen,
  ErrorCode,
  Metrics,
  ResponseEndReason,
} from '@guineaipig/protocol';

const MAX_CLIENTS = 20;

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

interface ClientEntry {
  kind: ClientKind;
  version: string;
  lastSeenAt: number;
  sessions: number;
}

export class UsageStats {
  private day: Omit<Today, 'budgetUsed'>;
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

  snapshot(budgetUsed: number): Pick<BackendStatus, 'today' | 'clients'> {
    this.roll();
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
      clients,
    };
  }
}
