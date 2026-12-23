import { afterEach, describe, expect, it } from 'vitest';
import {
  createToken,
  type DeviceSettings,
  type DevicesStatus,
  type FirmwareDevice,
} from '@guineaipig/protocol';
import { DeviceService, DeviceUpdateSchema, UnknownDeviceError } from '../src/devices.js';
import { MemoryExchangeLog } from '../src/exchanges.js';
import { silentLogger } from '../src/logger.js';
import { systemPrompt } from '../src/providers/persona.js';
import {
  ProviderError,
  type ChatInput,
  type ModelChoice,
  type Pipeline,
  type Providers,
  type SpeechOptions,
} from '../src/providers/types.js';
import type { RunningServer } from '../src/server.js';
import { MemorySettings, type SettingsStore } from '../src/settings.js';
import { TEST_SECRET, TestClient, delay, start } from './helpers.js';

const seen = (...ids: string[]): (() => Promise<FirmwareDevice[]>) => {
  const devices = ids.map((id) => ({
    id,
    version: '0.3.0',
    lastSeenAt: '2026-12-23T10:00:00.000Z',
    canUpdate: true,
  }));
  return () => Promise.resolve(devices);
};

const service = (settings: SettingsStore, loadTimeoutMs = 100) =>
  new DeviceService({
    settings,
    seen: seen('atom-1', 'atom-2'),
    logger: silentLogger,
    loadTimeoutMs,
  });

describe('DeviceService', () => {
  it('keeps settings of each toy separately and replaces them as a whole', async () => {
    const devices = service(new MemorySettings());
    await devices.save('atom-1', { label: 'Obývák', voice: 'abc' });
    await devices.save('atom-2', { label: 'Testovací' });
    expect(await devices.load('atom-1')).toEqual({ label: 'Obývák', voice: 'abc' });
    expect(await devices.load('atom-2')).toEqual({ label: 'Testovací' });
    await devices.save('atom-1', { label: 'Ložnice' });
    expect(await devices.load('atom-1')).toEqual({ label: 'Ložnice' });
    expect((await devices.list()).map((d) => [d.device.id, d.settings.label])).toEqual([
      ['atom-1', 'Ložnice'],
      ['atom-2', 'Testovací'],
    ]);
    expect(await devices.load('atom-3')).toEqual({});
    await expect(devices.save('atom-3', {})).rejects.toBeInstanceOf(UnknownDeviceError);
  });

  it('changes only the persona when it is selected by voice', async () => {
    const devices = service(new MemorySettings());
    await devices.save('atom-1', { label: 'Obývák', persona: 'default' });
    await devices.setPersona('atom-1', 'babicka');
    expect(await devices.load('atom-1')).toEqual({ label: 'Obývák', persona: 'babicka' });
  });

  it('uses the last known settings when the database is slow or down', async () => {
    const memory = new MemorySettings();
    let get = (key: string): Promise<unknown> => memory.get(key);
    const settings: SettingsStore = {
      storage: 'database',
      get: (key) => get(key),
      set: (key, value) => memory.set(key, value),
      delete: (key) => memory.delete(key),
      list: (prefix) => memory.list(prefix),
    };
    const devices = service(settings, 20);
    await devices.save('atom-1', { name: 'Rezka' });
    get = () => Promise.reject(new Error('down'));
    expect(await devices.load('atom-1')).toEqual({ name: 'Rezka' });
    expect(await devices.load('atom-2')).toEqual({});
    get = () => new Promise(() => undefined);
    expect(await devices.load('atom-1')).toEqual({ name: 'Rezka' });
  });

  it('ignores damaged data', async () => {
    const settings = new MemorySettings();
    await settings.set('toy.atom-1', { id: 'atom-1', settings: { speed: 'fast' } });
    expect(await service(settings).load('atom-1')).toEqual({});
  });
});

describe('DeviceUpdateSchema', () => {
  const accepts = (settings: object) =>
    DeviceUpdateSchema.safeParse({ id: 'atom-1', settings }).success;

  it('accepts only existing choices and sane values', () => {
    expect(accepts({})).toBe(true);
    expect(
      accepts({
        label: 'Obývák',
        name: 'Rezka',
        persona: 'custom',
        personality: 'Jsi veverka.',
        audience: 'adult',
        voice: 'cgSgspJ2msm6clMCkdW9',
        speed: 1.1,
        station: 'Beat',
      }),
    ).toBe(true);
    for (const bad of [
      { label: '' },
      { label: 'x'.repeat(41) },
      { persona: 'nobody' },
      { persona: 'custom' },
      { personality: 'x'.repeat(1501) },
      { audience: 'dog' },
      { voice: '../v1/voices' },
      { speed: 3 },
      { station: 'Neznámá' },
      { ttsModel: 'a b' },
      { volume: 5 },
    ]) {
      expect(accepts(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('custom persona', () => {
  it('replaces the description but never the safety rules', () => {
    const prompt = systemPrompt({
      name: 'Rezka',
      persona: 'babicka',
      personality: 'Jsi líné morče.',
      custom: { personality: 'Jsi veverka.', audience: 'adult' },
      maxChars: 300,
    });
    expect(prompt).toContain('Jmenuješ se Rezka. Jsi veverka.');
    expect(prompt).not.toContain('morče');
    expect(prompt).toContain('Mluvíš s dospělým člověkem');
    expect(prompt).toContain('Nikdy se neptej na osobní údaje');
    expect(
      systemPrompt({ custom: { personality: 'Jsi veverka.', audience: 'child' }, maxChars: 300 }),
    ).toContain('Mluvíš s dítětem');
  });
});

describe('/devices and conversations', () => {
  let server: RunningServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  /** Poskytovatelé, kteří si pamatují, co dostali. */
  function spies(transcript: () => string) {
    const chats: ChatInput[] = [];
    const spoken: Array<{ text: string } & Omit<SpeechOptions, 'signal'>> = [];
    const providers: Partial<Providers> = {
      stt: { name: 'stt', transcribe: () => Promise.resolve(transcript()) },
      chat: {
        name: 'chat',
        reply: (input) => {
          chats.push(input);
          return Promise.resolve('Dobře.');
        },
      },
      tts: {
        name: 'tts',
        async *synthesize(text, { voice, speed }) {
          await Promise.resolve();
          spoken.push({ text, voice, speed });
          yield new Int16Array(1600);
        },
        voices: () => Promise.reject(new Error('HTTP 401')),
      },
    };
    return { chats, spoken, providers };
  }

  const request = (port: number, body?: unknown, token?: string) =>
    fetch(`http://127.0.0.1:${port}/devices`, {
      ...(body !== undefined ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

  async function save(port: number, id: string, settings: DeviceSettings): Promise<DevicesStatus> {
    const res = await request(port, { id, settings });
    expect(res.status).toBe(200);
    return (await res.json()) as DevicesStatus;
  }

  async function ask(client: TestClient, exchangeId: string): Promise<void> {
    client.utterance(exchangeId);
    expect(await client.next('response_end')).toMatchObject({ exchangeId, reason: 'completed' });
  }

  it('is only for the admin and only for known toys', async () => {
    server = await start({ tokenSecret: TEST_SECRET });
    const { port } = server;
    const admin = (await createToken('admin', 'web-admin', TEST_SECRET, 60)).token;
    const device = (await createToken('device', 'device', TEST_SECRET, 3600)).token;
    expect((await request(port)).status).toBe(401);
    expect((await request(port, { id: 'atom-1', settings: {} }, device)).status).toBe(401);
    expect((await request(port, { id: 'atom-1', settings: {} }, admin)).status).toBe(404);
    for (const settings of [{ speed: 9 }, { llmModel: 'openai:gpt-999' }]) {
      expect((await request(port, { id: 'atom-1', settings }, admin)).status).toBe(400);
    }
    const status = (await (await request(port, undefined, admin)).json()) as DevicesStatus;
    expect(status).toMatchObject({ storage: 'memory', devices: [] });
    expect(status.options.personas.map((p) => p.id)).toEqual(['default', 'babicka', 'custom']);
    expect(status.options.voices).toHaveLength(2);
    expect(status.options.stations).toContainEqual({ id: 'Beat', label: 'Beat' });
    expect(status.options.models.llm.default).toBe('mock-llm');
  });

  it('applies to the next sentence of the right toy without reconnecting', async () => {
    let transcript = 'Jak se jmenuješ?';
    const { chats, spoken, providers } = spies(() => transcript);
    server = await start({}, {}, providers);
    const { port } = server;
    const one = await TestClient.connect(port);
    one.hello({ kind: 'device', id: 'atom-1', persona: 'babicka', capabilities: ['radio'] });
    await one.next('welcome');
    const two = await TestClient.ready(port, { kind: 'device', id: 'atom-2' });
    await delay(20);

    // Bez nastavení platí osobnost, kterou si pamatuje hračka.
    await ask(one, 'a1');
    expect(chats.at(-1)).toMatchObject({ persona: 'babicka' });
    expect(chats.at(-1)).not.toHaveProperty('custom');
    expect(spoken.at(-1)).toEqual({ text: 'Dobře.', voice: undefined, speed: undefined });

    const status = await save(port, 'atom-1', {
      label: 'Obývák',
      name: 'Rezka',
      persona: 'custom',
      personality: 'Jsi veverka.',
      voice: 'veverka1',
      speed: 1.1,
      station: 'Jazz',
    });
    expect(status.devices.find((d) => d.id === 'atom-1')?.settings.label).toBe('Obývák');
    expect(status.voicesError).toBe('HTTP 401');

    await ask(one, 'a2');
    expect(chats.at(-1)).toMatchObject({
      name: 'Rezka',
      custom: { personality: 'Jsi veverka.', audience: 'adult' },
    });
    expect(spoken.at(-1)).toEqual({ text: 'Dobře.', voice: 'veverka1', speed: 1.1 });

    // Druhá hračka zůstala, jak byla.
    await ask(two, 'b1');
    expect(chats.at(-1)).toMatchObject({ persona: 'default' });
    expect(chats.at(-1)).not.toHaveProperty('name');
    expect(spoken.at(-1)).toMatchObject({ voice: undefined });

    transcript = 'Pusť rádio';
    one.utterance('a3');
    expect(await one.next('play_radio')).toMatchObject({ name: 'Jazz' });
    await one.next('response_end');
    transcript = 'Pusť rádio Beat';
    one.utterance('a4');
    expect(await one.next('play_radio')).toMatchObject({ name: 'Beat' });
    await one.next('response_end');
    // I pevné věty mluví hlasem hračky.
    transcript = 'Pusť rádio Tramtárie';
    await ask(one, 'a5');
    expect(spoken.at(-1)).toMatchObject({ voice: 'veverka1' });
  });

  it('a persona selected by voice is saved, a custom one is not lost by accident', async () => {
    let transcript = 'Já jsem babička.';
    const { chats, providers } = spies(() => transcript);
    const settings = new MemorySettings();
    server = await start({}, {}, providers, { settings });
    const { port } = server;
    const toy = await TestClient.ready(port, { kind: 'device', id: 'atom-1' });
    await delay(20);
    await save(port, 'atom-1', { label: 'Obývák', persona: 'default' });

    toy.utterance('a1');
    expect(await toy.next('response_start')).toMatchObject({ persona: 'babicka' });
    await toy.next('response_end');
    expect(await settings.get('toy.atom-1')).toEqual({
      id: 'atom-1',
      settings: { label: 'Obývák', persona: 'babicka' },
    });
    transcript = 'Jak se máš?';
    await ask(toy, 'a2');
    expect(chats.at(-1)).toMatchObject({ persona: 'babicka' });

    await save(port, 'atom-1', { persona: 'custom', personality: 'Jsi veverka.' });
    transcript = 'Tady kluk.';
    toy.utterance('a3');
    expect(await toy.next('response_start')).not.toHaveProperty('persona');
    await toy.next('response_end');
    expect(chats.at(-1)).toMatchObject({ custom: { personality: 'Jsi veverka.' } });
  });

  it('uses the models chosen for the toy', async () => {
    const { chats, spoken, providers } = spies(() => 'Ahoj, jak se máš?');
    const other = spies(() => 'Ahoj z jiného modelu.');
    const choices = [{ id: 'other', label: 'Jiný' }];
    const picks: ModelChoice[] = [];
    server = await start(
      {},
      {},
      {
        ...providers,
        models: {
          options: {
            stt: { default: 'stt', choices },
            llm: { default: 'chat', choices },
            tts: { default: 'tts', choices },
          },
          pick: (choice) => {
            picks.push(choice);
            return other.providers as Pipeline;
          },
        },
      },
    );
    const toy = await TestClient.ready(server.port, { kind: 'device', id: 'atom-1' });
    await delay(20);
    await ask(toy, 'a1');
    expect([chats.length, spoken.length, other.chats.length]).toEqual([1, 1, 0]);
    await save(server.port, 'atom-1', { sttModel: 'other', llmModel: 'other' });
    await ask(toy, 'a2');
    expect(picks.at(-1)).toEqual({ stt: 'other', llm: 'other', tts: undefined });
    expect(other.chats).toMatchObject([{ userText: 'Ahoj z jiného modelu.' }]);
  });

  it('speaks with the default voice when the chosen one fails', async () => {
    const voices: Array<string | undefined> = [];
    const exchanges = new MemoryExchangeLog();
    server = await start(
      {},
      {},
      {
        ...spies(() => 'Ahoj, jak se máš?').providers,
        tts: {
          name: 'tts',
          async *synthesize(_text, { voice }) {
            await Promise.resolve();
            voices.push(voice);
            if (voice !== undefined) throw new ProviderError('tts_failed', 'tts: HTTP 404');
            yield new Int16Array(1600);
          },
        },
      },
      { exchanges },
    );
    const toy = await TestClient.ready(server.port, { kind: 'device', id: 'atom-1' });
    await delay(20);
    await save(server.port, 'atom-1', { voice: 'zruseny' });
    await ask(toy, 'a1');
    expect(voices).toEqual(['zruseny', undefined]);
    expect(toy.binaryBytes()).toBe(3200);
    expect(await exchanges.list(1)).toMatchObject([
      { voice: 'zruseny', voiceError: 'tts: HTTP 404', reason: 'completed' },
    ]);
  });

  it('a slow database delays a known toy only slightly', async () => {
    const memory = new MemorySettings();
    let slow = false;
    const settings: SettingsStore = {
      storage: 'database',
      get: async (key) => {
        if (slow) await delay(1_500);
        return memory.get(key);
      },
      set: (key, value) => memory.set(key, value),
      delete: (key) => memory.delete(key),
      list: (prefix) => memory.list(prefix),
    };
    const { chats, providers } = spies(() => 'Jak se jmenuješ?');
    const exchanges = new MemoryExchangeLog();
    server = await start({}, {}, providers, { settings, exchanges });
    const toy = await TestClient.ready(server.port, { kind: 'device', id: 'atom-1' });
    await delay(20);
    await save(server.port, 'atom-1', { name: 'Rezka' });
    slow = true;
    await ask(toy, 'a1');
    expect(chats).toMatchObject([{ name: 'Rezka' }]);
    const [record] = await exchanges.list(1);
    expect(record?.settingsMs).toBeGreaterThan(150);
    expect(record?.settingsMs).toBeLessThan(300);
  });

  it('does not store or read anything for the simulator', async () => {
    const settings = new MemorySettings();
    server = await start({}, {}, spies(() => 'Já jsem babička.').providers, { settings });
    const simulator = await TestClient.ready(server.port, { id: 'atom-1' });
    await ask(simulator, 'a1');
    expect(await settings.list('')).toEqual([]);
  });
});
