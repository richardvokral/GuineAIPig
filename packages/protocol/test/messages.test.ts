import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildJsonSchema,
  decodeClientMessage,
  decodeServerMessage,
  encodeMessage,
  DEFAULT_LIMITS,
  type ClientMessage,
  type ServerMessage,
} from '../src/index.js';

interface ValidFixture {
  name: string;
  direction: 'client' | 'server';
  message: Record<string, unknown>;
}
interface InvalidFixture {
  name: string;
  direction: 'client' | 'server';
  raw: string;
}

const readJson = <T>(path: string): T =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as T;

const valid = readJson<ValidFixture[]>('../fixtures/messages.valid.json');
const invalid = readJson<InvalidFixture[]>('../fixtures/messages.invalid.json');

const decode = (direction: 'client' | 'server', raw: string) =>
  direction === 'client' ? decodeClientMessage(raw) : decodeServerMessage(raw);

describe('valid fixtures', () => {
  it.each(valid.map((f) => [f.name, f] as const))('%s', (_name, fixture) => {
    const result = decode(fixture.direction, JSON.stringify(fixture.message));
    expect(result.ok, result.ok ? '' : result.error).toBe(true);
    if (result.ok) {
      // Neznámá pole se zahazují, známá zůstávají beze změny.
      const { future: _ignored, ...known } = fixture.message;
      expect(result.message).toEqual(known);
      const roundTrip = decode(fixture.direction, encodeMessage(result.message));
      expect(roundTrip).toEqual(result);
    }
  });
});

describe('invalid fixtures', () => {
  it.each(invalid.map((f) => [f.name, f] as const))('%s', (_name, fixture) => {
    const result = decode(fixture.direction, fixture.raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
  });
});

describe('size limit', () => {
  it('rejects JSON larger than maxJsonBytes', () => {
    const big = JSON.stringify({
      type: 'cancel',
      exchangeId: 'a1',
      reason: 'button',
      padding: 'x'.repeat(DEFAULT_LIMITS.maxJsonBytes),
    });
    const result = decodeClientMessage(big);
    expect(result).toEqual({ ok: false, error: 'message larger than 8192 bytes' });
  });

  it('counts bytes, not characters', () => {
    // "ř" má v UTF-8 dva bajty.
    const text = 'ř'.repeat(60);
    const raw = JSON.stringify({ type: 'transcript', exchangeId: 'a1', text });
    expect(decodeServerMessage(raw, raw.length).ok).toBe(false);
    expect(decodeServerMessage(raw, raw.length + 60).ok).toBe(true);
  });
});

describe('client and server sets are disjoint where expected', () => {
  it('client cannot send welcome; server cannot send hello', () => {
    const welcome = valid.find((f) => f.message.type === 'welcome');
    const hello = valid.find((f) => f.message.type === 'hello');
    expect(decodeClientMessage(JSON.stringify(welcome?.message)).ok).toBe(false);
    expect(decodeServerMessage(JSON.stringify(hello?.message)).ok).toBe(false);
  });
});

describe('type narrowing', () => {
  it('discriminates by type', () => {
    const result = decodeClientMessage('{"type":"ping","id":1,"t":5}');
    expect(result.ok).toBe(true);
    if (result.ok && result.message.type === 'ping') {
      const ping: Extract<ClientMessage, { type: 'ping' }> = result.message;
      expect(ping.id).toBe(1);
    }
    const server: ServerMessage = { type: 'pong', id: 1, t: 5 };
    expect(encodeMessage(server)).toBe('{"type":"pong","id":1,"t":5}');
  });
});

describe('generated JSON schema', () => {
  it('is up to date (run npm run build && npm run generate:schema)', () => {
    const committed = readJson<unknown>('../schema/protocol-v1.schema.json');
    expect(committed).toEqual(buildJsonSchema());
  });
});
