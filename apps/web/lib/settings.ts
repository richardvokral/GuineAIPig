/**
 * Nastavení simulátoru uložené v prohlížeči (localStorage). Zařízení bude mít obdobu v NVS;
 * nastavení z administrace (osobnost, hlas, hlasitost zařízení) přijde později.
 */
export interface SimulatorSettings {
  /** Hlasitost reproduktoru 0–1. */
  volume: number;
  /** Ticho po řeči, které ukončí promluvu (PRD 3.3: zhruba 1 s). */
  silenceMs: number;
  /** Hlasitost mikrofonu (RMS 0–1), od které se blok počítá jako řeč. */
  speechThreshold: number;
}

export const DEFAULT_SETTINGS: Readonly<SimulatorSettings> = Object.freeze({
  volume: 0.8,
  silenceMs: 1000,
  speechThreshold: 0.02,
});

export const SETTINGS_BOUNDS: Readonly<Record<keyof SimulatorSettings, readonly [number, number]>> =
  Object.freeze({
    volume: [0, 1],
    silenceMs: [500, 3000],
    speechThreshold: [0.005, 0.1],
  });

export const SETTINGS_STORAGE_KEY = 'guineaipig-simulator-settings';

function clamp(key: keyof SimulatorSettings, value: unknown): number {
  const [min, max] = SETTINGS_BOUNDS[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SETTINGS[key];
  return Math.min(max, Math.max(min, value));
}

/** Doplní chybějící a opraví neplatné hodnoty (starší nebo ručně upravený záznam). */
export function sanitizeSettings(value: unknown): SimulatorSettings {
  const v = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  return {
    volume: clamp('volume', v.volume),
    silenceMs: clamp('silenceMs', v.silenceMs),
    speechThreshold: clamp('speechThreshold', v.speechThreshold),
  };
}

export function loadSettings(storage: Pick<Storage, 'getItem'> | undefined): SimulatorSettings {
  try {
    const raw = storage?.getItem(SETTINGS_STORAGE_KEY);
    return sanitizeSettings(raw ? JSON.parse(raw) : undefined);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(
  storage: Pick<Storage, 'setItem'> | undefined,
  settings: SimulatorSettings,
): void {
  try {
    storage?.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Úložiště nedostupné (soukromý režim): nastavení platí jen do zavření stránky.
  }
}
