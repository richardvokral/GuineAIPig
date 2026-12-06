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
  /**
   * Konverzace: jak dlouho morče po odpovědi čeká na další otázku. Když řeč nezazní, krátce
   * kvíkne a přestane poslouchat. 0 = po odpovědi rovnou čeká na wake-up slovo.
   */
  followUpMs: number;
}

export const DEFAULT_SETTINGS: Readonly<SimulatorSettings> = Object.freeze({
  volume: 0.8,
  silenceMs: 1000,
  speechThreshold: 0.02,
  followUpMs: 5000,
});

export const SETTINGS_BOUNDS: Readonly<Record<keyof SimulatorSettings, readonly [number, number]>> =
  Object.freeze({
    volume: [0, 1],
    silenceMs: [500, 3000],
    speechThreshold: [0.005, 0.1],
    // Pod maxUtteranceMs (15 s): čekání se počítá do délky promluvy.
    followUpMs: [0, 10_000],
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
    followUpMs: clamp('followUpMs', v.followUpMs),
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
