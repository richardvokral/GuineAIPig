import type { ModelOptions } from '@guineaipig/protocol';
import type { Config } from '../config.js';
import { MAX_REPLY_CHARS } from '../shared.js';
import { ElevenLabsSpeechToText, ElevenLabsTextToSpeech } from './elevenlabs.js';
import type { Fetch } from './http.js';
import { createMockProviders } from './mock.js';
import { LLM_MODELS, STT_MODELS, TTS_MODELS } from './models.js';
import { OpenAiChatModel, OpenAiSpeechToText, OpenAiTextToSpeech } from './openai.js';
import type { ChatModel, ModelCatalog, Providers, SpeechToText, TextToSpeech } from './types.js';

/** Výchozí poskytovatel a k němu ostatní volby; stejné ID se nepřidává dvakrát. */
class Choices<T extends { readonly name: string }> {
  private readonly byId = new Map<string, { label: string; provider: T }>();

  constructor(private readonly fallback: T) {}

  add(label: string, provider: T): void {
    const known = provider.name === this.fallback.name ? this.fallback : provider;
    this.byId.set(provider.name, { label, provider: known });
  }

  pick(id: string | undefined): T {
    return (id !== undefined ? this.byId.get(id)?.provider : undefined) ?? this.fallback;
  }

  get options(): ModelOptions {
    return {
      default: this.fallback.name,
      choices: [...this.byId].map(([id, { label }]) => ({ id, label })),
    };
  }
}

/** Poskytovatelé podle konfigurace. `fetchImpl` jde podstrčit v testech. */
export function createProviders(config: Config, fetchImpl: Fetch = fetch): Providers {
  if (config.mode === 'mock') return createMockProviders(config.mockLatencyMs);
  const { ai } = config;
  const key = (provider: 'openai' | 'elevenlabs'): string => {
    const value = ai.keys[provider];
    // loadConfig to v režimu live hlídá; tady jen pojistka.
    if (!value) throw new Error(`Missing API key for ${provider}`);
    return value;
  };

  const makeStt = ({ provider, model }: Config['ai']['stt']): SpeechToText =>
    provider === 'elevenlabs'
      ? new ElevenLabsSpeechToText(key(provider), model, fetchImpl)
      : new OpenAiSpeechToText(key(provider), model, fetchImpl);
  const makeChat = (llm: Config['ai']['llm']): ChatModel =>
    new OpenAiChatModel(
      key('openai'),
      { ...llm, alwaysReasons: LLM_MODELS.find((m) => m.model === llm.model)?.alwaysReasons },
      fetchImpl,
    );
  const makeTts = (model: string): TextToSpeech => {
    const { voice, speed } = ai.tts;
    const options = { model, voice, speed, maxChars: MAX_REPLY_CHARS };
    return ai.tts.provider === 'elevenlabs'
      ? new ElevenLabsTextToSpeech(key('elevenlabs'), options, fetchImpl)
      : new OpenAiTextToSpeech(key('openai'), options, fetchImpl);
  };

  const stt = makeStt(ai.stt);
  const chat = makeChat(ai.llm);
  const tts = makeTts(ai.tts.model);

  const sttChoices = new Choices(stt);
  for (const { provider, model, label } of STT_MODELS) {
    if (ai.keys[provider]) sttChoices.add(label, makeStt({ provider, model }));
  }
  const llmChoices = new Choices(chat);
  for (const { model, label } of LLM_MODELS) {
    llmChoices.add(label, makeChat({ ...ai.llm, model }));
  }
  const ttsChoices = new Choices(tts);
  if (ai.tts.provider === 'elevenlabs') {
    for (const { model, label } of TTS_MODELS) ttsChoices.add(label, makeTts(model));
  }
  const models: ModelCatalog = {
    options: { stt: sttChoices.options, llm: llmChoices.options, tts: ttsChoices.options },
    pick: (choice) => ({
      stt: sttChoices.pick(choice.stt),
      chat: llmChoices.pick(choice.llm),
      tts: ttsChoices.pick(choice.tts),
    }),
  };
  return { mode: 'live', stt, chat, tts, models };
}
