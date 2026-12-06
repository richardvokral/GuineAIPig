/**
 * Jednoduchá detekce konce promluvy podle hlasitosti (PRD 3.3: ticho ~1 s).
 * Simulace chování zařízení po wake-up slovu; nejde o skutečný VAD model.
 */
export interface SilenceDetectorOptions {
  /** RMS (0–1), nad kterým je blok považován za řeč. */
  speechThreshold?: number;
  /** Ticho po řeči, které ukončí promluvu. */
  silenceMs?: number;
  /** Když řeč vůbec nezačne, promluva skončí po této době. */
  noSpeechTimeoutMs?: number;
}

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
    this.noSpeechTimeoutMs = options.noSpeechTimeoutMs ?? 5000;
  }

  /** Vrátí true, když má promluva skončit. */
  push(rms: number, durationMs: number): boolean {
    this.elapsedMs += durationMs;
    if (rms >= this.threshold) {
      this.speechSeen = true;
      this.silenceMs = 0;
      return false;
    }
    if (!this.speechSeen) return this.elapsedMs >= this.noSpeechTimeoutMs;
    this.silenceMs += durationMs;
    return this.silenceMs >= this.silenceLimitMs;
  }
}
