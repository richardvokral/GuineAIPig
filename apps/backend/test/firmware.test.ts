import { afterEach, describe, expect, it } from 'vitest';
import {
  createToken,
  type FirmwareStatus,
  type HelloMessage,
  type ServerMessage,
} from '@guineaipig/protocol';
import { Database } from '../src/database.js';
import { FirmwareService, UnknownFirmwareError, type FetchFn } from '../src/firmware.js';
import type { RunningServer } from '../src/server.js';
import { MemorySettings, PostgresSettings, type SettingsStore } from '../src/settings.js';
import { TEST_SECRET, TestClient, delay, start } from './helpers.js';

const release = (version: string, publishedAt: string, extra: object = {}) => ({
  tag_name: `firmware-v${version}`,
  draft: false,
  html_url: `https://github.com/x/releases/tag/firmware-v${version}`,
  published_at: publishedAt,
  assets: [{ name: 'guineapig.bin', size: 1_700_000 }],
  ...extra,
});

/** GitHub se dvěma vydáními 0.2.0 a 0.3.0. */
function fakeGithub(): { fetch: FetchFn; requests: string[] } {
  const requests: string[] = [];
  const fetch: FetchFn = (url, init) => {
    requests.push(`${init?.method ?? 'GET'} ${url}`);
    if (url.startsWith('https://api.github.com/')) {
      return Promise.resolve(
        Response.json([
          release('0.2.0', '2026-12-22T10:00:00Z'),
          release('0.3.0', '2026-12-23T10:00:00Z'),
          release('0.4.0', '2026-12-24T10:00:00Z', { draft: true }),
          release('0.5.0', '2026-12-24T10:00:00Z', { assets: [] }),
          { ...release('1.0.0', '2026-12-24T10:00:00Z'), tag_name: 'web-v1.0.0' },
        ]),
      );
    }
    const released = /\/releases\/download\/firmware-v0\.[23]\.0\/guineapig\.bin$/.test(url);
    return Promise.resolve(new Response(null, { status: released ? 302 : 404 }));
  };
  return { fetch, requests };
}

const hello = (version: string, extra: Partial<HelloMessage> = {}): HelloMessage => ({
  type: 'hello',
  protocol: 1,
  client: { kind: 'device', id: 'atom-1', version },
  capabilities: ['firmware_update'],
  ...extra,
});

function storeContract(name: string, create: () => SettingsStore): void {
  it(`${name}: stores, overwrites, lists and deletes values`, async () => {
    const store = create();
    expect(await store.get('a.1')).toBeUndefined();
    await store.set('a.1', { x: 1 });
    await store.set('a.1', { x: 2, text: 'žluťoučký' });
    await store.set('a_2', 'other');
    expect(await store.get('a.1')).toEqual({ x: 2, text: 'žluťoučký' });
    expect(await store.list('a.')).toEqual([{ x: 2, text: 'žluťoučký' }]);
    await store.delete('a.1');
    await store.delete('a_2');
    expect(await store.get('a.1')).toBeUndefined();
    expect(await store.list('a')).toEqual([]);
  });
}

describe('settings store', () => {
  storeContract('memory', () => new MemorySettings());
  // Skutečný Postgres jen s adresou (v CI služba, lokálně volitelně).
  const url = process.env.TEST_DATABASE_URL;
  if (url) storeContract('postgres', () => new PostgresSettings(new Database(url)));
  else it.skip('postgres: TEST_DATABASE_URL is not set', () => undefined);
});

describe('FirmwareService', () => {
  it('offers only an approved version that differs from the running one', async () => {
    const service = new FirmwareService({
      settings: new MemorySettings(),
      fetch: fakeGithub().fetch,
    });
    expect(await service.deviceConnected(hello('0.2.0'))).toBeUndefined();
    await service.approve('0.3.0');
    const update = await service.deviceConnected(hello('0.2.0'));
    expect(update).toMatchObject({ type: 'firmware_update', version: '0.3.0' });
    expect(await service.deviceConnected(hello('0.3.0'))).toBeUndefined();
    // Starší firmware zprávu nezná, nesmí ji dostat.
    const old = hello('0.1.0');
    delete old.capabilities;
    expect(await service.deviceConnected(old)).toBeUndefined();

    // Nové potvrzení téže verze = nový pokus.
    await service.approve('0.3.0');
    const again = await service.deviceConnected(hello('0.2.0'));
    expect(again?.updateId).not.toBe(update?.updateId);
    // Starší vydaná verze jde potvrdit taky.
    await service.approve('0.2.0');
    expect(await service.deviceConnected(hello('0.3.0'))).toMatchObject({ version: '0.2.0' });
    await service.approve(null);
    expect(await service.deviceConnected(hello('0.2.0'))).toBeUndefined();
  });

  it('refuses a version that is not released and keeps the previous approval', async () => {
    const github = fakeGithub();
    const service = new FirmwareService({ settings: new MemorySettings(), fetch: github.fetch });
    await service.approve('0.3.0');
    await expect(service.approve('9.9.9')).rejects.toBeInstanceOf(UnknownFirmwareError);
    expect((await service.status()).approved?.version).toBe('0.3.0');
    expect(github.requests).toContain(
      'HEAD https://github.com/richardvokral/GuineAIPig/releases/download/firmware-v9.9.9/guineapig.bin',
    );
  });

  it('lists firmware releases and what devices reported', async () => {
    const github = fakeGithub();
    const service = new FirmwareService({ settings: new MemorySettings(), fetch: github.fetch });
    const failedUpdate = { updateId: 'u1', version: '0.3.0', reason: 'rolled_back' } as const;
    await service.deviceConnected(hello('0.2.0', { failedUpdate }));
    const status = await service.status();
    expect(status.storage).toBe('memory');
    expect(status.releases.map((r) => r.version)).toEqual(['0.3.0', '0.2.0']);
    expect(status.releases[0]).toMatchObject({ size: 1_700_000 });
    expect(status.devices).toEqual([
      expect.objectContaining({ id: 'atom-1', version: '0.2.0', canUpdate: true, failedUpdate }),
    ]);
    // Seznam se chvíli drží v paměti (limit GitHub API).
    await service.status();
    expect(github.requests.filter((r) => r.includes('api.github.com'))).toHaveLength(1);
  });

  it('keeps working when GitHub does not answer', async () => {
    const service = new FirmwareService({
      settings: new MemorySettings(),
      fetch: () => Promise.resolve(new Response('rate limited', { status: 403 })),
    });
    const status = await service.status();
    expect(status.releases).toEqual([]);
    expect(status.releasesError).toBe('GitHub: HTTP 403');
    await expect(service.approve('0.3.0')).rejects.toThrow('GitHub: HTTP 403');
  });
});

describe('/firmware and firmware_update', () => {
  let server: RunningServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  const request = (port: number, token?: string, body?: string) =>
    fetch(`http://127.0.0.1:${port}/firmware`, {
      ...(body !== undefined ? { method: 'POST', body } : {}),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  const received = (client: TestClient, type: ServerMessage['type']) =>
    client.messages().filter((m) => m.type === type);

  it('lets the admin approve a version and tells the device after welcome', async () => {
    const firmware = new FirmwareService({
      settings: new MemorySettings(),
      fetch: fakeGithub().fetch,
    });
    server = await start({ tokenSecret: TEST_SECRET }, {}, undefined, { firmware });
    const { port } = server;
    const admin = (await createToken('admin', 'web-admin', TEST_SECRET, 60)).token;
    const deviceToken = (await createToken('device', 'device', TEST_SECRET, 3600)).token;

    expect((await request(port)).status).toBe(401);
    expect((await request(port, deviceToken, '{"version":"0.3.0"}')).status).toBe(401);
    expect((await request(port, admin, 'nonsense')).status).toBe(400);
    expect((await request(port, admin, '{"version":"../0.3.0"}')).status).toBe(400);
    expect((await request(port, admin, `{"version":"${'1'.repeat(20_000)}"}`)).status).toBe(400);
    expect((await request(port, admin, '{"version":"7.0.0"}')).status).toBe(404);
    const approved = await request(port, admin, '{"version":"0.3.0"}');
    expect(approved.status).toBe(200);
    const updateId = ((await approved.json()) as FirmwareStatus).approved?.updateId;

    const device = await TestClient.connect(port);
    device.send({ ...hello('0.2.0'), token: deviceToken });
    await device.next('welcome');
    expect(await device.next('firmware_update')).toEqual({
      type: 'firmware_update',
      updateId,
      version: '0.3.0',
    });
    // Konverzace běží dál jako obvykle.
    device.utterance('a1');
    expect(await device.next('response_end')).toMatchObject({ reason: 'completed' });

    const status = (await (await request(port, admin)).json()) as FirmwareStatus;
    expect(status.devices[0]).toMatchObject({ id: 'atom-1', version: '0.2.0' });

    // Simulátor firmware nemá.
    const simulatorToken = (await createToken('simulator', 'web', TEST_SECRET)).token;
    const simulator = await TestClient.connect(port);
    simulator.send({
      ...hello('0.2.0', { client: { kind: 'simulator', id: 'sim-1', version: '0.2.0' } }),
      token: simulatorToken,
    });
    await simulator.next('welcome');
    await delay(50);
    expect(received(simulator, 'firmware_update')).toEqual([]);
    expect((await firmware.status()).devices).toHaveLength(1);
  });

  it('a broken database does not break the conversation', async () => {
    const settings: SettingsStore = {
      storage: 'database',
      get: () => Promise.reject(new Error('database is down')),
      set: () => Promise.reject(new Error('database is down')),
      delete: () => Promise.reject(new Error('database is down')),
      list: () => Promise.reject(new Error('database is down')),
    };
    server = await start({}, {}, undefined, { settings });
    const device = await TestClient.connect(server.port);
    device.send(hello('0.2.0'));
    await device.next('welcome');
    device.utterance('a1');
    expect(await device.next('response_end')).toMatchObject({ reason: 'completed' });
    expect((await request(server.port)).status).toBe(500);
    expect((await fetch(`http://127.0.0.1:${server.port}/devices`)).status).toBe(500);
  });
});
