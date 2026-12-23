/**
 * Nastavení společné všem hračkám (PRD 3.4): osobnosti, jejich společný základ a limity.
 * Mění ho administrace, platí od další promluvy. Texty osobností jsou osobní: jen v databázi,
 * nikdy v repozitáři ani v logu.
 */
import { z } from 'zod';
import {
  PersonaSchema,
  type CommonSettings,
  type PersonaDefinition,
  type SharedStatus,
} from '@guineaipig/protocol';
import type { Logger } from './logger.js';
import {
  DEFAULT_BASE,
  DEFAULT_PERSONA,
  DEFAULT_PERSONA_ID,
  triggerKeys,
} from './providers/persona.js';
import { loadWithin, type SettingsStore } from './settings.js';

/** Nejdelší odpověď, kterou jde osobnosti povolit. */
export const MAX_REPLY_CHARS = 1_000;

const PREFIX = 'shared.';
const COMMON_KEY = `${PREFIX}common`;
const personaKey = (id: string) => `${PREFIX}persona.${id}`;

const StoredPersonaSchema = z.object({
  id: PersonaSchema,
  label: z.string().trim().min(1).max(60),
  triggers: z.array(z.string().trim().min(1).max(30)).max(20),
  text: z.string().trim().min(1).max(5_000),
  audience: z.enum(['child', 'adult']),
  maxChars: z.number().int().min(100).max(MAX_REPLY_CHARS),
});
const StoredCommonSchema = z.object({
  base: z.string().trim().min(1).max(3_000).optional(),
  dailyExchangeLimit: z.number().int().min(1).max(10_000).optional(),
  maxExchangesPerMinute: z.number().int().min(1).max(60).optional(),
});

/** `SettingsStore.list` vrací jen hodnoty, proto je druh záznamu uvnitř. */
const StoredSchema = z.union([
  z.object({ persona: StoredPersonaSchema }),
  z.object({ common: StoredCommonSchema }),
]);

/** Tělo `POST /shared`. */
export const SharedUpdateSchema = z.union([
  z.strictObject({ persona: z.strictObject(StoredPersonaSchema.shape) }),
  z.strictObject({ deletePersona: PersonaSchema }),
  z.strictObject({ common: z.strictObject(StoredCommonSchema.shape) }),
]);

/** zod dává nepovinným polím `| undefined`; tady chybějící pole opravdu chybí. */
const compact = (common: z.infer<typeof StoredCommonSchema>): CommonSettings =>
  Object.fromEntries(Object.entries(common).filter(([, value]) => value !== undefined));

/** Správce poslal osobnost, která by nefungovala. */
export class InvalidPersonaError extends Error {}

export interface SharedServiceOptions {
  settings: SettingsStore;
  logger: Logger;
  /** Limity, které platí bez nastavení v administraci. */
  limits: Required<Omit<CommonSettings, 'base'>>;
}

export class SharedService {
  /** Už se jednou načetlo; do té doby platí vestavěné hodnoty. */
  known = false;
  private stored = new Map<string, PersonaDefinition>();
  private common: CommonSettings = {};
  private readonly defaults: Required<CommonSettings>;

  constructor(private readonly options: SharedServiceOptions) {
    this.defaults = { base: DEFAULT_BASE, ...options.limits };
  }

  /** Platné hodnoty včetně výchozích. */
  get values(): Required<CommonSettings> {
    return { ...this.defaults, ...this.common };
  }

  /** Výchozí první, ostatní podle názvu. */
  get personas(): PersonaDefinition[] {
    const others = [...this.stored.values()].filter(({ id }) => id !== DEFAULT_PERSONA_ID);
    others.sort((a, b) => a.label.localeCompare(b.label, 'cs'));
    return [this.stored.get(DEFAULT_PERSONA_ID) ?? DEFAULT_PERSONA, ...others];
  }

  /** Osobnost podle ID; neznámá (třeba smazaná) = výchozí. */
  persona(id: string | undefined): PersonaDefinition {
    return (
      this.stored.get(id ?? DEFAULT_PERSONA_ID) ??
      this.stored.get(DEFAULT_PERSONA_ID) ??
      DEFAULT_PERSONA
    );
  }

  /** Načte změny z administrace. Nikdy neselže: bez databáze platí poslední známé hodnoty. */
  async load(): Promise<void> {
    try {
      await loadWithin(this.read());
    } catch (error) {
      this.options.logger.warn('shared_settings_unavailable', { error: String(error) });
    }
  }

  async savePersona(persona: PersonaDefinition): Promise<void> {
    await this.read();
    const taken = new Map(
      this.personas
        .filter(({ id }) => id !== persona.id)
        .flatMap(({ label, triggers }) =>
          triggers.flatMap(triggerKeys).map((key) => [key, label] as const),
        ),
    );
    for (const trigger of persona.triggers) {
      const keys = triggerKeys(trigger);
      if (keys.length === 0) {
        throw new InvalidPersonaError(`„${trigger}“ nejde použít, zadej jedno konkrétní slovo`);
      }
      const owner = keys.map((key) => taken.get(key)).find((label) => label !== undefined);
      if (owner !== undefined) {
        throw new InvalidPersonaError(`slovo „${trigger}“ už má osobnost ${owner}`);
      }
    }
    await this.options.settings.set(personaKey(persona.id), { persona });
    this.stored.set(persona.id, persona);
  }

  /** U výchozí osobnosti se vrátí vestavěný text. */
  async deletePersona(id: string): Promise<void> {
    await this.options.settings.delete(personaKey(id));
    this.stored.delete(id);
  }

  /** Nahradí společné nastavení; chybějící pole = výchozí hodnota. */
  async saveCommon(common: CommonSettings): Promise<void> {
    await this.options.settings.set(COMMON_KEY, { common });
    this.common = common;
  }

  async status(): Promise<SharedStatus> {
    await this.read();
    return {
      storage: this.options.settings.storage,
      personas: this.personas,
      defaultPersona: DEFAULT_PERSONA_ID,
      common: this.common,
      defaults: this.defaults,
    };
  }

  private async read(): Promise<void> {
    const values = await this.options.settings.list(PREFIX);
    const stored = new Map<string, PersonaDefinition>();
    let common: CommonSettings = {};
    for (const value of values) {
      const parsed = StoredSchema.safeParse(value);
      if (!parsed.success) this.options.logger.warn('shared_settings_damaged');
      else if ('persona' in parsed.data) stored.set(parsed.data.persona.id, parsed.data.persona);
      else common = compact(parsed.data.common);
    }
    this.stored = stored;
    this.common = common;
    this.known = true;
  }
}

/** Data z požadavku na podobu, kterou čeká `saveCommon`. */
export const toCommonSettings = compact;
