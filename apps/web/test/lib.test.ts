import { describe, expect, it } from 'vitest';
import { verifyToken } from '@guineaipig/protocol';
import { decideAccess, isPublicPath } from '../lib/access';
import { checkBasicAuth, constantTimeEqual } from '../lib/basic-auth';
import {
  DEFAULT_SETTINGS,
  loadSettings,
  sanitizeSettings,
  saveSettings,
  SETTINGS_STORAGE_KEY,
} from '../lib/settings';
import { derivePigState, ERROR_DISPLAY_MS, type UiInputs } from '../lib/ui-state';
import { SilenceDetector } from '../lib/vad';
import {
  adminStatusHeaders,
  backendHttpBase,
  issueDeviceToken,
  issueSimulatorToken,
} from '../lib/web-config';

const base: UiInputs = {
  device: { power: 'on', network: 'online', activity: 'idle' },
  connection: 'connected',
  sound: undefined,
  lastErrorAt: undefined,
  now: 10_000,
};

type Patch = Partial<Omit<UiInputs, 'device'>> & { device?: Partial<UiInputs['device']> };

describe('derivePigState', () => {
  it.each<[Patch, string]>([
    [{ device: { power: 'off', network: 'offline' }, connection: 'disconnected' }, 'off'],
    [{ device: { network: 'offline' }, connection: 'connecting' }, 'offline'],
    [{ device: { network: 'offline' }, connection: 'reconnecting' }, 'offline'],
    [{ device: { network: 'offline' }, connection: 'failed' }, 'error'],
    [{}, 'idle'],
    [{ device: { activity: 'activating' } }, 'listening'],
    [{ device: { activity: 'listening' } }, 'listening'],
    [{ device: { activity: 'processing' } }, 'processing'],
    [{ device: { activity: 'responding' } }, 'speaking'],
    [{ device: { activity: 'radio', network: 'offline' } }, 'radio'],
    [{ device: { activity: 'reacting', network: 'offline' }, sound: 'squeak' }, 'speaking'],
    [{ device: { activity: 'reacting', network: 'offline' }, sound: 'offline' }, 'offline'],
    [{ device: { activity: 'reacting' }, sound: 'error' }, 'error'],
    [{ lastErrorAt: 10_000 - ERROR_DISPLAY_MS + 1 }, 'error'],
    [{ lastErrorAt: 10_000 - ERROR_DISPLAY_MS }, 'idle'],
    [{ device: { activity: 'listening' }, lastErrorAt: 9_999 }, 'listening'],
  ])('%j → %s', (patch, expected) => {
    expect(derivePigState({ ...base, ...patch, device: { ...base.device, ...patch.device } })).toBe(
      expected,
    );
  });
});

describe('SilenceDetector', () => {
  it('ends after 1 s of silence following speech', () => {
    const d = new SilenceDetector();
    expect(d.push(0.1, 100)).toBeUndefined();
    for (let i = 0; i < 9; i++) expect(d.push(0.001, 100)).toBeUndefined();
    expect(d.push(0.001, 100)).toBe('silence');
  });

  it('resets the silence timer when speech resumes', () => {
    const d = new SilenceDetector({ silenceMs: 300 });
    d.push(0.1, 100);
    d.push(0, 200);
    d.push(0.1, 100);
    expect(d.push(0, 200)).toBeUndefined();
    expect(d.push(0, 100)).toBe('silence');
  });

  it('gives up when nobody speaks', () => {
    const d = new SilenceDetector({ noSpeechTimeoutMs: 500 });
    expect(d.push(0, 400)).toBeUndefined();
    expect(d.push(0, 100)).toBe('no_speech');
  });

  it('waits 5 s for speech by default, then only silence after speech ends it', () => {
    const d = new SilenceDetector();
    expect(d.push(0, 4900)).toBeUndefined();
    expect(d.push(0.1, 100)).toBeUndefined();
    expect(d.push(0, 900)).toBeUndefined();
    expect(d.push(0, 100)).toBe('silence');
  });
});

describe('basic auth', () => {
  const header = (user: string, pass: string) => `Basic ${btoa(`${user}:${pass}`)}`;

  it('accepts the right password with any user name', () => {
    expect(checkBasicAuth(header('richard', 'tajne:heslo'), 'tajne:heslo')).toBe(true);
    expect(checkBasicAuth(header('', 'x'), 'x')).toBe(true);
  });

  it('rejects wrong, missing and malformed credentials', () => {
    expect(checkBasicAuth(header('a', 'spatne'), 'tajne')).toBe(false);
    expect(checkBasicAuth(null, 'tajne')).toBe(false);
    expect(checkBasicAuth('Bearer abc', 'tajne')).toBe(false);
    expect(checkBasicAuth('Basic !!!', 'tajne')).toBe(false);
    expect(checkBasicAuth(`Basic ${btoa('nocolon')}`, 'tajne')).toBe(false);
  });

  it('compares strings of different lengths safely', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
    expect(constantTimeEqual('', '')).toBe(true);
    expect(constantTimeEqual('', 'a')).toBe(false);
  });
});

describe('decideAccess', () => {
  const auth = (pass: string) => `Basic ${btoa(`x:${pass}`)}`;

  it('is open locally without a password', () => {
    expect(decideAccess({}, null)).toEqual({ allow: true });
  });

  it('never serves a deployed Vercel site without a password', () => {
    for (const VERCEL_ENV of ['production', 'preview', 'development']) {
      expect(decideAccess({ VERCEL_ENV }, null)).toMatchObject({
        allow: false,
        status: 503,
        challenge: false,
      });
    }
  });

  it('asks for the password and accepts the right one', () => {
    const env = { VERCEL_ENV: 'production', WEB_ACCESS_PASSWORD: 'heslo' };
    expect(decideAccess(env, null)).toMatchObject({ allow: false, status: 401, challenge: true });
    expect(decideAccess(env, auth('spatne'))).toMatchObject({ allow: false, status: 401 });
    expect(decideAccess(env, auth('heslo'))).toEqual({ allow: true });
  });
});

describe('isPublicPath', () => {
  it('opens only the squirrel guide', () => {
    expect(isPublicPath('/veverka')).toBe(true);
    for (const path of ['/', '/admin', '/simulator', '/api/token', '/veverka/admin', '/veverka2']) {
      expect(isPublicPath(path)).toBe(false);
    }
  });
});

describe('issueSimulatorToken', () => {
  const secret = 'web-test-secret-that-is-32-chars-long!';

  it('returns no token when auth is disabled (mock only)', async () => {
    expect(await issueSimulatorToken({})).toEqual({
      ok: true,
      body: { wsUrl: 'ws://localhost:8787/ws', token: null, expiresAt: null, authRequired: false },
    });
  });

  it('refuses to hand out tokens without a web password', async () => {
    const result = await issueSimulatorToken({ SESSION_TOKEN_SECRET: secret });
    expect(result).toMatchObject({ ok: false, status: 503 });
  });

  it('issues a short-lived simulator token the backend accepts', async () => {
    const result = await issueSimulatorToken({
      SESSION_TOKEN_SECRET: secret,
      WEB_ACCESS_PASSWORD: 'heslo',
      BACKEND_WS_URL: 'wss://backend.example/ws',
    });
    expect(result.ok).toBe(true);
    if (!result.ok || !result.body.token) throw new Error('expected token');
    expect(result.body.wsUrl).toBe('wss://backend.example/ws');
    const verified = await verifyToken(result.body.token, secret);
    expect(verified).toMatchObject({ ok: true, payload: { kind: 'simulator' } });
    if (verified.ok) expect(verified.payload.exp - verified.payload.iat).toBe(600);
  });
});

describe('issueDeviceToken', () => {
  const secret = 'web-test-secret-that-is-32-chars-long!';

  it('refuses without a secret or without a web password', async () => {
    expect(await issueDeviceToken({})).toMatchObject({ ok: false, status: 409 });
    expect(await issueDeviceToken({ SESSION_TOKEN_SECRET: secret })).toMatchObject({
      ok: false,
      status: 503,
    });
  });

  it('issues a device token valid for 366 days', async () => {
    const result = await issueDeviceToken({
      SESSION_TOKEN_SECRET: secret,
      WEB_ACCESS_PASSWORD: 'heslo',
      BACKEND_WS_URL: 'wss://backend.example/ws',
    });
    if (!result.ok) throw new Error('expected token');
    expect(result.body.wsUrl).toBe('wss://backend.example/ws');
    const verified = await verifyToken(result.body.token, secret);
    expect(verified).toMatchObject({ ok: true, payload: { kind: 'device' } });
    if (verified.ok) expect(verified.payload.exp - verified.payload.iat).toBe(366 * 86_400);
  });
});

describe('backendHttpBase', () => {
  it('maps WebSocket URLs to HTTP origins', () => {
    expect(backendHttpBase('wss://api.example.com/ws')).toBe('https://api.example.com');
    expect(backendHttpBase('ws://localhost:8787/ws?x=1')).toBe('http://localhost:8787');
  });
});

describe('adminStatusHeaders', () => {
  it('sends no token without a secret (local mock)', async () => {
    expect(await adminStatusHeaders({})).toEqual({});
  });

  it('signs a short-lived admin token with the shared secret', async () => {
    const secret = 's'.repeat(32);
    const headers = await adminStatusHeaders({ SESSION_TOKEN_SECRET: secret });
    const token = headers.authorization?.replace(/^Bearer /, '') ?? '';
    const result = await verifyToken(token, secret);
    expect(result.ok && result.payload.kind).toBe('admin');
    expect(result.ok && result.payload.exp - result.payload.iat).toBe(60);
  });
});

describe('simulator settings', () => {
  function memoryStorage(initial?: string) {
    const data = new Map<string, string>();
    if (initial !== undefined) data.set(SETTINGS_STORAGE_KEY, initial);
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    };
  }

  it('falls back to defaults without storage or with garbage', () => {
    expect(loadSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings(memoryStorage('not json'))).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings(memoryStorage('{"volume":"loud"}'))).toEqual(DEFAULT_SETTINGS);
  });

  it('clamps values to their bounds', () => {
    expect(
      sanitizeSettings({ volume: 3, silenceMs: 10, speechThreshold: 0.5, followUpMs: 60_000 }),
    ).toEqual({ volume: 1, silenceMs: 500, speechThreshold: 0.1, followUpMs: 10_000 });
    expect(sanitizeSettings({ followUpMs: -1 }).followUpMs).toBe(0);
  });

  it('round-trips through storage', () => {
    const storage = memoryStorage();
    const settings = { volume: 0.3, silenceMs: 1500, speechThreshold: 0.04, followUpMs: 0 };
    saveSettings(storage, settings);
    expect(loadSettings(storage)).toEqual(settings);
  });
});
