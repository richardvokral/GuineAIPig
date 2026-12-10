import { describe, expect, it } from 'vitest';
import {
  createToken,
  DEVICE_TOKEN_LIFETIME_S,
  signToken,
  verifyToken,
  MAX_TOKEN_LIFETIME_S,
} from '../src/index.js';

const SECRET = 'test-secret-that-is-at-least-32-chars-long';
const NOW = 1_765_000_000;

describe('session tokens', () => {
  it('round-trips a valid token', async () => {
    const { token, expiresAt } = await createToken('simulator', 'web', SECRET, 600, NOW);
    expect(token.startsWith('gp1.')).toBe(true);
    expect(expiresAt).toBe(NOW + 600);
    const result = await verifyToken(token, SECRET, NOW + 10);
    expect(result).toEqual({
      ok: true,
      payload: { kind: 'simulator', sub: 'web', iat: NOW, exp: NOW + 600 },
    });
  });

  it('rejects an expired token', async () => {
    const { token } = await createToken('simulator', 'web', SECRET, 600, NOW);
    expect(await verifyToken(token, SECRET, NOW + 600)).toEqual({ ok: false, reason: 'expired' });
  });

  it('rejects a token from the future', async () => {
    const { token } = await createToken('simulator', 'web', SECRET, 600, NOW + 3600);
    expect(await verifyToken(token, SECRET, NOW)).toEqual({ ok: false, reason: 'not_yet_valid' });
  });

  it('rejects a wrong secret', async () => {
    const { token } = await createToken('device', 'atom_01', SECRET, 600, NOW);
    const other = 'another-secret-that-is-at-least-32-chars';
    expect(await verifyToken(token, other, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('rejects a tampered payload', async () => {
    const { token } = await createToken('simulator', 'web', SECRET, 600, NOW);
    const [prefix, , signature] = token.split('.');
    const forged = btoa(JSON.stringify({ kind: 'device', sub: 'x', iat: NOW, exp: NOW + 600 }))
      .replace(/=+$/, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    expect(await verifyToken(`${prefix}.${forged}.${signature}`, SECRET, NOW)).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
  });

  it('rejects tokens valid longer than 24 h even when correctly signed', async () => {
    const token = await signToken(
      { kind: 'simulator', sub: 'x', iat: NOW, exp: NOW + MAX_TOKEN_LIFETIME_S + 1 },
      SECRET,
    );
    expect(await verifyToken(token, SECRET, NOW)).toEqual({ ok: false, reason: 'too_long' });
  });

  it('lets device tokens live up to 366 days, not longer', async () => {
    const { token, expiresAt } = await createToken(
      'device',
      'morce',
      SECRET,
      DEVICE_TOKEN_LIFETIME_S * 2,
      NOW,
    );
    expect(expiresAt).toBe(NOW + DEVICE_TOKEN_LIFETIME_S);
    expect(await verifyToken(token, SECRET, NOW + DEVICE_TOKEN_LIFETIME_S - 1)).toMatchObject({
      ok: true,
      payload: { kind: 'device', sub: 'morce' },
    });
    expect(await verifyToken(token, SECRET, NOW + DEVICE_TOKEN_LIFETIME_S)).toEqual({
      ok: false,
      reason: 'expired',
    });
    const tooLong = await signToken(
      { kind: 'device', sub: 'x', iat: NOW, exp: NOW + DEVICE_TOKEN_LIFETIME_S + 1 },
      SECRET,
    );
    expect(await verifyToken(tooLong, SECRET, NOW)).toEqual({ ok: false, reason: 'too_long' });
    const simulator = await createToken('simulator', 'web', SECRET, DEVICE_TOKEN_LIFETIME_S, NOW);
    expect(simulator.expiresAt).toBe(NOW + MAX_TOKEN_LIFETIME_S);
  });

  it.each(['', 'abc', 'gp1.a', 'gp2.a.b', 'gp1.!!.b', 'gp1.e30.e30'])(
    'rejects malformed token %j',
    async (token) => {
      const result = await verifyToken(token, SECRET, NOW);
      expect(result.ok).toBe(false);
    },
  );

  it('refuses short secrets', async () => {
    await expect(createToken('simulator', 'web', 'short')).rejects.toThrow(/32 characters/);
  });
});

describe('admin tokens', () => {
  it('round-trips an admin token', async () => {
    const { token } = await createToken('admin', 'web-admin', SECRET, 60, NOW);
    const result = await verifyToken(token, SECRET, NOW + 1);
    expect(result).toEqual({
      ok: true,
      payload: { kind: 'admin', sub: 'web-admin', iat: NOW, exp: NOW + 60 },
    });
  });

  it('rejects an unknown kind', async () => {
    const token = await signToken(
      { kind: 'root' as 'admin', sub: 'x', iat: NOW, exp: NOW + 60 },
      SECRET,
    );
    expect(await verifyToken(token, SECRET, NOW)).toEqual({ ok: false, reason: 'malformed' });
  });
});
