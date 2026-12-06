/**
 * Pomocné funkce pro audio ve formátu protokolu (PCM s16le, mono).
 * Bez závislostí na Node.js nebo prohlížeči.
 */

export function floatToPcm16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i] ?? 0));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

export function pcm16ToFloat(input: Int16Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = input[i] ?? 0;
    out[i] = s < 0 ? s / 0x8000 : s / 0x7fff;
  }
  return out;
}

/** Int16 vzorky → bajty little-endian (nezávisle na endianitě platformy). */
export function pcm16ToBytes(samples: Int16Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i] ?? 0, true);
  return bytes;
}

/** Bajty little-endian → Int16 vzorky. Lichý poslední bajt se ignoruje. */
export function bytesToPcm16(bytes: Uint8Array): Int16Array {
  const count = Math.floor(bytes.byteLength / 2);
  const out = new Int16Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < count; i++) out[i] = view.getInt16(i * 2, true);
  return out;
}

/** Průměrná hlasitost (RMS) v rozsahu 0–1. */
export function rms(samples: Int16Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const s of samples) sum += (s / 0x8000) ** 2;
  return Math.sqrt(sum / samples.length);
}

/** Rozdělí buffer na rámce o nejvýš `frameBytes` bajtech (sudý počet). */
export function chunkBytes(bytes: Uint8Array, frameBytes: number): Uint8Array[] {
  const size = Math.max(2, frameBytes - (frameBytes % 2));
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += size) {
    chunks.push(bytes.subarray(offset, Math.min(offset + size, bytes.byteLength)));
  }
  return chunks;
}

/**
 * Převzorkování po blocích se zachováním stavu mezi bloky.
 * Při podvzorkování nejdřív dolní propust (2× Butterworth 2. řádu), pak lineární interpolace.
 * Pro řeč dostačující kvalita; nejde o hi-fi resampler.
 */
export class Resampler {
  private readonly ratio: number;
  private readonly filters: Biquad[];
  private position = 0;
  private previous = 0;
  private hasPrevious = false;

  constructor(
    readonly fromRate: number,
    readonly toRate: number,
  ) {
    if (fromRate <= 0 || toRate <= 0) throw new Error('Sample rates must be positive');
    this.ratio = fromRate / toRate;
    this.filters =
      fromRate > toRate
        ? [Biquad.lowpass(fromRate, toRate * 0.45), Biquad.lowpass(fromRate, toRate * 0.45)]
        : [];
  }

  process(input: Float32Array): Float32Array {
    if (this.fromRate === this.toRate) return input.slice();
    const filtered = this.filters.length > 0 ? input.slice() : input;
    for (const filter of this.filters) filter.processInPlace(filtered);

    // position = poloha dalšího výstupního vzorku v souřadnicích vstupu,
    // kde index -1 odpovídá poslednímu vzorku z předchozího bloku.
    const out: number[] = [];
    const sampleAt = (index: number): number =>
      index < 0 ? this.previous : (filtered[index] ?? 0);
    const start = this.hasPrevious ? -1 : 0;
    while (this.position <= filtered.length - 1) {
      if (this.position < start) {
        this.position = start;
      }
      const base = Math.floor(this.position);
      const frac = this.position - base;
      const a = sampleAt(base);
      const b = base + 1 <= filtered.length - 1 ? sampleAt(base + 1) : a;
      out.push(a + (b - a) * frac);
      this.position += this.ratio;
    }
    if (filtered.length > 0) {
      this.previous = filtered[filtered.length - 1] ?? 0;
      this.hasPrevious = true;
      this.position -= filtered.length;
    }
    return Float32Array.from(out);
  }
}

class Biquad {
  private z1 = 0;
  private z2 = 0;

  private constructor(
    private readonly b0: number,
    private readonly b1: number,
    private readonly b2: number,
    private readonly a1: number,
    private readonly a2: number,
  ) {}

  static lowpass(sampleRate: number, cutoff: number): Biquad {
    const w0 = (2 * Math.PI * cutoff) / sampleRate;
    const q = Math.SQRT1_2;
    const alpha = Math.sin(w0) / (2 * q);
    const cos = Math.cos(w0);
    const a0 = 1 + alpha;
    return new Biquad(
      (1 - cos) / 2 / a0,
      (1 - cos) / a0,
      (1 - cos) / 2 / a0,
      (-2 * cos) / a0,
      (1 - alpha) / a0,
    );
  }

  processInPlace(data: Float32Array): void {
    for (let i = 0; i < data.length; i++) {
      const x = data[i] ?? 0;
      const y = this.b0 * x + this.z1;
      this.z1 = this.b1 * x - this.a1 * y + this.z2;
      this.z2 = this.b2 * x - this.a2 * y;
      data[i] = y;
    }
  }
}

/** Převzorkování celého bufferu najednou. */
export function resample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  return new Resampler(fromRate, toRate).process(input);
}

/** Smíchá prokládané kanály do mono. */
export function toMono(interleaved: Int16Array, channels: number): Int16Array {
  if (channels === 1) return interleaved;
  const frames = Math.floor(interleaved.length / channels);
  const out = new Int16Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += interleaved[f * channels + c] ?? 0;
    out[f] = Math.round(sum / channels);
  }
  return out;
}

export interface WavData {
  sampleRate: number;
  channels: number;
  /** Prokládané 16bitové vzorky. */
  samples: Int16Array;
}

/** Zakóduje 16bitové PCM do WAV (RIFF). */
export function encodeWav(samples: Int16Array, sampleRate: number, channels = 1): Uint8Array {
  const dataBytes = samples.length * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);
  bytes.set(pcm16ToBytes(samples), 44);
  return bytes;
}

/** Dekóduje WAV s 16bitovým PCM (formát 1 nebo WAVE_FORMAT_EXTENSIBLE s PCM). */
export function decodeWav(bytes: Uint8Array): WavData {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset: number, length: number) => {
    let text = '';
    for (let i = 0; i < length; i++) text += String.fromCharCode(view.getUint8(offset + i));
    return text;
  };
  if (bytes.byteLength < 12 || ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') {
    throw new Error('Not a RIFF/WAVE file');
  }
  let offset = 12;
  let format: { audioFormat: number; channels: number; sampleRate: number; bits: number } | null =
    null;
  while (offset + 8 <= bytes.byteLength) {
    const id = ascii(offset, 4);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ') {
      if (size < 16) throw new Error('Invalid fmt chunk');
      let audioFormat = view.getUint16(body, true);
      if (audioFormat === 0xfffe && size >= 26) audioFormat = view.getUint16(body + 24, true);
      format = {
        audioFormat,
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      };
    } else if (id === 'data') {
      if (!format) throw new Error('data chunk before fmt chunk');
      if (format.audioFormat !== 1 || format.bits !== 16) {
        throw new Error('Only 16-bit PCM WAV is supported');
      }
      if (format.channels < 1) throw new Error('Invalid channel count');
      const end = Math.min(body + size, bytes.byteLength);
      return {
        sampleRate: format.sampleRate,
        channels: format.channels,
        samples: bytesToPcm16(bytes.subarray(body, end)),
      };
    }
    offset = body + size + (size % 2);
  }
  throw new Error('WAV file has no data chunk');
}
