import {
  GuineaPigClient,
  INITIAL_DEVICE_STATE,
  deviceStep,
  networkEvent,
  watchdogMs,
  type ActivationTrigger,
  type ConnectionState,
  type DeviceAction,
  type DeviceEvent,
  type DeviceOptions,
  type DeviceState,
  type ExchangeEvent,
  type WatchdogStage,
} from '@guineaipig/client';
import {
  DEFAULT_LIMITS,
  MAX_VOLUME_LEVEL,
  type AudioEndReason,
  type AudioTrigger,
  type ClientMessage,
  type LocalSoundName,
  type Metrics,
  type ServerMessage,
  type ServerMode,
} from '@guineaipig/protocol';
import { MicCapture, type CaptureChunk } from './audio/capture';
import { decodeAudioFile, testTone } from './audio/decode-file';
import { PcmPlayer } from './audio/player';
import { RadioPlayer } from './audio/radio';
import { SoundBank } from './audio/sound-bank';
import {
  DEFAULT_SETTINGS,
  loadSettings,
  sanitizeSettings,
  saveSettings,
  type SimulatorSettings,
} from './settings';
import type { TokenResponse } from './web-config';
import { NO_SPEECH_TIMEOUT_MS, SilenceDetector } from './vad';

export const SIMULATOR_VERSION = '0.2.0';
const MAX_LOG = 300;
const MAX_EXCHANGES = 30;
/** Délka testovacího tónu, kterou mock STT přepíše jako „Pískej!“ (MOCK_TRANSCRIPTS). */
const MOCK_SQUEAK_TONE_MS = 1400;
/** Totéž pro „Pusť rádio Beat!“. */
const MOCK_RADIO_TONE_MS = 1900;
/**
 * Pojistka přehrávání: když AudioContext zvuk nedohraje (např. uspaná karta), automat po
 * očekávané délce + této rezervě stejně dostane `playback_done` a nezasekne se.
 */
const PLAYBACK_GUARD_SLACK_MS = 1500;
const PLAYBACK_START_DELAY_MS = 100;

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
  radio?: string;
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
  /** Stav automatu zařízení (packages/protocol/DEVICE.md). */
  device: DeviceState;
  /** SIMULACE: síť (Wi-Fi) zařízení zapnutá. Vypnutá = morče bez spojení s backendem. */
  networkEnabled: boolean;
  /** Lokální zvuk, který právě hraje (signál, reakce nebo příkaz). */
  sound?: LocalSoundName;
  /** Stanice, která právě hraje. */
  radio?: string;
  soundsLoaded: number;
  settings: SimulatorSettings;
  connection: ConnectionState;
  connectionDetail?: string;
  retryAt?: number;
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

export const INITIAL_SNAPSHOT: SimulatorSnapshot = Object.freeze({
  device: INITIAL_DEVICE_STATE,
  networkEnabled: true,
  soundsLoaded: 0,
  settings: DEFAULT_SETTINGS,
  connection: 'disconnected',
  micActive: false,
  micLevel: 0,
  exchanges: [],
  log: [],
});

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

const PERSONA_KEY = 'guineaipig-persona';

/** Osobnost morčete uložená v prohlížeči (PROTOCOL.md 4.5); zařízení ji má v NVS. */
function loadPersona(): string | undefined {
  try {
    const stored = localStorage.getItem(PERSONA_KEY);
    return stored && /^[a-z0-9_]{1,32}$/.test(stored) ? stored : undefined;
  } catch {
    return undefined;
  }
}

function savePersona(persona: string): void {
  try {
    localStorage.setItem(PERSONA_KEY, persona);
  } catch {
    // Bez úložiště platí osobnost jen do konce spojení.
  }
}

function describe(message: ServerMessage | ClientMessage): string {
  return JSON.stringify(message);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Řadič virtuálního morčete. Chování určuje sdílený stavový automat zařízení (`deviceStep`);
 * řadič jen hlásí události (UI, klient protokolu, mikrofon, přehrávač, časovače) a provádí
 * akce, které automat vrátí. Nezávislý na Reactu; UI ho odebírá přes subscribe/getSnapshot.
 */
export class SimulatorController {
  private snapshot: SimulatorSnapshot = INITIAL_SNAPSHOT;
  private readonly listeners = new Set<Listener>();
  private client: GuineaPigClient | undefined;
  private readonly capture = new MicCapture();
  private readonly player = new PcmPlayer();
  private readonly sounds = new SoundBank();
  private readonly radio = new RadioPlayer();
  /** Poslední `play_radio`; přehraje ho akce automatu. */
  private station: { name: string; url: string } | undefined;
  private logSeq = 0;
  private lastLevelUpdate = 0;

  private device: DeviceState = INITIAL_DEVICE_STATE;
  private readonly queue: DeviceEvent[] = [];
  private dispatching = false;
  /** Výměna, kterou začalo toto zařízení; zprávy k jiným výměnám automat nedostane. */
  private exchangeId: string | undefined;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private playbackGuard: ReturnType<typeof setTimeout> | undefined;
  private playbackEndsAt = 0;
  /** Zvyšuje se při každém zastavení přehrávání (zneplatní odložené `playback_done`). */
  private playbackSeq = 0;
  /** Zvyšuje se při každém zastavení mikrofonu (zneplatní rozběhnuté spuštění). */
  private captureSeq = 0;
  /** Zvyšuje se při opuštění stránky, aby se nedokončilo připojení zahájené před ním. */
  private generation = 0;
  private configuring = false;

  constructor() {
    this.player.onIdle(() => this.onPlaybackFinished());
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

  // ---------- nastavení ----------

  /** Načte nastavení z prohlížeče (volat až na klientu, ne při renderu na serveru). */
  restoreSettings(): void {
    this.applySettings(loadSettings(globalThis.localStorage));
  }

  updateSettings(patch: Partial<SimulatorSettings>): void {
    const settings = sanitizeSettings({ ...this.snapshot.settings, ...patch });
    saveSettings(globalThis.localStorage, settings);
    this.applySettings(settings);
  }

  resetSettings(): void {
    this.updateSettings(DEFAULT_SETTINGS);
  }

  private applySettings(settings: SimulatorSettings): void {
    this.player.setVolume(settings.volume);
    this.radio.setVolume(settings.volume);
    this.update({ settings });
  }

  private patchExchange(id: string, patch: Partial<ExchangeRecord>): void {
    this.update({
      exchanges: this.snapshot.exchanges.map((e) => (e.id === id ? { ...e, ...patch } : e)),
    });
  }

  private record(id: string): ExchangeRecord | undefined {
    return this.snapshot.exchanges.find((e) => e.id === id);
  }

  // ---------- ovládání z UI (události automatu) ----------

  /** Zapnutí morčete. Volat z uživatelské akce (odemkne zvuk). */
  async powerOn(): Promise<void> {
    await this.player.unlock().catch(() => undefined);
    this.loadSounds();
    this.dispatch({ type: 'power_on' });
  }

  powerOff(): void {
    this.dispatch({ type: 'power_off' });
  }

  /** SIMULACE: zapne / vypne síť zařízení (backend je pak nedostupný). */
  setNetworkEnabled(enabled: boolean): void {
    if (enabled === this.snapshot.networkEnabled) return;
    this.update({ networkEnabled: enabled });
    this.log('sys', enabled ? 'SIMULACE: síť zapnutá' : 'SIMULACE: síť vypnutá (bez Wi-Fi)');
    if (!enabled) this.client?.disconnect();
    else if (this.device.power === 'on') void this.connectClient();
  }

  /** SIMULACE: spojení spadne a klient se sám připojí znovu. */
  simulateConnectionLoss(): void {
    this.log('sys', 'SIMULACE: výpadek spojení');
    this.client?.simulateConnectionLoss();
  }

  /** SIMULACE: rozpoznané wake-up slovo (detektor zatím není, fáze 4). */
  simulateWakeWord(): void {
    this.log('sys', 'SIMULACE: wake-up slovo');
    this.dispatch({ type: 'wake_word', simulated: true });
  }

  /** SIMULACE: krátký stisk tlačítka na zařízení. */
  deviceButton(): void {
    this.log('sys', 'SIMULACE: tlačítko zařízení');
    this.dispatch({ type: 'button' });
  }

  pttDown(): void {
    this.dispatch({ type: 'ptt_down' });
  }

  pttUp(): void {
    this.dispatch({ type: 'ptt_up' });
  }

  /** Tlačítko Mluvit: první klik začne, druhý ukončí promluvu. */
  togglePushToTalk(): void {
    const { trigger, activity } = this.device;
    if (trigger === 'ptt' && (activity === 'activating' || activity === 'listening')) this.pttUp();
    else this.pttDown();
  }

  /** Tlačítko Stop: zastaví poslech, zpracování i přehrávání. */
  stop(): void {
    this.dispatch({ type: 'stop' });
  }

  async sendFile(file: Blob): Promise<void> {
    let pcm: Int16Array;
    try {
      pcm = await decodeAudioFile(file);
    } catch (error) {
      this.log('sys', `Soubor nejde přehrát: ${errorText(error)}`);
      return;
    }
    this.sendPcm(pcm);
  }

  sendTestTone(): void {
    this.sendPcm(testTone());
  }

  /** Jen MOCK: tón, který mock STT přepíše jako „Pískej!“, takže backend vrátí příkaz. */
  sendMockSqueakCommand(): void {
    this.log('sys', 'MOCK: promluva „Pískej!“ (testovací tón 1,4 s)');
    this.sendPcm(testTone(MOCK_SQUEAK_TONE_MS));
  }

  /** Jen MOCK: tón, který mock STT přepíše jako „Pusť rádio Beat!“. */
  sendMockRadioCommand(): void {
    this.log('sys', 'MOCK: promluva „Pusť rádio Beat!“ (testovací tón 1,9 s)');
    this.sendPcm(testTone(MOCK_RADIO_TONE_MS));
  }

  /** Promluva ze souboru: celé audio se pošle najednou (událost `file_sent`). */
  private sendPcm(pcm: Int16Array): void {
    const client = this.client;
    if (!client?.isReady || this.device.activity !== 'idle' || this.device.network !== 'online') {
      return;
    }
    const exchangeId = client.startUtterance('file');
    if (!exchangeId) return;
    this.exchangeId = exchangeId;
    if (client.sendAudio(pcm)) client.endUtterance('file_end');
    this.patchExchange(exchangeId, { sentBytes: pcm.length * 2 });
    this.dispatch({ type: 'file_sent' });
  }

  /** Odpojí se a uvolní mikrofon (opuštění stránky). Řadič lze znovu zapnout. */
  shutdown(): void {
    this.generation++;
    this.dispatch({ type: 'power_off' });
    clearTimeout(this.watchdog);
    this.clearPlaybackGuard();
    void this.capture.dispose();
  }

  // ---------- automat ----------

  /** Předá událost automatu a provede vrácené akce. Události z akcí se zařadí do fronty. */
  private dispatch(event: DeviceEvent): void {
    this.queue.push(event);
    if (this.dispatching) return;
    this.dispatching = true;
    try {
      for (let next = this.queue.shift(); next; next = this.queue.shift()) {
        const before = this.device;
        const { state, actions } = deviceStep(before, next, this.deviceOptions());
        this.device = state;
        if (state !== before) this.update({ device: state });
        if (state.activity !== before.activity || state.network !== before.network) {
          this.log(
            'sys',
            `Zařízení: ${before.activity}/${before.network} → ${state.activity}/${state.network} (${next.type})`,
          );
        }
        for (const action of actions) this.run(action);
      }
    } finally {
      this.dispatching = false;
    }
  }

  private deviceOptions(): DeviceOptions {
    return { followUp: this.snapshot.settings.followUpMs > 0 };
  }

  private run(action: DeviceAction): void {
    switch (action.type) {
      case 'connect':
        if (this.snapshot.networkEnabled) void this.connectClient();
        return;
      case 'disconnect':
        this.client?.disconnect();
        return;
      case 'play_sound':
        this.playSound(action.sound);
        return;
      case 'play_random_sound':
        this.playSound(this.sounds.pickOfflineReaction());
        return;
      case 'stop_playback':
        this.stopPlayback();
        return;
      case 'start_capture':
        void this.startCapture();
        return;
      case 'stop_capture':
        this.stopCapture();
        return;
      case 'send_audio_start':
        this.sendAudioStart(action.trigger, action.simulated);
        return;
      case 'send_audio_end':
        this.client?.endUtterance(action.reason);
        return;
      case 'send_cancel':
        this.client?.cancel(action.reason);
        return;
      case 'arm_watchdog':
        this.armWatchdog(action.stage);
        return;
      case 'clear_watchdog':
        clearTimeout(this.watchdog);
        this.watchdog = undefined;
        return;
      case 'play_radio':
        this.playRadio();
        return;
      case 'stop_radio':
        this.radio.stop();
        this.update({ radio: undefined });
        return;
    }
  }

  private armWatchdog(stage: WatchdogStage): void {
    clearTimeout(this.watchdog);
    const ms = watchdogMs(stage, this.client?.limits ?? DEFAULT_LIMITS);
    this.watchdog = setTimeout(() => {
      this.watchdog = undefined;
      this.log('sys', `Hlídací časovač (${stage}) vypršel po ${ms} ms`);
      this.dispatch({ type: 'watchdog' });
    }, ms);
  }

  private sendAudioStart(trigger: ActivationTrigger, simulated: boolean): void {
    const exchangeId = this.client?.startUtterance(trigger, simulated);
    this.exchangeId = exchangeId;
    if (!exchangeId) {
      this.log('sys', 'Výměnu nejde začít: backend není připojený');
      this.dispatch({ type: 'response_end', reason: 'error' });
    }
  }

  // ---------- zvuk ----------

  private loadSounds(): void {
    if (this.snapshot.soundsLoaded > 0) return;
    this.sounds.load().then(
      () => this.update({ soundsLoaded: this.sounds.loaded }),
      (error: unknown) => this.log('sys', `Lokální zvuky se nenačetly: ${errorText(error)}`),
    );
  }

  private playSound(sound: LocalSoundName): void {
    const offline = this.device.network === 'offline' ? ' (bez sítě)' : '';
    this.log('sys', `Lokální zvuk „${sound}“${offline}`);
    this.update({ sound, ...(sound === 'error' ? { lastErrorAt: Date.now() } : {}) });
    this.enqueue(this.sounds.get(sound));
  }

  private playRadio(): void {
    const station = this.station;
    if (!station) {
      this.dispatch({ type: 'radio_failed' });
      return;
    }
    this.log('sys', `Rádio ${station.name}: ${station.url}`);
    this.update({ radio: station.name });
    this.radio.start(station.url, () => {
      this.log('sys', `Rádio ${station.name} nehraje`);
      this.dispatch({ type: 'radio_failed' });
    });
  }

  private enqueue(pcm: Int16Array): void {
    const durationMs = this.player.enqueue(pcm);
    const now = performance.now();
    if (durationMs === 0) {
      // Není co hrát (zvuky nenačtené): automat nesmí čekat na konec, který nepřijde.
      if (!this.player.playing) {
        const seq = this.playbackSeq;
        setTimeout(() => {
          if (seq === this.playbackSeq && !this.player.playing) this.onPlaybackFinished();
        }, 0);
      }
      return;
    }
    this.playbackEndsAt = Math.max(this.playbackEndsAt, now + PLAYBACK_START_DELAY_MS) + durationMs;
    clearTimeout(this.playbackGuard);
    this.playbackGuard = setTimeout(
      () => {
        this.playbackGuard = undefined;
        if (!this.device.playing) return;
        this.log('sys', 'Přehrávání nedohrálo včas, pokračuji bez něj');
        this.player.stop();
        this.onPlaybackFinished();
      },
      this.playbackEndsAt - now + PLAYBACK_GUARD_SLACK_MS,
    );
  }

  private onPlaybackFinished(): void {
    this.clearPlaybackGuard();
    this.update({ sound: undefined });
    this.dispatch({ type: 'playback_done' });
  }

  private stopPlayback(): void {
    this.playbackSeq++;
    this.player.stop();
    this.clearPlaybackGuard();
    if (this.snapshot.sound) this.update({ sound: undefined });
  }

  private clearPlaybackGuard(): void {
    clearTimeout(this.playbackGuard);
    this.playbackGuard = undefined;
    this.playbackEndsAt = 0;
  }

  // ---------- mikrofon ----------

  private async startCapture(): Promise<void> {
    const seq = ++this.captureSeq;
    const { silenceMs, speechThreshold, followUpMs } = this.snapshot.settings;
    // Další otázka čeká na řeč podle nastavení, poslech po aktivaci výchozích 5 s.
    const noSpeechTimeoutMs =
      this.device.trigger === 'follow_up' ? followUpMs : NO_SPEECH_TIMEOUT_MS;
    const detector = new SilenceDetector({ silenceMs, speechThreshold, noSpeechTimeoutMs });
    this.update({ micActive: true });
    try {
      await this.capture.start((chunk) => this.onChunk(seq, detector, chunk));
    } catch (error) {
      if (seq !== this.captureSeq) return;
      this.log('sys', `Mikrofon nedostupný: ${errorText(error)}`);
      this.stopCapture();
      this.dispatch({ type: 'capture_failed' });
      return;
    }
    // Mikrofon se mezitím vypnul (konec promluvy, Stop): uvolnit ho hned.
    if (seq !== this.captureSeq && this.capture.active) this.capture.stop();
  }

  private onChunk(seq: number, detector: SilenceDetector, chunk: CaptureChunk): void {
    if (seq !== this.captureSeq || this.device.activity !== 'listening') return;
    const client = this.client;
    const exchangeId = this.exchangeId;
    if (!client || !exchangeId || client.exchange.exchangeId !== exchangeId) return;
    const sent = client.sendAudio(chunk.pcm);
    const record = this.record(exchangeId);
    if (record) {
      this.patchExchange(exchangeId, { sentBytes: record.sentBytes + chunk.pcm.length * 2 });
    }
    const now = performance.now();
    if (now - this.lastLevelUpdate > 100) {
      this.lastLevelUpdate = now;
      this.update({ micLevel: chunk.rms });
    }
    // Při dosažení maxUtteranceMs klient promluvu ukončil sám (audio_ended max_length).
    // Push-to-talk končí ručně: detektor jen u promluvy ukončené tichem.
    if (!sent || !this.device.autoEnd) return;
    const end = detector.push(chunk.rms, chunk.durationMs);
    if (end === 'no_speech') this.log('sys', 'Řeč nezazněla, poslech končí');
    if (end) this.dispatch({ type: end });
  }

  private stopCapture(): void {
    this.captureSeq++;
    if (this.capture.active) this.capture.stop();
    if (this.snapshot.micActive) this.update({ micActive: false, micLevel: 0 });
  }

  // ---------- backend ----------

  private wantsConnection(): boolean {
    return this.device.power === 'on' && this.snapshot.networkEnabled;
  }

  private async connectClient(): Promise<void> {
    if (this.client) {
      this.client.connect();
      return;
    }
    if (this.configuring) return; // konfigurace už běží, klienta vytvoří ona
    this.configuring = true;
    const generation = this.generation;
    let config: TokenResponse;
    try {
      config = await fetchTokenResponse();
    } catch (error) {
      const message = errorText(error);
      this.update({ setupError: message, connection: 'failed' });
      this.log('sys', `Konfigurace selhala: ${message}`);
      return;
    } finally {
      this.configuring = false;
    }
    if (generation !== this.generation || !this.wantsConnection()) return;
    this.update({ wsUrl: config.wsUrl, authRequired: config.authRequired, setupError: undefined });
    const client = new GuineaPigClient({
      url: config.wsUrl,
      clientId: simulatorId(),
      clientVersion: SIMULATOR_VERSION,
      clientKind: 'simulator',
      getToken: async () => (await fetchTokenResponse()).token ?? undefined,
      getPersona: loadPersona,
      capabilities: ['radio'],
    });
    this.client = client;
    this.wire(client);
    client.connect();
  }

  private wire(client: GuineaPigClient): void {
    client.on('connection', ({ state, detail, retryInMs }) => {
      const previous = this.snapshot.connection;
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
      // Připojování po zapnutí, z úsporného režimu a obnova spojení nejsou výpadek (DEVICE.md 2).
      this.dispatch({ type: networkEvent(previous, state, detail) });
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
      if (record) {
        this.patchExchange(exchangeId, { receivedBytes: record.receivedBytes + pcm.length * 2 });
      }
      if (exchangeId !== this.exchangeId) return;
      this.dispatch({ type: 'response_audio' });
      if (this.device.activity === 'responding') this.enqueue(pcm);
    });
    client.on('exchange', (event) => this.onExchange(event));
  }

  private onExchange(event: ExchangeEvent): void {
    const own = event.exchangeId !== undefined && event.exchangeId === this.exchangeId;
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
        return;
      case 'audio_ended':
        this.patchExchange(event.exchangeId, {
          durationMs: event.durationMs,
          endReason: event.reason,
        });
        this.log('sys', `→ audio ${event.durationMs} ms (${event.reason})`);
        if (own && event.reason === 'max_length') this.dispatch({ type: 'max_length' });
        return;
      case 'transcript':
        this.patchExchange(event.exchangeId, { transcript: event.text });
        return;
      case 'response_start':
        this.patchExchange(event.exchangeId, { response: event.text });
        // „Já jsem babička“: osobnost si pamatuje klient a posílá ji v hello.
        if (own && event.persona !== undefined) {
          savePersona(event.persona);
          this.log('sys', `osobnost: ${event.persona}`);
        }
        return;
      case 'local_sound':
        this.patchExchange(event.exchangeId, { localSound: event.sound });
        // Příkaz „hlasitost 8“: nastavit a uložit dřív, než zazní potvrzující zvuk.
        if (own && event.volume !== undefined) {
          this.updateSettings({ volume: event.volume / MAX_VOLUME_LEVEL });
          this.log('sys', `hlasitost ${event.volume} z ${MAX_VOLUME_LEVEL}`);
        }
        if (own) this.dispatch({ type: 'local_sound', sound: event.sound });
        return;
      case 'radio':
        this.patchExchange(event.exchangeId, { radio: event.name });
        if (own) {
          this.station = { name: event.name, url: event.url };
          this.dispatch({ type: 'radio' });
        }
        return;
      case 'ended': {
        const record = this.record(event.exchangeId);
        this.patchExchange(event.exchangeId, {
          result: record?.result === 'error' ? 'error' : event.reason,
          ...(event.metrics ? { metrics: event.metrics } : {}),
          ...(event.text !== undefined ? { response: event.text } : {}),
          ...(event.clientFirstAudioMs !== undefined
            ? { clientFirstAudioMs: event.clientFirstAudioMs }
            : {}),
        });
        if (record && record.receivedBytes > 0) {
          this.log('sys', `← audio ${Math.round(record.receivedBytes / 32)} ms`);
        }
        // Ztrátu spojení automat zná z `network_down`.
        if (own && event.reason !== 'connection_lost') {
          this.dispatch({ type: 'response_end', reason: event.reason });
        }
        return;
      }
      case 'error':
        if (event.exchangeId && this.record(event.exchangeId)) {
          this.patchExchange(event.exchangeId, {
            result: 'error',
            errorCode: event.error.code,
            errorMessage: event.error.message,
          });
        }
        return;
    }
  }
}
