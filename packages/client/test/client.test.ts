import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLOSE_CODES,
  DEFAULT_LIMITS,
  pcm16ToBytes,
  type ClientMessage,
  type ServerMessage,
} from '@guineaipig/protocol';
import {
  GuineaPigClient,
  RENEW_DETAIL,
  type ClientEvents,
  type WebSocketLike,
} from '../src/index.js';

/** Falešný WebSocket ovládaný testem. */
class FakeSocket implements WebSocketLike {
  binaryType: BinaryType = 'blob';
  readyState = 0;
  onopen: WebSocketLike['onopen'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onerror: WebSocketLike['onerror'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  readonly sent: Array<ClientMessage | Uint8Array> = [];
  closedWith: number | undefined;

  constructor(readonly url: string) {}

  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    if (typeof data === 'string') this.sent.push(JSON.parse(data) as ClientMessage);
    else if (ArrayBuffer.isView(data)) {
      this.sent.push(
        new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)),
      );
    }
  }

  close(code?: number): void {
    this.closedWith = code;
    this.readyState = 3;
  }

  // ---- ovládání z testu ----
  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }

  receive(message: ServerMessage): void {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent);
  }

  receiveBinary(bytes: Uint8Array): void {
    this.onmessage?.({ data: bytes.buffer.slice(0) } as MessageEvent);
  }

  drop(code: number, reason = ''): void {
    this.readyState = 3;
    this.onclose?.({ code, reason } as CloseEvent);
  }

  json(): ClientMessage[] {
    return this.sent.filter((s): s is ClientMessage => !(s instanceof Uint8Array));
  }

  binary(): Uint8Array[] {
    return this.sent.filter((s): s is Uint8Array => s instanceof Uint8Array);
  }
}

const welcome = (overrides: Partial<typeof DEFAULT_LIMITS> = {}): ServerMessage => ({
  type: 'welcome',
  protocol: 1,
  sessionId: 's1',
  mode: 'mock',
  serverVersion: 'test',
  audio: { format: 'pcm_s16le', sampleRate: 16000, channels: 1 },
  limits: { ...DEFAULT_LIMITS, ...overrides },
});

let sockets: FakeSocket[];
let tokens: number;

function makeClient(getToken?: () => Promise<string | undefined>) {
  return new GuineaPigClient({
    url: 'ws://test/ws',
    clientId: 'sim-1',
    clientVersion: 'test',
    getToken:
      getToken ??
      (() => {
        tokens++;
        return Promise.resolve(`token-${tokens}`);
      }),
    createWebSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    random: () => 1,
  });
}

function record<K extends keyof ClientEvents>(client: GuineaPigClient, event: K) {
  const events: ClientEvents[K][] = [];
  client.on(event, (e) => events.push(e));
  return events;
}

async function connected(client: GuineaPigClient, limits: Partial<typeof DEFAULT_LIMITS> = {}) {
  client.connect();
  await vi.advanceTimersByTimeAsync(0);
  const socket = sockets.at(-1)!;
  socket.open();
  socket.receive(welcome(limits));
  return socket;
}

beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  tokens = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('connection', () => {
  it('sends hello with a fresh token and becomes connected on welcome', async () => {
    const client = makeClient();
    const states = record(client, 'connection');
    const socket = await connected(client);
    expect(socket.json()[0]).toEqual({
      type: 'hello',
      protocol: 1,
      client: { kind: 'simulator', id: 'sim-1', version: 'test' },
      token: 'token-1',
    });
    expect(states.map((s) => s.state)).toEqual(['connecting', 'connected']);
    expect(client.isReady).toBe(true);
    expect(client.mode).toBe('mock');
  });

  it('omits the token when none is available', async () => {
    const client = makeClient(() => Promise.resolve(undefined));
    const socket = await connected(client);
    expect(socket.json()[0]).not.toHaveProperty('token');
  });

  it('reconnects with exponential backoff and a new token after a drop', async () => {
    const client = makeClient();
    const states = record(client, 'connection');
    const socket = await connected(client);
    socket.drop(1006);
    expect(client.connection).toBe('reconnecting');
    expect(states.at(-1)?.retryInMs).toBe(500);
    await vi.advanceTimersByTimeAsync(499);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);
    // Druhý pokus selže hned: prodleva se zdvojnásobí.
    sockets[1]!.drop(1006);
    expect(states.at(-1)?.retryInMs).toBe(1000);
    await vi.advanceTimersByTimeAsync(1000);
    const third = sockets[2]!;
    third.open();
    expect(third.json()[0]).toMatchObject({ type: 'hello', token: 'token-3' });
    third.receive(welcome());
    expect(client.connection).toBe('connected');
    // Po úspěšném welcome se počítadlo nuluje.
    third.drop(1001);
    expect(states.at(-1)?.retryInMs).toBe(500);
  });

  it('retries a token fetch failure', async () => {
    let calls = 0;
    const client = makeClient(() => {
      calls++;
      return calls === 1 ? Promise.reject(new Error('offline')) : Promise.resolve('ok');
    });
    const states = record(client, 'connection');
    client.connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toMatchObject({ state: 'reconnecting', detail: 'token: offline' });
    await vi.advanceTimersByTimeAsync(500);
    expect(sockets).toHaveLength(1);
  });

  it('gives up after repeated unauthorized closes', async () => {
    const client = makeClient();
    const socket = await connected(client);
    socket.drop(CLOSE_CODES.unauthorized);
    expect(client.connection).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(500);
    sockets[1]!.drop(CLOSE_CODES.unauthorized);
    expect(client.connection).toBe('failed');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(2);
  });

  it('does not reconnect after unsupported protocol', async () => {
    const client = makeClient();
    const socket = await connected(client);
    socket.drop(CLOSE_CODES.unsupportedProtocol);
    expect(client.connection).toBe('failed');
  });

  it('goes to standby after 4005 and reconnects only on connect()', async () => {
    const client = makeClient();
    const states = record(client, 'connection');
    const socket = await connected(client);
    socket.drop(CLOSE_CODES.standby);
    expect(client.connection).toBe('standby');
    expect(states.at(-1)).toMatchObject({ state: 'standby' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
    client.connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    expect(sockets[1]!.json()[0]).toMatchObject({ type: 'hello', token: 'token-2' });
    sockets[1]!.receive(welcome());
    expect(client.connection).toBe('connected');
  });

  it('renews the connection right away after 4006', async () => {
    const client = makeClient();
    const states = record(client, 'connection');
    const socket = await connected(client);
    socket.drop(CLOSE_CODES.renew);
    expect(states.at(-1)).toMatchObject({ state: 'connecting', detail: RENEW_DETAIL });
    expect(states.map((e) => e.state)).not.toContain('reconnecting');
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(2);
  });

  it('connect() while connecting does not open a second socket', async () => {
    let release: (token: string) => void = () => {};
    const client = makeClient(() => new Promise((resolve) => (release = resolve)));
    client.connect();
    client.connect();
    release('t');
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    client.connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
  });

  it('a stale connection attempt is dropped after disconnect and connect', async () => {
    const releases: Array<(token: string) => void> = [];
    const client = makeClient(() => new Promise((resolve) => releases.push(resolve)));
    client.connect();
    client.disconnect();
    client.connect();
    releases.forEach((release) => release('t'));
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
  });

  it('disconnect stops reconnecting', async () => {
    const client = makeClient();
    const socket = await connected(client);
    client.disconnect();
    expect(socket.closedWith).toBe(1000);
    expect(client.connection).toBe('disconnected');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
  });

  it('simulated connection loss triggers a reconnect', async () => {
    const client = makeClient();
    const socket = await connected(client);
    client.simulateConnectionLoss();
    expect(socket.closedWith).toBe(3000);
    expect(client.connection).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(500);
    expect(sockets).toHaveLength(2);
  });
});

describe('ping / pong', () => {
  it('answers server pings', async () => {
    const client = makeClient();
    const socket = await connected(client);
    socket.receive({ type: 'ping', id: 4, t: 99 });
    expect(socket.json().at(-1)).toEqual({ type: 'pong', id: 4, t: 99 });
  });

  it('pings right after welcome and then periodically, reporting RTT', async () => {
    const client = makeClient();
    const rtts = record(client, 'rtt');
    const socket = await connected(client, { pingIntervalMs: 1000 });
    const first = socket.json().at(-1) as { type: string; id: number; t: number };
    expect(first).toMatchObject({ type: 'ping', id: 0 });
    await vi.advanceTimersByTimeAsync(40);
    socket.receive({ type: 'pong', id: 0, t: first.t });
    expect(rtts).toEqual([{ ms: 40 }]);
    await vi.advanceTimersByTimeAsync(960);
    expect(socket.json().at(-1)).toMatchObject({ type: 'ping', id: 1 });
    // Pong k jinému id se ignoruje.
    socket.receive({ type: 'pong', id: 99, t: 0 });
    expect(rtts).toHaveLength(1);
  });

  it('treats a missing pong as a dead connection and reconnects', async () => {
    const client = makeClient();
    const socket = await connected(client, { pingIntervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(client.connection).toBe('connected');
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.closedWith).toBe(3001);
    expect(client.connection).toBe('reconnecting');
  });
});

describe('exchange', () => {
  it('runs an exchange and forwards response audio', async () => {
    const client = makeClient();
    const events = record(client, 'exchange');
    const audio = record(client, 'audio');
    const socket = await connected(client);

    const id = client.startUtterance('ptt')!;
    expect(client.exchange).toEqual({ state: 'listening', exchangeId: id });
    expect(client.sendAudio(new Int16Array(3200).fill(5))).toBe(true);
    // 200 ms audia v rámcích po 100 ms.
    expect(socket.binary().map((b) => b.byteLength)).toEqual([3200, 3200]);
    client.endUtterance();
    expect(client.exchange.state).toBe('processing');
    expect(socket.json().at(-1)).toEqual({ type: 'audio_end', exchangeId: id, reason: 'released' });

    socket.receive({ type: 'transcript', exchangeId: id, text: 'Ahoj' });
    socket.receive({ type: 'response_start', exchangeId: id, text: 'Kvík' });
    expect(client.exchange.state).toBe('responding');
    await vi.advanceTimersByTimeAsync(120);
    socket.receiveBinary(pcm16ToBytes(Int16Array.from([1, 2, 3])));
    socket.receive({
      type: 'response_end',
      exchangeId: id,
      reason: 'completed',
      metrics: { totalMs: 9 },
    });

    expect(audio).toHaveLength(1);
    expect(Array.from(audio[0]!.pcm)).toEqual([1, 2, 3]);
    expect(events.map((e) => e.type)).toEqual([
      'started',
      'audio_ended',
      'transcript',
      'response_start',
      'ended',
    ]);
    expect(events.at(-1)).toMatchObject({
      reason: 'completed',
      metrics: { totalMs: 9 },
      clientFirstAudioMs: 120,
    });
    expect(client.exchange.state).toBe('idle');
  });

  it('cancel stops immediately and drops audio that is still in flight', async () => {
    const client = makeClient();
    const audio = record(client, 'audio');
    const events = record(client, 'exchange');
    const socket = await connected(client);
    const id = client.startUtterance('button')!;
    client.sendAudio(new Int16Array(8000));
    client.endUtterance();
    socket.receive({ type: 'response_start', exchangeId: id, text: 'Kvík' });
    client.cancel('button');
    expect(socket.json().at(-1)).toEqual({ type: 'cancel', exchangeId: id, reason: 'button' });
    expect(client.exchange.state).toBe('idle');
    socket.receiveBinary(new Uint8Array(3200));
    socket.receive({ type: 'response_end', exchangeId: id, reason: 'cancelled' });
    expect(audio).toHaveLength(0);
    expect(events.filter((e) => e.type === 'ended')).toHaveLength(1);
  });

  it('ignores audio and messages from a superseded exchange', async () => {
    const client = makeClient();
    const audio = record(client, 'audio');
    const socket = await connected(client);
    const first = client.startUtterance('ptt')!;
    client.endUtterance();
    const second = client.startUtterance('ptt')!;
    expect(second).not.toBe(first);
    socket.receive({ type: 'response_start', exchangeId: first, text: 'old' });
    socket.receiveBinary(new Uint8Array(4));
    expect(audio).toHaveLength(0);
    expect(client.exchange).toEqual({ state: 'listening', exchangeId: second });
  });

  it('ends the utterance itself at maxUtteranceMs', async () => {
    const client = makeClient();
    const socket = await connected(client, { maxUtteranceMs: 300 });
    client.startUtterance('ptt');
    expect(client.sendAudio(new Int16Array(3200))).toBe(true);
    expect(client.sendAudio(new Int16Array(3200))).toBe(false);
    const sentBytes = socket.binary().reduce((s, b) => s + b.byteLength, 0);
    expect(sentBytes).toBe(9600);
    expect(socket.json().at(-1)).toMatchObject({ type: 'audio_end', reason: 'max_length' });
    expect(client.sendAudio(new Int16Array(10))).toBe(false);
  });

  it('marks simulated triggers', async () => {
    const client = makeClient();
    const socket = await connected(client);
    client.startUtterance('wake_word', true);
    expect(socket.json().at(-1)).toMatchObject({
      type: 'audio_start',
      trigger: 'wake_word',
      simulated: true,
    });
  });

  it('ends a running exchange locally when the connection drops', async () => {
    const client = makeClient();
    const events = record(client, 'exchange');
    const socket = await connected(client);
    const id = client.startUtterance('ptt')!;
    socket.drop(1006);
    expect(events.at(-1)).toEqual({ type: 'ended', exchangeId: id, reason: 'connection_lost' });
    expect(client.exchange.state).toBe('idle');
    expect(client.startUtterance('ptt')).toBeUndefined();
  });

  it('reports server errors and invalid server messages', async () => {
    const client = makeClient();
    const events = record(client, 'exchange');
    const socket = await connected(client);
    socket.receive({
      type: 'error',
      code: 'rate_limited',
      message: 'x',
      fatal: false,
      exchangeId: 'a',
    });
    socket.onmessage?.({ data: '{"type":"nonsense"}' } as MessageEvent);
    expect(events.map((e) => (e.type === 'error' ? e.error.code : e.type))).toEqual([
      'rate_limited',
      'invalid_message',
    ]);
  });

  it('refuses to start an utterance when not connected', () => {
    const client = makeClient();
    expect(client.startUtterance('ptt')).toBeUndefined();
    expect(client.sendAudio(new Int16Array(10))).toBe(false);
  });
});
