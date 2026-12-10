/**
 * Společné HTTP pomůcky pro skutečné poskytovatele. `fetch` jde podstrčit, takže testy
 * běží bez sítě a bez klíčů. Klíče se nikdy nelogují ani neposílají klientovi.
 */
import { ProviderError, type ProviderErrorCode } from './types.js';

export type Fetch = typeof fetch;

/** Pošle požadavek; síťovou chybu a ne-2xx odpověď převede na ProviderError. */
export async function send(
  fetchImpl: Fetch,
  provider: string,
  code: ProviderErrorCode,
  url: string,
  init: RequestInit & { signal: AbortSignal },
): Promise<Response> {
  let res: Response;
  try {
    res = await fetchImpl(url, init);
  } catch (error) {
    if (init.signal.aborted) throw error; // zrušení řeší relace
    throw new ProviderError(code, `${provider}: network error`, { cause: error });
  }
  if (!res.ok) {
    const detail = errorDetail(await res.text().catch(() => ''));
    throw new ProviderError(code, `${provider}: HTTP ${res.status}${detail ? ` (${detail})` : ''}`);
  }
  return res;
}

/** Krátký popis chyby z těla odpovědi (OpenAI `error.message`, ElevenLabs `detail`). */
function errorDetail(body: string): string {
  let text = body;
  try {
    const json = JSON.parse(body) as {
      error?: { message?: unknown; code?: unknown };
      detail?: unknown;
    };
    const detail = json.detail;
    if (json.error && typeof json.error.message === 'string') text = json.error.message;
    else if (typeof detail === 'string') text = detail;
    else if (detail && typeof detail === 'object') {
      const d = detail as { status?: unknown; message?: unknown };
      text = [d.status, d.message].filter((v) => typeof v === 'string').join(': ');
    }
  } catch {
    // není JSON
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, 160);
}

/** JSON z odpovědi, nebo ProviderError. */
export async function readJson<T>(
  res: Response,
  provider: string,
  code: ProviderErrorCode,
): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch (error) {
    throw new ProviderError(code, `${provider}: invalid JSON response`, { cause: error });
  }
}

/**
 * Bajty z těla odpovědi → bloky PCM s16le. Lichý bajt na konci bloku počká na další blok.
 * Při předčasném ukončení (zrušení, limit délky) se tělo odpovědi zavře.
 */
export async function* pcmFromBody(
  res: Response,
  provider: string,
  code: ProviderErrorCode,
): AsyncGenerator<Int16Array> {
  if (!res.body) throw new ProviderError(code, `${provider}: empty response body`);
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  let carry: number | undefined;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (value.byteLength === 0) continue;
      const bytes = carry === undefined ? value : prepend(carry, value);
      const even = bytes.byteLength - (bytes.byteLength % 2);
      carry = even < bytes.byteLength ? bytes[even] : undefined;
      if (even === 0) continue;
      const view = new DataView(bytes.buffer, bytes.byteOffset, even);
      const samples = new Int16Array(even / 2);
      for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true);
      yield samples;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** Události `text/event-stream`: pro každou vrací spojená pole `data`. */
export async function* sseFromBody(
  res: Response,
  provider: string,
  code: ProviderErrorCode,
): AsyncGenerator<string> {
  if (!res.body) throw new ProviderError(code, `${provider}: empty response body`);
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = done ? '' : (events.pop() ?? '');
      for (const event of events) {
        const data = event
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, ''))
          .join('\n');
        if (data !== '') yield data;
      }
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function prepend(byte: number, rest: Uint8Array): Uint8Array {
  const out = new Uint8Array(rest.byteLength + 1);
  out[0] = byte;
  out.set(rest, 1);
  return out;
}
