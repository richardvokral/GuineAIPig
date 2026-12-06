import {
  GuineaPigClient,
  type ConnectionState,
  type ExchangeEvent,
  type ExchangeState,
} from '@guineaipig/client';
import type {
  AudioEndReason,
  AudioTrigger,
  ClientMessage,
  Metrics,
  ServerMessage,
  ServerMode,
} from '@guineaipig/protocol';
import { MicCapture } from './audio/capture';
import { decodeAudioFile, testTone } from './audio/decode-file';
import { localSound, type LocalSound } from './audio/local-sounds';
import { PcmPlayer } from './audio/player';
import type { TokenResponse } from './web-config';
import { SilenceDetector } from './vad';

export const SIMULATOR_VERSION = '0.1.0';
const MAX_LOG = 300;
const MAX_EXCHANGES = 30;

export interface ExchangeRecord {
  id: string;
  trigger: AudioTrigger;
  simulated: boolean;
  startedAt: number;
  durationMs?: number;
  endReason?: AudioEndReason;
  transcript?: string;
  response?: string;
  localSound?: string;
  result?: 'completed' | 'cancelled' | 'error' | 'connection_lost';
  errorCode?: string;
  errorMessage?: string;
  metrics?: Metrics;
  clientFirstAudioMs?: number;
  sentBytes: number;
  receivedBytes: number;
}

export interface LogEntry {
  id: number;
  time: number;
  direction: 'in' | 'out' | 'sys';
  text: string;
}

export interface SimulatorSnapshot {
  connection: ConnectionState;
  connectionDetail?: string;
  retryAt?: number;
  exchange: ExchangeState;
  playing: boolean;
  micActive: boolean;
  micLevel: number;
  mode?: ServerMode;
  sessionId?: string;
  serverVersion?: string;
  rttMs?: number;
  lastErrorAt?: number;
  wsUrl?: string;
  authRequired?: boolean;
  setupError?: string;
  exchanges: ExchangeRecord[];
  log: LogEntry[];
}

type Listener = () => void;

async function fetchTokenResponse(): Promise<TokenResponse> {
  const res = await fetch('/api/token', { method: 'POST', cache: 'no-store' });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `token endpoint returned ${res.status}`);
  }
  return (await res.json()) as TokenResponse;
}

function simulatorId(): string {
  const key = 'guineaipig-simulator-id';
  try {
    const existing = localStorage.getItem(key);
    if (existing && /^[A-Za-z0-9_-]{1,64}$/.test(existing)) return existing;
    const id = `sim-${crypto.randomUUID().slice(0, 8)}`;
    localStorage.setItem(key, id);
    return id;
  } catch {
    return `sim-${crypto.randomUUID().slice(0, 8)}`;
  }
}

function describe(message: ServerMessage | ClientMessage): string {
  return JSON.stringify(message);
}

/**
 * Řadič virtuálního morčete: spojuje klienta protokolu, mikrofon, přehrávač a stav pro UI.
 * Nezávislý na Reactu; UI ho odebírá přes subscribe/getSnapshot.
 */
export class SimulatorController {
  private snapshot: SimulatorSnapshot = {
    connection: 'disconnected',
    exchange: 'idle',
    playing: false,
    micActive: false,
    micLevel: 0,
    exchanges: [],
    log: [],
  };
  private readonly listeners = new Set<Listener>();
  private client: GuineaPigClient | undefined;
  private readonly capture = new MicCapture();
  private readonly player = new PcmPlayer();
  private readonly cuePlayer = new PcmPlayer();
  private logSeq = 0;
  private lastLevelUpdate = 0;
  private detector: SilenceDetector | undefined;
  /** Zvyšuje se při každém vypnutí, aby se nedokončilo připojení zahájené před ním. */
  private generation = 0;

  constructor() {
    this.player.onIdle(() => this.update({ playing: false }));
  }

  // ---------- odběr stavu ----------

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): SimulatorSnapshot => this.snapshot;

  private update(patch: Partial<SimulatorSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  private log(direction: LogEntry['direction'], text: string): void {
    const entry: LogEntry = { id: this.logSeq++, time: Date.now(), direction, text };
    this.update({ log: [...this.snapshot.log.slice(-(MAX_LOG - 1)), entry] });
  }

  clearLog(): void {
    this.update({ log: [] });
  }

  private patchExchange(id: string, patch: Partial<ExchangeRecord>): void {
    this.update({
      exchanges: this.snapshot.exchanges.map((e) => (e.id === id ? { ...e, ...patch } : e)),
    });
  }

  private record(id: string): ExchangeRecord | undefined {
    return this.snapshot.exchanges.find((e) => e.id === id);
  }

  private syncExchangeState(): void {
    if (!this.client) return;
    this.update({ exchange: this.client.exchange.state });
  }

  // ---------- spojení ----------

  async connect(): Promise<void> {
    await this.player.unlock().catch(() => undefined);
    await this.cuePlayer.unlock().catch(() => undefined);
    if (this.client) {
      this.client.connect();
      return;
    }
    const generation = this.generation;
    let config: TokenResponse;
    try {
      config = await fetchTokenResponse();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.update({ setupError: message, connection: 'failed' });
      this.log('sys', `Konfigurace selhala: ${message}`);
      return;
    }
    if (generation !== this.generation) return;
    this.update({ wsUrl: config.wsUrl, authRequired: config.authRequired, setupError: undefined });
    const client = new GuineaPigClient({
      url: config.wsUrl,
      clientId: simulatorId(),
      clientVersion: SIMULATOR_VERSION,
      clientKind: 'simulator',
      getToken: async () => (await fetchTokenResponse()).token ?? undefined,
    });
    this.client = client;
    this.wire(client);
    client.connect();
  }

  disconnect(): void {
    this.stopCapture();
    this.player.stop();
    this.client?.disconnect();
  }

  simulateConnectionLoss(): void {
    this.log('sys', 'SIMULACE: výpadek spojení');
    this.stopCapture();
    this.player.stop();
    this.client?.simulateConnectionLoss();
  }

  private wire(client: GuineaPigClient): void {
    client.on('connection', ({ state, detail, retryInMs }) => {
      const wasConnected = this.snapshot.connection === 'connected';
      this.update({
        connection: state,
        connectionDetail: detail,
        retryAt: retryInMs !== undefined ? Date.now() + retryInMs : undefined,
        ...(state !== 'connected' ? { sessionId: undefined, rttMs: undefined } : {}),
      });
      this.log(
        'sys',
        `Spojení: ${state}${detail ? ` (${detail})` : ''}${retryInMs !== undefined ? `, další pokus za ${retryInMs} ms` : ''}`,
      );
      if (state !== 'connected') {
        this.stopCapture();
        this.syncExchangeState();
      }
      if (wasConnected && (state === 'reconnecting' || state === 'failed')) this.cue('offline');
    });
    client.on('welcome', (welcome) => {
      this.update({
        mode: welcome.mode,
        sessionId: welcome.sessionId,
        serverVersion: welcome.serverVersion,
      });
    });
    client.on('rtt', ({ ms }) => this.update({ rttMs: ms }));
    client.on('traffic', ({ direction, message }) => {
      if (message.type === 'ping' || message.type === 'pong') return; // log by se zahltil
      this.log(direction, describe(message));
    });
    client.on('audio', ({ exchangeId, pcm }) => {
      const record = this.record(exchangeId);
      if (record)
        this.patchExchange(exchangeId, { receivedBytes: record.receivedBytes + pcm.length * 2 });
      this.player.enqueue(pcm);
      if (!this.snapshot.playing) this.update({ playing: true });
    });
    client.on('exchange', (event) => this.onExchange(event));
  }

  private onExchange(event: ExchangeEvent): void {
    switch (event.type) {
      case 'started':
        this.update({
          exchanges: [
            ...this.snapshot.exchanges.slice(-(MAX_EXCHANGES - 1)),
            {
              id: event.exchangeId,
              trigger: event.trigger,
              simulated: event.simulated,
              startedAt: Date.now(),
              sentBytes: 0,
              receivedBytes: 0,
            },
          ],
        });
        break;
      case 'audio_ended':
        this.stopCapture();
        this.patchExchange(event.exchangeId, {
          durationMs: event.durationMs,
          endReason: event.reason,
        });
        this.log('sys', `→ audio ${event.durationMs} ms (${event.reason})`);
        break;
      case 'transcript':
        this.patchExchange(event.exchangeId, { transcript: event.text });
        break;
      case 'response_start':
        this.patchExchange(event.exchangeId, { response: event.text });
        break;
      case 'local_sound':
        this.patchExchange(event.exchangeId, { localSound: event.sound });
        this.cue(event.sound);
        break;
      case 'ended': {
        this.stopCapture();
        const record = this.record(event.exchangeId);
        this.patchExchange(event.exchangeId, {
          result: record?.result === 'error' ? 'error' : event.reason,
          ...(event.metrics ? { metrics: event.metrics } : {}),
          ...(event.clientFirstAudioMs !== undefined
            ? { clientFirstAudioMs: event.clientFirstAudioMs }
            : {}),
        });
        if (record && record.receivedBytes > 0) {
          this.log('sys', `← audio ${Math.round(record.receivedBytes / 32)} ms`);
        }
        if (event.reason === 'cancelled' || event.reason === 'connection_lost') this.player.stop();
        break;
      }
      case 'error':
        if (event.exchangeId && this.record(event.exchangeId)) {
          this.patchExchange(event.exchangeId, {
            result: 'error',
            errorCode: event.error.code,
            errorMessage: event.error.message,
          });
        }
        this.update({ lastErrorAt: Date.now() });
        this.cue('error');
        break;
    }
    this.syncExchangeState();
  }

  // ---------- mluvení ----------

  /** Začne promluvu z mikrofonu. `autoEnd` = konec po tichu (simulace zařízení). */
  async startTalking(
    trigger: AudioTrigger,
    options: { simulated?: boolean; autoEnd?: boolean } = {},
  ) {
    const client = this.client;
    if (!client?.isReady) return;
    this.player.stop();
    await this.player.unlock().catch(() => undefined);
    const exchangeId = client.startUtterance(trigger, options.simulated ?? false);
    if (!exchangeId) return;
    this.syncExchangeState();
    this.detector = options.autoEnd ? new SilenceDetector() : undefined;
    try {
      this.update({ micActive: true });
      await this.capture.start((chunk) => {
        if (client.exchange.exchangeId !== exchangeId) return;
        if (!client.sendAudio(chunk.pcm)) {
          this.syncExchangeState();
          return;
        }
        const record = this.record(exchangeId);
        if (record)
          this.patchExchange(exchangeId, { sentBytes: record.sentBytes + chunk.pcm.length * 2 });
        const now = performance.now();
        if (now - this.lastLevelUpdate > 100) {
          this.lastLevelUpdate = now;
          this.update({ micLevel: chunk.rms });
        }
        if (this.detector?.push(chunk.rms, chunk.durationMs)) {
          client.endUtterance('silence');
          this.syncExchangeState();
        }
      });
    } catch (error) {
      this.stopCapture();
      const message = error instanceof Error ? error.message : String(error);
      this.log('sys', `Mikrofon nedostupný: ${message}`);
      client.cancel('client_error');
      this.update({ lastErrorAt: Date.now() });
      this.syncExchangeState();
    }
  }

  stopTalking(reason: AudioEndReason = 'released'): void {
    this.stopCapture();
    this.client?.endUtterance(reason);
    this.syncExchangeState();
  }

  /** Hlavní tlačítko simulátoru: první klik začne, druhý ukončí promluvu. */
  async togglePushToTalk(): Promise<void> {
    if (this.snapshot.exchange === 'listening') this.stopTalking('released');
    else await this.startTalking('ptt');
  }

  /** SIMULACE tlačítka na zařízení: začne / ukončí promluvu, během odpovědi ji zastaví. */
  async deviceButton(): Promise<void> {
    const state = this.snapshot.exchange;
    if (state === 'listening') this.stopTalking('released');
    else if (state === 'processing' || state === 'responding' || this.snapshot.playing)
      this.stop('button');
    else await this.startTalking('button', { autoEnd: true });
  }

  /** SIMULACE wake-up slova: nahrávání skončí po ~1 s ticha. */
  async simulateWakeWord(): Promise<void> {
    this.log('sys', 'SIMULACE: rozpoznáno wake-up slovo');
    await this.startTalking('wake_word', { simulated: true, autoEnd: true });
  }

  /** Zastaví přehrávání i zpracování (tlačítko stop). */
  stop(reason: 'button' | 'user' = 'user'): void {
    this.stopCapture();
    this.player.stop();
    this.client?.cancel(reason);
    this.update({ playing: false });
    this.syncExchangeState();
  }

  async sendFile(file: Blob): Promise<void> {
    let pcm: Int16Array;
    try {
      pcm = await decodeAudioFile(file);
    } catch (error) {
      this.log(
        'sys',
        `Soubor nejde přehrát: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    this.sendPcm(pcm);
  }

  sendTestTone(): void {
    this.sendPcm(testTone());
  }

  private sendPcm(pcm: Int16Array): void {
    const client = this.client;
    if (!client?.isReady) return;
    this.player.stop();
    const exchangeId = client.startUtterance('file');
    if (!exchangeId) return;
    if (client.sendAudio(pcm)) client.endUtterance('file_end');
    this.patchExchange(exchangeId, { sentBytes: pcm.length * 2 });
    this.syncExchangeState();
  }

  // ---------- lokální zvuky ----------

  playLocalSound(sound: LocalSound): void {
    this.log('sys', `SIMULACE: lokální zvuk „${sound}“`);
    this.cue(sound);
  }

  private cue(sound: string): void {
    this.cuePlayer.enqueue(localSound(sound));
  }

  private stopCapture(): void {
    if (this.capture.active) this.capture.stop();
    this.detector = undefined;
    if (this.snapshot.micActive) this.update({ micActive: false, micLevel: 0 });
  }

  /** Odpojí se a uvolní mikrofon (opuštění stránky). Řadič lze znovu zapnout. */
  shutdown(): void {
    this.generation++;
    this.disconnect();
    void this.capture.dispose();
  }
}
