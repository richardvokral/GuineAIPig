import {
  CLOSE_CODES,
  DEFAULT_LIMITS,
  PONG_TIMEOUT_MS,
  PROTOCOL_VERSION,
  bytesToPcm16,
  chunkBytes,
  decodeServerMessage,
  encodeMessage,
  msToAudioBytes,
  pcm16ToBytes,
  reconnectDelayMs,
  shouldReconnectAfterClose,
  type AudioEndReason,
  type AudioTrigger,
  type CancelReason,
  type ClientKind,
  type ClientMessage,
  type ErrorMessage,
  type Limits,
  type Metrics,
  type ResponseEndReason,
  type ServerMessage,
  type ServerMode,
  type WelcomeMessage,
} from '@guineaipig/protocol';

/** Stav spojení (dostupnost sítě je oddělená od stavu konverzace). */
export type ConnectionState =
  | 'disconnected' // vypnuto uživatelem
  | 'connecting'
  | 'connected'
  | 'reconnecting' // výpadek, čeká na další pokus
  | 'standby' // backend zavřel nečinné spojení (4005); připojit až při aktivaci
  | 'failed'; // trvalá chyba (neautorizováno, nepodporovaný protokol)

/** `detail` stavu `connecting` při obnově spojení po zavření 4006. */
export const RENEW_DETAIL = 'renew';

/** Stav výměny z pohledu protokolu. Přehrávání řeší přehrávač zvlášť. */
export type ExchangeState = 'idle' | 'listening' | 'processing' | 'responding';

export type ExchangeEvent =
  | { type: 'started'; exchangeId: string; trigger: AudioTrigger; simulated: boolean }
  | { type: 'audio_ended'; exchangeId: string; reason: AudioEndReason; durationMs: number }
  | { type: 'transcript'; exchangeId: string; text: string }
  | { type: 'response_start'; exchangeId: string; text: string; persona?: string }
  | { type: 'local_sound'; exchangeId: string; sound: string; volume?: number }
  | { type: 'radio'; exchangeId: string; name: string; url: string }
  | {
      type: 'ended';
      exchangeId: string;
      reason: ResponseEndReason | 'connection_lost';
      metrics?: Metrics;
      /** Celý text odpovědi, když `response_start` nesl jen její začátek. */
      text?: string;
      /** Čas od konce promluvy do prvního přijatého audia, měřený u klienta. */
      clientFirstAudioMs?: number;
    }
  | { type: 'error'; exchangeId?: string; error: ErrorMessage };

export interface ClientEvents {
  connection: { state: ConnectionState; detail?: string; retryInMs?: number };
  welcome: WelcomeMessage;
  exchange: ExchangeEvent;
  /** Blok audia odpovědi (PCM 16 kHz mono) pro aktuální výměnu. */
  audio: { exchangeId: string; pcm: Int16Array };
  /** Pro technický log: každá řídicí zpráva v obou směrech. */
  traffic: { direction: 'in' | 'out'; message: ServerMessage | ClientMessage };
  rtt: { ms: number };
}

type Listener<T> = (event: T) => void;

export interface WebSocketLike {
  binaryType: BinaryType;
  readonly readyState: number;
  onopen: ((ev: Event) => unknown) | null;
  onclose: ((ev: CloseEvent) => unknown) | null;
  onerror: ((ev: Event) => unknown) | null;
  onmessage: ((ev: MessageEvent) => unknown) | null;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

export interface GuineaPigClientOptions {
  url: string;
  clientId: string;
  clientVersion: string;
  clientKind?: ClientKind;
  /** Vrací čerstvý token před každým připojením (undefined = bez tokenu). */
  getToken?: () => Promise<string | undefined>;
  /** Co klient umí navíc (`hello.capabilities`), např. `radio`. */
  capabilities?: string[];
  /** Osobnost uložená v klientovi pro `hello.persona` (undefined = výchozí). */
  getPersona?: () => string | undefined;
  createWebSocket?: (url: string) => WebSocketLike;
  pongTimeoutMs?: number;
  random?: () => number;
  now?: () => number;
}

const OPEN = 1;
/** Kolikrát po sobě smí přijít 4001, než to klient vzdá (jednou zkusí nový token). */
const MAX_UNAUTHORIZED = 2;

let exchangeCounter = 0;
export function newExchangeId(): string {
  exchangeCounter = (exchangeCounter + 1) % 1_000_000;
  return `ex${Date.now().toString(36)}${exchangeCounter.toString(36)}`;
}

/**
 * Klient protokolu v1. Udržuje spojení (reconnect s backoffem, ping/pong) a stav jedné výměny.
 * Nezná mikrofon ani reproduktor: audio dostává a vydává jako PCM 16 kHz mono.
 */
export class GuineaPigClient {
  private readonly listeners = new Map<keyof ClientEvents, Set<Listener<never>>>();
  private ws: WebSocketLike | undefined;
  private connectionState: ConnectionState = 'disconnected';
  private wanted = false;
  /** Pořadí pokusů o spojení: starší `open()` po čekání na token skončí. */
  private openSeq = 0;
  private attempt = 0;
  private unauthorizedCount = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private pongTimer: ReturnType<typeof setTimeout> | undefined;
  private pingSeq = 0;
  private outstandingPing: number | undefined;
  private welcomeMessage: WelcomeMessage | undefined;

  private exchangeState: ExchangeState = 'idle';
  private exchangeId: string | undefined;
  private sentAudioBytes = 0;
  private audioEndAt = 0;
  private firstAudioAt: number | undefined;
  /** Výměna, jejíž audio od backendu právě přijímáme (po response_start). */
  private receivingAudioFor: string | undefined;

  private readonly now: () => number;
  private readonly random: () => number;
  private readonly pongTimeoutMs: number;

  constructor(private readonly options: GuineaPigClientOptions) {
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? Math.random;
    this.pongTimeoutMs = options.pongTimeoutMs ?? PONG_TIMEOUT_MS;
  }

  // ---------- události ----------

  on<K extends keyof ClientEvents>(event: K, listener: Listener<ClientEvents[K]>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  private emit<K extends keyof ClientEvents>(event: K, payload: ClientEvents[K]): void {
    for (const listener of this.listeners.get(event) ?? []) {
      (listener as Listener<ClientEvents[K]>)(payload);
    }
  }

  // ---------- stav ----------

  get connection(): ConnectionState {
    return this.connectionState;
  }

  get exchange(): { state: ExchangeState; exchangeId: string | undefined } {
    return { state: this.exchangeState, exchangeId: this.exchangeId };
  }

  get welcome(): WelcomeMessage | undefined {
    return this.welcomeMessage;
  }

  get mode(): ServerMode | undefined {
    return this.welcomeMessage?.mode;
  }

  get limits(): Limits {
    return this.welcomeMessage?.limits ?? DEFAULT_LIMITS;
  }

  get isReady(): boolean {
    return this.connectionState === 'connected' && this.welcomeMessage !== undefined;
  }

  private setConnection(state: ConnectionState, detail?: string, retryInMs?: number): void {
    this.connectionState = state;
    this.emit('connection', {
      state,
      ...(detail !== undefined ? { detail } : {}),
      ...(retryInMs !== undefined ? { retryInMs } : {}),
    });
  }

  // ---------- spojení ----------

  connect(): void {
    this.wanted = true;
    this.attempt = 0;
    this.unauthorizedCount = 0;
    clearTimeout(this.reconnectTimer);
    // Už se připojuje (třeba aktivace během prvního připojení): nic dalšího neotvírat.
    if (this.ws || this.connectionState === 'connecting') return;
    void this.open();
  }

  disconnect(): void {
    this.wanted = false;
    clearTimeout(this.reconnectTimer);
    const ws = this.ws;
    this.teardown('connection_lost');
    if (ws) {
      ws.onclose = null;
      ws.close(CLOSE_CODES.normal, 'client disconnect');
    }
    this.setConnection('disconnected');
  }

  /** Simulace výpadku sítě: spojení spadne a klient se sám připojí znovu. */
  simulateConnectionLoss(): void {
    const ws = this.ws;
    if (!ws) return;
    ws.onclose = null;
    ws.close(3000, 'simulated connection loss');
    this.handleClosed(1006, 'simulated connection loss');
  }

  private async open(detail?: string): Promise<void> {
    const seq = ++this.openSeq;
    this.setConnection('connecting', detail);
    let token: string | undefined;
    try {
      token = await this.options.getToken?.();
    } catch (error) {
      this.scheduleReconnect(`token: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!this.wanted || seq !== this.openSeq) return;

    let ws: WebSocketLike;
    try {
      ws = this.options.createWebSocket
        ? this.options.createWebSocket(this.options.url)
        : (new WebSocket(this.options.url) as WebSocketLike);
    } catch (error) {
      this.scheduleReconnect(error instanceof Error ? error.message : String(error));
      return;
    }
    this.ws = ws;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      const persona = this.options.getPersona?.();
      this.send({
        type: 'hello',
        protocol: PROTOCOL_VERSION,
        client: {
          kind: this.options.clientKind ?? 'simulator',
          id: this.options.clientId,
          version: this.options.clientVersion,
        },
        ...(token ? { token } : {}),
        ...(persona ? { persona } : {}),
        ...(this.options.capabilities ? { capabilities: this.options.capabilities } : {}),
      });
    };
    ws.onmessage = (event: MessageEvent) => this.handleMessage(event.data as unknown);
    ws.onerror = () => {
      // Podrobnosti prohlížeč neprozradí; následuje onclose.
    };
    ws.onclose = (event: CloseEvent) => {
      if (this.ws !== ws) return;
      this.handleClosed(event.code, event.reason);
    };
  }

  private handleClosed(code: number, reason: string): void {
    this.teardown('connection_lost');
    if (!this.wanted) {
      this.setConnection('disconnected');
      return;
    }
    if (code === CLOSE_CODES.standby) {
      // Úsporný režim: znovu až při další aktivaci (connect()).
      this.wanted = false;
      this.setConnection('standby', reason || 'idle');
      return;
    }
    if (code === CLOSE_CODES.renew) {
      // Obnova spojení mezi výměnami: hned znovu, bez backoffu.
      this.attempt = 0;
      void this.open(RENEW_DETAIL);
      return;
    }
    if (code === CLOSE_CODES.unauthorized) {
      this.unauthorizedCount++;
      if (this.unauthorizedCount >= MAX_UNAUTHORIZED) {
        this.wanted = false;
        this.setConnection('failed', 'unauthorized');
        return;
      }
    }
    if (!shouldReconnectAfterClose(code)) {
      this.wanted = false;
      this.setConnection('failed', reason || `closed with ${code}`);
      return;
    }
    this.scheduleReconnect(reason || `closed with ${code}`);
  }

  private scheduleReconnect(detail: string): void {
    this.ws = undefined;
    if (!this.wanted) return;
    const delay = reconnectDelayMs(this.attempt++, this.random);
    this.setConnection('reconnecting', detail, delay);
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      if (this.wanted && !this.ws) void this.open();
    }, delay);
  }

  /** Uklidí stav spojení; běžící výměnu ukončí lokálně. */
  private teardown(reason: 'connection_lost'): void {
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    this.pingTimer = undefined;
    this.outstandingPing = undefined;
    this.ws = undefined;
    this.welcomeMessage = undefined;
    if (this.exchangeId !== undefined) {
      const id = this.exchangeId;
      this.resetExchange();
      this.emit('exchange', { type: 'ended', exchangeId: id, reason });
    }
    this.receivingAudioFor = undefined;
  }

  private send(message: ClientMessage): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== OPEN) return false;
    ws.send(encodeMessage(message));
    this.emit('traffic', { direction: 'out', message });
    return true;
  }

  // ---------- příchozí zprávy ----------

  private handleMessage(data: unknown): void {
    if (typeof data !== 'string') {
      this.handleAudio(data);
      return;
    }
    const decoded = decodeServerMessage(data);
    if (!decoded.ok) {
      this.emit('exchange', {
        type: 'error',
        error: {
          type: 'error',
          code: 'invalid_message',
          message: `client received invalid message: ${decoded.error}`,
          fatal: false,
        },
      });
      return;
    }
    const message = decoded.message;
    this.emit('traffic', { direction: 'in', message });

    switch (message.type) {
      case 'welcome':
        this.welcomeMessage = message;
        this.attempt = 0;
        this.unauthorizedCount = 0;
        this.setConnection('connected');
        this.emit('welcome', message);
        this.startPing(message.limits.pingIntervalMs);
        return;
      case 'ping':
        this.send({ type: 'pong', id: message.id, t: message.t });
        return;
      case 'pong':
        if (message.id === this.outstandingPing) {
          this.outstandingPing = undefined;
          clearTimeout(this.pongTimer);
          this.emit('rtt', { ms: Math.max(0, this.now() - message.t) });
        }
        return;
      case 'transcript':
        if (message.exchangeId === this.exchangeId) {
          this.emit('exchange', {
            type: 'transcript',
            exchangeId: message.exchangeId,
            text: message.text,
          });
        }
        return;
      case 'response_start':
        if (message.exchangeId === this.exchangeId) {
          this.exchangeState = 'responding';
          this.receivingAudioFor = message.exchangeId;
          this.emit('exchange', {
            type: 'response_start',
            exchangeId: message.exchangeId,
            text: message.text,
            ...(message.persona !== undefined ? { persona: message.persona } : {}),
          });
        } else {
          this.receivingAudioFor = undefined;
        }
        return;
      case 'play_local_sound':
        if (message.exchangeId === this.exchangeId) {
          this.emit('exchange', {
            type: 'local_sound',
            exchangeId: message.exchangeId,
            sound: message.sound,
            ...(message.volume !== undefined ? { volume: message.volume } : {}),
          });
        }
        return;
      case 'play_radio':
        if (message.exchangeId === this.exchangeId) {
          this.emit('exchange', {
            type: 'radio',
            exchangeId: message.exchangeId,
            name: message.name,
            url: message.url,
          });
        }
        return;
      case 'response_end':
        if (this.receivingAudioFor === message.exchangeId) this.receivingAudioFor = undefined;
        if (message.exchangeId === this.exchangeId) {
          const clientFirstAudioMs =
            this.firstAudioAt !== undefined ? this.firstAudioAt - this.audioEndAt : undefined;
          this.resetExchange();
          this.emit('exchange', {
            type: 'ended',
            exchangeId: message.exchangeId,
            reason: message.reason,
            ...(message.metrics ? { metrics: message.metrics } : {}),
            ...(message.text !== undefined ? { text: message.text } : {}),
            ...(clientFirstAudioMs !== undefined ? { clientFirstAudioMs } : {}),
          });
        }
        return;
      case 'firmware_update':
        return; // jen pro zařízení; simulátor firmware nemá
      case 'error':
        this.emit('exchange', {
          type: 'error',
          ...(message.exchangeId !== undefined ? { exchangeId: message.exchangeId } : {}),
          error: message,
        });
        return;
    }
  }

  private handleAudio(data: unknown): void {
    const exchangeId = this.receivingAudioFor;
    if (exchangeId === undefined || exchangeId !== this.exchangeId) return; // zrušeno nebo cizí
    let bytes: Uint8Array;
    if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
    else if (ArrayBuffer.isView(data))
      bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    else return;
    if (this.firstAudioAt === undefined) this.firstAudioAt = this.now();
    this.emit('audio', { exchangeId, pcm: bytesToPcm16(bytes) });
  }

  private startPing(intervalMs: number): void {
    clearInterval(this.pingTimer);
    const tick = () => {
      if (this.outstandingPing !== undefined) return;
      const id = this.pingSeq++;
      if (!this.send({ type: 'ping', id, t: this.now() })) return;
      this.outstandingPing = id;
      clearTimeout(this.pongTimer);
      this.pongTimer = setTimeout(() => {
        // Spojení je mrtvé, i když ho prohlížeč ještě nezavřel.
        const ws = this.ws;
        if (ws) {
          ws.onclose = null;
          ws.close(3001, 'pong timeout');
        }
        this.handleClosed(1006, 'pong timeout');
      }, this.pongTimeoutMs);
    };
    tick(); // první měření RTT hned po připojení
    this.pingTimer = setInterval(tick, intervalMs);
  }

  // ---------- výměna ----------

  private resetExchange(): void {
    this.exchangeState = 'idle';
    this.exchangeId = undefined;
    this.sentAudioBytes = 0;
    this.firstAudioAt = undefined;
  }

  /** Začne promluvu. Běžící výměnu backend sám zruší (PROTOCOL.md 4.2). */
  startUtterance(trigger: AudioTrigger, simulated = false): string | undefined {
    if (!this.isReady) return undefined;
    if (this.exchangeId !== undefined) {
      const previous = this.exchangeId;
      this.receivingAudioFor = undefined;
      this.resetExchange();
      this.emit('exchange', { type: 'ended', exchangeId: previous, reason: 'cancelled' });
    }
    const exchangeId = newExchangeId();
    if (
      !this.send({ type: 'audio_start', exchangeId, trigger, ...(simulated ? { simulated } : {}) })
    ) {
      return undefined;
    }
    this.exchangeId = exchangeId;
    this.exchangeState = 'listening';
    this.sentAudioBytes = 0;
    this.emit('exchange', { type: 'started', exchangeId, trigger, simulated });
    return exchangeId;
  }

  /**
   * Pošle audio z mikrofonu (PCM 16 kHz mono). Při dosažení maxUtteranceMs promluvu sám
   * ukončí s důvodem max_length a vrátí false.
   */
  sendAudio(pcm: Int16Array): boolean {
    if (this.exchangeState !== 'listening' || !this.ws) return false;
    const maxBytes = msToAudioBytes(this.limits.maxUtteranceMs);
    let bytes = pcm16ToBytes(pcm);
    const remaining = maxBytes - this.sentAudioBytes;
    if (bytes.byteLength > remaining) bytes = bytes.subarray(0, Math.max(0, remaining));
    for (const frame of chunkBytes(
      bytes,
      Math.min(this.limits.maxBinaryBytes, msToAudioBytes(100)),
    )) {
      if (this.ws.readyState !== OPEN) return false;
      this.ws.send(frame);
    }
    this.sentAudioBytes += bytes.byteLength;
    if (this.sentAudioBytes >= maxBytes) {
      this.endUtterance('max_length');
      return false;
    }
    return true;
  }

  endUtterance(reason: AudioEndReason = 'released'): void {
    if (this.exchangeState !== 'listening' || this.exchangeId === undefined) return;
    const exchangeId = this.exchangeId;
    this.send({ type: 'audio_end', exchangeId, reason });
    this.exchangeState = 'processing';
    this.audioEndAt = this.now();
    this.emit('exchange', {
      type: 'audio_ended',
      exchangeId,
      reason,
      durationMs: Math.round((this.sentAudioBytes / 32000) * 1000),
    });
  }

  /** Okamžitě zruší výměnu (nečeká na backend) a zahodí další audio odpovědi. */
  cancel(reason: CancelReason = 'user'): void {
    if (this.exchangeId === undefined) return;
    const exchangeId = this.exchangeId;
    this.send({ type: 'cancel', exchangeId, reason });
    this.receivingAudioFor = undefined;
    this.resetExchange();
    this.emit('exchange', { type: 'ended', exchangeId, reason: 'cancelled' });
  }
}
