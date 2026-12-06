// Vygeneruje syntetické WAV fixtures (žádné skutečné nahrávky, žádná licenční omezení).
// Spuštění: node tests/fixtures/generate.mjs (po npm run build:packages)
import { writeFileSync } from 'node:fs';
import { encodeWav, floatToPcm16 } from '@guineaipig/protocol';

function vowel(ms, rate) {
  const out = new Float32Array(Math.round((ms / 1000) * rate));
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const env = Math.min(1, t * 20, (out.length - i) / (rate * 0.05));
    const f0 = 160 + 25 * Math.sin(2 * Math.PI * 2.5 * t);
    out[i] = env * 0.3 * (Math.sin(2 * Math.PI * f0 * t) + 0.5 * Math.sin(4 * Math.PI * f0 * t));
  }
  return floatToPcm16(out);
}

const fixtures = [
  ['tone-1500ms-16k.wav', vowel(1500, 16000), 16000],
  ['tone-1200ms-48k.wav', vowel(1200, 48000), 48000],
  ['silence-1000ms-16k.wav', new Int16Array(16000), 16000],
];
for (const [name, pcm, rate] of fixtures) {
  writeFileSync(new URL(name, import.meta.url), encodeWav(pcm, rate));
  console.log(`written ${name}`);
}
