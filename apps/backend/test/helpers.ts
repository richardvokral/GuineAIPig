import { WebSocket } from 'ws';
import {
  DEFAULT_LIMITS,
  decodeServerMessage,
  pcm16ToBytes,
  type Limits,
  type PersonaDefinition,
  type ServerMessage,
} from '@guineaipig/protocol';
import { loadConfig, type Config } from '../src/config.js';
import { silentLogger } from '../src/logger.js';
import { createMockProviders } from '../src/providers/mock.js';
import type { Providers } from '../src/providers/types.js';
import { MemorySettings } from '../src/settings.js';
import { startServer, type RunningServer, type ServerDeps } from '../src/server.js';

export const TEST_SECRET = 'test-secret-that-is-at-least-32-chars-long';

/** Smyšlené osobnosti; skutečné jsou jen v databázi. */
export const ZUZKA: PersonaDefinition = {
  id: 'zuzka',
  label: 'Zuzka',
  triggers: ['Zuzka', 'Zuzana'],
  text: 'Jmenuješ se Veverka. Jsi společnice Zuzky a miluješ šachy.',
  audience: 'adult',
  maxChars: 300,
};
export const DEDA: PersonaDefinition = {
  ...ZUZKA,
  id: 'deda',
  label: 'Děda',
  triggers: ['děda', 'Tomy'],
};

/** Úložiště, ve kterém už osobnosti jsou. */
export async function settingsWith(...personas: PersonaDefinition[]): Promise<MemorySettings> {
  const settings = new MemorySettings();
  for (const persona of personas) {
    await settings.set(`shared.persona.${persona.id}`, { persona });
  }
  return settings;
}

export function testConfig(overrides: Partial<Config> = {}, limits: Partial<Limits> = {}): Config {
  return {
    port: 0,
    host: '127.0.0.1',
    mode: 'mock',
    tokenSecret: undefined,
    allowedOrigins: [],
    databaseUrl: undefined,
    dailyExchangeLimit: 1000,
    limits: { ...DEFAULT_LIMITS, ...limits },
    logLevel: 'error',
    logTranscripts: false,
    mockLatencyMs: 5,
    historyTtlMs: 60_000,
    historyMaxTurns: 10,
    connection: { idleDisconnectMs: 0, maxConnectionMs: 0 },
    ai: loadConfig({}).ai,
    ...overrides,
  };
}

export async function start(
  overrides: Partial<Config> = {},
  limits: Partial<Limits> = {},
  providers?: Partial<Providers>,
  deps: Pick<ServerDeps, 'firmware' | 'settings' | 'exchanges'> = {},
): Promise<RunningServer> {
  const config = testConfig(overrides, limits);
  return startServer({
    config,
    providers: { ...createMockProviders(config.mockLatencyMs), ...providers },
    logger: silentLogger,
    ...deps,
  });
}

type Received = { kind: 'json'; message: ServerMessage } | { kind: 'binary'; bytes: number };

/** Testovací klient: posílá zprávy a čeká na odpovědi s timeoutem. */
export class TestClient {
  readonly received: Received[] = [];
  closeCode: number | undefined;
  private cursor = 0;
  private waiters: Array<() => void> = [];
  private readonly closed: Promise<number>;

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        this.received.push({ kind: 'binary', bytes: (data as Buffer).byteLength });
      } else {
        const decoded = decodeServerMessage((data as Buffer).toString('utf8'));
        if (!decoded.ok) throw new Error(`server sent invalid message: ${decoded.error}`);
        this.received.push({ kind: 'json', message: decoded.message });
      }
      this.notify();
    });
    this.closed = new Promise((resolve) => {
      ws.on('close', (code) => {
        this.closeCode = code;
        this.notify();
        resolve(code);
      });
    });
  }

  static async connect(port: number, headers: Record<string, string> = {}): Promise<TestClient> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const client = new TestClient(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return client;
  }

  /** Připojí se a projde hello → welcome. */
  static async ready(
    port: number,
    options: { id?: string; token?: string; kind?: 'simulator' | 'device'; persona?: string } = {},
  ): Promise<TestClient> {
    const client = await TestClient.connect(port);
    client.hello(options);
    await client.next('welcome');
    return client;
  }

  private notify(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w();
  }

  send(message: unknown): void {
    this.ws.send(typeof message === 'string' ? message : JSON.stringify(message));
  }

  sendBinary(bytes: Uint8Array): void {
    this.ws.send(bytes, { binary: true });
  }

  hello(
    options: {
      id?: string;
      token?: string;
      kind?: 'simulator' | 'device';
      protocol?: number;
      persona?: string;
      capabilities?: string[];
    } = {},
  ) {
    this.send({
      type: 'hello',
      protocol: options.protocol ?? 1,
      client: {
        kind: options.kind ?? 'simulator',
        id: options.id ?? 'test-client',
        version: 'test',
      },
      ...(options.token ? { token: options.token } : {}),
      ...(options.persona ? { persona: options.persona } : {}),
      ...(options.capabilities ? { capabilities: options.capabilities } : {}),
    });
  }

  /** Pošle celou promluvu: audio_start, rámce s tónem, audio_end. */
  utterance(exchangeId: string, ms = 1000, amplitude = 8000): void {
    this.send({ type: 'audio_start', exchangeId, trigger: 'ptt' });
    this.audio(ms, amplitude);
    this.send({ type: 'audio_end', exchangeId, reason: 'released' });
  }

  audio(ms: number, amplitude = 8000): void {
    const frameSamples = 1600; // 100 ms
    const total = Math.round((ms / 1000) * 16000);
    for (let offset = 0; offset < total; offset += frameSamples) {
      const n = Math.min(frameSamples, total - offset);
      const pcm = new Int16Array(n);
      for (let i = 0; i < n; i++) pcm[i] = Math.round(Math.sin((offset + i) / 4) * amplitude);
      this.sendBinary(pcm16ToBytes(pcm));
    }
  }

  messages(): ServerMessage[] {
    return this.received.flatMap((r) => (r.kind === 'json' ? [r.message] : []));
  }

  binaryBytes(): number {
    return this.received.reduce((sum, r) => sum + (r.kind === 'binary' ? r.bytes : 0), 0);
  }

  /** Počká, až podmínka platí (kontrola po každé přijaté zprávě a každých 10 ms). */
  async waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error('timeout waiting for a condition');
      await delay(10);
    }
  }

  /** Počká na další (dosud nevrácenou) zprávu daného typu. */
  async next<T extends ServerMessage['type']>(
    type: T,
    timeoutMs = 2000,
  ): Promise<Extract<ServerMessage, { type: T }>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const index = this.received.findIndex(
        (r, i) => i >= this.cursor && r.kind === 'json' && r.message.type === type,
      );
      if (index >= 0) {
        this.cursor = index + 1;
        const entry = this.received[index] as { kind: 'json'; message: ServerMessage };
        return entry.message as Extract<ServerMessage, { type: T }>;
      }
      if (this.closeCode !== undefined) {
        throw new Error(`connection closed (${this.closeCode}) while waiting for ${type}`);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`timeout waiting for ${type}; got ${JSON.stringify(this.messages())}`);
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  async waitClose(timeoutMs = 2000): Promise<number> {
    return Promise.race([
      this.closed,
      new Promise<number>((_, reject) =>
        setTimeout(() => reject(new Error('timeout waiting for close')), timeoutMs),
      ),
    ]);
  }

  close(): void {
    this.ws.close(1000);
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
