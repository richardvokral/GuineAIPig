/**
 * ElevenLabs: STT (Scribe) a TTS (streamovaný hlas). API ověřené v dokumentaci 6. 12. 2026:
 * https://elevenlabs.io/docs/api-reference/speech-to-text/convert
 * https://elevenlabs.io/docs/api-reference/text-to-speech/stream
 * Seznam hlasů ověřený 23. 12. 2026: https://elevenlabs.io/docs/api-reference/voices/search
 */
import {
  AUDIO_FORMAT,
  floatToPcm16,
  pcm16ToBytes,
  pcm16ToFloat,
  resample,
} from '@guineaipig/protocol';
import { pcmFromBody, readJson, send, type Fetch } from './http.js';
import { truncateAtSentence } from './persona.js';
import {
  ProviderError,
  type AudioInput,
  type CallOptions,
  type SpeechOptions,
  type SpeechToText,
  type TextToSpeech,
  type Voice,
} from './types.js';

export const ELEVENLABS_API = 'https://api.elevenlabs.io';

function to16k(audio: AudioInput): Int16Array {
  if (audio.sampleRate === AUDIO_FORMAT.sampleRate) return audio.pcm;
  return floatToPcm16(resample(pcm16ToFloat(audio.pcm), audio.sampleRate, AUDIO_FORMAT.sampleRate));
}

export class ElevenLabsSpeechToText implements SpeechToText {
  readonly name: string;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {
    this.name = `elevenlabs:${model}`;
  }

  async transcribe(
    audio: AudioInput,
    options: CallOptions & { language: string },
  ): Promise<string> {
    const form = new FormData();
    form.append('model_id', this.model);
    // Surové PCM s16le 16 kHz mono: bez převodu formátu, nižší latence.
    form.append('file', new Blob([pcm16ToBytes(to16k(audio))]), 'utterance.pcm');
    form.append('file_format', 'pcm_s16le_16');
    form.append('language_code', options.language);
    form.append('tag_audio_events', 'false');
    const res = await send(
      this.fetchImpl,
      this.name,
      'stt_failed',
      `${ELEVENLABS_API}/v1/speech-to-text`,
      {
        method: 'POST',
        headers: { 'xi-api-key': this.apiKey },
        body: form,
        signal: options.signal,
      },
    );
    const json = await readJson<{ text?: unknown }>(res, this.name, 'stt_failed');
    return typeof json.text === 'string' ? json.text.trim() : '';
  }
}

export interface ElevenLabsTtsOptions {
  model: string;
  voice: string;
  maxChars: number;
  speed?: number | undefined;
}

export class ElevenLabsTextToSpeech implements TextToSpeech {
  readonly name: string;

  constructor(
    private readonly apiKey: string,
    private readonly options: ElevenLabsTtsOptions,
    private readonly fetchImpl: Fetch = fetch,
  ) {
    this.name = `elevenlabs:${options.model}`;
  }

  /** Hlasy účtu, vlastní napřed. Klíč s omezenými právy je vypsat nemusí. */
  async voices(options: CallOptions): Promise<Voice[]> {
    const res = await send(
      this.fetchImpl,
      this.name,
      'tts_failed',
      `${ELEVENLABS_API}/v2/voices?page_size=100&include_total_count=false`,
      { headers: { 'xi-api-key': this.apiKey }, signal: options.signal },
    );
    const json = await readJson<{ voices?: unknown }>(res, this.name, 'tts_failed');
    if (!Array.isArray(json.voices)) {
      throw new ProviderError('tts_failed', `${this.name}: unexpected list of voices`);
    }
    return (json.voices as Array<{ voice_id?: unknown; name?: unknown; category?: unknown }>)
      .flatMap((voice): Voice[] =>
        typeof voice.voice_id === 'string' && typeof voice.name === 'string'
          ? [{ id: voice.voice_id, name: voice.name, temporary: voice.category === 'premade' }]
          : [],
      )
      .sort((a, b) => Number(a.temporary) - Number(b.temporary) || a.name.localeCompare(b.name));
  }

  async *synthesize(text: string, options: SpeechOptions): AsyncIterable<Int16Array> {
    const { model, maxChars } = this.options;
    const voice = options.voice ?? this.options.voice;
    const speed = options.speed ?? this.options.speed;
    const body: Record<string, unknown> = {
      text: truncateAtSentence(text, maxChars),
      model_id: model,
    };
    // Modely multilingual_v2 language_code nepodporují; ostatní ho dostanou.
    if (!model.includes('multilingual_v2')) body.language_code = 'cs';
    if (speed !== undefined) body.voice_settings = { speed };
    const url =
      `${ELEVENLABS_API}/v1/text-to-speech/${encodeURIComponent(voice)}/stream` +
      `?output_format=pcm_${AUDIO_FORMAT.sampleRate}`;
    const res = await send(this.fetchImpl, this.name, 'tts_failed', url, {
      method: 'POST',
      headers: { 'xi-api-key': this.apiKey, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: options.signal,
    });
    yield* pcmFromBody(res, this.name, 'tts_failed');
  }
}
