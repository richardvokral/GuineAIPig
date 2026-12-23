import { afterEach, describe, expect, it } from 'vitest';
import { createToken, type SharedStatus, type SharedUpdate } from '@guineaipig/protocol';
import { silentLogger } from '../src/logger.js';
import { DEFAULT_BASE, DEFAULT_PERSONA } from '../src/providers/persona.js';
import type { ChatInput, Providers } from '../src/providers/types.js';
import type { RunningServer } from '../src/server.js';
import { MemorySettings, type SettingsStore } from '../src/settings.js';
import { InvalidPersonaError, SharedService } from '../src/shared.js';
import { DEDA, TEST_SECRET, TestClient, ZUZKA, settingsWith, start } from './helpers.js';

const LIMITS = { dailyExchangeLimit: 200, maxExchangesPerMinute: 10 };
const service = (settings: SettingsStore) =>
  new SharedService({ settings, logger: silentLogger, limits: LIMITS });

describe('SharedService', () => {
  it('keeps personas, lets the admin rewrite the default one and restore it', async () => {
    const settings = new MemorySettings();
    const shared = service(settings);
    await shared.savePersona(ZUZKA);
    await shared.savePersona(DEDA);
    expect(shared.personas.map(({ id }) => id)).toEqual(['default', 'deda', 'zuzka']);
    expect(shared.persona('zuzka')).toEqual(ZUZKA);
    expect(shared.persona('smazana')).toEqual(DEFAULT_PERSONA);

    const own = { ...DEFAULT_PERSONA, text: 'Jsi ospalá veverka.' };
    await shared.savePersona(own);
    const restarted = service(settings);
    await restarted.load();
    expect(restarted.persona(undefined)).toEqual(own);
    await restarted.deletePersona('default');
    await restarted.deletePersona('deda');
    expect((await restarted.status()).personas).toEqual([DEFAULT_PERSONA, ZUZKA]);
  });

  it('refuses words that belong to another persona or mean nothing', async () => {
    const shared = service(await settingsWith(ZUZKA));
    const save = (...triggers: string[]) => shared.savePersona({ ...DEDA, triggers });
    // I čtvrtý pád cizího slova je obsazený.
    for (const trigger of ['zuzka', 'Zuzku', 'ahoj', 'stará veverka']) {
      await expect(save(trigger), trigger).rejects.toBeInstanceOf(InvalidPersonaError);
    }
    await save('děda');
    await shared.savePersona({ ...ZUZKA, label: 'Zuzanka' });
    expect(shared.persona('zuzka').label).toBe('Zuzanka');
  });

  it('falls back to the last known values when the database is down', async () => {
    const memory = await settingsWith(ZUZKA);
    let list = (prefix: string) => memory.list(prefix);
    const shared = service({
      storage: 'database',
      get: (key) => memory.get(key),
      set: (key, value) => memory.set(key, value),
      delete: (key) => memory.delete(key),
      list: (prefix) => list(prefix),
    });
    expect(shared.known).toBe(false);
    await shared.saveCommon({ dailyExchangeLimit: 50 });
    await shared.load();
    expect(shared.known).toBe(true);
    list = () => Promise.reject(new Error('down'));
    await shared.load();
    expect(shared.persona('zuzka')).toEqual(ZUZKA);
    expect(shared.values).toEqual({ base: DEFAULT_BASE, ...LIMITS, dailyExchangeLimit: 50 });
  });

  it('ignores damaged data', async () => {
    const settings = await settingsWith(ZUZKA);
    await settings.set('shared.persona.zla', { persona: { id: 'zla' } });
    await settings.set('shared.common', { common: { dailyExchangeLimit: 'hodně' } });
    const shared = service(settings);
    await shared.load();
    expect(shared.personas).toEqual([DEFAULT_PERSONA, ZUZKA]);
    expect(shared.values).toEqual({ base: DEFAULT_BASE, ...LIMITS });
  });
});

describe('/shared and conversations', () => {
  let server: RunningServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  const request = (port: number, body?: unknown, token?: string) =>
    fetch(`http://127.0.0.1:${port}/shared`, {
      ...(body !== undefined ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

  it('is only for the admin and checks what it stores', async () => {
    server = await start({ tokenSecret: TEST_SECRET });
    const { port } = server;
    const admin = (await createToken('admin', 'web-admin', TEST_SECRET, 60)).token;
    const device = (await createToken('device', 'device', TEST_SECRET, 3600)).token;
    expect((await request(port)).status).toBe(401);
    expect((await request(port, { persona: ZUZKA }, device)).status).toBe(401);
    for (const bad of [
      {},
      { persona: { ...ZUZKA, id: 'Zuzka' } },
      { persona: { ...ZUZKA, text: ' ' } },
      { persona: { ...ZUZKA, maxChars: 5_000 } },
      { persona: { ...ZUZKA, triggers: ['ahoj'] } },
      { common: { dailyExchangeLimit: 0 } },
      { common: {}, deletePersona: 'zuzka' },
    ]) {
      expect((await request(port, bad, admin)).status, JSON.stringify(bad)).toBe(400);
    }
    const long = { ...ZUZKA, text: 'Žluťoučká veverka. '.repeat(260).trim() };
    const saved = await request(port, { persona: long }, admin);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      storage: 'memory',
      personas: [DEFAULT_PERSONA, long],
      defaultPersona: 'default',
      common: {},
      defaults: { base: DEFAULT_BASE, dailyExchangeLimit: 1000, maxExchangesPerMinute: 10 },
    } satisfies SharedStatus);
  });

  it('applies personas, the common base and limits to the next sentence', async () => {
    const chats: ChatInput[] = [];
    let transcript = 'Zuzka.';
    const providers: Partial<Providers> = {
      stt: { name: 'stt', transcribe: () => Promise.resolve(transcript) },
      chat: {
        name: 'chat',
        reply: (input) => {
          chats.push(input);
          return Promise.resolve('Dobře.');
        },
      },
    };
    server = await start({}, {}, providers);
    const { port } = server;
    const save = async (update: SharedUpdate) =>
      expect((await request(port, update)).status).toBe(200);
    const client = await TestClient.ready(port, { id: 'sim-1' });
    await save({ persona: ZUZKA });
    await save({ common: { base: 'Máš ráda oříšky.', maxExchangesPerMinute: 2 } });

    // Výchozí veverka se ptá na jméno, stačí odpovědět jen jménem.
    client.utterance('a1');
    expect(await client.next('response_start')).toMatchObject({ persona: 'zuzka' });
    await client.next('response_end');
    expect(chats.at(-1)).toMatchObject({ persona: ZUZKA, base: 'Máš ráda oříšky.' });

    transcript = 'Zuzka má narozeniny.';
    await save({ persona: { ...ZUZKA, text: 'Jsi oslavenkyně.' } });
    client.utterance('a2');
    await client.next('response_end');
    expect(chats.at(-1)?.persona?.text).toBe('Jsi oslavenkyně.');

    client.utterance('a3');
    expect(await client.next('error')).toMatchObject({ code: 'rate_limited' });
    const status = await (await fetch(`http://127.0.0.1:${port}/status`)).json();
    expect(status).toMatchObject({ limits: { maxExchangesPerMinute: 2 } });
  });
});
