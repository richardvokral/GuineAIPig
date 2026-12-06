import { AUDIO_FORMAT, Resampler, floatToPcm16 } from '@guineaipig/protocol';

export interface CaptureChunk {
  /** PCM s16le mono 16 kHz. */
  pcm: Int16Array;
  /** Hlasitost bloku (RMS 0–1). */
  rms: number;
  durationMs: number;
}

/**
 * Nahrávání z mikrofonu přes AudioWorklet, převod na 16 kHz PCM.
 * Mikrofon se otevírá jen na dobu promluvy a pak se uvolní.
 */
export class MicCapture {
  private context: AudioContext | undefined;
  private stream: MediaStream | undefined;
  private node: AudioWorkletNode | undefined;
  private source: MediaStreamAudioSourceNode | undefined;

  get active(): boolean {
    return this.stream !== undefined;
  }

  async start(onChunk: (chunk: CaptureChunk) => void): Promise<void> {
    if (this.active) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.stream = stream;
    const context = this.context ?? new AudioContext();
    this.context = context;
    if (context.state === 'suspended') await context.resume();
    await context.audioWorklet.addModule('/worklets/pcm-capture.js');
    const resampler = new Resampler(context.sampleRate, AUDIO_FORMAT.sampleRate);
    const source = context.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(context, 'pcm-capture');
    node.port.onmessage = (event: MessageEvent<Float32Array>) => {
      const resampled = resampler.process(event.data);
      if (resampled.length === 0) return;
      let sum = 0;
      for (const v of resampled) sum += v * v;
      onChunk({
        pcm: floatToPcm16(resampled),
        rms: Math.sqrt(sum / resampled.length),
        durationMs: (resampled.length / AUDIO_FORMAT.sampleRate) * 1000,
      });
    };
    source.connect(node);
    this.source = source;
    this.node = node;
  }

  stop(): void {
    this.source?.disconnect();
    if (this.node) {
      this.node.port.onmessage = null;
      this.node.disconnect();
    }
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.source = undefined;
    this.node = undefined;
    this.stream = undefined;
  }

  async dispose(): Promise<void> {
    this.stop();
    await this.context?.close();
    this.context = undefined;
  }
}
