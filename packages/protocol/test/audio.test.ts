import { describe, expect, it } from 'vitest';
import {
  bytesToPcm16,
  chunkBytes,
  decodeWav,
  encodeWav,
  floatToPcm16,
  pcm16ToBytes,
  pcm16ToFloat,
  resample,
  Resampler,
  rms,
  toMono,
  reconnectDelayMs,
  audioBytesToMs,
  msToAudioBytes,
  shouldReconnectAfterClose,
  CLOSE_CODES,
} from '../src/index.js';

function sine(freq: number, rate: number, seconds: number, amp = 0.5): Float32Array {
  const out = new Float32Array(Math.round(rate * seconds));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / rate);
  return out;
}

function zeroCrossings(data: Float32Array): number {
  let count = 0;
  for (let i = 1; i < data.length; i++) {
    if ((data[i - 1] ?? 0) < 0 !== (data[i] ?? 0) < 0) count++;
  }
  return count;
}

describe('PCM conversions', () => {
  it('clamps and converts float to int16 and back', () => {
    const pcm = floatToPcm16(Float32Array.from([-2, -1, 0, 0.5, 1, 2]));
    expect(Array.from(pcm)).toEqual([-32768, -32768, 0, 16384, 32767, 32767]);
    const back = pcm16ToFloat(pcm);
    expect(back[1]).toBe(-1);
    expect(back[4]).toBe(1);
  });

  it('serialises little-endian bytes', () => {
    const bytes = pcm16ToBytes(Int16Array.from([1, -2, 0x1234]));
    expect(Array.from(bytes)).toEqual([1, 0, 0xfe, 0xff, 0x34, 0x12]);
    expect(Array.from(bytesToPcm16(bytes))).toEqual([1, -2, 0x1234]);
  });

  it('ignores a trailing odd byte', () => {
    expect(bytesToPcm16(Uint8Array.from([1, 0, 5])).length).toBe(1);
  });

  it('works on subarray views', () => {
    const bytes = Uint8Array.from([9, 9, 1, 0, 2, 0]);
    expect(Array.from(bytesToPcm16(bytes.subarray(2)))).toEqual([1, 2]);
  });

  it('computes RMS', () => {
    expect(rms(new Int16Array(0))).toBe(0);
    expect(rms(Int16Array.from([16384, -16384]))).toBeCloseTo(0.5, 5);
  });

  it('mixes stereo down to mono', () => {
    expect(Array.from(toMono(Int16Array.from([100, 300, -100, -300]), 2))).toEqual([200, -200]);
  });

  it('chunks into even-sized frames', () => {
    const chunks = chunkBytes(new Uint8Array(10), 4);
    expect(chunks.map((c) => c.byteLength)).toEqual([4, 4, 2]);
    expect(chunkBytes(new Uint8Array(10), 5).map((c) => c.byteLength)).toEqual([4, 4, 2]);
  });
});

describe('WAV', () => {
  it('round-trips 16-bit mono', () => {
    const samples = Int16Array.from([0, 1000, -1000, 32767, -32768]);
    const wav = encodeWav(samples, 16000);
    expect(wav.byteLength).toBe(44 + 10);
    const decoded = decodeWav(wav);
    expect(decoded.sampleRate).toBe(16000);
    expect(decoded.channels).toBe(1);
    expect(Array.from(decoded.samples)).toEqual(Array.from(samples));
  });

  it('skips unknown chunks', () => {
    const wav = encodeWav(Int16Array.from([5, 6]), 8000, 2);
    // Vloží chunk "LIST" mezi fmt a data.
    const extra = Uint8Array.from([0x4c, 0x49, 0x53, 0x54, 3, 0, 0, 0, 1, 2, 3, 0]);
    const merged = new Uint8Array(wav.byteLength + extra.byteLength);
    merged.set(wav.subarray(0, 36), 0);
    merged.set(extra, 36);
    merged.set(wav.subarray(36), 36 + extra.byteLength);
    const decoded = decodeWav(merged);
    expect(decoded.channels).toBe(2);
    expect(Array.from(decoded.samples)).toEqual([5, 6]);
  });

  it('rejects non-WAV and non-16-bit data', () => {
    expect(() => decodeWav(new Uint8Array(20))).toThrow(/RIFF/);
    const wav = encodeWav(Int16Array.from([1]), 16000);
    new DataView(wav.buffer).setUint16(34, 24, true);
    expect(() => decodeWav(wav)).toThrow(/16-bit/);
  });
});

describe('Resampler', () => {
  it('produces the expected length when downsampling 48 kHz → 16 kHz', () => {
    const out = resample(sine(440, 48000, 1), 48000, 16000);
    expect(Math.abs(out.length - 16000)).toBeLessThanOrEqual(1);
  });

  it('preserves the frequency of a 440 Hz tone', () => {
    const out = resample(sine(440, 48000, 1), 48000, 16000);
    expect(Math.abs(zeroCrossings(out) - 880)).toBeLessThanOrEqual(4);
  });

  it('attenuates content above the new Nyquist frequency', () => {
    const out = resample(sine(12000, 48000, 1), 48000, 16000);
    const settled = out.subarray(200);
    const peak = settled.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(peak).toBeLessThan(0.05);
  });

  it('gives the same result in chunks as in one block', () => {
    const input = sine(300, 44100, 0.3);
    const whole = new Resampler(44100, 16000).process(input);
    const streaming = new Resampler(44100, 16000);
    const parts: number[] = [];
    for (let i = 0; i < input.length; i += 128) {
      parts.push(...streaming.process(input.subarray(i, i + 128)));
    }
    expect(parts.length).toBe(whole.length);
    for (let i = 0; i < whole.length; i++) expect(parts[i]).toBeCloseTo(whole[i] ?? 0, 5);
  });

  it('upsamples 16 kHz → 24 kHz', () => {
    const out = resample(sine(500, 16000, 0.5), 16000, 24000);
    expect(Math.abs(out.length - 12000)).toBeLessThanOrEqual(2);
    expect(Math.abs(zeroCrossings(out) - 500)).toBeLessThanOrEqual(3);
  });

  it('returns a copy when rates match', () => {
    const input = Float32Array.from([1, 2, 3]);
    const out = resample(input, 16000, 16000);
    expect(Array.from(out)).toEqual([1, 2, 3]);
    expect(out).not.toBe(input);
  });
});

describe('timing helpers', () => {
  it('converts bytes and ms', () => {
    expect(audioBytesToMs(32000)).toBe(1000);
    expect(msToAudioBytes(500)).toBe(16000);
  });

  it('reconnect delay grows exponentially with a cap and jitter', () => {
    expect(reconnectDelayMs(0, () => 1)).toBe(500);
    expect(reconnectDelayMs(0, () => 0)).toBe(250);
    expect(reconnectDelayMs(3, () => 1)).toBe(4000);
    expect(reconnectDelayMs(20, () => 1)).toBe(30000);
    expect(reconnectDelayMs(20, () => 0)).toBe(15000);
  });

  it('does not reconnect after normal close or unsupported protocol', () => {
    expect(shouldReconnectAfterClose(CLOSE_CODES.normal)).toBe(false);
    expect(shouldReconnectAfterClose(CLOSE_CODES.unsupportedProtocol)).toBe(false);
    expect(shouldReconnectAfterClose(CLOSE_CODES.goingAway)).toBe(true);
    expect(shouldReconnectAfterClose(1006)).toBe(true);
  });
});
