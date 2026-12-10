import type { ClientKind } from './messages.js';

/**
 * Podepsaný token: gp1.<payload>.<podpis>, HMAC-SHA256.
 * Používá Web Crypto, funguje v Node.js 22 i v prohlížeči.
 */
export const TOKEN_PREFIX = 'gp1';
export const MAX_TOKEN_LIFETIME_S = 24 * 60 * 60;
/** Token zařízení je uložený v desce, proto platí dlouho (366 dní). */
export const DEVICE_TOKEN_LIFETIME_S = 366 * 24 * 60 * 60;

/** Nejdelší povolená platnost tokenu daného druhu. */
export function maxTokenLifetimeS(kind: TokenKind): number {
  return kind === 'device' ? DEVICE_TOKEN_LIFETIME_S : MAX_TOKEN_LIFETIME_S;
}
export const SIMULATOR_TOKEN_LIFETIME_S = 10 * 60;
/** Token administrace webu pro HTTP `/status` (vydává se na každý dotaz). */
export const ADMIN_TOKEN_LIFETIME_S = 60;

/**
 * Druh tokenu: klient WebSocketu (`simulator`, `device`), nebo `admin` jen pro HTTP `/status`.
 * WebSocket token `admin` odmítne, protože se neshoduje s `hello.client.kind`.
 */
export type TokenKind = ClientKind | 'admin';

export interface TokenPayload {
  kind: TokenKind;
  sub: string;
  iat: number;
  exp: number;
}

export type TokenVerification =
  | { ok: true; payload: TokenPayload }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'not_yet_valid' | 'too_long' };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const padded =
    text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

async function importKey(secret: string): Promise<CryptoKey> {
  if (secret.length < 32) {
    throw new Error('Token secret must be at least 32 characters long');
  }
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function signToken(payload: TokenPayload, secret: string): Promise<string> {
  const key = await importKey(secret);
  const body = `${TOKEN_PREFIX}.${base64UrlEncode(encoder.encode(JSON.stringify(payload)))}`;
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
  return `${body}.${base64UrlEncode(signature)}`;
}

export async function createToken(
  kind: TokenKind,
  sub: string,
  secret: string,
  lifetimeS: number = SIMULATOR_TOKEN_LIFETIME_S,
  nowS: number = Math.floor(Date.now() / 1000),
): Promise<{ token: string; expiresAt: number }> {
  const exp = nowS + Math.min(lifetimeS, maxTokenLifetimeS(kind));
  const token = await signToken({ kind, sub, iat: nowS, exp }, secret);
  return { token, expiresAt: exp };
}

function isPayload(value: unknown): value is TokenPayload {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    (v.kind === 'simulator' || v.kind === 'device' || v.kind === 'admin') &&
    typeof v.sub === 'string' &&
    Number.isInteger(v.iat) &&
    Number.isInteger(v.exp)
  );
}

const CLOCK_SKEW_S = 60;

export async function verifyToken(
  token: string,
  secret: string,
  nowS: number = Math.floor(Date.now() / 1000),
): Promise<TokenVerification> {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return { ok: false, reason: 'malformed' };
  const [prefix, payloadPart, signaturePart] = parts as [string, string, string];
  const signature = base64UrlDecode(signaturePart);
  const payloadBytes = base64UrlDecode(payloadPart);
  if (!signature || !payloadBytes) return { ok: false, reason: 'malformed' };

  const key = await importKey(secret);
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    signature,
    encoder.encode(`${prefix}.${payloadPart}`),
  );
  if (!valid) return { ok: false, reason: 'bad_signature' };

  let payload: unknown;
  try {
    payload = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!isPayload(payload)) return { ok: false, reason: 'malformed' };
  if (payload.exp - payload.iat > maxTokenLifetimeS(payload.kind)) {
    return { ok: false, reason: 'too_long' };
  }
  if (payload.iat > nowS + CLOCK_SKEW_S) return { ok: false, reason: 'not_yet_valid' };
  if (payload.exp <= nowS) return { ok: false, reason: 'expired' };
  return { ok: true, payload };
}
