#!/usr/bin/env node
/**
 * Vygeneruje lokální zvuky morčete (PROTOCOL.md 4.4) jako WAV: PCM s16le, mono, 16 kHz.
 * Zvuky jsou syntetické a deterministické (stejný výstup při každém spuštění), bez cizích nahrávek.
 *
 *   node assets/sounds/generate.mjs
 *
 * Skutečné morčecí nahrávky mohou soubory později nahradit (se záznamem licence v README.md).
 */
import { Buffer } from 'node:buffer';
import { writeFileSync } from 'node:fs';

const RATE = 16_000;
const dir = new URL('./', import.meta.url);

/** Deterministický šum (LCG), aby byl výstup pokaždé stejný. */
function noise(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x80000000 - 1;
  };
}

/**
 * Tónový segment: frekvence se mění z `from` na `to` (křivka `curve`), obálka sin², harmonické,
 * vibrato a trocha šumu pro „živější“ zvuk.
 */
function segment(
  out,
  offset,
  { from, to, ms, gain = 0.35, curve = 1, vibrato = 0, breath = 0 },
  rnd,
) {
  const n = Math.round((ms / 1000) * RATE);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    const t = i / RATE;
    const freq = from + (to - from) * p ** curve + vibrato * Math.sin(2 * Math.PI * 28 * t);
    phase += (2 * Math.PI * freq) / RATE;
    const env = Math.sin(Math.PI * Math.min(1, p * 1.15)) ** 2 * gain;
    const tone = Math.sin(phase) + 0.35 * Math.sin(2 * phase) + 0.12 * Math.sin(3 * phase);
    out[offset + i] += env * (tone + breath * rnd());
  }
  return offset + n;
}

function silence(ms) {
  return Math.round((ms / 1000) * RATE);
}

function render(segments, seed = 1) {
  const rnd = noise(seed);
  const total = segments.reduce((sum, s) => sum + (s.pause ? silence(s.pause) : silence(s.ms)), 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const s of segments) {
    if (s.pause) offset += silence(s.pause);
    else offset = segment(out, offset, s, rnd);
  }
  return out;
}

/** Vrnění: nízký tón s rychlou amplitudovou modulací (~22 Hz). */
function purr(ms) {
  const rnd = noise(7);
  const n = silence(ms);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    const t = i / RATE;
    phase += (2 * Math.PI * (170 + 15 * Math.sin(2 * Math.PI * 1.5 * t))) / RATE;
    const flutter = 0.5 + 0.5 * Math.sin(2 * Math.PI * 22 * t);
    const env = Math.sin(Math.PI * p) ** 0.6 * 0.4;
    const tone = Math.sin(phase) + 0.6 * Math.sin(2 * phase) + 0.3 * Math.sin(3 * phase);
    out[i] = env * flutter * (tone + 0.25 * rnd());
  }
  return out;
}

const SOUNDS = [
  {
    name: 'squeak',
    description: 'Dvě krátká stoupající písknutí „kvík kvík“ (příkaz „pískej“, reakce bez sítě).',
    samples: render(
      [
        { from: 1000, to: 2200, ms: 170, curve: 0.7, vibrato: 40, breath: 0.05 },
        { pause: 70 },
        { from: 1150, to: 2450, ms: 210, curve: 0.7, vibrato: 50, breath: 0.05 },
      ],
      2,
    ),
  },
  {
    name: 'squeak_long',
    description: 'Dlouhé hvízdavé „vííík“ (reakce bez sítě).',
    samples: render(
      [
        { from: 900, to: 1500, ms: 120, curve: 0.8, vibrato: 30, breath: 0.05 },
        { pause: 40 },
        { from: 1200, to: 2700, ms: 420, curve: 0.6, vibrato: 70, breath: 0.06 },
        { pause: 60 },
        { from: 1400, to: 2600, ms: 300, curve: 0.6, vibrato: 60, breath: 0.06 },
      ],
      3,
    ),
  },
  {
    name: 'purr',
    description: 'Spokojené vrnění (příkaz „vrň“, reakce bez sítě).',
    samples: purr(900),
  },
  {
    name: 'listening',
    description: 'Krátký stoupající signál: morče poslouchá, mikrofon je zapnutý.',
    samples: render([{ from: 880, to: 1320, ms: 130, gain: 0.22 }]),
  },
  {
    name: 'error',
    description: 'Dva klesající tóny: výměna selhala.',
    samples: render([
      { from: 520, to: 400, ms: 180 },
      { pause: 40 },
      { from: 400, to: 300, ms: 240 },
    ]),
  },
  {
    name: 'offline',
    description: 'Dvakrát tichý klesající tón: bez spojení s backendem.',
    samples: render([
      { from: 720, to: 520, ms: 150, gain: 0.22 },
      { pause: 90 },
      { from: 720, to: 520, ms: 150, gain: 0.22 },
    ]),
  },
  {
    name: 'setup',
    description: 'Tři stoupající tóny: režim nastavení Wi-Fi.',
    samples: render([
      { from: 523, to: 523, ms: 110, gain: 0.25 },
      { pause: 30 },
      { from: 659, to: 659, ms: 110, gain: 0.25 },
      { pause: 30 },
      { from: 784, to: 784, ms: 160, gain: 0.25 },
    ]),
  },
];

/** Špička každého zvuku po normalizaci (1 = plný rozsah). Malý reproduktor desky je tichý. */
const PEAK = 0.9;

function wav(samples) {
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  const scale = peak > 0 ? PEAK / peak : 1;
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i] * scale));
    data.writeInt16LE(Math.round(v < 0 ? v * 0x8000 : v * 0x7fff), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const manifest = {
  format: { encoding: 'pcm_s16le', sampleRate: RATE, channels: 1 },
  license: 'CC0-1.0',
  generator: 'assets/sounds/generate.mjs',
  sounds: SOUNDS.map(({ name, description, samples }) => ({
    name,
    file: `${name}.wav`,
    durationMs: Math.round((samples.length / RATE) * 1000),
    description,
  })),
};

for (const { name, samples } of SOUNDS) writeFileSync(new URL(`${name}.wav`, dir), wav(samples));
writeFileSync(new URL('manifest.json', dir), `${JSON.stringify(manifest, null, 2)}\n`);
console.warn(`Vygenerováno ${SOUNDS.length} zvuků do assets/sounds/.`);
