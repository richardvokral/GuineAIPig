/**
 * Nastavení jednotlivých hraček (PRD 3.4): administrace ho mění na webu, platí od další
 * promluvy a zařízení o něm neví. Hračku určuje `client.id` z `hello` (u Atomu z MAC adresy).
 */
import { z } from 'zod';
import {
  IdSchema,
  PersonaSchema,
  REASONING_LEVELS,
  type DeviceSettings,
  type FirmwareDevice,
} from '@guineaipig/protocol';
import type { Logger } from './logger.js';
import { stationByName } from './radio.js';
import { loadWithin, type SettingsStore } from './settings.js';

const SETTINGS_PREFIX = 'toy.';

const text = (max: number) => z.string().trim().min(1).max(max);
const modelId = z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/);

const FIELDS = {
  label: text(40),
  name: text(40),
  persona: PersonaSchema,
  voice: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  speed: z.number().min(0.7).max(1.2),
  station: text(64),
  sttModel: modelId,
  llmModel: modelId,
  ttsModel: modelId,
  fastMode: z.boolean(),
  reasoning: z.enum(REASONING_LEVELS),
};

const SettingsSchema = z.object(FIELDS).partial();

/** Požadavek administrace: na rozdíl od uložených dat musí odkazovat na existující volby. */
export const DeviceUpdateSchema = z.object({
  id: IdSchema,
  settings: z
    .strictObject(FIELDS)
    .partial()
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

  /** Nastavení přežije restart, takže rozhoduje administrace, ne paměť hračky. */
  get persistent(): boolean {
    return this.options.settings.storage === 'database';
  }

  /** Poslední nastavení, které tenhle proces načetl nebo uložil. */
  known(id: string): DeviceSettings | undefined {
    return this.cache.get(id);
  }

  /** Nastavení pro konverzaci. Nikdy neselže: bez databáze platí poslední známé, jinak výchozí. */
  async load(id: string): Promise<DeviceSettings> {
    try {
      return await loadWithin(this.read(id), this.options.loadTimeoutMs);
    } catch (error) {
      this.options.logger.warn('device_settings_unavailable', {
        clientId: id,
        error: String(error),
      });
      return this.known(id) ?? {};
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

  /** „Já jsem Zuzka“: volba platí, i když administrace předtím nastavila jinou osobnost. */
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
