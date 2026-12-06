import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOCAL_SOUNDS, OFFLINE_REACTION_SOUNDS, decodeWav } from '@guineaipig/protocol';
import { SoundBank } from '../lib/audio/sound-bank';

const dir = new URL('../../../assets/sounds/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', dir), 'utf8')) as {
  license: string;
  sounds: Array<{ name: string; file: string; durationMs: number }>;
};

describe('assets/sounds', () => {
  it('has exactly the local sounds defined by the protocol', () => {
    expect(manifest.sounds.map((s) => s.name).sort()).toEqual([...LOCAL_SOUNDS].sort());
    expect(manifest.license).toBe('CC0-1.0');
  });

  it.each(manifest.sounds)('$file is short 16 kHz mono PCM matching the manifest', (sound) => {
    const wav = decodeWav(readFileSync(new URL(sound.file, dir)));
    expect(wav.sampleRate).toBe(16_000);
    expect(wav.channels).toBe(1);
    const ms = Math.round((wav.samples.length / 16_000) * 1000);
    expect(ms).toBe(sound.durationMs);
    expect(ms).toBeGreaterThan(80);
    expect(ms).toBeLessThan(1500);
  });
});

describe('SoundBank', () => {
  const fakeFetch = ((url: string) => {
    const file = url.replace('/sounds/', '');
    return Promise.resolve(new Response(readFileSync(new URL(file, dir))));
  }) as unknown as typeof fetch;

  it('loads every sound and falls back to squeak before loading', async () => {
    const bank = new SoundBank();
    expect(bank.get('purr').length).toBe(0);
    await bank.load(fakeFetch);
    expect(bank.loaded).toBe(LOCAL_SOUNDS.length);
    expect(bank.get('purr').length).toBeGreaterThan(0);
  });

  it('can be retried after a failed load', async () => {
    const bank = new SoundBank();
    const failing = (() => Promise.resolve(new Response('', { status: 404 }))) as typeof fetch;
    await expect(bank.load(failing)).rejects.toThrow('404');
    await bank.load(fakeFetch);
    expect(bank.loaded).toBe(LOCAL_SOUNDS.length);
  });

  it('picks offline reactions from the allowed set', () => {
    const bank = new SoundBank();
    const picks = [0, 0.34, 0.67, 0.999999].map((r) => bank.pickOfflineReaction(() => r));
    expect(picks).toEqual([...OFFLINE_REACTION_SOUNDS, 'purr']);
  });
});
