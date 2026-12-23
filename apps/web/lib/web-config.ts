import {
  ADMIN_TOKEN_LIFETIME_S,
  createToken,
  DEVICE_TOKEN_LIFETIME_S,
  SIMULATOR_TOKEN_LIFETIME_S,
} from '@guineaipig/protocol';

export const DEFAULT_BACKEND_WS_URL = 'ws://localhost:8787/ws';

export interface TokenResponse {
  wsUrl: string;
  token: string | null;
  expiresAt: number | null;
  authRequired: boolean;
}

export type TokenResult =
  { ok: true; body: TokenResponse } | { ok: false; status: number; error: string };

/**
 * Vydá krátkodobý token pro simulátor. Bez SESSION_TOKEN_SECRET vrací token null (jen mock).
 * S tajemstvím vyžaduje i WEB_ACCESS_PASSWORD, jinak by tokeny dostal kdokoli (PRD 5).
 */
export async function issueSimulatorToken(
  env: Record<string, string | undefined>,
): Promise<TokenResult> {
  const wsUrl = env.BACKEND_WS_URL || DEFAULT_BACKEND_WS_URL;
  const secret = env.SESSION_TOKEN_SECRET || undefined;
  if (!secret) {
    return { ok: true, body: { wsUrl, token: null, expiresAt: null, authRequired: false } };
  }
  if (!env.WEB_ACCESS_PASSWORD) {
    return {
      ok: false,
      status: 503,
      error: 'WEB_ACCESS_PASSWORD must be set when SESSION_TOKEN_SECRET is set',
    };
  }
  const { token, expiresAt } = await createToken(
    'simulator',
    'web',
    secret,
    SIMULATOR_TOKEN_LIFETIME_S,
  );
  return { ok: true, body: { wsUrl, token, expiresAt, authRequired: true } };
}

export interface DeviceTokenResponse {
  wsUrl: string;
  token: string;
  expiresAt: number;
}

export type DeviceTokenResult =
  { ok: true; body: DeviceTokenResponse } | { ok: false; status: number; error: string };

/**
 * Vydá token zařízení na 366 dní (PROTOCOL.md 7) k uložení do NVS desky. Jen s tajemstvím
 * i heslem webu; kdo token má, může rok mluvit s backendem.
 */
export async function issueDeviceToken(
  env: Record<string, string | undefined>,
): Promise<DeviceTokenResult> {
  const secret = env.SESSION_TOKEN_SECRET || undefined;
  if (!secret) {
    return { ok: false, status: 409, error: 'SESSION_TOKEN_SECRET is not set; no token needed' };
  }
  if (!env.WEB_ACCESS_PASSWORD) {
    return {
      ok: false,
      status: 503,
      error: 'WEB_ACCESS_PASSWORD must be set when SESSION_TOKEN_SECRET is set',
    };
  }
  const wsUrl = env.BACKEND_WS_URL || DEFAULT_BACKEND_WS_URL;
  const { token, expiresAt } = await createToken(
    'device',
    'device',
    secret,
    DEVICE_TOKEN_LIFETIME_S,
  );
  return { ok: true, body: { wsUrl, token, expiresAt } };
}

/** wss://host/ws → https://host (pro /healthz). */
export function backendHttpBase(wsUrl: string): string {
  const url = new URL(wsUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = '';
  url.search = '';
  return url.toString().replace(/\/$/, '');
}

/**
 * Hlavičky pro administrační rozhraní backendu (PROTOCOL.md 9): token `admin` s platností 60 s, podepsaný
 * stejným SESSION_TOKEN_SECRET. Jen na serveru webu, do prohlížeče se token nedostane.
 */
export async function adminStatusHeaders(
  env: Record<string, string | undefined>,
): Promise<Record<string, string>> {
  const secret = env.SESSION_TOKEN_SECRET || undefined;
  if (!secret) return {};
  const { token } = await createToken('admin', 'web-admin', secret, ADMIN_TOKEN_LIFETIME_S);
  return { authorization: `Bearer ${token}` };
}
