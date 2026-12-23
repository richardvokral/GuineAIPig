import type { ModelOptions, PersonaDefinition, Reasoning, ServerMode } from '@guineaipig/protocol';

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

/** Hlas konkrétní hračky; bez hodnot platí nastavení backendu. */
export interface SpeechOptions extends CallOptions {
  voice?: string | undefined;
  speed?: number | undefined;
}

export interface Voice {
  id: string;
  name: string;
  /** Výchozí hlas ElevenLabs, který poskytovatel vypíná (docs/DECISIONS.md). */
  temporary: boolean;
}

export interface SpeechToText {
  readonly name: string;
  /** Vrátí přepis; prázdný řetězec = nic nerozpoznáno. */
  transcribe(audio: AudioInput, options: CallOptions & { language: string }): Promise<string>;
}

export interface ChatInput {
  history: readonly ChatTurn[];
  userText: string;
  /** Osobnost hračky (PROTOCOL.md 4.5); bez ní výchozí. */
  persona?: PersonaDefinition | undefined;
  /** Společný základ osobností; bez něj vestavěný. */
  base?: string | undefined;
  /** Jméno konkrétní hračky; bez něj podle osobnosti. */
  name?: string | undefined;
  /** Zrychlený režim a přemýšlení; bez hodnot platí nastavení backendu. */
  fastMode?: boolean | undefined;
  reasoning?: Reasoning | undefined;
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
  synthesize(text: string, options: SpeechOptions): AsyncIterable<Int16Array>;
  /** Hlasy, které jdou zvolit; bez metody je poskytovatel neumí vypsat. */
  voices?(options: CallOptions): Promise<Voice[]>;
}

/** Trojice, která odpovídá na jednu promluvu. */
export interface Pipeline {
  stt: SpeechToText;
  chat: ChatModel;
  tts: TextToSpeech;
}

/** ID modelů z `ModelCatalog.options`; neznámé nebo chybějící = výchozí. */
export interface ModelChoice {
  stt?: string | undefined;
  llm?: string | undefined;
  tts?: string | undefined;
}

export interface ModelCatalog {
  readonly options: { stt: ModelOptions; llm: ModelOptions; tts: ModelOptions };
  pick(choice: ModelChoice): Pipeline;
}

/** Výchozí poskytovatelé a modely, které si může hračka zvolit místo nich. */
export interface Providers extends Pipeline {
  mode: ServerMode;
  models: ModelCatalog;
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
