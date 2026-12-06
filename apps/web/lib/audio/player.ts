import { AUDIO_FORMAT, pcm16ToFloat } from '@guineaipig/protocol';

/** Rezerva před prvním blokem, aby přehrávání nezadrhávalo při nerovnoměrném příjmu. */
const START_DELAY_S = 0.08;

/**
 * Přehrávač PCM bloků (16 kHz mono) bez mezer mezi bloky.
 * `onIdle` se volá, když fronta sama dohraje; `stop()` ho záměrně nevolá.
 */
export class PcmPlayer {
  private context: AudioContext | undefined;
  private gain: GainNode | undefined;
  private volume = 1;
  private nextTime = 0;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private idleListener: (() => void) | undefined;

  /** Volat z uživatelské akce (autoplay politika prohlížečů). */
  async unlock(): Promise<void> {
    const context = this.ensureContext();
    if (context.state === 'suspended') await context.resume();
  }

  get playing(): boolean {
    return this.sources.size > 0;
  }

  onIdle(listener: () => void): void {
    this.idleListener = listener;
  }

  /** Hlasitost 0–1. */
  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.gain) this.gain.gain.value = this.volume;
  }

  /** Zařadí blok; vrátí jeho délku v ms (0, když není co hrát). */
  enqueue(pcm: Int16Array, sampleRate: number = AUDIO_FORMAT.sampleRate): number {
    if (pcm.length === 0) return 0;
    const context = this.ensureContext();
    const buffer = context.createBuffer(1, pcm.length, sampleRate);
    buffer.copyToChannel(pcm16ToFloat(pcm) as Float32Array<ArrayBuffer>, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain!);
    const startAt = Math.max(this.nextTime, context.currentTime + START_DELAY_S);
    source.start(startAt);
    this.nextTime = startAt + buffer.duration;
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
      if (this.sources.size === 0) this.idleListener?.();
    };
    return buffer.duration * 1000;
  }

  stop(): void {
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // už skončil
      }
    }
    this.sources.clear();
    this.nextTime = 0;
  }

  private ensureContext(): AudioContext {
    if (!this.context) {
      this.context = new AudioContext();
      this.gain = this.context.createGain();
      this.gain.gain.value = this.volume;
      this.gain.connect(this.context.destination);
    }
    return this.context;
  }
}
