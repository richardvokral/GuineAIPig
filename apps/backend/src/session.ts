import { randomUUID } from 'node:crypto';
import {
  AUDIO_FORMAT,
  CLOSE_CODES,
  PROTOCOL_VERSION,
  UTTERANCE_TOLERANCE_MS,
  audioBytesToMs,
  bytesToPcm16,
  decodeClientMessage,
  encodeMessage,
  msToAudioBytes,
  pcm16ToBytes,
  verifyToken,
  type AudioEndMessage,
  type AudioStartMessage,
  type ClientKind,
  type CloseCode,
  type DeviceSettings,
  type ErrorCode,
  type ExchangeRecord,
  type HelloMessage,
  type Limits,
  type Metrics,
  type ResponseEndReason,
  type ServerMessage,
} from '@guineaipig/protocol';
import { detectCommand } from './commands.js';
import type { ConnectionPolicy } from './config.js';
import type { DeviceService } from './devices.js';
import type { ExchangeLog } from './exchanges.js';
import type { FirmwareService } from './firmware.js';
import type { ConversationStore } from './history.js';
import { RADIO_REPLIES, detectRadio, stationByName, type RadioRequest } from './radio.js';
import type { UsageStats } from './stats.js';
import type { DailyBudget, RateLimiter } from './limits.js';
import type { Logger } from './logger.js';
import { Playout } from './playout.js';
import {
  DEFAULT_PERSONA_ID,
  FALLBACK_REPLY,
  detectPersona,
  finalizeReply,
} from './providers/persona.js';
import {
  ProviderError,
  sleep,
  type ChatInput,
  type Pipeline,
  type Providers,
} from './providers/types.js';
import { firstSegmentEnd, prefetch } from './reply-stream.js';
import type { SharedService } from './shared.js';
import { SERVER_VERSION } from './version.js';

/** Minimální rozhraní spojení, aby šla relace testovat i bez skutečného WebSocketu. */
export interface Transport {
  send(data: string | Uint8Array): void;
  close(code: CloseCode, reason: string): void;
  readonly isOpen: boolean;
}

export interface SessionDeps {
  providers: Providers;
  limits: Limits;
  tokenSecret: string | undefined;
  history: ConversationStore;
  rateLimiter: RateLimiter;
  dailyBudget: DailyBudget;
  logger: Logger;
  logTranscripts: boolean;
  /** Odpověď po částech (PROTOCOL.md 4.6); bez něj celá odpověď najednou. */
  replyStreaming?: boolean;
  /** Osobnosti a nastavení společné všem hračkám. */
  shared: SharedService;
  /** Přehled spotřeby pro `/status`; bez něj se nic nepočítá. */
  stats?: UsageStats;
  /** Úsporný režim a obnova spojení; bez něj vypnuto. */
  connection?: ConnectionPolicy;
  /** Aktualizace firmwaru na dálku (PROTOCOL.md 4.7); bez něj se nenabízí. */
  firmware?: FirmwareService;
  /** Nastavení jednotlivých hraček z administrace; bez něj platí výchozí hodnoty. */
  devices?: DeviceService;
  /** Záznam rychlosti odpovědí; bez něj se nic neukládá. */
  exchanges?: ExchangeLog;
  now?: () => number;
}

type Phase = 'awaiting_hello' | 'authenticating' | 'ready' | 'closed';
type Stage = 'receiving' | 'processing' | 'responding';

interface Exchange {
  id: string;
  stage: Stage;
  chunks: Uint8Array[];
  bytes: number;
  abort: AbortController;
  timer: ReturnType<typeof setTimeout> | undefined;
  audioEndAt: number;
  ended: boolean;
  /** Vyřízeno jako příkaz (lokální zvuk, rádio). */
  command?: boolean;
  /** Osobnost zvolená touto výměnou; pošle se v `response_start`. */
  persona?: string;
  /** Čtení nastavení z databáze; běží už během nahrávání. */
  loading: Promise<unknown>;
  /** Nastavení hračky z administrace; do načtení výchozí hodnoty. */
  settings: DeviceSettings;
  /** Jak dlouho se na nastavení čekalo. */
  settingsMs: number;
  /** Modely, které odpovídají; podle nastavení hračky. */
  pipeline: Pipeline;
  /** Vybraný hlas selhal a mluví výchozí. */
  voiceError?: string;
  metrics: Metrics;
  playout: Playout;
  /** Bajty audia odpovědi pro klienta. */
  sentBytes: number;
}

/** Na kratší zbytek odpovědi se druhá syntéza nespouští. */
const MIN_REST_CHARS = 20;

/**
 * O kolik smí databáze zdržet odpověď, když neodpověděla už během nahrávání. Pak platí poslední
 * známé nastavení.
 */
const SETTINGS_GRACE_MS = 200;
/** Dokud tenhle proces nastavení nezná; čtení samo skončí dřív (`loadWithin`). */
const FIRST_SETTINGS_WAIT_MS = 5_000;

/** Jedna WebSocket relace: hello → welcome → konverzační výměny. Viz PROTOCOL.md. */
export class Session {
  readonly id = randomUUID();
  private phase: Phase = 'awaiting_hello';
  private clientId = '';
  private clientKind: ClientKind = 'simulator';
  /** Klient umí `play_radio` (PROTOCOL.md 4.8). */
  private canPlayRadio = false;
  /** Osobnost z `hello` nebo zvolená hlasem (PROTOCOL.md 4.5); administrace má přednost. */
  private persona: string | undefined;
  private exchange: Exchange | undefined;
  private unexpectedAudioReported = false;
  private lastActivity: number;
  private pingSeq = 0;
  private helloTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private policyTimer: ReturnType<typeof setTimeout> | undefined;
  private readyAt = 0;
  private lastExchangeEndAt = 0;
  private readonly now: () => number;

  constructor(
    private readonly transport: Transport,
    private readonly deps: SessionDeps,
  ) {
    this.now = deps.now ?? Date.now;
    this.lastActivity = this.now();
    this.helloTimer = setTimeout(() => {
      if (this.phase === 'awaiting_hello' || this.phase === 'authenticating') {
        this.fatal('hello_timeout', 'hello not received in time', CLOSE_CODES.helloTimeout);
      }
    }, deps.limits.helloTimeoutMs);
    this.log('debug', 'session_open');
  }

  get isReady(): boolean {
    return this.phase === 'ready';
  }

  /** Zpráva z WebSocketu. */
  handleMessage(data: Uint8Array | string, isBinary: boolean): void {
    if (this.phase === 'closed') return;
    this.lastActivity = this.now();
    if (isBinary && typeof data !== 'string') {
      this.handleAudio(data);
      return;
    }
    const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
    this.handleText(text);
  }

  /** Spojení se zavřelo (z kterékoli strany). */
  handleClose(): void {
    if (this.phase === 'closed') return;
    this.phase = 'closed';
    clearTimeout(this.helloTimer);
    clearInterval(this.pingTimer);
    clearTimeout(this.policyTimer);
    if (this.exchange) {
      const ex = this.exchange;
      ex.ended = true;
      clearTimeout(ex.timer);
      ex.abort.abort(new Error('connection closed'));
      this.exchange = undefined;
      this.recordOutcome(ex, 'cancelled');
    }
    if (this.clientId) this.deps.stats?.clientDisconnected(this.clientId);
    this.log('info', 'session_closed');
  }

  /** Backend se vypíná. */
  shutdown(): void {
    this.closeWith(CLOSE_CODES.goingAway, 'server shutting down');
  }

  // ---------- řídicí zprávy ----------

  private handleText(text: string): void {
    const decoded = decodeClientMessage(text, this.deps.limits.maxJsonBytes);
    if (!decoded.ok) {
      if (this.phase !== 'ready') {
        this.fatal('invalid_message', decoded.error, CLOSE_CODES.protocolError);
      } else {
        this.sendError('invalid_message', decoded.error);
      }
      return;
    }
    const message = decoded.message;

    if (this.phase === 'awaiting_hello') {
      if (message.type !== 'hello') {
        this.fatal('invalid_message', 'expected hello', CLOSE_CODES.protocolError);
        return;
      }
      void this.handleHello(message);
      return;
    }
    if (this.phase === 'authenticating') {
      this.fatal('invalid_message', 'wait for welcome', CLOSE_CODES.protocolError);
      return;
    }

    switch (message.type) {
      case 'hello':
        this.sendError('invalid_message', 'duplicate hello');
        return;
      case 'ping':
        this.send({ type: 'pong', id: message.id, t: message.t });
        return;
      case 'pong':
        this.log('debug', 'pong', { rttMs: Math.max(0, this.now() - message.t) });
        return;
      case 'audio_start':
        this.startExchange(message);
        return;
      case 'audio_end':
        this.endAudio(message);
        return;
      case 'cancel':
        if (this.exchange && this.exchange.id === message.exchangeId) {
          this.log('info', 'exchange_cancelled', { exchangeId: message.exchangeId });
          this.endExchange(this.exchange, 'cancelled');
        }
        return;
    }
  }

  private async handleHello(hello: HelloMessage): Promise<void> {
    this.phase = 'authenticating';
    if (hello.protocol !== PROTOCOL_VERSION) {
      this.fatal(
        'unsupported_protocol',
        `protocol ${hello.protocol} not supported, use ${PROTOCOL_VERSION}`,
        CLOSE_CODES.unsupportedProtocol,
      );
      return;
    }
    if (this.deps.tokenSecret !== undefined) {
      if (!hello.token) {
        this.fatal('unauthorized', 'token required', CLOSE_CODES.unauthorized);
        return;
      }
      const result = await verifyToken(hello.token, this.deps.tokenSecret);
      if (this.phase !== 'authenticating') return;
      if (!result.ok) {
        this.fatal('unauthorized', `token rejected: ${result.reason}`, CLOSE_CODES.unauthorized);
        return;
      }
      if (result.payload.kind !== hello.client.kind) {
        this.fatal('unauthorized', 'token kind does not match client', CLOSE_CODES.unauthorized);
        return;
      }
    }
    clearTimeout(this.helloTimer);
    this.phase = 'ready';
    this.clientId = hello.client.id;
    this.clientKind = hello.client.kind;
    this.canPlayRadio = hello.capabilities?.includes('radio') ?? false;
    this.persona = hello.persona;
    this.send({
      type: 'welcome',
      protocol: PROTOCOL_VERSION,
      sessionId: this.id,
      mode: this.deps.providers.mode,
      serverVersion: SERVER_VERSION,
      audio: { ...AUDIO_FORMAT },
      limits: { ...this.deps.limits },
    });
    this.pingTimer = setInterval(() => this.keepAlive(), this.deps.limits.pingIntervalMs);
    this.readyAt = this.lastExchangeEndAt = this.now();
    this.schedulePolicy();
    this.deps.stats?.clientConnected(hello.client.id, hello.client.kind, hello.client.version);
    this.log('info', 'session_ready', {
      clientVersion: hello.client.version,
    });
    void this.loadSettings(); // než hračka domluví, bude známé
    if (hello.client.kind === 'device') {
      void this.offerFirmware(hello);
    }
  }

  /** Po `welcome`, aby na databázi nečekala konverzace. */
  private async offerFirmware(hello: HelloMessage): Promise<void> {
    try {
      const update = await this.deps.firmware?.deviceConnected(hello);
      if (!update || this.phase !== 'ready') return;
      this.send(update);
      this.log('info', 'firmware_offered', {
        from: hello.client.version,
        to: update.version,
        updateId: update.updateId,
      });
    } catch (error) {
      this.log('error', 'firmware_offer_failed', { error: String(error) });
    }
  }

  private keepAlive(): void {
    if (this.phase !== 'ready') return;
    if (this.now() - this.lastActivity > this.deps.limits.connectionTimeoutMs) {
      this.log('info', 'idle_timeout');
      this.closeWith(CLOSE_CODES.idleTimeout, 'no activity');
      return;
    }
    this.send({ type: 'ping', id: this.pingSeq++, t: this.now() });
  }

  /** Naplánuje kontrolu úsporného režimu / obnovy spojení na nejbližší termín. */
  private schedulePolicy(): void {
    clearTimeout(this.policyTimer);
    const { idleDisconnectMs = 0, maxConnectionMs = 0 } = this.deps.connection ?? {};
    const deadlines: number[] = [];
    if (idleDisconnectMs > 0) deadlines.push(this.lastExchangeEndAt + idleDisconnectMs);
    if (maxConnectionMs > 0) deadlines.push(this.readyAt + maxConnectionMs);
    if (deadlines.length === 0) return;
    const wait = Math.max(0, Math.min(...deadlines) - this.now());
    this.policyTimer = setTimeout(() => this.checkPolicy(), wait);
  }

  /** Zavírá jen mezi výměnami; konec výměny kontrolu naplánuje znovu. */
  private checkPolicy(): void {
    if (this.phase !== 'ready' || this.exchange) return;
    const { idleDisconnectMs = 0, maxConnectionMs = 0 } = this.deps.connection ?? {};
    const now = this.now();
    if (idleDisconnectMs > 0 && now - this.lastExchangeEndAt >= idleDisconnectMs) {
      this.log('info', 'idle_standby');
      this.closeWith(CLOSE_CODES.standby, 'idle');
      return;
    }
    if (maxConnectionMs > 0 && now - this.readyAt >= maxConnectionMs) {
      this.log('info', 'connection_renew');
      this.closeWith(CLOSE_CODES.renew, 'renew');
      return;
    }
    this.schedulePolicy();
  }

  // ---------- výměna ----------

  private startExchange(message: AudioStartMessage): void {
    if (this.exchange) {
      this.log('info', 'exchange_superseded', { exchangeId: this.exchange.id });
      this.endExchange(this.exchange, 'cancelled');
    }
    this.unexpectedAudioReported = false;
    const ex: Exchange = {
      id: message.exchangeId,
      stage: 'receiving',
      chunks: [],
      bytes: 0,
      abort: new AbortController(),
      timer: undefined,
      audioEndAt: 0,
      ended: false,
      loading: Promise.resolve(),
      settings: {},
      settingsMs: 0,
      pipeline: this.deps.providers,
      metrics: {},
      playout: new Playout(this.now),
      sentBytes: 0,
    };
    this.exchange = ex;
    this.log('info', 'exchange_start', {
      exchangeId: ex.id,
      trigger: message.trigger,
      simulated: message.simulated ?? false,
    });

    if (!this.deps.rateLimiter.tryConsume(this.clientId)) {
      this.fail(ex, 'rate_limited', 'too many exchanges per minute');
      return;
    }
    if (this.deps.dailyBudget.remaining <= 0) {
      this.fail(ex, 'daily_limit_reached', 'daily exchange limit reached');
      return;
    }
    ex.loading = this.loadSettings();
    this.armTimer(ex, this.deps.limits.audioIdleTimeoutMs, 'no audio received in time');
  }

  private handleAudio(bytes: Uint8Array): void {
    if (this.phase !== 'ready') {
      this.fatal('invalid_message', 'binary frame before welcome', CLOSE_CODES.protocolError);
      return;
    }
    const ex = this.exchange;
    if (!ex || ex.stage !== 'receiving') {
      if (!this.unexpectedAudioReported) {
        this.unexpectedAudioReported = true;
        this.sendError('unexpected_audio', 'audio frame outside of recording');
      }
      return;
    }
    if (bytes.byteLength > this.deps.limits.maxBinaryBytes || bytes.byteLength % 2 !== 0) {
      this.sendError('invalid_message', 'audio frame too large or odd length', ex.id);
      return;
    }
    const maxBytes = msToAudioBytes(this.deps.limits.maxUtteranceMs + UTTERANCE_TOLERANCE_MS);
    if (ex.bytes + bytes.byteLength > maxBytes) {
      this.fail(
        ex,
        'audio_too_long',
        `utterance longer than ${this.deps.limits.maxUtteranceMs} ms`,
      );
      return;
    }
    ex.chunks.push(new Uint8Array(bytes));
    ex.bytes += bytes.byteLength;
    this.armTimer(ex, this.deps.limits.audioIdleTimeoutMs, 'no audio received in time');
  }

  private endAudio(message: AudioEndMessage): void {
    const ex = this.exchange;
    if (!ex || ex.id !== message.exchangeId || ex.stage !== 'receiving') {
      this.sendError('unknown_exchange', 'no recording with this exchangeId', message.exchangeId);
      return;
    }
    const durationMs = audioBytesToMs(ex.bytes);
    if (durationMs < this.deps.limits.minUtteranceMs) {
      this.fail(
        ex,
        'audio_too_short',
        `utterance shorter than ${this.deps.limits.minUtteranceMs} ms`,
      );
      return;
    }
    ex.stage = 'processing';
    ex.audioEndAt = this.now();
    this.armTimer(ex, this.deps.limits.processingTimeoutMs, 'processing took too long');
    this.log('info', 'exchange_audio_end', {
      exchangeId: ex.id,
      durationMs,
      reason: message.reason,
    });
    void this.process(ex);
  }

  private async process(ex: Exchange): Promise<void> {
    const { history } = this.deps;
    const signal = ex.abort.signal;
    const { metrics } = ex;
    try {
      if (!this.deps.dailyBudget.tryConsume()) {
        this.fail(ex, 'daily_limit_reached', 'daily exchange limit reached');
        return;
      }

      const audio = concat(ex.chunks, ex.bytes);
      ex.chunks = [];
      await this.applySettings(ex, SETTINGS_GRACE_MS);
      if (ex.ended) return;
      const t = this.now();
      const transcript = await this.call(ex, 'stt_failed', () =>
        ex.pipeline.stt.transcribe(
          { pcm: bytesToPcm16(audio), sampleRate: AUDIO_FORMAT.sampleRate },
          { signal, language: 'cs' },
        ),
      );
      metrics.sttMs = this.now() - t;
      if (ex.ended) return;
      const userText = transcript.trim();
      this.send({ type: 'transcript', exchangeId: ex.id, text: userText });
      if (this.deps.logTranscripts) this.log('info', 'transcript', { exchangeId: ex.id, userText });
      if (userText === '') {
        this.fail(ex, 'no_speech', 'nothing recognised');
        return;
      }

      // Příkaz („Pískej!“): lokální zvuk na zařízení, bez LLM a TTS (PROTOCOL.md 4.4).
      const command = detectCommand(userText);
      if (command) {
        history.append(
          this.clientId,
          { role: 'user', text: userText },
          { role: 'assistant', text: command.historyText },
        );
        ex.stage = 'responding';
        clearTimeout(ex.timer);
        this.send({
          type: 'play_local_sound',
          exchangeId: ex.id,
          sound: command.sound,
          ...(command.volume !== undefined ? { volume: command.volume } : {}),
        });
        this.completeCommand(ex, command.sound, metrics);
        return;
      }

      const graceLeft = Math.max(0, SETTINGS_GRACE_MS - ex.settingsMs);
      await this.applySettings(ex, this.settingsKnown ? graceLeft : FIRST_SETTINGS_WAIT_MS);
      if (ex.ended) return;

      const radio = detectRadio(userText, stationByName(ex.settings.station));
      if (radio) {
        await this.handleRadio(ex, radio, userText, metrics);
        return;
      }

      // „Já jsem Zuzka“: přepnout osobnost; odpoví už nová a klient si ji uloží.
      const { shared } = this.deps;
      let persona = shared.persona(this.personaId(ex));
      const selected = detectPersona(userText, shared.personas, persona.id === DEFAULT_PERSONA_ID);
      if (selected !== undefined) {
        if (selected !== persona.id) history.clear(this.clientId);
        persona = shared.persona(selected);
        this.persona = ex.persona = selected;
        this.log('info', 'persona_selected', { exchangeId: ex.id });
        void this.savePersona(selected);
      }

      const { name, fastMode, reasoning } = ex.settings;
      const input: ChatInput = {
        history: history.get(this.clientId),
        userText,
        persona,
        base: shared.values.base,
        ...(name !== undefined ? { name } : {}),
        ...(fastMode !== undefined ? { fastMode } : {}),
        ...(reasoning !== undefined ? { reasoning } : {}),
      };
      const { chat } = ex.pipeline;
      const fullText =
        this.deps.replyStreaming && chat.replyStream
          ? await this.respondInParts(
              ex,
              input,
              persona.maxChars,
              metrics,
              chat.replyStream(input, { signal }),
            )
          : await this.respondAtOnce(ex, input, metrics);
      if (ex.ended) return;
      metrics.responseAudioMs = audioBytesToMs(ex.sentBytes);
      metrics.totalMs = this.now() - ex.audioEndAt;
      this.log('info', 'exchange_completed', { exchangeId: ex.id, ...metrics });
      this.endExchange(ex, 'completed', metrics, undefined, fullText);
    } catch (error) {
      if (ex.ended) return; // zrušeno, timeout nebo zavřené spojení: už vyřešeno
      if (error instanceof ProviderError) {
        this.log('warn', 'provider_failed', {
          exchangeId: ex.id,
          code: error.code,
          error: error.message,
        });
        this.fail(ex, error.code, error.message);
      } else {
        this.log('error', 'exchange_failed', { exchangeId: ex.id, error: String(error) });
        this.fail(ex, 'internal_error', 'unexpected server error');
      }
    }
  }

  /** Aby volbu hlasem nepřebila dřívější volba z administrace. */
  private async savePersona(persona: string): Promise<void> {
    if (this.clientKind !== 'device') return;
    try {
      await this.deps.devices?.setPersona(this.clientId, persona);
    } catch (error) {
      this.log('error', 'persona_save_failed', { error: String(error) });
    }
  }

  /** Společné nastavení a nastavení této hračky; simulátor vlastní nemá. */
  private loadSettings(): Promise<unknown> {
    const { devices, shared } = this.deps;
    return Promise.all([
      shared.load(),
      this.clientKind === 'device' ? devices?.load(this.clientId) : undefined,
    ]);
  }

  private get settingsKnown(): boolean {
    const { devices, shared } = this.deps;
    if (this.clientKind !== 'device' || !devices) return shared.known;
    return shared.known && devices.known(this.clientId) !== undefined;
  }

  /**
   * Která osobnost odpovídá. S databází rozhoduje administrace; osobnost, kterou si pamatuje
   * klient, platí jen pro simulátor a backend bez databáze.
   */
  private personaId(ex: Exchange): string | undefined {
    const { devices } = this.deps;
    const inAdmin = this.clientKind === 'device' && devices?.persistent && this.settingsKnown;
    return ex.settings.persona ?? (inAdmin ? undefined : this.persona);
  }

  /** Převezme nastavení, pokud se do `maxWaitMs` načte; jinak poslední známé. */
  private async applySettings(ex: Exchange, maxWaitMs: number): Promise<void> {
    const { devices, providers } = this.deps;
    const startedAt = this.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      ex.loading,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, maxWaitMs);
      }),
    ]);
    clearTimeout(timer);
    ex.settingsMs += this.now() - startedAt;
    if (this.clientKind !== 'device' || !devices) return;
    ex.settings = devices.known(this.clientId) ?? {};
    const { sttModel: stt, llmModel: llm, ttsModel: tts } = ex.settings;
    if (stt ?? llm ?? tts) ex.pipeline = providers.models.pick({ stt, llm, tts });
  }

  /**
   * Syntéza hlasem této hračky. Vybraný hlas nebo model může přestat platit (zrušený hlas,
   * tarif), hračka kvůli tomu nesmí oněmět: odpoví výchozím hlasem.
   */
  private async *synthesize(ex: Exchange, text: string): AsyncGenerator<Int16Array> {
    const { signal } = ex.abort;
    const { voice, speed } = ex.settings;
    const { tts } = ex.pipeline;
    const fallback = this.deps.providers.tts;
    if (ex.voiceError === undefined) {
      let produced = false;
      try {
        for await (const pcm of tts.synthesize(text, { signal, voice, speed })) {
          produced = true;
          yield pcm;
        }
        return;
      } catch (error) {
        const isDefault = voice === undefined && tts === fallback;
        if (produced || isDefault || signal.aborted) throw error;
        ex.voiceError = (error instanceof Error ? error.message : String(error)).slice(0, 200);
        this.log('warn', 'voice_fallback', { exchangeId: ex.id, error: ex.voiceError });
      }
    }
    yield* fallback.synthesize(text, { signal, speed });
  }

  private completeCommand(ex: Exchange, command: string, metrics: Metrics): void {
    if (ex.ended) return;
    ex.command = true;
    metrics.totalMs = this.now() - ex.audioEndAt;
    this.log('info', 'exchange_completed', { exchangeId: ex.id, command, ...metrics });
    this.endExchange(ex, 'completed', metrics);
  }

  /** „Pusť rádio Beat“: jen adresa streamu, nebo pevná věta přes TTS (bez LLM). */
  private async handleRadio(
    ex: Exchange,
    request: RadioRequest,
    userText: string,
    metrics: Metrics,
  ): Promise<void> {
    if (request.type === 'play' && this.canPlayRadio) {
      const { name, url } = request.station;
      this.remember(userText, `*pustí rádio ${name}*`);
      ex.stage = 'responding';
      clearTimeout(ex.timer);
      this.send({ type: 'play_radio', exchangeId: ex.id, name, url });
    } else {
      const kind = request.type === 'play' ? 'unsupported' : request.type;
      const reply = RADIO_REPLIES[this.canPlayRadio ? kind : 'unsupported'];
      this.remember(userText, reply);
      this.startResponse(ex, reply);
      await this.speak(ex, reply, this.synthesize(ex, reply), metrics, this.now());
      metrics.responseAudioMs = audioBytesToMs(ex.sentBytes);
    }
    this.completeCommand(ex, 'radio', metrics);
  }

  /** Původní průběh: počkat na celou odpověď LLM, potom ji celou syntetizovat. */
  private async respondAtOnce(
    ex: Exchange,
    input: ChatInput,
    metrics: Metrics,
  ): Promise<undefined> {
    const signal = ex.abort.signal;
    const t = this.now();
    const reply = (
      await this.call(ex, 'llm_failed', () => ex.pipeline.chat.reply(input, { signal }))
    ).trim();
    metrics.llmMs = this.now() - t;
    if (ex.ended) return undefined;
    this.remember(input.userText, reply);
    this.startResponse(ex, reply);
    await this.speak(ex, reply, prefetch(this.synthesize(ex, reply)), metrics, this.now());
    return undefined;
  }

  /**
   * Odpověď po částech (PROTOCOL.md 4.6): první věta jde do TTS, jakmile ji LLM dopíše,
   * zbytek se syntetizuje za ní. Vrací celý text, když se liší od `response_start.text`.
   */
  private async respondInParts(
    ex: Exchange,
    input: ChatInput,
    maxChars: number,
    metrics: Metrics,
    deltas: AsyncIterable<string>,
  ): Promise<string | undefined> {
    const t = this.now();
    let raw = '';
    let first: { text: string; rawEnd: number; speaking: Promise<void> } | undefined;
    await this.call(ex, 'llm_failed', async () => {
      for await (const delta of deltas) {
        if (ex.ended) return;
        raw += delta;
        if (first) continue;
        const rawEnd = firstSegmentEnd(raw);
        if (rawEnd === undefined) continue;
        const text = finalizeReply(raw.slice(0, rawEnd), maxChars);
        if (text === '') continue;
        metrics.llmMs = this.now() - t;
        this.startResponse(ex, text);
        const speaking = this.speak(ex, text, this.synthesize(ex, text), metrics, this.now());
        // Chyba syntézy se zpracuje níže při `await`; tady jen nesmí zůstat neošetřená.
        speaking.catch(() => undefined);
        first = { text, rawEnd, speaking };
      }
    });
    if (ex.ended) return undefined;

    if (!first) {
      // Krátká odpověď o jedné větě: stejné jako původní průběh.
      const reply = finalizeReply(raw, maxChars) || FALLBACK_REPLY;
      metrics.llmMs = this.now() - t;
      this.remember(input.userText, reply);
      this.startResponse(ex, reply);
      await this.speak(ex, reply, this.synthesize(ex, reply), metrics, this.now());
      return undefined;
    }

    const budget = maxChars - first.text.length - 1;
    const rest = budget >= MIN_REST_CHARS ? finalizeReply(raw.slice(first.rawEnd), budget) : '';
    const reply = rest === '' ? first.text : `${first.text} ${rest}`;
    this.remember(input.userText, reply);
    if (this.deps.logTranscripts) this.log('info', 'reply_full', { exchangeId: ex.id, reply });
    if (rest === '') {
      await first.speaking;
      return undefined;
    }
    // Syntéza zbytku začíná hned, i když první část ještě odchází.
    const restAudio = prefetch(this.synthesize(ex, rest));
    await first.speaking;
    if (ex.ended) return undefined;
    await this.speak(ex, rest, restAudio, metrics, this.now());
    return reply;
  }

  private remember(userText: string, reply: string): void {
    this.deps.history.append(
      this.clientId,
      { role: 'user', text: userText },
      { role: 'assistant', text: reply },
    );
  }

  private startResponse(ex: Exchange, text: string): void {
    ex.stage = 'responding';
    clearTimeout(ex.timer);
    this.send({
      type: 'response_start',
      exchangeId: ex.id,
      text,
      ...(ex.persona !== undefined ? { persona: ex.persona } : {}),
    });
    if (this.deps.logTranscripts) this.log('info', 'reply', { exchangeId: ex.id, reply: text });
  }

  /** Pošle audio ze syntézy klientovi se zásobou napřed; hlídá limit délky odpovědi. */
  private async speak(
    ex: Exchange,
    text: string,
    audio: AsyncIterable<Int16Array>,
    metrics: Metrics,
    startedAt: number,
  ): Promise<void> {
    const maxBytes = msToAudioBytes(this.deps.limits.maxResponseMs);
    const sendAudio = (frames: Uint8Array[]) => {
      if (frames.length > 0) metrics.firstAudioMs ??= this.now() - ex.audioEndAt;
      for (const frame of frames) if (this.transport.isOpen) this.transport.send(frame);
    };
    ex.playout.expect(text);
    await this.call(ex, 'tts_failed', async () => {
      if (ex.sentBytes >= maxBytes) return;
      this.armTimer(ex, this.deps.limits.processingTimeoutMs, 'speech synthesis stalled');
      for await (const pcm of audio) {
        if (ex.ended) return;
        const waitMs = ex.playout.waitMs();
        if (waitMs > 0) {
          clearTimeout(ex.timer);
          await sleep(waitMs, ex.abort.signal);
        }
        this.armTimer(ex, this.deps.limits.processingTimeoutMs, 'speech synthesis stalled');
        metrics.ttsMs ??= this.now() - startedAt;
        let bytes: Uint8Array = pcm16ToBytes(pcm);
        if (ex.sentBytes + bytes.byteLength > maxBytes) {
          bytes = bytes.subarray(0, maxBytes - ex.sentBytes);
        }
        sendAudio(ex.playout.push(bytes));
        ex.sentBytes += bytes.byteLength;
        if (ex.sentBytes >= maxBytes) {
          this.log('info', 'response_truncated', { exchangeId: ex.id });
          break;
        }
      }
      if (!ex.ended) sendAudio(ex.playout.flush());
    });
  }

  /** Obalí volání poskytovatele: chyby bez kódu převede na ProviderError. */
  private async call<T>(
    ex: Exchange,
    code: ProviderError['code'],
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ProviderError || ex.ended) throw error;
      throw new ProviderError(code, error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    }
  }

  private armTimer(ex: Exchange, ms: number, message: string): void {
    clearTimeout(ex.timer);
    ex.timer = setTimeout(() => {
      this.log('warn', 'exchange_timeout', { exchangeId: ex.id, stage: ex.stage });
      this.fail(ex, 'timeout', message);
    }, ms);
  }

  private fail(ex: Exchange, code: ErrorCode, message: string): void {
    if (ex.ended) return;
    this.sendError(code, message, ex.id);
    this.endExchange(ex, 'error', undefined, code);
  }

  /** Ukončí výměnu právě jednou a pošle response_end. */
  private endExchange(
    ex: Exchange,
    reason: ResponseEndReason,
    metrics?: Metrics,
    errorCode?: ErrorCode,
    fullText?: string,
  ): void {
    if (ex.ended) return;
    ex.ended = true;
    clearTimeout(ex.timer);
    ex.abort.abort(new Error(`exchange ${reason}`));
    if (this.exchange === ex) this.exchange = undefined;
    this.lastExchangeEndAt = this.now();
    this.send({
      type: 'response_end',
      exchangeId: ex.id,
      reason,
      ...(metrics ? { metrics } : {}),
      ...(fullText !== undefined ? { text: fullText } : {}),
    });
    this.recordOutcome(ex, reason, metrics, errorCode);
    if (!this.exchange) this.schedulePolicy();
  }

  private recordOutcome(
    ex: Exchange,
    reason: ResponseEndReason,
    metrics?: Metrics,
    errorCode?: ErrorCode,
  ): void {
    this.deps.stats?.recordExchange({
      reason,
      utteranceMs: audioBytesToMs(ex.bytes),
      ...(ex.command ? { command: true } : {}),
      ...(metrics ? { metrics } : {}),
      ...(errorCode ? { errorCode } : {}),
    });
    this.logExchange(ex, reason, errorCode);
  }

  /** Záznam rychlosti. Zapisuje se po odpovědi a nečeká se na něj. */
  private logExchange(ex: Exchange, reason: ResponseEndReason, errorCode?: ErrorCode): void {
    // Odmítnuté výměny nic nezměřily a mohlo by jich být neomezeně.
    if (errorCode === 'rate_limited' || errorCode === 'daily_limit_reached') return;
    const { pipeline, playout, settings } = ex;
    const record: ExchangeRecord = {
      at: new Date(this.now()).toISOString(),
      clientId: this.clientId,
      kind: this.clientKind,
      reason,
      ...(errorCode ? { errorCode } : {}),
      ...(ex.command ? { command: true } : {}),
      utteranceMs: audioBytesToMs(ex.bytes),
      models: { stt: pipeline.stt.name, llm: pipeline.chat.name, tts: pipeline.tts.name },
      ...(settings.fastMode !== undefined ? { fastMode: settings.fastMode } : {}),
      ...(settings.voice !== undefined ? { voice: settings.voice } : {}),
      ...(ex.voiceError !== undefined ? { voiceError: ex.voiceError } : {}),
      settingsMs: ex.settingsMs,
      ...ex.metrics,
      ...(ex.metrics.firstAudioMs !== undefined
        ? { bufferMs: playout.holdMs, stalls: playout.stalls, stallMs: playout.stallMs }
        : {}),
    };
    this.deps.exchanges?.add(record).catch((error: unknown) => {
      this.log('error', 'exchange_log_failed', { exchangeId: ex.id, error: String(error) });
    });
  }

  // ---------- odesílání ----------

  private send(message: ServerMessage): void {
    if (this.transport.isOpen) this.transport.send(encodeMessage(message));
  }

  private sendError(code: ErrorCode, message: string, exchangeId?: string): void {
    this.send(
      exchangeId === undefined
        ? { type: 'error', code, message, fatal: false }
        : { type: 'error', code, message, fatal: false, exchangeId },
    );
  }

  private fatal(code: ErrorCode, message: string, closeCode: CloseCode): void {
    this.log('info', 'session_fatal', { code, message });
    this.send({ type: 'error', code, message, fatal: true });
    this.closeWith(closeCode, code);
  }

  private closeWith(code: CloseCode, reason: string): void {
    if (this.transport.isOpen) this.transport.close(code, reason);
    this.handleClose();
  }

  private log(
    level: 'debug' | 'info' | 'warn' | 'error',
    event: string,
    fields?: Record<string, unknown>,
  ): void {
    this.deps.logger[level](event, {
      sessionId: this.id,
      ...(this.clientId ? { clientId: this.clientId, clientKind: this.clientKind } : {}),
      ...fields,
    });
  }
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}
