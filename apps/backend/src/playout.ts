/**
 * Zásoba zvuku pro klienta. Zařízení hraje první blok hned, jak přijde, a vlastní zásobu nemá:
 * hlas, který vzniká po kouscích nebo pomaleji než řeč, by se v něm trhal. Backend proto
 * začátek odpovědi chvíli drží a pak ho pošle najednou.
 */
import { audioBytesToMs, msToAudioBytes } from '@guineaipig/protocol';

/** Kolik zvuku má klient dostat napřed. Rychlý hlas ho vyrobí za zlomek téhle doby. */
export const LEAD_MS = 400;
/**
 * O kolik zvuku smí být klient napřed. Fronta v zařízení pojme 32 s a co se nevejde, zahodí;
 * delší odpověď se proto posílá průběžně, jak ji hračka přehrává.
 */
export const MAX_AHEAD_MS = 20_000;
/** Pomalému hlasu se zásoba zvětšuje, ale déle než tohle se na ni nečeká. */
const MAX_HOLD_MS = 1_500;
/** Délka řeči podle textu (čeština, normální tempo); stačí hrubý odhad. */
const SPEECH_MS_PER_CHAR = 70;
/** Rezerva na kolísání rychlosti syntézy. */
const RATE_RESERVE = 0.9;
/**
 * Rámec 64 ms: přesně jeden blok fronty přehrávání ve firmwaru (1024 vzorků, 512 bloků).
 * Jiné délky by zabíraly bloky neúplně a dlouhá odpověď by se do fronty nevešla.
 */
export const FRAME_BYTES = msToAudioBytes(64);

export class Playout {
  /** Jak dlouho čekal začátek odpovědi na zásobu. */
  holdMs = 0;
  /** Kolikrát a na jak dlouho klientovi došel zvuk (odhad, bez zpoždění sítě). */
  stalls = 0;
  stallMs = 0;

  private pending = new Uint8Array(0);
  private expectedMs = 0;
  private sentMs = 0;
  private hold: { since: number; bytes: number } | undefined;
  /** Kdy klient dohraje, co dostal. Bez hodnoty ještě nic nedostal. */
  private endsAt: number | undefined;

  constructor(private readonly now: () => number) {}

  /** Jak dlouho s dalším zvukem počkat, aby se klientovi vešel do fronty. */
  waitMs(): number {
    return Math.max(0, (this.endsAt ?? 0) - this.now() - MAX_AHEAD_MS);
  }

  /** Přibude řeč tohoto textu. */
  expect(text: string): void {
    this.expectedMs += text.length * SPEECH_MS_PER_CHAR;
  }

  /** Přidá zvuk ze syntézy a vrátí rámce, které se mají odeslat hned. */
  push(bytes: Uint8Array): Uint8Array[] {
    if (bytes.byteLength === 0) return [];
    const now = this.now();
    const joined = new Uint8Array(this.pending.byteLength + bytes.byteLength);
    joined.set(this.pending);
    joined.set(bytes, this.pending.byteLength);
    this.pending = joined;
    if (!this.hold && (this.endsAt === undefined || now > this.endsAt)) {
      this.hold = { since: now, bytes: joined.byteLength };
    }
    return this.hold && !this.hasLead(now) ? [] : this.release(now, false);
  }

  /** Část odpovědi skončila: vrátí všechno zbývající. */
  flush(): Uint8Array[] {
    return this.release(this.now(), true);
  }

  private hasLead(now: number): boolean {
    const held = audioBytesToMs(this.pending.byteLength);
    if (held < LEAD_MS || !this.hold) return false;
    const elapsed = now - this.hold.since;
    if (elapsed >= MAX_HOLD_MS) return true;
    if (elapsed <= 0) return true;
    // Pomalejší než řeč: o to, co během přehrávání nestihne vzniknout, začít později.
    const rate = ((held - audioBytesToMs(this.hold.bytes)) / elapsed) * RATE_RESERVE;
    if (rate >= 1) return true;
    const remaining = Math.max(0, this.expectedMs - this.sentMs - held);
    return held >= LEAD_MS + remaining * (1 / Math.max(rate, 0.01) - 1);
  }

  private release(now: number, all: boolean): Uint8Array[] {
    const size = all
      ? this.pending.byteLength
      : this.pending.byteLength - (this.pending.byteLength % FRAME_BYTES);
    if (size === 0) return [];
    if (this.endsAt === undefined) {
      this.holdMs = this.hold ? now - this.hold.since : 0;
    } else if (now > this.endsAt) {
      this.stalls++;
      this.stallMs += now - this.endsAt;
    }
    this.hold = undefined;
    const frames: Uint8Array[] = [];
    for (let o = 0; o < size; o += FRAME_BYTES) {
      frames.push(this.pending.slice(o, Math.min(o + FRAME_BYTES, size)));
    }
    this.pending = this.pending.slice(size);
    const ms = audioBytesToMs(size);
    this.sentMs += ms;
    this.endsAt = Math.max(this.endsAt ?? now, now) + ms;
    return frames;
  }
}
