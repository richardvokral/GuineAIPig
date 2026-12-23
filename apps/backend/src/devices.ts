/**
 * Nastavení jednotlivých hraček (PRD 3.4): administrace ho mění na webu, platí od další
 * promluvy a zařízení o něm neví. Hračku určuje `client.id` z `hello` (u Atomu z MAC adresy).
 */
import { z } from 'zod';
import {
  IdSchema,
  PersonaSchema,
  type DeviceSettings,
  type FirmwareDevice,
} from '@guineaipig/protocol';
import type { Logger } from './logger.js';
import { CUSTOM_PERSONA_ID, isPersona } from './providers/persona.js';
import { stationByName } from './radio.js';
import type { SettingsStore } from './settings.js';

const SETTINGS_PREFIX = 'toy.';
/**
 * Čtení začíná s nahráváním, odpověď ho potřebuje až po přepisu. Databáze, která se probouzí
 * déle, konverzaci nezdrží: platí poslední známé hodnoty.
 */
const LOAD_TIMEOUT_MS = 3_000;

const text = (max: number) => z.string().trim().min(1).max(max);
const modelId = z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/);

const FIELDS = {
  label: text(40),
  name: text(40),
  persona: PersonaSchema,
  personality: text(1500),
  audience: z.enum(['child', 'adult']),
  voice: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  speed: z.number().min(0.7).max(1.2),
  station: text(64),
  sttModel: modelId,
  llmModel: modelId,
  ttsModel: modelId,
};

const SettingsSchema = z.object(FIELDS).partial();

/** Požadavek administrace: na rozdíl od uložených dat musí odkazovat na existující volby. */
export const DeviceUpdateSchema = z.object({
  id: IdSchema,
  settings: z
    .strictObject(FIELDS)
    .partial()
    .refine((s) => !s.persona || s.persona === CUSTOM_PERSONA_ID || isPersona(s.persona), {
      message: 'unknown persona',
    })
    .refine((s) => s.persona !== CUSTOM_PERSONA_ID || s.personality !== undefined, {
      message: 'custom persona needs a personality',
    })
    .refine((s) => !s.station || stationByName(s.station) !== undefined, {
      message: 'unknown station',
    }),
});

/** Uložené pole navíc má `id`, protože `SettingsStore.list` vrací jen hodnoty. */
const StoredSchema = z.object({ id: IdSchema, settings: SettingsSchema });

/** zod dává nepovinným polím `| undefined`; tady chybějící pole opravdu chybí. */
function compact(settings: z.infer<typeof SettingsSchema>): DeviceSettings {
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined));
}

export class UnknownDeviceError extends Error {}

export interface DeviceServiceOptions {
  settings: SettingsStore;
  /** Zařízení, která se už někdy připojila. */
  seen: () => Promise<FirmwareDevice[]>;
  logger: Logger;
  loadTimeoutMs?: number;
}

export class DeviceService {
  private readonly cache = new Map<string, DeviceSettings>();

  constructor(private readonly options: DeviceServiceOptions) {}

  /** Poslední nastavení, které tenhle proces načetl nebo uložil. */
  known(id: string): DeviceSettings | undefined {
    return this.cache.get(id);
  }

  /** Nastavení pro konverzaci. Nikdy neselže: bez databáze platí poslední známé, jinak výchozí. */
  async load(id: string): Promise<DeviceSettings> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reading = this.read(id);
    reading.catch(() => undefined); // může selhat až po vypršení času
    try {
      return await Promise.race([
        reading,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('timeout')),
            this.options.loadTimeoutMs ?? LOAD_TIMEOUT_MS,
          );
        }),
      ]);
    } catch (error) {
      this.options.logger.warn('device_settings_unavailable', {
        clientId: id,
        error: String(error),
      });
      return this.known(id) ?? {};
    } finally {
      clearTimeout(timer);
    }
  }

  async list(): Promise<Array<{ device: FirmwareDevice; settings: DeviceSettings }>> {
    const [devices, stored] = await Promise.all([
      this.options.seen(),
      this.options.settings.list(SETTINGS_PREFIX),
    ]);
    const byId = new Map(
      stored.flatMap((value) => {
        const parsed = StoredSchema.safeParse(value);
        return parsed.success ? [[parsed.data.id, compact(parsed.data.settings)] as const] : [];
      }),
    );
    return devices.map((device) => ({ device, settings: byId.get(device.id) ?? {} }));
  }

  /** Nahradí celé nastavení hračky; chybějící pole = výchozí hodnota. */
  async save(id: string, settings: DeviceSettings): Promise<void> {
    if (!(await this.options.seen()).some((device) => device.id === id)) {
      throw new UnknownDeviceError(`device ${id} has never connected`);
    }
    await this.write(id, settings);
  }

  /** „Já jsem babička“: volba platí, i když administrace předtím nastavila jinou osobnost. */
  async setPersona(id: string, persona: string): Promise<void> {
    await this.write(id, { ...(await this.read(id)), persona });
  }

  private async read(id: string): Promise<DeviceSettings> {
    const parsed = StoredSchema.safeParse(await this.options.settings.get(SETTINGS_PREFIX + id));
    const settings = parsed.success ? compact(parsed.data.settings) : {};
    this.cache.set(id, settings);
    return settings;
  }

  private async write(id: string, settings: DeviceSettings): Promise<void> {
    await this.options.settings.set(SETTINGS_PREFIX + id, { id, settings });
    this.cache.set(id, settings);
  }
}
