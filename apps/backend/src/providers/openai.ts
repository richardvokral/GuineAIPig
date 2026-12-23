/**
 * OpenAI: STT (transcriptions), LLM (Responses API) a TTS (speech). API ověřené
 * v dokumentaci 6. 12. 2026 (https://developers.openai.com/api/reference).
 * Pozor: `/v1/audio/speech` (gpt-4o-mini-tts, tts-1) OpenAI vypíná 6. 1. 2027.
 */
import {
  AUDIO_FORMAT,
  Resampler,
  encodeWav,
  floatToPcm16,
  pcm16ToFloat,
} from '@guineaipig/protocol';
import type { AiConfig } from '../config.js';
import { pcmFromBody, readJson, send, sseFromBody, type Fetch } from './http.js';
import {
  DEFAULT_PERSONA,
  FALLBACK_REPLY,
  finalizeReply,
  systemPrompt,
  truncateAtSentence,
} from './persona.js';
import {
  ProviderError,
  type AudioInput,
  type CallOptions,
  type ChatInput,
  type ChatModel,
  type SpeechOptions,
  type SpeechToText,
  type TextToSpeech,
} from './types.js';

export const OPENAI_API = 'https://api.openai.com';

/** PCM z `/v1/audio/speech` má 24 kHz. */
export const OPENAI_TTS_SAMPLE_RATE = 24_000;

export class OpenAiSpeechToText implements SpeechToText {
  readonly name: string;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {
    this.name = `openai:${model}`;
  }

  async transcribe(
    audio: AudioInput,
    options: CallOptions & { language: string },
  ): Promise<string> {
    const form = new FormData();
    // Surové PCM API nebere: obalit do WAV.
    const wav = encodeWav(audio.pcm, audio.sampleRate);
    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'utterance.wav');
    form.append('model', this.model);
    form.append('response_format', 'json');
    // gpt-transcribe bere pole `languages` místo `language` (obojí naráz API odmítne).
    if (this.model.startsWith('gpt-transcribe')) form.append('languages[]', options.language);
    else form.append('language', options.language);
    const res = await send(
      this.fetchImpl,
      this.name,
      'stt_failed',
      `${OPENAI_API}/v1/audio/transcriptions`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${this.apiKey}` },
        body: form,
        signal: options.signal,
      },
    );
    const json = await readJson<{ text?: unknown }>(res, this.name, 'stt_failed');
    return typeof json.text === 'string' ? json.text.trim() : '';
  }
}

interface ResponsesOutput {
  status?: string;
  incomplete_details?: { reason?: string } | null;
  error?: { message?: string } | null;
  output?: Array<{
    type?: string;
    content?: Array<{ type?: string; text?: string; refusal?: string }>;
  }>;
}

/** Tokeny navíc pro modely, které přemýšlejí, aby zbylo i na odpověď. */
const REASONING_TOKENS = 1_100;

export class OpenAiChatModel implements ChatModel {
  readonly name: string;

  constructor(
    private readonly apiKey: string,
    private readonly llm: AiConfig['llm'] & {
      /** Model neumí odpovídat bez přemýšlení (`none` odmítne). */
      alwaysReasons?: boolean | undefined;
    },
    private readonly fetchImpl: Fetch = fetch,
  ) {
    this.name = `openai:${llm.model}`;
  }

  private request(input: ChatInput, options: CallOptions, stream: boolean): Promise<Response> {
    const { persona = DEFAULT_PERSONA } = input;
    const wanted = input.reasoning ?? this.llm.reasoningEffort;
    const effort = wanted === 'none' && this.llm.alwaysReasons ? 'low' : wanted;
    const thinks = effort !== 'none' && effort !== 'omit';
    const body: Record<string, unknown> = {
      model: this.llm.model,
      instructions: systemPrompt(input),
      input: [
        ...input.history.map((turn) => ({ role: turn.role, content: turn.text })),
        { role: 'user', content: input.userText },
      ],
      // Česky vychází přes dva znaky na token; přemýšlení se počítá do stejného limitu.
      max_output_tokens:
        Math.max(this.llm.maxOutputTokens, persona.maxChars) + (thinks ? REASONING_TOKENS : 0),
      // Bez ukládání odpovědí u OpenAI (výchozí `store: true` je drží 30 dní).
      store: false,
    };
    if (effort !== 'omit') body.reasoning = { effort };
    if (input.fastMode ?? this.llm.fastMode) body.service_tier = 'fast';
    if (stream) body.stream = true;
    return send(this.fetchImpl, this.name, 'llm_failed', `${OPENAI_API}/v1/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: options.signal,
    });
  }

  /**
   * Streamování Responses API (události ověřené 10. 12. 2026 skutečným voláním):
   * `response.output_text.delta` nese kousek textu v `delta`, konec hlásí `response.completed`,
   * `response.incomplete` nebo `response.failed`.
   */
  async *replyStream(input: ChatInput, options: CallOptions): AsyncIterable<string> {
    const res = await this.request(input, options, true);
    let produced = false;
    for await (const data of sseFromBody(res, this.name, 'llm_failed')) {
      let event: {
        type?: string;
        delta?: unknown;
        message?: string;
        response?: ResponsesOutput;
      };
      try {
        event = JSON.parse(data) as typeof event;
      } catch {
        continue;
      }
      if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
        produced ||= event.delta !== '';
        yield event.delta;
      } else if (event.type === 'response.failed' || event.type === 'error') {
        const detail = event.response?.error?.message ?? event.message ?? 'failed';
        throw new ProviderError('llm_failed', `${this.name}: ${detail}`);
      } else if (event.type === 'response.incomplete' && !produced) {
        // Typicky max_output_tokens spotřebované uvažováním.
        const reason = event.response?.incomplete_details?.reason ?? 'unknown';
        throw new ProviderError('llm_failed', `${this.name}: incomplete (${reason})`);
      }
    }
  }

  async reply(input: ChatInput, options: CallOptions): Promise<string> {
    const res = await this.request(input, options, false);
    const json = await readJson<ResponsesOutput>(res, this.name, 'llm_failed');
    const { maxChars } = input.persona ?? DEFAULT_PERSONA;
    return finalizeReply(this.extract(json), maxChars) || FALLBACK_REPLY;
  }

  private extract(json: ResponsesOutput): string {
    if (json.status === 'failed') {
      throw new ProviderError('llm_failed', `${this.name}: ${json.error?.message ?? 'failed'}`);
    }
    const texts: string[] = [];
    let refused = false;
    for (const item of json.output ?? []) {
      if (item.type !== 'message') continue;
      for (const part of item.content ?? []) {
        if (part.type === 'output_text' && typeof part.text === 'string') texts.push(part.text);
        if (part.type === 'refusal') refused = true;
      }
    }
    if (refused && texts.length === 0) return FALLBACK_REPLY;
    const text = texts.join('').trim();
    if (text === '' && json.status === 'incomplete') {
      // Typicky max_output_tokens spotřebované uvažováním.
      throw new ProviderError(
        'llm_failed',
        `${this.name}: incomplete (${json.incomplete_details?.reason ?? 'unknown'})`,
      );
    }
    return text;
  }
}

export interface OpenAiTtsOptions {
  model: string;
  voice: string;
  maxChars: number;
  speed?: number | undefined;
}

/** Pokyn pro hlas (jen modely gpt-*-tts; tts-1 ho nebere). */
export const OPENAI_VOICE_INSTRUCTIONS =
  'Mluv česky s přirozenou českou výslovností. Hlas patří vlídné a veselé plyšové veverce.';

export class OpenAiTextToSpeech implements TextToSpeech {
  readonly name: string;

  constructor(
    private readonly apiKey: string,
    private readonly options: OpenAiTtsOptions,
    private readonly fetchImpl: Fetch = fetch,
  ) {
    this.name = `openai:${options.model}`;
  }

  async *synthesize(text: string, options: SpeechOptions): AsyncIterable<Int16Array> {
    const { model, maxChars } = this.options;
    const voice = options.voice ?? this.options.voice;
    const speed = options.speed ?? this.options.speed;
    const body: Record<string, unknown> = {
      model,
      input: truncateAtSentence(text, maxChars),
      voice,
      response_format: 'pcm',
    };
    if (!model.startsWith('tts-1')) body.instructions = OPENAI_VOICE_INSTRUCTIONS;
    if (speed !== undefined) body.speed = speed;
    const res = await send(
      this.fetchImpl,
      this.name,
      'tts_failed',
      `${OPENAI_API}/v1/audio/speech`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: options.signal,
      },
    );
    const resampler = new Resampler(OPENAI_TTS_SAMPLE_RATE, AUDIO_FORMAT.sampleRate);
    for await (const pcm of pcmFromBody(res, this.name, 'tts_failed')) {
      const out = floatToPcm16(resampler.process(pcm16ToFloat(pcm)));
      if (out.length > 0) yield out;
    }
  }
}
