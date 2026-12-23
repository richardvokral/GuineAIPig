/**
 * Modely, které jde hračce vybrat v administraci. ID je `poskytovatel:model`, stejné jako
 * `name` poskytovatele. Ceny a podpora češtiny jsou z dokumentace, rychlosti LLM ze skutečného
 * měření (23. 12. 2026, docs/DECISIONS.md).
 */
import type { AiConfig } from '../config.js';

export interface SttModel {
  provider: AiConfig['stt']['provider'];
  model: string;
  label: string;
}

export const STT_MODELS: readonly SttModel[] = [
  { provider: 'elevenlabs', model: 'scribe_v3', label: 'ElevenLabs Scribe v3' },
  { provider: 'elevenlabs', model: 'scribe_v2', label: 'ElevenLabs Scribe v2 (starší)' },
  { provider: 'openai', model: 'gpt-transcribe', label: 'OpenAI Transcribe' },
];

export interface LlmModel {
  model: string;
  label: string;
  /** Přemýšlení nejde vypnout (`none` model odmítne), nejméně `low`. */
  alwaysReasons?: boolean;
}

export const LLM_MODELS: readonly LlmModel[] = [
  { model: 'gpt-6-luna', label: 'GPT-6 Luna (nejrychlejší a nejlevnější)' },
  { model: 'gpt-6-sol', label: 'GPT-6 Sol (chytřejší, asi o 0,3 s pomalejší, 20× dražší)' },
  {
    model: 'gpt-6.2-sol',
    label: 'GPT-6.2 Sol (nejchytřejší, asi o 0,3 s pomalejší, 20× dražší)',
    alwaysReasons: true,
  },
];

/** Jen ElevenLabs: hlasy hraček jsou hlasy ElevenLabs a řeč OpenAI končí 6. 1. 2027. */
export const TTS_MODELS: ReadonlyArray<{ model: string; label: string }> = [
  { model: 'eleven_flash_v2_5', label: 'Flash v2.5 (nejrychlejší)' },
  { model: 'eleven_v4_turbo', label: 'v4 Turbo (živější, stejná cena, nevyzkoušený)' },
  { model: 'eleven_multilingual_v2', label: 'Multilingual v2 (kvalitnější, pomalejší, 2× dražší)' },
];
