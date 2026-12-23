import { afterEach, describe, expect, it } from 'vitest';
import { createToken, type ExchangeRecord, type ExchangesStatus } from '@guineaipig/protocol';
import { Database } from '../src/database.js';
import { MemoryExchangeLog, PostgresExchangeLog, type ExchangeLog } from '../src/exchanges.js';
import type { RunningServer } from '../src/server.js';
import { TEST_SECRET, TestClient, delay, start } from './helpers.js';

const record = (clientId: string): ExchangeRecord => ({
  at: new Date().toISOString(),
  clientId,
  kind: 'device',
  reason: 'completed',
  utteranceMs: 1000,
  models: { stt: 's', llm: 'l', tts: 't' },
  firstAudioMs: 900,
});

function logContract(name: string, create: (keep: number) => ExchangeLog): void {
  it(`${name}: returns the newest first and forgets old exchanges`, async () => {
    const log = create(3);
    for (const id of ['a', 'b', 'c', 'd']) await log.add(record(id));
    expect((await log.list(2)).map((r) => r.clientId)).toEqual(['d', 'c']);
    expect((await log.list(3))[0]).toEqual(expect.objectContaining({ firstAudioMs: 900 }));
    expect(await log.list(10)).toHaveLength(3);
  });
}

describe('exchange log', () => {
  logContract('memory', (keep) => new MemoryExchangeLog(keep));
  const url = process.env.TEST_DATABASE_URL;
  if (url) logContract('postgres', (keep) => new PostgresExchangeLog(new Database(url), keep));
  else it.skip('postgres: TEST_DATABASE_URL is not set', () => undefined);

  it.skipIf(!url)('postgres: several processes can create the tables at once', async () => {
    await new Database(url!).query('DROP TABLE IF EXISTS exchanges', []);
    const first = () => new Database(url!).query('SELECT 1 AS value', []);
    expect(await Promise.all(Array.from({ length: 8 }, first))).toHaveLength(8);
  });
});

describe('GET /exchanges', () => {
  let server: RunningServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  const read = async (port: number): Promise<ExchangesStatus> => {
    await delay(20); // zapisuje se až po odpovědi
    return (await (await fetch(`http://127.0.0.1:${port}/exchanges`)).json()) as ExchangesStatus;
  };

  it('is only for the admin', async () => {
    server = await start({ tokenSecret: TEST_SECRET });
    const url = `http://127.0.0.1:${server.port}/exchanges`;
    expect((await fetch(url)).status).toBe(401);
    const { token } = await createToken('admin', 'web-admin', TEST_SECRET, 60);
    const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    expect(await res.json()).toEqual({ storage: 'memory', exchanges: [] });
  });

  it('records timings, models and errors, but never what was said', async () => {
    server = await start({}, { maxExchangesPerMinute: 2 });
    const toy = await TestClient.ready(server.port, { kind: 'device', id: 'atom-1' });
    toy.utterance('a1', 1000);
    await toy.next('response_end');
    toy.utterance('a2', 800, 0);
    await toy.next('response_end');
    toy.utterance('a3', 800); // nad limitem: neukládá se
    await toy.next('response_end');

    const { exchanges } = await read(server.port);
    expect(exchanges).toHaveLength(2);
    expect(exchanges[0]).toMatchObject({ reason: 'error', errorCode: 'no_speech' });
    const done = exchanges[1] as ExchangeRecord;
    expect(done).toMatchObject({
      clientId: 'atom-1',
      kind: 'device',
      reason: 'completed',
      utteranceMs: 1000,
      models: { stt: 'mock-stt', llm: 'mock-llm', tts: 'mock-tts' },
      stalls: 0,
    });
    const {
      settingsMs = 0,
      sttMs = 0,
      llmMs = 0,
      ttsMs = 0,
      bufferMs = 0,
      firstAudioMs = 0,
    } = done;
    expect(ttsMs).toBeGreaterThan(0);
    const parts = settingsMs + sttMs + llmMs + ttsMs + bufferMs;
    expect(Math.abs(firstAudioMs - parts)).toBeLessThan(30);
    expect(JSON.stringify(exchanges)).not.toMatch(/morč|zkušební/i);
  });

  it('a failing log does not break the conversation', async () => {
    const exchanges: ExchangeLog = {
      add: () => Promise.reject(new Error('down')),
      list: () => Promise.resolve([]),
    };
    server = await start({}, {}, undefined, { exchanges });
    const client = await TestClient.ready(server.port);
    for (const id of ['a1', 'a2']) {
      client.utterance(id, 1000);
      expect(await client.next('response_end')).toMatchObject({ reason: 'completed' });
    }
  });
});
