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
  type CloseCode,
  type ErrorCode,
  type HelloMessage,
  type Limits,
  type Metrics,
  type ResponseEndReason,
  type ServerMessage,
} from '@guineaipig/protocol';
import { detectCommand } from './commands.js';
import type { ConnectionPolicy } from './config.js';
import type { ConversationStore } from './history.js';
import type { UsageStats } from './stats.js';
import type { DailyBudget, RateLimiter } from './limits.js';
import type { Logger } from './logger.js';
import { ProviderError, type Providers } from './providers/types.js';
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
  /** Přehled spotřeby pro `/status`; bez něj se nic nepočítá. */
  stats?: UsageStats;
  /** Úsporný režim a obnova spojení; bez něj vypnuto. */
  connection?: ConnectionPolicy;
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
  /** Vyřízeno jako příkaz (lokální zvuk). */
  command?: boolean;
}

/** Odpověď se posílá po rámcích 100 ms. */
const RESPONSE_FRAME_BYTES = msToAudioBytes(100);

/** Jedna WebSocket relace: hello → welcome → konverzační výměny. Viz PROTOCOL.md. */
export class Session {
  readonly id = randomUUID();
  private phase: Phase = 'awaiting_hello';
  private clientId = '';
  private clientKind = '';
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
    this.log('info', 'session_ready', { clientVersion: hello.client.version });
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
    const { providers, history } = this.deps;
    const signal = ex.abort.signal;
    const metrics: Metrics = {};
    try {
      if (!this.deps.dailyBudget.tryConsume()) {
        this.fail(ex, 'daily_limit_reached', 'daily exchange limit reached');
        return;
      }

      const audio = concat(ex.chunks, ex.bytes);
      ex.chunks = [];
      let t = this.now();
      const transcript = await this.call(ex, 'stt_failed', () =>
        providers.stt.transcribe(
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
        ex.command = true;
        metrics.totalMs = this.now() - ex.audioEndAt;
        this.log('info', 'exchange_completed', {
          exchangeId: ex.id,
          command: command.sound,
          ...metrics,
        });
        this.endExchange(ex, 'completed', metrics);
        return;
      }

      t = this.now();
      const reply = (
        await this.call(ex, 'llm_failed', () =>
          providers.chat.reply({ history: history.get(this.clientId), userText }, { signal }),
        )
      ).trim();
      metrics.llmMs = this.now() - t;
      if (ex.ended) return;
      history.append(
        this.clientId,
        { role: 'user', text: userText },
        { role: 'assistant', text: reply },
      );

      ex.stage = 'responding';
      clearTimeout(ex.timer);
      this.send({ type: 'response_start', exchangeId: ex.id, text: reply });
      if (this.deps.logTranscripts) this.log('info', 'reply', { exchangeId: ex.id, reply });

      t = this.now();
      const maxBytes = msToAudioBytes(this.deps.limits.maxResponseMs);
      let sent = 0;
      await this.call(ex, 'tts_failed', async () => {
        this.armTimer(ex, this.deps.limits.processingTimeoutMs, 'speech synthesis stalled');
        for await (const pcm of providers.tts.synthesize(reply, { signal })) {
          if (ex.ended) return;
          this.armTimer(ex, this.deps.limits.processingTimeoutMs, 'speech synthesis stalled');
          let bytes: Uint8Array = pcm16ToBytes(pcm);
          if (sent + bytes.byteLength > maxBytes) bytes = bytes.subarray(0, maxBytes - sent);
          for (let o = 0; o < bytes.byteLength; o += RESPONSE_FRAME_BYTES) {
            if (metrics.ttsMs === undefined) {
              metrics.ttsMs = this.now() - t;
              metrics.firstAudioMs = this.now() - ex.audioEndAt;
            }
            if (this.transport.isOpen) {
              this.transport.send(bytes.subarray(o, o + RESPONSE_FRAME_BYTES));
            }
          }
          sent += bytes.byteLength;
          if (sent >= maxBytes) {
            this.log('info', 'response_truncated', { exchangeId: ex.id });
            return;
          }
        }
      });
      if (ex.ended) return;
      metrics.responseAudioMs = audioBytesToMs(sent);
      metrics.totalMs = this.now() - ex.audioEndAt;
      this.log('info', 'exchange_completed', { exchangeId: ex.id, ...metrics });
      this.endExchange(ex, 'completed', metrics);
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
  ): void {
    if (ex.ended) return;
    ex.ended = true;
    clearTimeout(ex.timer);
    ex.abort.abort(new Error(`exchange ${reason}`));
    if (this.exchange === ex) this.exchange = undefined;
    this.lastExchangeEndAt = this.now();
    this.send(
      metrics
        ? { type: 'response_end', exchangeId: ex.id, reason, metrics }
        : { type: 'response_end', exchangeId: ex.id, reason },
    );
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
