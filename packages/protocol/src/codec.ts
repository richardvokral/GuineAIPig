import type { z } from 'zod';
import { DEFAULT_LIMITS } from './constants.js';
import {
  ClientMessageSchema,
  ServerMessageSchema,
  type ClientMessage,
  type ServerMessage,
} from './messages.js';

export type DecodeResult<T> = { ok: true; message: T } | { ok: false; error: string };

const encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
}

function decode<T>(raw: string, schema: z.ZodType<T>, maxBytes: number): DecodeResult<T> {
  if (utf8ByteLength(raw) > maxBytes) {
    return { ok: false, error: `message larger than ${maxBytes} bytes` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'not valid JSON' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: 'message must be a JSON object' };
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    return { ok: false, error: formatIssues(result.error) };
  }
  return { ok: true, message: result.data };
}

export function decodeClientMessage(
  raw: string,
  maxBytes: number = DEFAULT_LIMITS.maxJsonBytes,
): DecodeResult<ClientMessage> {
  return decode(raw, ClientMessageSchema, maxBytes);
}

export function decodeServerMessage(
  raw: string,
  maxBytes: number = DEFAULT_LIMITS.maxJsonBytes,
): DecodeResult<ServerMessage> {
  return decode(raw, ServerMessageSchema, maxBytes);
}

export function encodeMessage(message: ClientMessage | ServerMessage): string {
  return JSON.stringify(message);
}
