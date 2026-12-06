import {
  DEFAULT_LOCAL_SOUND,
  LOCAL_SOUNDS,
  OFFLINE_REACTION_SOUNDS,
  decodeWav,
  toMono,
  type LocalSoundName,
} from '@guineaipig/protocol';

/**
 * Lokální zvuky simulátoru: v zařízení budou ve flash, tady se načtou jednou při zapnutí
 * z /sounds (kopie assets/sounds) a pak fungují i bez spojení s backendem.
 */
export class SoundBank {
  private readonly sounds = new Map<LocalSoundName, Int16Array>();
  private loading: Promise<void> | undefined;

  get loaded(): number {
    return this.sounds.size;
  }

  load(fetchImpl: typeof fetch = fetch): Promise<void> {
    this.loading ??= Promise.all(
      LOCAL_SOUNDS.map(async (name) => {
        const res = await fetchImpl(`/sounds/${name}.wav`);
        if (!res.ok) throw new Error(`/sounds/${name}.wav: ${res.status}`);
        const wav = decodeWav(new Uint8Array(await res.arrayBuffer()));
        if (wav.sampleRate !== 16_000) throw new Error(`${name}.wav: ${wav.sampleRate} Hz`);
        this.sounds.set(name, toMono(wav.samples, wav.channels));
      }),
    ).then(
      () => undefined,
      (error: unknown) => {
        this.loading = undefined; // příště zkusit znovu
        throw error;
      },
    );
    return this.loading;
  }

  /** PCM zvuku, nebo prázdné pole, když zvuky nejsou načtené. */
  get(name: LocalSoundName): Int16Array {
    return this.sounds.get(name) ?? this.sounds.get(DEFAULT_LOCAL_SOUND) ?? new Int16Array(0);
  }

  /** Náhodný zvuk pro reakci bez sítě (PRD 3.3). */
  pickOfflineReaction(random: () => number = Math.random): LocalSoundName {
    const index = Math.floor(random() * OFFLINE_REACTION_SOUNDS.length);
    return OFFLINE_REACTION_SOUNDS[Math.min(index, OFFLINE_REACTION_SOUNDS.length - 1)]!;
  }
}
