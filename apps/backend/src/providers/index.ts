import type { Config } from '../config.js';
import { ElevenLabsSpeechToText, ElevenLabsTextToSpeech } from './elevenlabs.js';
import type { Fetch } from './http.js';
import { createMockProviders } from './mock.js';
import { OpenAiChatModel, OpenAiSpeechToText, OpenAiTextToSpeech } from './openai.js';
import type { ChatModel, Providers, SpeechToText, TextToSpeech } from './types.js';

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

  const stt: SpeechToText =
    ai.stt.provider === 'elevenlabs'
      ? new ElevenLabsSpeechToText(key('elevenlabs'), ai.stt.model, fetchImpl)
      : new OpenAiSpeechToText(key('openai'), ai.stt.model, fetchImpl);

  const chat: ChatModel = new OpenAiChatModel(
    key('openai'),
    ai.llm,
    ai.persona,
    ai.replyMaxChars,
    fetchImpl,
  );

  const voice = ai.tts.voice;
  if (!voice) throw new Error('Missing TTS voice');
  const ttsOptions = {
    model: ai.tts.model,
    voice,
    maxChars: ai.replyMaxChars,
    speed: ai.tts.speed,
  };
  const tts: TextToSpeech =
    ai.tts.provider === 'elevenlabs'
      ? new ElevenLabsTextToSpeech(key('elevenlabs'), ttsOptions, fetchImpl)
      : new OpenAiTextToSpeech(key('openai'), ttsOptions, fetchImpl);

  return { mode: 'live', stt, chat, tts };
}
