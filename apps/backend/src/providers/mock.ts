/**
 * MOCK poskytovatelé: žádné AI, žádné náklady. Slouží pro vývoj, testy a CI.
 * Přepisy i odpovědi jsou předem dané a zvuk je syntetické pískání, ne řeč.
 */
import { AUDIO_FORMAT, rms, type ModelOptions } from '@guineaipig/protocol';
import { DEFAULT_PERSONA_ID } from './persona.js';
import {
  sleep,
  type AudioInput,
  type CallOptions,
  type ChatInput,
  type ChatModel,
  type Providers,
  type SpeechToText,
  type TextToSpeech,
  type Voice,
} from './types.js';

/** Pod touto hlasitostí mock STT považuje nahrávku za ticho. */
export const MOCK_SILENCE_RMS = 0.003;

const MOCK_TRANSCRIPTS = [
  'Ahoj morčátko, jak se máš?',
  'Co máš nejradši k jídlu?',
  'Zazpíváš mi písničku?',
  'Jak se jmenuješ?',
  'Pískej!',
] as const;

/** Promluva dlouhá 1,9 s: příkaz pro rádio (simulátor a testy). */
const MOCK_RADIO_TENTHS = 19;
const MOCK_RADIO_TRANSCRIPT = 'Pusť rádio Beat!';

export class MockSpeechToText implements SpeechToText {
  readonly name = 'mock-stt';

  constructor(private readonly latencyMs: number) {}

  async transcribe(
    audio: AudioInput,
    options: CallOptions & { language: string },
  ): Promise<string> {
    await sleep(this.latencyMs, options.signal);
    if (rms(audio.pcm) < MOCK_SILENCE_RMS) return '';
    // Deterministicky podle délky nahrávky (v desetinách sekundy).
    const tenths = Math.floor((audio.pcm.length / audio.sampleRate) * 10);
    if (tenths === MOCK_RADIO_TENTHS) return MOCK_RADIO_TRANSCRIPT;
    return MOCK_TRANSCRIPTS[tenths % MOCK_TRANSCRIPTS.length] ?? MOCK_TRANSCRIPTS[0];
  }
}

const MOCK_REPLIES = [
  (user: string) => `Kvík kvík! Slyšela jsem: ${user} Tohle je zkušební odpověď.`,
  () => 'Kvík! Nejradši mám mrkev a čerstvé seno. Tohle je zkušební odpověď.',
  () => 'Píp píp! Ráda si s tebou povídám. Tohle je zkušební odpověď.',
] as const;

export class MockChatModel implements ChatModel {
  readonly name = 'mock-llm';

  constructor(private readonly latencyMs: number) {}

  async reply(input: ChatInput, options: CallOptions): Promise<string> {
    await sleep(this.latencyMs, options.signal);
    return this.text(input);
  }

  /** Stejná odpověď po slovech (simulace průběžného psaní). */
  async *replyStream(input: ChatInput, options: CallOptions): AsyncIterable<string> {
    await sleep(this.latencyMs, options.signal);
    for (const word of this.text(input).split(/(?<= )/)) {
      options.signal.throwIfAborted();
      yield word;
      await sleep(1, options.signal);
    }
  }

  private text(input: ChatInput): string {
    const turn = input.history.filter((t) => t.role === 'user').length;
    const make = MOCK_REPLIES[turn % MOCK_REPLIES.length] ?? MOCK_REPLIES[0];
    // Jiná než výchozí osobnost je v simulované odpovědi vidět.
    const persona =
      input.persona !== undefined && input.persona.id !== DEFAULT_PERSONA_ID
        ? `Osobnost ${input.persona.id}. `
        : '';
    return persona + make(input.userText);
  }
}

/** Délka jednoho „slova“ pískání a pauzy mezi slovy. */
const SQUEAK_MS = 140;
const GAP_MS = 70;
const CHUNK_MS = 100;

/** Syntetické morčecí pískání: krátký stoupající tón s harmonickými pro každé slovo. */
export function synthesizeSqueaks(text: string, sampleRate = AUDIO_FORMAT.sampleRate): Int16Array {
  const words = text.split(/\s+/).filter(Boolean).length || 1;
  const squeak = Math.round((SQUEAK_MS / 1000) * sampleRate);
  const gap = Math.round((GAP_MS / 1000) * sampleRate);
  const out = new Int16Array(words * (squeak + gap));
  let phase = 0;
  for (let w = 0; w < words; w++) {
    const base = 900 + ((w * 137) % 500);
    const offset = w * (squeak + gap);
    for (let i = 0; i < squeak; i++) {
      const progress = i / squeak;
      const freq = base + 900 * progress;
      phase += (2 * Math.PI * freq) / sampleRate;
      const envelope = Math.sin(Math.PI * progress) ** 2;
      const sample = Math.sin(phase) + 0.35 * Math.sin(2 * phase) + 0.15 * Math.sin(3 * phase);
      out[offset + i] = Math.round(sample * envelope * 0.25 * 0x7fff);
    }
  }
  return out;
}

export class MockTextToSpeech implements TextToSpeech {
  readonly name = 'mock-tts';

  constructor(private readonly latencyMs: number) {}

  voices(): Promise<Voice[]> {
    return Promise.resolve([
      { id: 'mock-a', name: 'MOCK hlas A', temporary: false },
      { id: 'mock-b', name: 'MOCK hlas B', temporary: true },
    ]);
  }

  async *synthesize(text: string, options: CallOptions): AsyncIterable<Int16Array> {
    await sleep(this.latencyMs, options.signal);
    const pcm = synthesizeSqueaks(text);
    const chunk = Math.round((CHUNK_MS / 1000) * AUDIO_FORMAT.sampleRate);
    for (let i = 0; i < pcm.length; i += chunk) {
      options.signal.throwIfAborted();
      yield pcm.subarray(i, i + chunk);
      // Simulace průběžného generování (rychlejší než reálný čas).
      await sleep(5, options.signal);
    }
  }
}

export function createMockProviders(latencyMs: number): Providers {
  const pipeline = {
    stt: new MockSpeechToText(latencyMs),
    chat: new MockChatModel(latencyMs),
    tts: new MockTextToSpeech(latencyMs),
  };
  const only = (id: string): ModelOptions => ({
    default: id,
    choices: [{ id, label: `MOCK model (${id})` }],
  });
  return {
    mode: 'mock',
    ...pipeline,
    models: {
      options: {
        stt: only(pipeline.stt.name),
        llm: only(pipeline.chat.name),
        tts: only(pipeline.tts.name),
      },
      pick: () => pipeline,
    },
  };
}
