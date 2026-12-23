import { afterEach, describe, expect, it } from 'vitest';
import { CLOSE_CODES, createToken, type BackendStatus } from '@guineaipig/protocol';
import { MAX_AHEAD_MS } from '../src/playout.js';
import { ProviderError, sleep, type ChatTurn, type Providers } from '../src/providers/types.js';
import type { RunningServer } from '../src/server.js';
import {
  delay,
  settingsWith,
  start,
  testConfig,
  TestClient,
  TEST_SECRET,
  ZUZKA,
} from './helpers.js';

let server: RunningServer | undefined;
const clients: TestClient[] = [];

async function setup(...args: Parameters<typeof start>): Promise<RunningServer> {
  server = await start(...args);
  return server;
}

async function ready(options: Parameters<typeof TestClient.ready>[1] = {}): Promise<TestClient> {
  const client = await TestClient.ready(server!.port, options);
  clients.push(client);
  return client;
}

async function connect(): Promise<TestClient> {
  const client = await TestClient.connect(server!.port);
  clients.push(client);
  return client;
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await server?.close();
  server = undefined;
});

describe('HTTP', () => {
  it('serves /healthz', async () => {
    const s = await setup();
    const res = await fetch(`http://127.0.0.1:${s.port}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok', mode: 'mock', authRequired: false });
  });

  it('returns 404 for unknown paths and WebSocket paths', async () => {
    const s = await setup();
    expect((await fetch(`http://127.0.0.1:${s.port}/nope`)).status).toBe(404);
    await expect(TestClient.connect(s.port).then(() => undefined)).resolves.toBeUndefined();
    const bad = new WebSocket(`ws://127.0.0.1:${s.port}/other`);
    const code = await new Promise<number>((resolve) => {
      bad.onerror = () => resolve(-1);
      bad.onclose = (e) => resolve(e.code);
    });
    expect(code).not.toBe(1000);
  });

  it('rejects browser origins that are not allowed', async () => {
    const s = await setup({ allowedOrigins: ['https://morce.example'] });
    await expect(TestClient.connect(s.port, { origin: 'https://evil.example' })).rejects.toThrow(
      /403/,
    );
    const ok = await TestClient.connect(s.port, { origin: 'https://morce.example' });
    clients.push(ok);
    const device = await TestClient.connect(s.port);
    clients.push(device);
  });
});

describe('handshake', () => {
  it('answers hello with welcome', async () => {
    await setup();
    const client = await connect();
    client.hello();
    const welcome = await client.next('welcome');
    expect(welcome).toMatchObject({
      protocol: 1,
      mode: 'mock',
      audio: { format: 'pcm_s16le', sampleRate: 16000, channels: 1 },
      limits: { maxUtteranceMs: 15000, pingIntervalMs: 15000 },
    });
  });

  it('closes when a message arrives before hello', async () => {
    await setup();
    const client = await connect();
    client.send({ type: 'ping', id: 1, t: 1 });
    const error = await client.next('error');
    expect(error).toMatchObject({ code: 'invalid_message', fatal: true });
    expect(await client.waitClose()).toBe(CLOSE_CODES.protocolError);
  });

  it('closes on invalid JSON before hello', async () => {
    await setup();
    const client = await connect();
    client.send('{not json');
    expect(await client.waitClose()).toBe(CLOSE_CODES.protocolError);
  });

  it('closes on a binary frame before hello', async () => {
    await setup();
    const client = await connect();
    client.sendBinary(new Uint8Array(4));
    expect(await client.waitClose()).toBe(CLOSE_CODES.protocolError);
  });

  it('closes when hello does not arrive in time', async () => {
    await setup({}, { helloTimeoutMs: 100 });
    const client = await connect();
    const error = await client.next('error');
    expect(error).toMatchObject({ code: 'hello_timeout', fatal: true });
    expect(await client.waitClose()).toBe(CLOSE_CODES.helloTimeout);
  });

  it('rejects an unsupported protocol version', async () => {
    await setup();
    const client = await connect();
    client.hello({ protocol: 2 });
    expect(await client.next('error')).toMatchObject({ code: 'unsupported_protocol', fatal: true });
    expect(await client.waitClose()).toBe(CLOSE_CODES.unsupportedProtocol);
  });

  it('reports a duplicate hello without closing', async () => {
    await setup();
    const client = await ready();
    client.hello();
    expect(await client.next('error')).toMatchObject({ code: 'invalid_message', fatal: false });
    client.send({ type: 'ping', id: 5, t: 10 });
    expect(await client.next('pong')).toMatchObject({ id: 5, t: 10 });
  });
});

describe('authentication', () => {
  it('requires a token when a secret is configured', async () => {
    await setup({ tokenSecret: TEST_SECRET });
    const client = await connect();
    client.hello();
    expect(await client.next('error')).toMatchObject({ code: 'unauthorized', fatal: true });
    expect(await client.waitClose()).toBe(CLOSE_CODES.unauthorized);
  });

  it('accepts a valid token', async () => {
    await setup({ tokenSecret: TEST_SECRET });
    const { token } = await createToken('simulator', 'web', TEST_SECRET);
    await ready({ token });
  });

  it('rejects a token signed with another secret', async () => {
    await setup({ tokenSecret: TEST_SECRET });
    const { token } = await createToken('simulator', 'web', 'x'.repeat(40));
    const client = await connect();
    client.hello({ token });
    expect(await client.next('error')).toMatchObject({ code: 'unauthorized' });
    expect(await client.waitClose()).toBe(CLOSE_CODES.unauthorized);
  });

  it('rejects an expired token', async () => {
    await setup({ tokenSecret: TEST_SECRET });
    const old = Math.floor(Date.now() / 1000) - 3600;
    const { token } = await createToken('simulator', 'web', TEST_SECRET, 600, old);
    const client = await connect();
    client.hello({ token });
    expect((await client.next('error')).message).toContain('expired');
  });

  it('rejects a simulator token used by a device', async () => {
    await setup({ tokenSecret: TEST_SECRET });
    const { token } = await createToken('simulator', 'web', TEST_SECRET);
    const client = await connect();
    client.hello({ token, kind: 'device' });
    expect(await client.next('error')).toMatchObject({ code: 'unauthorized' });
  });
});

describe('/status', () => {
  async function status(port: number, token?: string): Promise<Response> {
    return fetch(`http://127.0.0.1:${port}/status`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  }

  it('reports limits, usage and clients without transcripts', async () => {
    const s = await setup();
    const client = await ready({ id: 'status-client' });
    client.utterance('s1', 1000);
    await client.next('response_end');
    client.utterance('s2', 800, 0);
    expect(await client.next('response_end')).toMatchObject({ reason: 'error' });

    const res = await status(s.port);
    expect(res.status).toBe(200);
    const body = (await res.json()) as BackendStatus;
    expect(body).toMatchObject({
      mode: 'mock',
      authRequired: false,
      dailyExchangeLimit: 1000,
      connection: { idleDisconnectMs: 0, maxConnectionMs: 0 },
      providers: { stt: 'mock-stt', llm: 'mock-llm', tts: 'mock-tts' },
      today: {
        budgetUsed: 2,
        completed: 1,
        errors: 1,
        cancelled: 0,
        errorsByCode: { no_speech: 1 },
      },
    });
    expect(body.limits.maxUtteranceMs).toBe(15_000);
    expect(body.today.audioInS).toBeCloseTo(1.8, 1);
    expect(body.today.audioOutS).toBeGreaterThan(0);
    expect(body.clients).toEqual([
      expect.objectContaining({ id: 'status-client', kind: 'simulator', connected: true }),
    ]);
    expect(JSON.stringify(body)).not.toContain('zkušební');

    client.close();
    await delay(50);
    const after = (await (await status(s.port)).json()) as BackendStatus;
    expect(after.clients[0]?.connected).toBe(false);
  });

  it('requires an admin token when auth is on', async () => {
    const s = await setup({ tokenSecret: TEST_SECRET });
    expect((await status(s.port)).status).toBe(401);
    const simulator = await createToken('simulator', 'web', TEST_SECRET);
    expect((await status(s.port, simulator.token)).status).toBe(401);
    const forged = await createToken('admin', 'web-admin', 'x'.repeat(40));
    expect((await status(s.port, forged.token)).status).toBe(401);
    const admin = await createToken('admin', 'web-admin', TEST_SECRET, 60);
    const res = await status(s.port, admin.token);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('does not accept an admin token on the WebSocket', async () => {
    await setup({ tokenSecret: TEST_SECRET });
    const { token } = await createToken('admin', 'web-admin', TEST_SECRET, 60);
    const client = await connect();
    client.hello({ token });
    expect(await client.next('error')).toMatchObject({ code: 'unauthorized' });
    expect(await client.waitClose()).toBe(CLOSE_CODES.unauthorized);
  });
});

describe('exchange', () => {
  it('runs a full exchange in mock mode', async () => {
    await setup();
    const client = await ready();
    client.utterance('a1', 1000);
    const transcript = await client.next('transcript');
    expect(transcript.exchangeId).toBe('a1');
    expect(transcript.text.length).toBeGreaterThan(0);
    // Odpověď po částech: začátek v response_start, celé znění v response_end.
    const start = await client.next('response_start');
    expect(start.text).toContain('Kvík');
    expect(start.text).not.toContain('zkušební');
    const end = await client.next('response_end');
    expect(end).toMatchObject({ exchangeId: 'a1', reason: 'completed' });
    expect(end.text).toContain('zkušební');
    expect(end.text?.startsWith(start.text)).toBe(true);
    expect(end.metrics?.totalMs).toBeGreaterThanOrEqual(0);
    expect(end.metrics?.responseAudioMs).toBeGreaterThan(0);
    expect(client.binaryBytes()).toBeGreaterThan(0);
    expect(client.binaryBytes() % 2).toBe(0);
    // Binární rámce přišly až po response_start a před response_end.
    const kinds = client.received.map((r) => (r.kind === 'json' ? r.message.type : 'binary'));
    const firstBinary = kinds.indexOf('binary');
    expect(firstBinary).toBeGreaterThan(kinds.indexOf('response_start'));
    expect(kinds.lastIndexOf('binary')).toBeLessThan(kinds.indexOf('response_end'));
  });

  it('sends exactly one response_end per exchange across several exchanges', async () => {
    await setup();
    const client = await ready();
    for (const id of ['x1', 'x2', 'x3']) {
      client.utterance(id, 600);
      await client.next('response_end');
    }
    const ends = client.messages().filter((m) => m.type === 'response_end');
    expect(ends.map((m) => m.exchangeId)).toEqual(['x1', 'x2', 'x3']);
  });

  it('reports no_speech for silence', async () => {
    await setup();
    const client = await ready();
    client.utterance('quiet', 800, 0);
    expect(await client.next('transcript')).toMatchObject({ text: '' });
    expect(await client.next('error')).toMatchObject({ code: 'no_speech', exchangeId: 'quiet' });
    expect(await client.next('response_end')).toMatchObject({ reason: 'error' });
  });

  it('answers a command with a local sound instead of LLM and TTS', async () => {
    let chatCalls = 0;
    let ttsCalls = 0;
    const history: ChatTurn[][] = [];
    await setup(
      {},
      {},
      {
        stt: { name: 'stt', transcribe: () => Promise.resolve('Morčátko, zapískej!') },
        chat: {
          name: 'chat',
          reply: (input) => {
            chatCalls++;
            history.push([...input.history]);
            return Promise.resolve('Kvík!');
          },
        },
        tts: {
          name: 'tts',
          // eslint-disable-next-line require-yield
          async *synthesize() {
            ttsCalls++;
          },
        },
      },
    );
    const client = await ready({ id: 'cmd-client' });
    client.utterance('c1', 800);
    expect(await client.next('transcript')).toMatchObject({ text: 'Morčátko, zapískej!' });
    expect(await client.next('play_local_sound')).toEqual({
      type: 'play_local_sound',
      exchangeId: 'c1',
      sound: 'squeak',
    });
    const end = await client.next('response_end');
    expect(end).toMatchObject({ exchangeId: 'c1', reason: 'completed' });
    expect(end.metrics?.llmMs).toBeUndefined();
    expect(end.metrics?.totalMs).toBeGreaterThanOrEqual(0);
    expect(client.messages().some((m) => m.type === 'response_start')).toBe(false);
    expect(client.binaryBytes()).toBe(0);
    expect(chatCalls).toBe(0);
    expect(ttsCalls).toBe(0);
    // Příkaz zůstane v kontextu další konverzace.
    client.utterance('c2', 800);
    await client.next('response_end');
    expect(chatCalls).toBe(0); // i druhá promluva je příkaz (stejný mock STT)
    expect(history).toEqual([]);
  });

  it('answers a volume command with the new volume and a confirming sound', async () => {
    await setup(
      {},
      {},
      {
        stt: { name: 'stt', transcribe: () => Promise.resolve('Morče, hlasitost osm.') },
        chat: { name: 'chat', reply: () => Promise.reject(new Error('LLM must not be called')) },
        tts: {
          name: 'tts',
          // eslint-disable-next-line require-yield
          async *synthesize() {
            throw new Error('TTS must not be called');
          },
        },
      },
    );
    const client = await ready({ id: 'volume-client' });
    client.utterance('v1', 800);
    expect(await client.next('play_local_sound')).toEqual({
      type: 'play_local_sound',
      exchangeId: 'v1',
      sound: 'squeak',
      volume: 8,
    });
    expect(await client.next('response_end')).toMatchObject({ reason: 'completed' });
  });

  it('rejects a too short utterance', async () => {
    await setup();
    const client = await ready();
    client.utterance('short', 100);
    expect(await client.next('error')).toMatchObject({ code: 'audio_too_short' });
    expect(await client.next('response_end')).toMatchObject({
      exchangeId: 'short',
      reason: 'error',
    });
  });

  it('rejects a too long utterance', async () => {
    await setup({}, { maxUtteranceMs: 1000 });
    const client = await ready();
    client.send({ type: 'audio_start', exchangeId: 'long', trigger: 'button' });
    client.audio(2000);
    expect(await client.next('error')).toMatchObject({ code: 'audio_too_long' });
    expect(await client.next('response_end')).toMatchObject({
      exchangeId: 'long',
      reason: 'error',
    });
    // Další rámce téže promluvy už jsou mimo nahrávání.
    expect(await client.next('error')).toMatchObject({ code: 'unexpected_audio' });
  });

  it('times out when audio stops arriving', async () => {
    await setup({}, { audioIdleTimeoutMs: 150 });
    const client = await ready();
    client.send({ type: 'audio_start', exchangeId: 'idle', trigger: 'button' });
    client.audio(200);
    expect(await client.next('error')).toMatchObject({ code: 'timeout', exchangeId: 'idle' });
    expect(await client.next('response_end')).toMatchObject({ reason: 'error' });
  });

  it('times out when processing takes too long and aborts the provider', async () => {
    let aborted = false;
    const slowStt: Providers['stt'] = {
      name: 'slow',
      async transcribe(_audio, { signal }) {
        try {
          await sleep(5000, signal);
        } catch (e) {
          aborted = true;
          throw e;
        }
        return 'never';
      },
    };
    await setup({}, { processingTimeoutMs: 150 }, { stt: slowStt });
    const client = await ready();
    client.utterance('slow', 500);
    expect(await client.next('error')).toMatchObject({ code: 'timeout', exchangeId: 'slow' });
    expect(await client.next('response_end')).toMatchObject({ reason: 'error' });
    await delay(20);
    expect(aborted).toBe(true);
  });

  it('cancels during processing', async () => {
    let aborted = false;
    const slowChat: Providers['chat'] = {
      name: 'slow',
      async reply(_input, { signal }) {
        try {
          await sleep(5000, signal);
        } catch (e) {
          aborted = true;
          throw e;
        }
        return 'never';
      },
    };
    await setup({}, {}, { chat: slowChat });
    const client = await ready();
    client.utterance('c1', 500);
    await client.next('transcript');
    client.send({ type: 'cancel', exchangeId: 'c1', reason: 'button' });
    expect(await client.next('response_end')).toMatchObject({
      exchangeId: 'c1',
      reason: 'cancelled',
    });
    await delay(50);
    expect(aborted).toBe(true);
    expect(client.messages().some((m) => m.type === 'response_start')).toBe(false);
    expect(client.messages().some((m) => m.type === 'error')).toBe(false);
  });

  it('cancels during the spoken response and stops sending audio', async () => {
    const endlessTts: Providers['tts'] = {
      name: 'endless',
      async *synthesize(_text, { signal }) {
        for (;;) {
          yield new Int16Array(1600).fill(1000);
          await sleep(20, signal);
        }
      },
    };
    await setup({}, {}, { tts: endlessTts });
    const client = await ready();
    client.utterance('c2', 500);
    await client.next('response_start');
    await delay(100);
    client.send({ type: 'cancel', exchangeId: 'c2', reason: 'button' });
    expect(await client.next('response_end')).toMatchObject({ reason: 'cancelled' });
    const bytesAtCancel = client.binaryBytes();
    await delay(150);
    expect(client.binaryBytes()).toBe(bytesAtCancel);
  });

  it('ignores cancel for an unknown exchange', async () => {
    await setup();
    const client = await ready();
    client.send({ type: 'cancel', exchangeId: 'nothing', reason: 'user' });
    client.send({ type: 'ping', id: 1, t: 1 });
    await client.next('pong');
    expect(client.messages().filter((m) => m.type === 'error')).toEqual([]);
  });

  it('a new audio_start cancels the running exchange', async () => {
    const slowStt: Providers['stt'] = {
      name: 'slow-once',
      async transcribe(_audio, { signal }) {
        await sleep(300, signal);
        return 'Ahoj';
      },
    };
    await setup({}, {}, { stt: slowStt });
    const client = await ready();
    client.utterance('old', 500);
    await delay(50);
    client.utterance('new', 500);
    const first = await client.next('response_end');
    expect(first).toMatchObject({ exchangeId: 'old', reason: 'cancelled' });
    const second = await client.next('response_end');
    expect(second).toMatchObject({ exchangeId: 'new', reason: 'completed' });
  });

  it('reports audio_end for an unknown exchange', async () => {
    await setup();
    const client = await ready();
    client.send({ type: 'audio_end', exchangeId: 'ghost', reason: 'released' });
    expect(await client.next('error')).toMatchObject({
      code: 'unknown_exchange',
      exchangeId: 'ghost',
      fatal: false,
    });
    expect(client.messages().some((m) => m.type === 'response_end')).toBe(false);
  });

  it('reports unexpected audio once', async () => {
    await setup();
    const client = await ready();
    client.audio(300);
    client.send({ type: 'ping', id: 9, t: 9 });
    await client.next('pong');
    const errors = client.messages().filter((m) => m.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: 'unexpected_audio' });
  });

  it('rejects odd-length and oversized audio frames without closing', async () => {
    await setup();
    const client = await ready();
    client.send({ type: 'audio_start', exchangeId: 'odd', trigger: 'button' });
    client.sendBinary(new Uint8Array(3));
    expect(await client.next('error')).toMatchObject({ code: 'invalid_message' });
    client.sendBinary(new Uint8Array(20_000));
    expect(await client.next('error')).toMatchObject({ code: 'invalid_message' });
    client.audio(500);
    client.send({ type: 'audio_end', exchangeId: 'odd', reason: 'released' });
    expect(await client.next('response_end')).toMatchObject({ reason: 'completed' });
  });

  it('sends a long response only as fast as the toy can queue it', async () => {
    const seconds = 22;
    await setup(
      {},
      {},
      {
        chat: { name: 'chat', reply: () => Promise.resolve('Dlouhé vyprávění.') },
        tts: {
          name: 'fast',
          async *synthesize() {
            for (let i = 0; i < seconds; i++) yield new Int16Array(16_000);
            await Promise.resolve();
          },
        },
      },
    );
    const client = await ready();
    client.utterance('long', 500);
    await client.next('response_start');
    await client.waitFor(() => client.binaryBytes() >= MAX_AHEAD_MS * 32);
    await delay(300);
    // Zařízení má místo na 32 s a přebytek zahodí.
    expect(client.binaryBytes()).toBeLessThan(22_000 * 32);
    const end = await client.next('response_end', 4_000);
    expect(end).toMatchObject({ reason: 'completed', metrics: { responseAudioMs: 22_000 } });
    expect(client.binaryBytes()).toBe(22_000 * 32);
  });

  it('truncates responses longer than maxResponseMs', async () => {
    await setup({}, { maxResponseMs: 500 });
    const client = await ready();
    client.utterance('trunc', 500);
    const end = await client.next('response_end');
    expect(end.reason).toBe('completed');
    expect(end.metrics?.responseAudioMs).toBe(500);
    expect(client.binaryBytes()).toBe(16000);
  });
});

describe('provider failures', () => {
  const failing = (code: 'stt' | 'llm' | 'tts', asProviderError: boolean) => {
    const boom = () =>
      asProviderError ? new ProviderError(`${code}_failed`, 'boom') : new Error('raw boom');
    if (code === 'stt') {
      return { stt: { name: 'x', transcribe: () => Promise.reject(boom()) } };
    }
    if (code === 'llm') return { chat: { name: 'x', reply: () => Promise.reject(boom()) } };
    return {
      tts: {
        name: 'x',
        // eslint-disable-next-line require-yield
        async *synthesize(): AsyncIterable<Int16Array> {
          throw boom();
        },
      },
    };
  };

  it.each([
    ['stt', true],
    ['llm', true],
    ['tts', true],
    ['stt', false],
    ['llm', false],
    ['tts', false],
  ] as const)(
    '%s failure (ProviderError: %s) ends the exchange with an error',
    async (stage, pe) => {
      await setup({}, {}, failing(stage, pe));
      const client = await ready();
      client.utterance('f', 500);
      expect(await client.next('error')).toMatchObject({
        code: `${stage}_failed`,
        exchangeId: 'f',
      });
      expect(await client.next('response_end')).toMatchObject({ exchangeId: 'f', reason: 'error' });
      // Spojení zůstává použitelné.
      client.send({ type: 'ping', id: 2, t: 2 });
      await client.next('pong');
    },
  );
});

describe('limits', () => {
  it('rate-limits exchanges per client', async () => {
    await setup({}, { maxExchangesPerMinute: 2 });
    const client = await ready();
    client.utterance('r1', 400);
    await client.next('response_end');
    client.utterance('r2', 400);
    await client.next('response_end');
    client.send({ type: 'audio_start', exchangeId: 'r3', trigger: 'ptt' });
    expect(await client.next('error')).toMatchObject({ code: 'rate_limited', exchangeId: 'r3' });
    expect(await client.next('response_end')).toMatchObject({ exchangeId: 'r3', reason: 'error' });
  });

  it('enforces the daily exchange limit for the whole backend', async () => {
    await setup({ dailyExchangeLimit: 1 });
    const a = await ready({ id: 'a' });
    a.utterance('d1', 400);
    expect(await a.next('response_end')).toMatchObject({ reason: 'completed' });
    const b = await ready({ id: 'b' });
    b.send({ type: 'audio_start', exchangeId: 'd2', trigger: 'ptt' });
    expect(await b.next('error')).toMatchObject({ code: 'daily_limit_reached' });
    expect(await b.next('response_end')).toMatchObject({ reason: 'error' });
  });

  it('reports invalid and oversized JSON without closing', async () => {
    await setup();
    const client = await ready();
    client.send('{"type":"dance"}');
    expect(await client.next('error')).toMatchObject({ code: 'invalid_message', fatal: false });
    client.send(JSON.stringify({ type: 'ping', id: 1, t: 1, pad: 'x'.repeat(9000) }));
    expect(await client.next('error')).toMatchObject({ code: 'invalid_message' });
    client.send({ type: 'ping', id: 3, t: 3 });
    expect(await client.next('pong')).toMatchObject({ id: 3 });
  });
});

describe('keep-alive and context', () => {
  it('sends ping periodically and answers ping with pong', async () => {
    await setup({}, { pingIntervalMs: 50 });
    const client = await ready();
    const ping = await client.next('ping');
    expect(ping.id).toBe(0);
    client.send({ type: 'pong', id: ping.id, t: ping.t });
    client.send({ type: 'ping', id: 42, t: 123.5 });
    expect(await client.next('pong')).toMatchObject({ id: 42, t: 123.5 });
  });

  it('closes an idle connection', async () => {
    await setup({}, { pingIntervalMs: 30, connectionTimeoutMs: 80 });
    const client = await ready();
    expect(await client.waitClose()).toBe(CLOSE_CODES.idleTimeout);
  });

  it('goes to standby (4005) after a quiet period without exchanges', async () => {
    await setup({ connection: { idleDisconnectMs: 100, maxConnectionMs: 0 } });
    const client = await ready();
    expect(await client.waitClose()).toBe(CLOSE_CODES.standby);
  });

  it('waits for the running exchange before standby or renewal', async () => {
    const slowChat: Providers['chat'] = {
      name: 'slow',
      async reply(_input, { signal }) {
        await sleep(300, signal);
        return 'pomalá odpověď';
      },
    };
    await setup(
      { connection: { idleDisconnectMs: 100, maxConnectionMs: 150 } },
      {},
      {
        chat: slowChat,
      },
    );
    const client = await ready();
    client.utterance('long', 500);
    expect(await client.next('response_end')).toMatchObject({ reason: 'completed' });
    // Termín obnovy (150 ms) prošel během výměny: spojení se obnoví hned po jejím konci.
    expect(await client.waitClose()).toBe(CLOSE_CODES.renew);
  });

  it('counts the quiet period from the end of the last exchange', async () => {
    await setup({ connection: { idleDisconnectMs: 250, maxConnectionMs: 0 } });
    const client = await ready();
    await delay(150);
    client.utterance('keep', 500);
    expect(await client.next('response_end')).toMatchObject({ reason: 'completed' });
    const endedAt = Date.now();
    expect(await client.waitClose()).toBe(CLOSE_CODES.standby);
    expect(Date.now() - endedAt).toBeGreaterThanOrEqual(200);
  });

  it('closes sessions with 1001 when the server shuts down', async () => {
    const s = await setup();
    const client = await ready();
    await s.close();
    server = undefined;
    expect(await client.waitClose()).toBe(CLOSE_CODES.goingAway);
  });

  it('sends the whole reply at once when streaming is off (REPLY_STREAMING=false)', async () => {
    await setup({ ai: { ...testConfig().ai, replyStreaming: false } });
    const client = await ready();
    client.utterance('a1', 1000);
    expect((await client.next('response_start')).text).toContain('zkušební');
    const end = await client.next('response_end');
    expect(end.reason).toBe('completed');
    expect(end.text).toBeUndefined();
  });

  it('starts speaking the first sentence while the LLM is still writing', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spoken: string[] = [];
    const seen: ChatTurn[][] = [];
    await setup(
      {},
      {},
      {
        chat: {
          name: 'chat',
          reply: () => Promise.reject(new Error('reply must not be called')),
          async *replyStream({ history }) {
            seen.push([...history]);
            yield 'První věta je **tady** ';
            yield 'docela dlouhá. Druhá';
            await gate;
            yield ' věta přišla později. A třetí taky.';
          },
        },
        tts: {
          name: 'tts',
          async *synthesize(text) {
            spoken.push(text);
            await Promise.resolve();
            yield new Int16Array(1600);
          },
        },
      },
    );
    const client = await ready({ id: 'stream-1' });
    client.utterance('s1', 800);
    const start = await client.next('response_start');
    expect(start.text).toBe('První věta je tady docela dlouhá.');
    await client.waitFor(() => client.binaryBytes() > 0);
    expect(spoken).toEqual(['První věta je tady docela dlouhá.']);
    release();
    const end = await client.next('response_end');
    expect(end.reason).toBe('completed');
    expect(end.text).toBe(
      'První věta je tady docela dlouhá. Druhá věta přišla později. A třetí taky.',
    );
    expect(spoken).toEqual([
      'První věta je tady docela dlouhá.',
      'Druhá věta přišla později. A třetí taky.',
    ]);
    expect(client.binaryBytes()).toBe(2 * 3200);
    expect(end.metrics?.responseAudioMs).toBe(200);

    // Do kontextu jde celá odpověď.
    client.utterance('s2', 800);
    await client.next('response_end');
    expect(seen[1]?.[1]?.text).toBe(end.text);
  });

  it('sends a one-sentence reply the same way as without streaming', async () => {
    await setup(
      {},
      {},
      {
        chat: {
          name: 'chat',
          reply: () => Promise.reject(new Error('reply must not be called')),
          async *replyStream() {
            await Promise.resolve();
            yield 'Mrkev';
            yield '!';
          },
        },
      },
    );
    const client = await ready();
    client.utterance('s1', 800);
    expect((await client.next('response_start')).text).toBe('Mrkev!');
    expect((await client.next('response_end')).text).toBeUndefined();
  });

  it('reports an LLM failure after the first sentence as an error', async () => {
    await setup(
      {},
      {},
      {
        chat: {
          name: 'chat',
          reply: () => Promise.reject(new Error('reply must not be called')),
          async *replyStream() {
            yield 'První věta je tady docela dlouhá. Druhá';
            await delay(20);
            throw new ProviderError('llm_failed', 'stream broke');
          },
        },
      },
    );
    const client = await ready();
    client.utterance('s1', 800);
    await client.next('response_start');
    expect(await client.next('error')).toMatchObject({ code: 'llm_failed', exchangeId: 's1' });
    expect(await client.next('response_end')).toMatchObject({ reason: 'error' });
  });

  it('switches the persona on "já jsem Zuzka" and tells the client to store it', async () => {
    const personas: Array<string | undefined> = [];
    const histories: number[] = [];
    const texts = ['Co máš rád?', 'Ahoj veverko, já jsem Zuzka.', 'Jak se máš?'];
    await setup(
      {},
      {},
      {
        stt: { name: 'stt', transcribe: () => Promise.resolve(texts.shift() ?? '') },
        chat: {
          name: 'chat',
          reply: ({ persona, history }) => {
            personas.push(persona?.id);
            histories.push(history.length);
            return Promise.resolve('Kvík!');
          },
        },
      },
      { settings: await settingsWith(ZUZKA) },
    );
    const client = await ready({ id: 'gift-1' });
    client.utterance('p1', 800);
    expect((await client.next('response_start')).persona).toBeUndefined();
    await client.next('response_end');
    client.utterance('p2', 800);
    expect((await client.next('response_start')).persona).toBe('zuzka');
    await client.next('response_end');
    client.utterance('p3', 800);
    expect((await client.next('response_start')).persona).toBeUndefined();
    await client.next('response_end');
    expect(personas).toEqual(['default', 'zuzka', 'zuzka']);
    // Změna osobnosti zahodí dosavadní kontext.
    expect(histories).toEqual([0, 0, 2]);
  });

  it('uses the persona stored in the client (hello.persona), unknown means default', async () => {
    const personas: Array<string | undefined> = [];
    await setup(
      {},
      {},
      {
        chat: {
          name: 'chat',
          reply: ({ persona }) => {
            personas.push(persona?.id);
            return Promise.resolve('Kvík!');
          },
        },
      },
      { settings: await settingsWith(ZUZKA) },
    );
    const stored = await ready({ id: 'gift-2', persona: 'zuzka' });
    stored.utterance('p1', 800);
    await stored.next('response_end');
    const unknown = await ready({ id: 'gift-3', persona: 'neznama' });
    unknown.utterance('p2', 800);
    await unknown.next('response_end');
    expect(personas).toEqual(['zuzka', 'default']);
  });

  it('keeps short-term conversation context across reconnects of the same client', async () => {
    const seen: ChatTurn[][] = [];
    const recordingChat: Providers['chat'] = {
      name: 'recording',
      reply({ history }) {
        seen.push([...history]);
        return Promise.resolve(`odpověď ${seen.length}`);
      },
    };
    await setup({}, {}, { chat: recordingChat });
    const first = await ready({ id: 'kid-1' });
    first.utterance('h1', 500);
    await first.next('response_end');
    first.close();
    await first.waitClose();

    const second = await ready({ id: 'kid-1' });
    second.utterance('h2', 500);
    await second.next('response_end');
    expect(seen[0]).toEqual([]);
    expect(seen[1]?.map((t) => t.role)).toEqual(['user', 'assistant']);
    expect(seen[1]?.[1]?.text).toBe('odpověď 1');

    const other = await ready({ id: 'kid-2' });
    other.utterance('h3', 500);
    await other.next('response_end');
    expect(seen[2]).toEqual([]);
  });
});
