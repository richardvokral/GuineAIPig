/** Klouzavé okno: nejvýš `max` událostí za `windowMs` pro každý klíč. Limit jde měnit za běhu. */
export class RateLimiter {
  private readonly events = new Map<string, number[]>();

  constructor(
    private readonly max: () => number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Zaznamená událost, pokud je v limitu. Vrací false při překročení. */
  tryConsume(key: string): boolean {
    const t = this.now();
    const recent = (this.events.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (recent.length >= this.max()) {
      this.events.set(key, recent);
      return false;
    }
    recent.push(t);
    this.events.set(key, recent);
    return true;
  }
}

/** Denní limit výměn celého backendu (den podle UTC). Jen v paměti procesu. */
export class DailyBudget {
  private day = '';
  private used = 0;

  constructor(
    private readonly limit: () => number,
    private readonly now: () => number = Date.now,
  ) {}

  private roll(): void {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.used = 0;
    }
  }

  get remaining(): number {
    this.roll();
    return Math.max(0, this.limit() - this.used);
  }

  /** Výměny započtené dnes. */
  get usedToday(): number {
    this.roll();
    return this.used;
  }

  tryConsume(): boolean {
    this.roll();
    if (this.used >= this.limit()) return false;
    this.used++;
    return true;
  }
}
