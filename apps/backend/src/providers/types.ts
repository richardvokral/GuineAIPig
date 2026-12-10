import type { ServerMode } from '@guineaipig/protocol';

/** Promluva ve formátu protokolu: PCM s16le mono. */
export interface AudioInput {
  pcm: Int16Array;
  sampleRate: number;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface CallOptions {
  signal: AbortSignal;
}

export interface SpeechToText {
  readonly name: string;
  /** Vrátí přepis; prázdný řetězec = nic nerozpoznáno. */
  transcribe(audio: AudioInput, options: CallOptions & { language: string }): Promise<string>;
}

export interface ChatInput {
  history: readonly ChatTurn[];
  userText: string;
  /** Osobnost morčete (PROTOCOL.md 4.5); bez ní výchozí. */
  persona?: string | undefined;
}

export interface ChatModel {
  readonly name: string;
  /** Celá odpověď, už upravená pro hlas a zkrácená na limit. */
  reply(input: ChatInput, options: CallOptions): Promise<string>;
  /**
   * Odpověď po kouscích tak, jak ji model píše (surový text, bez úprav a bez limitu délky).
   * Prázdný proud = model nic použitelného nevrátil. Bez této metody relace použije `reply`.
   */
  replyStream?(input: ChatInput, options: CallOptions): AsyncIterable<string>;
}

export interface TextToSpeech {
  readonly name: string;
  /** Proud bloků PCM s16le mono 16 kHz. */
  synthesize(text: string, options: CallOptions): AsyncIterable<Int16Array>;
}

export interface Providers {
  mode: ServerMode;
  stt: SpeechToText;
  chat: ChatModel;
  tts: TextToSpeech;
}

export type ProviderErrorCode = 'stt_failed' | 'llm_failed' | 'tts_failed';

export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ProviderError';
  }
}

/** Počká `ms`, nebo skončí výjimkou při zrušení. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abortReason = () =>
      signal.reason instanceof Error
        ? signal.reason
        : new Error('aborted', { cause: signal.reason });
    if (signal.aborted) {
      reject(abortReason());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
