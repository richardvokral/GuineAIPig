/**
 * Mock integrační test celé cesty bez mikrofonu a bez API klíčů:
 * WAV soubor → klient protokolu (stejný jako ve webovém simulátoru) → WebSocket → backend
 * (mock STT/LLM/TTS) → audio odpovědi zpět. Běží v CI.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AUDIO_FORMAT,
  createToken,
  decodeWav,
  floatToPcm16,
  pcm16ToFloat,
  resample,
  toMono,
} from '@guineaipig/protocol';
import {
  GuineaPigClient,
  type ClientEvents,
  type ConnectionState,
  type ExchangeEvent,
} from '../../packages/client/src/index.js';
import { loadConfig, type Config } from '../../apps/backend/src/config.js';
import { silentLogger } from '../../apps/backend/src/logger.js';
import { createMockProviders } from '../../apps/backend/src/providers/mock.js';
import { startServer, type RunningServer } from '../../apps/backend/src/server.js';
import { DEFAULT_LIMITS } from '@guineaipig/protocol';

const SECRET = 'integration-secret-at-least-32-characters';

function config(port = 0, overrides: Partial<Config> = {}): Config {
  return {
    port,
    host: '127.0.0.1',
    mode: 'mock',
    tokenSecret: SECRET,
    allowedOrigins: [],
    databaseUrl: undefined,
    dailyExchangeLimit: 100,
    limits: { ...DEFAULT_LIMITS },
    logLevel: 'error',
    logTranscripts: false,
    mockLatencyMs: 10,
    historyTtlMs: 60_000,
    historyMaxTurns: 10,
    connection: { idleDisconnectMs: 0, maxConnectionMs: 0 },
    ai: loadConfig({}).ai,
    ...overrides,
  };
}

async function start(port = 0, overrides: Partial<Config> = {}): Promise<RunningServer> {
  const c = config(port, overrides);
  return startServer({
    config: c,
    providers: createMockProviders(c.mockLatencyMs),
    logger: silentLogger,
  });
}

/** WAV z disku → PCM 16 kHz mono (stejně jako simulátor u nahraného souboru). */
function loadWav(name: string): Int16Array {
  const wav = decodeWav(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
  const mono = toMono(wav.samples, wav.channels);
  if (wav.sampleRate === AUDIO_FORMAT.sampleRate) return mono;
  return floatToPcm16(resample(pcm16ToFloat(mono), wav.sampleRate, AUDIO_FORMAT.sampleRate));
}

function waitFor<K extends keyof ClientEvents>(
  client: GuineaPigClient,
  event: K,
  predicate: (e: ClientEvents[K]) => boolean,
  timeoutMs = 5000,
): Promise<ClientEvents[K]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`timeout waiting for ${event}`));
    }, timeoutMs);
    const off = client.on(event, (e) => {
      if (!predicate(e)) return;
      clearTimeout(timer);
      off();
      resolve(e);
    });
  });
}

const servers: RunningServer[] = [];
const clients: GuineaPigClient[] = [];

function newClient(port: number, id = 'integration'): GuineaPigClient {
  const client = new GuineaPigClient({
    url: `ws://127.0.0.1:${port}/ws`,
    clientId: id,
    clientVersion: 'integration',
    getToken: async () => (await createToken('simulator', 'integration', SECRET)).token,
  });
  clients.push(client);
  return client;
}

async function connected(client: GuineaPigClient): Promise<void> {
  const ready = waitFor(client, 'connection', (e) => e.state === 'connected');
  client.connect();
  await ready;
}

/** Pošle PCM jako promluvu a vrátí všechny události výměny až po ended. */
async function converse(client: GuineaPigClient, pcm: Int16Array) {
  const events: ExchangeEvent[] = [];
  let audioSamples = 0;
  const offEvents = client.on('exchange', (e) => events.push(e));
  const offAudio = client.on('audio', ({ pcm: chunk }) => (audioSamples += chunk.length));
  const exchangeId = client.startUtterance('file');
  expect(exchangeId).toBeDefined();
  const ended = waitFor(
    client,
    'exchange',
    (e) => e.type === 'ended' && e.exchangeId === exchangeId,
  );
  client.sendAudio(pcm);
  client.endUtterance('file_end');
  await ended;
  offEvents();
  offAudio();
  return { events, audioSamples, exchangeId: exchangeId! };
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.disconnect();
  for (const s of servers.splice(0)) await s.close();
});

describe('mock conversation end to end', () => {
  it('turns a WAV utterance into a transcript, a reply and reply audio', async () => {
    const server = await start();
    servers.push(server);
    const client = newClient(server.port);
    await connected(client);
    expect(client.mode).toBe('mock');

    const { events, audioSamples, exchangeId } = await converse(
      client,
      loadWav('tone-1500ms-16k.wav'),
    );
    expect(events.map((e) => e.type)).toEqual([
      'started',
      'audio_ended',
      'transcript',
      'response_start',
      'ended',
    ]);
    const transcript = events.find((e) => e.type === 'transcript');
    const ended = events.at(-1);
    expect(transcript).toMatchObject({ exchangeId, text: expect.any(String) as string });
    expect(ended).toMatchObject({ type: 'ended', reason: 'completed' });
    expect(audioSamples).toBeGreaterThan(AUDIO_FORMAT.sampleRate); // > 1 s odpovědi
    if (ended?.type === 'ended') {
      expect(ended.metrics?.responseAudioMs).toBe(Math.round((audioSamples / 16000) * 1000));
      expect(ended.clientFirstAudioMs).toBeGreaterThanOrEqual(0);
    }
  });

  it('resamples a 48 kHz WAV and keeps several exchanges in one session', async () => {
    const server = await start();
    servers.push(server);
    const client = newClient(server.port);
    await connected(client);
    const pcm = loadWav('tone-1200ms-48k.wav');
    expect(Math.abs(pcm.length - 0.0012 * 16000 * 1000)).toBeLessThanOrEqual(2);
    for (let i = 0; i < 3; i++) {
      const { events } = await converse(client, pcm);
      expect(events.at(-1)).toMatchObject({ type: 'ended', reason: 'completed' });
    }
  });

  it('reports no_speech for a silent WAV and stays usable', async () => {
    const server = await start();
    servers.push(server);
    const client = newClient(server.port);
    await connected(client);
    const { events } = await converse(client, loadWav('silence-1000ms-16k.wav'));
    const error = events.find((e) => e.type === 'error');
    expect(error?.type === 'error' && error.error.code).toBe('no_speech');
    expect(events.at(-1)).toMatchObject({ type: 'ended', reason: 'error' });
    const again = await converse(client, loadWav('tone-1500ms-16k.wav'));
    expect(again.events.at(-1)).toMatchObject({ reason: 'completed' });
  });

  it('can stop the answer while it is being spoken', async () => {
    const server = await start();
    servers.push(server);
    const client = newClient(server.port);
    await connected(client);
    const exchangeId = client.startUtterance('ptt')!;
    client.sendAudio(loadWav('tone-1500ms-16k.wav'));
    const responding = waitFor(client, 'exchange', (e) => e.type === 'response_start');
    client.endUtterance();
    await responding;
    let audioAfterCancel = 0;
    client.cancel('button');
    client.on('audio', () => audioAfterCancel++);
    // Backend potvrdí zrušení; klient je hned zpět v čekání.
    expect(client.exchange).toEqual({ state: 'idle', exchangeId: undefined });
    await new Promise((r) => setTimeout(r, 200));
    expect(audioAfterCancel).toBe(0);
    expect(exchangeId).toBeTruthy();
    const next = await converse(client, loadWav('tone-1500ms-16k.wav'));
    expect(next.events.at(-1)).toMatchObject({ reason: 'completed' });
  });

  it('reconnects after the backend restarts and continues the conversation', async () => {
    const first = await start();
    const port = first.port;
    const client = newClient(port);
    await connected(client);
    const states: ConnectionState[] = [];
    client.on('connection', (e) => states.push(e.state));

    await first.close();
    await waitFor(client, 'connection', (e) => e.state === 'reconnecting');

    const second = await start(port);
    servers.push(second);
    await waitFor(client, 'connection', (e) => e.state === 'connected', 10_000);
    expect(states).toContain('reconnecting');
    const { events } = await converse(client, loadWav('tone-1500ms-16k.wav'));
    expect(events.at(-1)).toMatchObject({ reason: 'completed' });
  });

  it('fails permanently with an invalid token instead of retrying forever', async () => {
    const server = await start();
    servers.push(server);
    const client = new GuineaPigClient({
      url: `ws://127.0.0.1:${server.port}/ws`,
      clientId: 'intruder',
      clientVersion: 'integration',
      getToken: async () =>
        (await createToken('simulator', 'x', 'wrong-secret-that-is-long-enough-123')).token,
    });
    clients.push(client);
    client.connect();
    await waitFor(client, 'connection', (e) => e.state === 'failed', 10_000);
    expect(client.isReady).toBe(false);
  });

  it('connects on demand after standby and renews the connection between exchanges', async () => {
    const server = await start(0, { connection: { idleDisconnectMs: 300, maxConnectionMs: 0 } });
    servers.push(server);
    const client = newClient(server.port);
    await connected(client);
    await waitFor(client, 'connection', (e) => e.state === 'standby');
    expect(client.isReady).toBe(false);
    await connected(client);
    const { events } = await converse(client, loadWav('tone-1500ms-16k.wav'));
    expect(events.at(-1)).toMatchObject({ reason: 'completed' });

    const renewing = await start(0, { connection: { idleDisconnectMs: 0, maxConnectionMs: 300 } });
    servers.push(renewing);
    const other = newClient(renewing.port, 'renewing');
    const states: Array<[ConnectionState, string | undefined]> = [];
    other.on('connection', (e) => states.push([e.state, e.detail]));
    await connected(other);
    await waitFor(other, 'connection', (e) => e.state === 'connecting' && e.detail === 'renew');
    await waitFor(other, 'connection', (e) => e.state === 'connected');
    expect(states.map(([s]) => s)).not.toContain('reconnecting');
  });
});
