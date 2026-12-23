/**
 * Skuteční poskytovatelé s podstrčeným `fetch`: tvar požadavků podle dokumentace a zpracování
 * odpovědí. Žádná síť, žádné klíče, žádné náklady.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { AUDIO_FORMAT, CLOSE_CODES } from '@guineaipig/protocol';
import {
  ConfigError,
  DEFAULT_ELEVENLABS_VOICE,
  loadConfig,
  temporaryVoiceWarning,
  type Config,
} from '../src/config.js';
import { ElevenLabsSpeechToText, ElevenLabsTextToSpeech } from '../src/providers/elevenlabs.js';
import type { Fetch } from '../src/providers/http.js';
import { createProviders } from '../src/providers/index.js';
import {
  OPENAI_TTS_SAMPLE_RATE,
  OpenAiChatModel,
  OpenAiSpeechToText,
  OpenAiTextToSpeech,
} from '../src/providers/openai.js';
import {
  DEFAULT_BASE,
  DEFAULT_PERSONA,
  FALLBACK_REPLY,
  detectPersona,
  finalizeReply,
  systemPrompt,
  triggerKeys,
  truncateAtSentence,
} from '../src/providers/persona.js';
import { ProviderError, type ChatInput, type TextToSpeech } from '../src/providers/types.js';
import type { RunningServer } from '../src/server.js';
import { DEDA, start, TestClient, TEST_SECRET, ZUZKA } from './helpers.js';

const KEY = 'test-key-not-real';

interface Call {
  url: string;
  init: RequestInit;
}

/** Falešný fetch: zaznamená volání a vrátí připravenou odpověď. */
function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl: Fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const call = { url, init: init ?? {} };
    calls.push(call);
    if (init?.signal?.aborted) throw init.signal.reason;
    return respond(call);
  };
  return { calls, fetchImpl };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function streamed(chunks: number[][]): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(Uint8Array.from(chunk));
        controller.close();
      },
    }),
  );
}

/** Tělo `text/event-stream` z hotových událostí. */
function sse(events: string[]): Response {
  return streamed([[...new TextEncoder().encode(events.join(''))]]);
}

const event = (data: unknown): string =>
  `event: ${(data as { type: string }).type}\ndata: ${JSON.stringify(data)}\n\n`;
const delta = (text: string): string => event({ type: 'response.output_text.delta', delta: text });
const COMPLETED = event({ type: 'response.completed', response: { status: 'completed' } });

function pcmBytes(samples: number): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < samples; i++) bytes.push(i & 0xff, (i >> 8) & 0xff);
  return bytes;
}

async function collect(tts: TextToSpeech, text = 'Ahoj.'): Promise<Int16Array[]> {
  const out: Int16Array[] = [];
  for await (const pcm of tts.synthesize(text, { signal: new AbortController().signal })) {
    out.push(pcm);
  }
  return out;
}

const signal = () => new AbortController().signal;
const headers = (call: Call) => new Headers(call.init.headers);
const form = (call: Call) => call.init.body as FormData;
const body = (call: Call) => JSON.parse(call.init.body as string) as Record<string, unknown>;

describe('ElevenLabs', () => {
  it('transcribes raw 16 kHz PCM with Scribe', async () => {
    const { calls, fetchImpl } = fakeFetch(() => json({ text: ' Ahoj morčátko. ' }));
    const stt = new ElevenLabsSpeechToText(KEY, 'scribe_v3', fetchImpl);
    const pcm = new Int16Array(16_000);
    const text = await stt.transcribe(
      { pcm, sampleRate: 16_000 },
      { signal: signal(), language: 'cs' },
    );
    expect(text).toBe('Ahoj morčátko.');
    expect(stt.name).toBe('elevenlabs:scribe_v3');
    const [call] = calls;
    expect(call!.url).toBe('https://api.elevenlabs.io/v1/speech-to-text');
    expect(headers(call!).get('xi-api-key')).toBe(KEY);
    const f = form(call!);
    expect(f.get('model_id')).toBe('scribe_v3');
    expect(f.get('file_format')).toBe('pcm_s16le_16');
    expect(f.get('language_code')).toBe('cs');
    expect(f.get('tag_audio_events')).toBe('false');
    expect((f.get('file') as File).size).toBe(32_000);
  });

  it('resamples other rates to 16 kHz before sending', async () => {
    const { calls, fetchImpl } = fakeFetch(() => json({ text: 'x' }));
    const stt = new ElevenLabsSpeechToText(KEY, 'scribe_v3', fetchImpl);
    await stt.transcribe(
      { pcm: new Int16Array(48_000), sampleRate: 48_000 },
      { signal: signal(), language: 'cs' },
    );
    const size = (form(calls[0]!).get('file') as File).size;
    expect(Math.abs(size - 32_000)).toBeLessThanOrEqual(4);
  });

  it('speaks with the voice of a particular toy', async () => {
    const { calls, fetchImpl } = fakeFetch(() => streamed([pcmBytes(10)]));
    const options = { model: 'eleven_flash_v2_5', voice: 'default', maxChars: 400, speed: 1.1 };
    const tts = new ElevenLabsTextToSpeech(KEY, options, fetchImpl);
    for await (const chunk of tts.synthesize('Ahoj.', {
      signal: signal(),
      voice: 'toy1',
      speed: 0.9,
    })) {
      expect(chunk.length).toBeGreaterThan(0);
    }
    expect(calls[0]!.url).toContain('/v1/text-to-speech/toy1/stream');
    expect(body(calls[0]!).voice_settings).toEqual({ speed: 0.9 });
  });

  it('lists voices of the account, own voices first', async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      json({
        voices: [
          { voice_id: 'v1', name: 'Jessica', category: 'premade' },
          { voice_id: 'v2', name: 'Veverka', category: 'generated' },
          { voice_id: 'v3', name: 'Anna', category: 'cloned' },
          { name: 'bez ID' },
        ],
        has_more: false,
      }),
    );
    const options = { model: 'eleven_flash_v2_5', voice: 'v1', maxChars: 400 };
    const tts = new ElevenLabsTextToSpeech(KEY, options, fetchImpl);
    expect(await tts.voices({ signal: signal() })).toEqual([
      { id: 'v3', name: 'Anna', temporary: false },
      { id: 'v2', name: 'Veverka', temporary: false },
      { id: 'v1', name: 'Jessica', temporary: true },
    ]);
    expect(calls[0]!.url).toBe(
      'https://api.elevenlabs.io/v2/voices?page_size=100&include_total_count=false',
    );
    expect(headers(calls[0]!).get('xi-api-key')).toBe(KEY);
    const denied = fakeFetch(() => json({ detail: 'missing_permissions' }, 401));
    await expect(
      new ElevenLabsTextToSpeech(KEY, options, denied.fetchImpl).voices({ signal: signal() }),
    ).rejects.toThrow(/401/);
  });

  it('streams PCM from TTS across odd chunk boundaries', async () => {
    const bytes = pcmBytes(300);
    const { calls, fetchImpl } = fakeFetch(() =>
      streamed([bytes.slice(0, 1), bytes.slice(1, 4), bytes.slice(4, 5), bytes.slice(5)]),
    );
    const tts = new ElevenLabsTextToSpeech(
      KEY,
      { model: 'eleven_flash_v2_5', voice: 'voice/1', maxChars: 400, speed: 1.1 },
      fetchImpl,
    );
    const chunks = await collect(tts, 'Kvík! Ahoj.');
    const samples = Int16Array.from(chunks.flatMap((c) => Array.from(c)));
    expect(samples).toEqual(Int16Array.from({ length: 300 }, (_, i) => i));
    const [call] = calls;
    expect(call!.url).toBe(
      'https://api.elevenlabs.io/v1/text-to-speech/voice%2F1/stream?output_format=pcm_16000',
    );
    expect(headers(call!).get('xi-api-key')).toBe(KEY);
    expect(body(call!)).toEqual({
      text: 'Kvík! Ahoj.',
      model_id: 'eleven_flash_v2_5',
      language_code: 'cs',
      voice_settings: { speed: 1.1 },
    });
  });

  it('does not send language_code to multilingual v2 and caps the text', async () => {
    const { calls, fetchImpl } = fakeFetch(() => streamed([]));
    const tts = new ElevenLabsTextToSpeech(
      KEY,
      { model: 'eleven_multilingual_v2', voice: 'v', maxChars: 50 },
      fetchImpl,
    );
    await collect(tts, 'První věta je tady. Druhá věta je o hodně delší a už se nevejde.');
    expect(body(calls[0]!)).toEqual({
      text: 'První věta je tady.',
      model_id: 'eleven_multilingual_v2',
    });
  });

  it('turns HTTP errors into provider errors without leaking the key', async () => {
    const { fetchImpl } = fakeFetch(() =>
      json({ detail: { status: 'quota_exceeded', message: 'Not enough credits' } }, 401),
    );
    const tts = new ElevenLabsTextToSpeech(
      KEY,
      { model: 'eleven_flash_v2_5', voice: 'v', maxChars: 400 },
      fetchImpl,
    );
    const error = await collect(tts).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ code: 'tts_failed' });
    expect((error as Error).message).toBe(
      'elevenlabs:eleven_flash_v2_5: HTTP 401 (quota_exceeded: Not enough credits)',
    );
    expect((error as Error).message).not.toContain(KEY);
  });
});

describe('OpenAI', () => {
  it('sends WAV with `languages` to gpt-transcribe', async () => {
    const { calls, fetchImpl } = fakeFetch(() => json({ text: 'Jak se máš?', languages: [] }));
    const stt = new OpenAiSpeechToText(KEY, 'gpt-transcribe', fetchImpl);
    const text = await stt.transcribe(
      { pcm: new Int16Array(1600), sampleRate: 16_000 },
      { signal: signal(), language: 'cs' },
    );
    expect(text).toBe('Jak se máš?');
    const [call] = calls;
    expect(call!.url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect(headers(call!).get('authorization')).toBe(`Bearer ${KEY}`);
    const f = form(call!);
    expect(f.get('model')).toBe('gpt-transcribe');
    expect(f.getAll('languages[]')).toEqual(['cs']);
    expect(f.get('language')).toBeNull();
    const file = f.get('file') as File;
    expect(file.type).toBe('audio/wav');
    expect(new TextDecoder().decode((await file.arrayBuffer()).slice(0, 4))).toBe('RIFF');
    expect(file.size).toBe(44 + 3200);
  });

  it('sends `language` to older transcription models', async () => {
    const { calls, fetchImpl } = fakeFetch(() => json({ text: '' }));
    const stt = new OpenAiSpeechToText(KEY, 'gpt-4o-mini-transcribe', fetchImpl);
    expect(
      await stt.transcribe(
        { pcm: new Int16Array(10), sampleRate: 16_000 },
        { signal: signal(), language: 'cs' },
      ),
    ).toBe('');
    expect(form(calls[0]!).get('language')).toBe('cs');
    expect(form(calls[0]!).getAll('languages[]')).toEqual([]);
  });

  const llm = (overrides: Partial<Config['ai']['llm']> & { alwaysReasons?: boolean } = {}) => ({
    provider: 'openai' as const,
    model: 'gpt-6-luna',
    reasoningEffort: 'none' as const,
    maxOutputTokens: 400,
    fastMode: true,
    ...overrides,
  });

  it('asks the Responses API with the persona, history and no storage', async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      json({
        status: 'completed',
        output: [
          { type: 'reasoning', content: [] },
          {
            type: 'message',
            content: [
              { type: 'output_text', text: '**Kvík!** Mám ráda ' },
              { type: 'output_text', text: 'mrkev 🥕.' },
            ],
          },
        ],
      }),
    );
    const chat = new OpenAiChatModel(KEY, llm(), fetchImpl);
    const reply = await chat.reply(
      {
        history: [
          { role: 'user', text: 'Ahoj' },
          { role: 'assistant', text: 'Ahoj!' },
        ],
        userText: 'Co jíš?',
        name: 'Pepík',
      },
      { signal: signal() },
    );
    expect(reply).toBe('Kvík! Mám ráda mrkev.');
    const [call] = calls;
    expect(call!.url).toBe('https://api.openai.com/v1/responses');
    expect(headers(call!).get('authorization')).toBe(`Bearer ${KEY}`);
    const b = body(call!);
    expect(b).toMatchObject({
      model: 'gpt-6-luna',
      max_output_tokens: 400,
      store: false,
      reasoning: { effort: 'none' },
      service_tier: 'fast',
      input: [
        { role: 'user', content: 'Ahoj' },
        { role: 'assistant', content: 'Ahoj!' },
        { role: 'user', content: 'Co jíš?' },
      ],
    });
    expect(b.instructions).toContain('Jmenuješ se Pepík.');
    expect(b.instructions).toContain('osobní údaje');
  });

  it('omits reasoning and fast mode when asked to', async () => {
    const { calls, fetchImpl } = fakeFetch(() =>
      json({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'Ahoj.' }] }],
      }),
    );
    const chat = new OpenAiChatModel(
      KEY,
      llm({ reasoningEffort: 'omit', fastMode: false }),
      fetchImpl,
    );
    await chat.reply({ history: [], userText: 'Ahoj' }, { signal: signal() });
    expect(body(calls[0]!)).not.toHaveProperty('reasoning');
    expect(body(calls[0]!)).not.toHaveProperty('service_tier');
  });

  it('lets the toy choose fast mode, reasoning and longer answers', async () => {
    const answer = 'Dlouhá věta o dějinách. '.repeat(40).trim();
    const { calls, fetchImpl } = fakeFetch(() =>
      json({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: answer }] }],
      }),
    );
    const ask = (chat: OpenAiChatModel, input: Partial<ChatInput>) =>
      chat.reply({ history: [], userText: 'Ahoj', ...input }, { signal: signal() });
    const chat = new OpenAiChatModel(KEY, llm(), fetchImpl);
    const long = await ask(chat, {
      persona: { ...ZUZKA, maxChars: 800 },
      fastMode: false,
      reasoning: 'low',
    });
    expect(long.length).toBeGreaterThan(700);
    expect(long.length).toBeLessThanOrEqual(800);
    expect(body(calls[0]!)).toMatchObject({ reasoning: { effort: 'low' } });
    expect(body(calls[0]!)).not.toHaveProperty('service_tier');
    // Přemýšlení se počítá do stejného limitu jako text.
    expect(body(calls[0]!).max_output_tokens).toBeGreaterThan(1_500);
    expect((await ask(chat, { persona: ZUZKA })).length).toBeLessThanOrEqual(300);

    // Model, který bez přemýšlení odpovídat neumí, by `none` odmítl.
    await ask(new OpenAiChatModel(KEY, llm({ alwaysReasons: true }), fetchImpl), {
      reasoning: 'none',
    });
    expect(body(calls[2]!)).toMatchObject({ reasoning: { effort: 'low' } });
  });

  it('answers a refusal with a safe fallback and reports empty incomplete output', async () => {
    const replies = [
      json({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }],
      }),
      json({
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
        output: [],
      }),
      json({ status: 'failed', error: { message: 'boom' }, output: [] }),
    ];
    const { fetchImpl } = fakeFetch(() => replies.shift()!);
    const chat = new OpenAiChatModel(KEY, llm(), fetchImpl);
    const ask = () => chat.reply({ history: [], userText: 'x' }, { signal: signal() });
    expect(await ask()).toBe(FALLBACK_REPLY);
    await expect(ask()).rejects.toThrow('incomplete (max_output_tokens)');
    await expect(ask()).rejects.toMatchObject({ code: 'llm_failed' });
  });

  it('resamples 24 kHz speech to 16 kHz and sends voice instructions', async () => {
    const bytes = pcmBytes(OPENAI_TTS_SAMPLE_RATE / 10);
    const { calls, fetchImpl } = fakeFetch(() =>
      streamed([bytes.slice(0, 1001), bytes.slice(1001)]),
    );
    const tts = new OpenAiTextToSpeech(
      KEY,
      { model: 'gpt-4o-mini-tts', voice: 'marin', maxChars: 400 },
      fetchImpl,
    );
    const total = (await collect(tts)).reduce((n, c) => n + c.length, 0);
    expect(Math.abs(total - AUDIO_FORMAT.sampleRate / 10)).toBeLessThanOrEqual(2);
    const b = body(calls[0]!);
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/audio/speech');
    expect(b).toMatchObject({ model: 'gpt-4o-mini-tts', voice: 'marin', response_format: 'pcm' });
    expect(b.instructions).toContain('česky');

    const old = new OpenAiTextToSpeech(
      KEY,
      { model: 'tts-1', voice: 'alloy', maxChars: 400 },
      fetchImpl,
    );
    await collect(old);
    expect(body(calls[1]!)).not.toHaveProperty('instructions');
  });

  it('reports network errors but lets cancellation through', async () => {
    const failing: Fetch = () => Promise.reject(new TypeError('fetch failed'));
    const stt = new OpenAiSpeechToText(KEY, 'gpt-transcribe', failing);
    const audio = { pcm: new Int16Array(10), sampleRate: 16_000 };
    await expect(stt.transcribe(audio, { signal: signal(), language: 'cs' })).rejects.toThrow(
      'openai:gpt-transcribe: network error',
    );
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    const { fetchImpl } = fakeFetch(() => json({ text: 'x' }));
    const cancelled = new OpenAiSpeechToText(KEY, 'gpt-transcribe', fetchImpl);
    const error = await cancelled
      .transcribe(audio, { signal: controller.signal, language: 'cs' })
      .catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(ProviderError);
  });
});

describe('OpenAI streaming', () => {
  const chatModel = (fetchImpl: Fetch) =>
    new OpenAiChatModel(
      'key',
      {
        provider: 'openai',
        model: 'gpt-test',
        reasoningEffort: 'none',
        maxOutputTokens: 100,
        fastMode: true,
      },
      fetchImpl,
    );
  const collect = async (chunks: AsyncIterable<string>): Promise<string> => {
    let text = '';
    for await (const chunk of chunks) text += chunk;
    return text;
  };

  it('yields text deltas from server-sent events split across network chunks', async () => {
    const payload = [delta('Ahoj'), delta(', babičko'), delta('!'), COMPLETED].join('');
    const bytes = [...new TextEncoder().encode(payload)];
    // Hranice bloků uprostřed události i uprostřed vícebajtového znaku.
    const cut = payload.indexOf('babi') + 5;
    const { calls, fetchImpl } = fakeFetch(() =>
      streamed([bytes.slice(0, 10), bytes.slice(10, cut), bytes.slice(cut)]),
    );
    const text = await collect(
      chatModel(fetchImpl).replyStream(
        { history: [], userText: 'Ahoj', persona: ZUZKA },
        { signal: new AbortController().signal },
      ),
    );
    expect(text).toBe('Ahoj, babičko!');
    const sent = body(calls[0] as Call);
    expect(sent.stream).toBe(true);
    expect(String(sent.instructions)).toContain('miluješ šachy');
  });

  it('fails when the stream reports a failure or ends incomplete without text', async () => {
    const failed = fakeFetch(() =>
      sse([event({ type: 'response.failed', response: { error: { message: 'boom' } } })]),
    );
    const input = { history: [], userText: 'Ahoj' };
    const options = { signal: new AbortController().signal };
    await expect(collect(chatModel(failed.fetchImpl).replyStream(input, options))).rejects.toThrow(
      /boom/,
    );
    const incomplete = fakeFetch(() =>
      sse([
        event({
          type: 'response.incomplete',
          response: { incomplete_details: { reason: 'max_output_tokens' } },
        }),
      ]),
    );
    await expect(
      collect(chatModel(incomplete.fetchImpl).replyStream(input, options)),
    ).rejects.toThrow(/max_output_tokens/);
  });
});

describe('persona', () => {
  it('builds a prompt from the persona, the common base and the fixed rules', () => {
    const prompt = systemPrompt({ persona: ZUZKA });
    expect(prompt).toContain('miluješ šachy');
    expect(prompt).toContain(DEFAULT_BASE);
    expect(prompt).toContain('Mluvíš s dospělým člověkem');
    expect(prompt).toContain('Nepředstírej, že jsi člověk');
    expect(prompt).toContain('První věta je krátká');
    expect(prompt).toContain('Nejvýš 300 znaků.');
    expect(systemPrompt({})).toContain(DEFAULT_PERSONA.text);
  });

  it('keeps the rules when the base, the name or the audience changes', () => {
    const prompt = systemPrompt({
      persona: { ...ZUZKA, audience: 'child' },
      base: 'Jsi líná.',
      name: 'Rezka',
    });
    expect(prompt).toContain('Jmenuješ se Rezka. Jsi společnice Zuzky');
    expect(prompt).not.toContain('Jmenuješ se Veverka');
    expect(prompt).toContain('Jsi líná.');
    expect(prompt).not.toContain(DEFAULT_BASE);
    expect(prompt).toContain('Mluvíš s dítětem');
    expect(prompt).toContain('osobní údaje');
  });

  it('switches only on a short introduction or an explicit change', () => {
    const personas = [DEFAULT_PERSONA, ZUZKA, DEDA];
    const detect = (text: string, nameIsEnough = false) =>
      detectPersona(text, personas, nameIsEnough);
    for (const text of [
      'Já jsem Zuzka.',
      'Ahoj veverko, já jsem Zuzana!',
      'Tady Zuzka.',
      'Jmenuju se Zuzka.',
      'Vylosovala si tě Zuzka.',
      'Přepni na Zuzku.',
      'Změň osobnost na Zuzku.',
    ]) {
      expect(detect(text), text).toBe('zuzka');
    }
    // Přepis si pravopisem jména není jistý.
    expect(detect('Já jsem Tommi.')).toBe('deda');
    expect(detect('Já jsem děda.')).toBe('deda');
    for (const text of [
      'Já jsem dnes byla u Zuzky.',
      'Zuzka peče buchty.',
      'Já jsem Zuzka a ty jsi kdo?',
      'Kde je Zuzka?',
      'Já jsem Zuzka, tady děda.',
      'Já jsem Karel.',
      'Zuzka.',
      'Změň stanici.',
    ]) {
      expect(detect(text), text).toBeUndefined();
    }
    expect(detect('Změň osobnost!')).toBe('default');
    // Výchozí osobnost se na jméno ptá, stačí ho říct samotné.
    expect(detect('Zuzka.', true)).toBe('zuzka');
    expect(detect('Zuzka peče buchty.', true)).toBeUndefined();
  });

  it('refuses words that would switch by accident', () => {
    for (const trigger of ['ahoj', 'jsem', 'osobnost', 'moje milá', '!']) {
      expect(triggerKeys(trigger), trigger).toEqual([]);
    }
  });

  it('strips formatting and emoji for speech', () => {
    expect(finalizeReply('# Ahoj\n- **první** věc 🐹\n- [odkaz](https://x.cz) dál', 400)).toBe(
      'Ahoj první věc odkaz dál',
    );
  });

  it('cuts long replies at a sentence end, or at a word with an ellipsis', () => {
    expect(truncateAtSentence('Krátká věta. Druhá věta je delší.', 13)).toBe('Krátká věta.');
    expect(truncateAtSentence('Jedna dlouhá věta bez tečky uprostřed', 20)).toBe(
      'Jedna dlouhá věta…',
    );
    expect(truncateAtSentence('Krátké.', 20)).toBe('Krátké.');
  });
});

describe('live configuration', () => {
  const live = { AI_MODE: 'live', SESSION_TOKEN_SECRET: TEST_SECRET };

  it('defaults to ElevenLabs STT and TTS with an OpenAI LLM', () => {
    const config = loadConfig({
      ...live,
      OPENAI_API_KEY: 'o',
      ELEVENLABS_API_KEY: 'e',
      TTS_VOICE: 'voice-id',
    });
    const providers = createProviders(config);
    expect(providers.mode).toBe('live');
    expect([providers.stt.name, providers.chat.name, providers.tts.name]).toEqual([
      'elevenlabs:scribe_v3',
      'openai:gpt-6-luna',
      'elevenlabs:eleven_flash_v2_5',
    ]);
  });

  it('requires the keys the chosen providers need', () => {
    expect(() => loadConfig({ ...live, ELEVENLABS_API_KEY: 'e', TTS_VOICE: 'v' })).toThrow(
      /OPENAI_API_KEY/,
    );
    expect(() => loadConfig({ ...live, OPENAI_API_KEY: 'o', TTS_VOICE: 'v' })).toThrow(
      /ELEVENLABS_API_KEY/,
    );
    expect(() => loadConfig({ AI_MODE: 'live', OPENAI_API_KEY: 'o' })).toThrow(ConfigError);
  });

  it('falls back to a temporary ElevenLabs voice and warns about it', () => {
    const keys = { ...live, OPENAI_API_KEY: 'o', ELEVENLABS_API_KEY: 'e' };
    const config = loadConfig({ ...keys, TTS_VOICE: '' });
    expect(config.ai.tts.voice).toBe(DEFAULT_ELEVENLABS_VOICE);
    expect(temporaryVoiceWarning(config)).toMatch(/31\. 12\. 2026/);
    const own = loadConfig({ ...keys, TTS_VOICE: 'my-voice' });
    expect(own.ai.tts.voice).toBe('my-voice');
    expect(temporaryVoiceWarning(own)).toBeUndefined();
    expect(temporaryVoiceWarning(loadConfig({}))).toBeUndefined();
  });

  it('can run on OpenAI only, with its default voice and chosen models', () => {
    const config = loadConfig({
      ...live,
      OPENAI_API_KEY: 'o',
      STT_PROVIDER: 'openai',
      TTS_PROVIDER: 'openai',
      LLM_MODEL: 'gpt-6.1-terra',
      STT_MODEL: '',
    });
    expect(config.ai.tts).toEqual({ provider: 'openai', model: 'gpt-4o-mini-tts', voice: 'marin' });
    const providers = createProviders(config);
    expect([providers.stt.name, providers.chat.name, providers.tts.name]).toEqual([
      'openai:gpt-transcribe',
      'openai:gpt-6.1-terra',
      'openai:gpt-4o-mini-tts',
    ]);
    // Bez klíče ElevenLabs se jeho modely nenabízejí a hlas OpenAI jiný model nemá.
    const { options } = providers.models;
    expect(options.stt.choices.map((c) => c.id)).toEqual(['openai:gpt-transcribe']);
    expect(options.llm.default).toBe('openai:gpt-6.1-terra');
    expect(options.tts.choices).toEqual([]);
    expect(providers.models.pick({ stt: 'elevenlabs:scribe_v3', llm: 'nope' })).toEqual({
      stt: providers.stt,
      chat: providers.chat,
      tts: providers.tts,
    });
  });

  it('a toy can use other models than the default ones', async () => {
    const config = loadConfig({ ...live, OPENAI_API_KEY: 'o', ELEVENLABS_API_KEY: 'e' });
    const { calls, fetchImpl } = fakeFetch(({ url }) =>
      url.endsWith('/v1/responses') ? sse([delta('Ahoj.'), COMPLETED]) : streamed([pcmBytes(10)]),
    );
    const { models, tts, stt } = createProviders(config, fetchImpl);
    const picked = models.pick({ llm: 'openai:gpt-6.2-sol', tts: 'elevenlabs:eleven_v4_turbo' });
    expect(picked.stt).toBe(stt);
    expect(models.pick({ tts: tts.name }).tts).toBe(tts);
    for (const { choices } of Object.values(models.options)) {
      expect(choices.length).toBeGreaterThan(1);
    }

    const input = { history: [], userText: 'Ahoj' };
    for await (const text of picked.chat.replyStream!(input, { signal: signal() })) {
      expect(text).toBe('Ahoj.');
    }
    // Tenhle model `none` odmítá.
    expect(body(calls[0]!)).toMatchObject({ model: 'gpt-6.2-sol', reasoning: { effort: 'low' } });
    await collect(picked.tts, 'Ahoj.');
    expect(body(calls[1]!)).toMatchObject({ model_id: 'eleven_v4_turbo', language_code: 'cs' });
  });
});

describe('live exchange through the backend (fake APIs)', () => {
  let server: RunningServer | undefined;
  let client: TestClient | undefined;
  afterEach(async () => {
    client?.close();
    await server?.close();
  });

  it('turns speech into a spoken reply', async () => {
    const config = loadConfig({
      AI_MODE: 'live',
      SESSION_TOKEN_SECRET: TEST_SECRET,
      OPENAI_API_KEY: 'o',
      ELEVENLABS_API_KEY: 'e',
      TTS_VOICE: 'v',
    });
    const { calls, fetchImpl } = fakeFetch(({ url }) => {
      if (url.endsWith('/v1/speech-to-text')) return json({ text: 'Co máš rád?' });
      if (url.endsWith('/v1/responses')) return sse([delta('Mrk'), delta('ev!'), COMPLETED]);
      return streamed([pcmBytes(8000)]);
    });
    // Autentizaci tady netestujeme: jen cesta audio → poskytovatelé → audio.
    const overrides = { ...config, port: 0, host: '127.0.0.1', tokenSecret: undefined };
    server = await start(overrides, {}, createProviders(config, fetchImpl));
    client = await TestClient.ready(server.port);
    client.utterance('live-1', 800);
    expect(await client.next('transcript')).toMatchObject({ text: 'Co máš rád?' });
    expect(await client.next('response_start')).toMatchObject({ text: 'Mrkev!' });
    expect(await client.next('response_end')).toMatchObject({ reason: 'completed' });
    expect(client.binaryBytes()).toBe(16_000);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      '/v1/speech-to-text',
      '/v1/responses',
      '/v1/text-to-speech/v/stream',
    ]);
    client.close();
    expect(await client.waitClose()).not.toBe(CLOSE_CODES.protocolError);
  });
});
