import type { ChatTurn } from './providers/types.js';

/** Krátkodobý kontext konverzace podle client.id (přežije reconnect). Jen v paměti. */
export class ConversationStore {
  private readonly entries = new Map<string, { turns: ChatTurn[]; updatedAt: number }>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxTurns: number,
    private readonly now: () => number = Date.now,
  ) {}

  get(clientId: string): readonly ChatTurn[] {
    this.sweep();
    return this.entries.get(clientId)?.turns ?? [];
  }

  append(clientId: string, ...turns: ChatTurn[]): void {
    this.sweep();
    const all = [...(this.entries.get(clientId)?.turns ?? []), ...turns];
    this.entries.set(clientId, { turns: all.slice(-this.maxTurns), updatedAt: this.now() });
  }

  /** Zapomene kontext klienta (změna osobnosti). */
  clear(clientId: string): void {
    this.entries.delete(clientId);
  }

  get size(): number {
    return this.entries.size;
  }

  private sweep(): void {
    const t = this.now();
    for (const [key, entry] of this.entries) {
      if (t - entry.updatedAt > this.ttlMs) this.entries.delete(key);
    }
  }
}
