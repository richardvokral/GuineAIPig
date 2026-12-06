import { AUDIO_FORMAT, floatToPcm16, resample } from '@guineaipig/protocol';

/** Dekóduje zvukový soubor (WAV i jiné formáty, které umí prohlížeč) na PCM 16 kHz mono. */
export async function decodeAudioFile(file: Blob): Promise<Int16Array> {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    const mono = new Float32Array(decoded.length);
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      const data = decoded.getChannelData(c);
      for (let i = 0; i < data.length; i++)
        mono[i] = (mono[i] ?? 0) + (data[i] ?? 0) / decoded.numberOfChannels;
    }
    return floatToPcm16(resample(mono, decoded.sampleRate, AUDIO_FORMAT.sampleRate));
  } finally {
    await context.close();
  }
}

/**
 * Testovací zvuk místo mikrofonu: 1,5 s samohláskového tónu.
 * Mock STT na něj odpoví předem daným přepisem; skutečné STT v něm řeč nenajde.
 */
export function testTone(durationMs = 1500): Int16Array {
  const rate = AUDIO_FORMAT.sampleRate;
  const out = new Float32Array(Math.round((durationMs / 1000) * rate));
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const envelope = Math.min(1, t * 20, (out.length - i) / (rate * 0.05));
    const f0 = 180 + 20 * Math.sin(2 * Math.PI * 3 * t);
    out[i] =
      envelope *
      0.3 *
      (Math.sin(2 * Math.PI * f0 * t) +
        0.5 * Math.sin(2 * Math.PI * 2 * f0 * t) +
        0.25 * Math.sin(2 * Math.PI * 3 * f0 * t));
  }
  return floatToPcm16(out);
}
