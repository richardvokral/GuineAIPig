import { AUDIO_FORMAT, pcm16ToFloat } from '@guineaipig/protocol';

/** Rezerva před prvním blokem, aby přehrávání nezadrhávalo při nerovnoměrném příjmu. */
const START_DELAY_S = 0.08;

/** Přehrávač PCM bloků (16 kHz mono) bez mezer mezi bloky. */
export class PcmPlayer {
  private context: AudioContext | undefined;
  private nextTime = 0;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private idleListener: (() => void) | undefined;

  /** Volat z uživatelské akce (autoplay politika prohlížečů). */
  async unlock(): Promise<void> {
    this.context ??= new AudioContext();
    if (this.context.state === 'suspended') await this.context.resume();
  }

  get playing(): boolean {
    return this.sources.size > 0;
  }

  onIdle(listener: () => void): void {
    this.idleListener = listener;
  }

  enqueue(pcm: Int16Array, sampleRate: number = AUDIO_FORMAT.sampleRate): void {
    if (pcm.length === 0) return;
    this.context ??= new AudioContext();
    const context = this.context;
    const buffer = context.createBuffer(1, pcm.length, sampleRate);
    buffer.copyToChannel(pcm16ToFloat(pcm) as Float32Array<ArrayBuffer>, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const startAt = Math.max(this.nextTime, context.currentTime + START_DELAY_S);
    source.start(startAt);
    this.nextTime = startAt + buffer.duration;
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
      if (this.sources.size === 0) this.idleListener?.();
    };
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
    const wasPlaying = this.sources.size > 0;
    this.sources.clear();
    this.nextTime = 0;
    if (wasPlaying) this.idleListener?.();
  }
}
