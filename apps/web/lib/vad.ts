/**
 * Jednoduchá detekce řeči podle hlasitosti (PRD 3.3: konec promluvy po ~1 s ticha).
 * Simulace chování zařízení po wake-up slovu; nejde o skutečný VAD model.
 */
export interface SilenceDetectorOptions {
  /** RMS (0–1), nad kterým je blok považován za řeč. */
  speechThreshold?: number;
  /** Ticho po řeči, které ukončí promluvu. */
  silenceMs?: number;
  /** Když řeč do této doby vůbec nezačne, poslech skončí bez promluvy. */
  noSpeechTimeoutMs?: number;
}

/** Výchozí čekání na řeč po aktivaci (wake-up slovo, tlačítko). */
export const NO_SPEECH_TIMEOUT_MS = 5000;

/** `silence` = promluva skončila tichem; `no_speech` = řeč vůbec nezačala. */
export type SilenceResult = 'silence' | 'no_speech' | undefined;

export class SilenceDetector {
  private speechSeen = false;
  private silenceMs = 0;
  private elapsedMs = 0;
  private readonly threshold: number;
  private readonly silenceLimitMs: number;
  private readonly noSpeechTimeoutMs: number;

  constructor(options: SilenceDetectorOptions = {}) {
    this.threshold = options.speechThreshold ?? 0.02;
    this.silenceLimitMs = options.silenceMs ?? 1000;
    this.noSpeechTimeoutMs = options.noSpeechTimeoutMs ?? NO_SPEECH_TIMEOUT_MS;
  }

  /** Zpracuje blok audia; vrátí, jestli má poslech skončit a proč. */
  push(rms: number, durationMs: number): SilenceResult {
    this.elapsedMs += durationMs;
    if (rms >= this.threshold) {
      this.speechSeen = true;
      this.silenceMs = 0;
      return undefined;
    }
    if (!this.speechSeen) {
      return this.elapsedMs >= this.noSpeechTimeoutMs ? 'no_speech' : undefined;
    }
    this.silenceMs += durationMs;
    return this.silenceMs >= this.silenceLimitMs ? 'silence' : undefined;
  }
}
