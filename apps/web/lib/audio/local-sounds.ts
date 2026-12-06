import { AUDIO_FORMAT, floatToPcm16 } from '@guineaipig/protocol';

/**
 * Lokální zvuky simulátoru (zařízení je bude mít ve flash). Syntetické, bez licenčních omezení.
 * Signalizují stav místo LED (PRD 3.4).
 */
export type LocalSound = 'squeak' | 'listening' | 'error' | 'offline';

function tone(
  segments: Array<{ from: number; to: number; ms: number; gain?: number }>,
): Int16Array {
  const rate = AUDIO_FORMAT.sampleRate;
  const total = segments.reduce((s, seg) => s + Math.round((seg.ms / 1000) * rate), 0);
  const out = new Float32Array(total);
  let offset = 0;
  let phase = 0;
  for (const seg of segments) {
    const n = Math.round((seg.ms / 1000) * rate);
    for (let i = 0; i < n; i++) {
      const p = i / n;
      const freq = seg.from + (seg.to - seg.from) * p;
      phase += (2 * Math.PI * freq) / rate;
      const env = Math.sin(Math.PI * p) ** 2 * (seg.gain ?? 0.3);
      out[offset + i] = env * (Math.sin(phase) + 0.3 * Math.sin(2 * phase));
    }
    offset += n;
  }
  return floatToPcm16(out);
}

export function localSound(sound: string): Int16Array {
  switch (sound) {
    case 'listening':
      return tone([{ from: 880, to: 1320, ms: 120, gain: 0.2 }]);
    case 'error':
      return tone([
        { from: 500, to: 380, ms: 180 },
        { from: 380, to: 300, ms: 220 },
      ]);
    case 'offline':
      return tone([
        { from: 700, to: 500, ms: 150, gain: 0.2 },
        { from: 0, to: 0, ms: 80, gain: 0 },
        { from: 700, to: 500, ms: 150, gain: 0.2 },
      ]);
    case 'squeak':
    default:
      // „Kvík kvík“: dva stoupající pisky.
      return tone([
        { from: 1000, to: 2100, ms: 160 },
        { from: 0, to: 0, ms: 60, gain: 0 },
        { from: 1100, to: 2300, ms: 200 },
      ]);
  }
}
