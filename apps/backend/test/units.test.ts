import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, VERCEL_CONNECTION_POLICY } from '../src/config.js';
import { LATENCY_SAMPLE, percentile, UsageStats } from '../src/stats.js';
import { ConversationStore } from '../src/history.js';
import { DailyBudget, RateLimiter } from '../src/limits.js';
import { MockSpeechToText, MockTextToSpeech, synthesizeSqueaks } from '../src/providers/mock.js';
import { sleep } from '../src/providers/types.js';
import { firstSegmentEnd, prefetch } from '../src/reply-stream.js';
import { resolveRoute } from '../src/server.js';

describe('reply in parts', () => {
  it('finds the end of the first sentence once more text follows', () => {
    expect(firstSegmentEnd('První věta je docela dlouhá.')).toBeUndefined();
    expect(firstSegmentEnd('První věta je docela dlouhá. ')).toBeUndefined();
    const raw = 'První věta je docela dlouhá. Druhá';
    expect(raw.slice(0, firstSegmentEnd(raw))).toBe('První věta je docela dlouhá.');
    // Krátké zvolání se neposílá zvlášť.
    const squeak = 'Kvík! Mám se moc dobře, děkuju. A ty?';
    expect(squeak.slice(0, firstSegmentEnd(squeak))).toBe('Kvík! Mám se moc dobře, děkuju.');
    expect(firstSegmentEnd('Kvík! Ahoj! Jo')).toBeUndefined();
  });

  it('prefetch reads ahead, keeps the order and reports a source error on reading', async () => {
    let produced = 0;
    async function* source(fail: boolean): AsyncGenerator<number> {
      for (let i = 1; i <= 3; i++) {
        await sleep(1, new AbortController().signal);
        produced = i;
        yield i;
      }
      if (fail) throw new Error('source failed');
    }
    const ahead = prefetch(source(false));
    await sleep(30, new AbortController().signal);
    expect(produced).toBe(3);
    const items: number[] = [];
    for await (const item of ahead) items.push(item);
    expect(items).toEqual([1, 2, 3]);

    const failing = prefetch(source(true));
    const read = async (): Promise<number[]> => {
      const out: number[] = [];
      for await (const item of failing) out.push(item);
      return out;
    };
    await expect(read()).rejects.toThrow('source failed');
  });

  it('is on by default and REPLY_STREAMING=false turns it off', () => {
    expect(loadConfig({}).ai.replyStreaming).toBe(true);
    expect(loadConfig({ REPLY_STREAMING: 'true' }).ai.replyStreaming).toBe(true);
    expect(loadConfig({ REPLY_STREAMING: 'false' }).ai.replyStreaming).toBe(false);
    expect(loadConfig({ REPLY_STREAMING: '0' }).ai.replyStreaming).toBe(false);
  });
});

describe('RateLimiter', () => {
  it('allows max events per window per key', () => {
    let now = 0;
    const limiter = new RateLimiter(2, 1000, () => now);
    expect(limiter.tryConsume('a')).toBe(true);
    expect(limiter.tryConsume('a')).toBe(true);
    expect(limiter.tryConsume('a')).toBe(false);
    expect(limiter.tryConsume('b')).toBe(true);
    now = 1000;
    expect(limiter.tryConsume('a')).toBe(true);
  });
});

describe('DailyBudget', () => {
  it('resets at UTC midnight', () => {
    let now = Date.UTC(2026, 11, 6, 23, 59);
    const budget = new DailyBudget(1, () => now);
    expect(budget.tryConsume()).toBe(true);
    expect(budget.tryConsume()).toBe(false);
    expect(budget.remaining).toBe(0);
    now = Date.UTC(2026, 11, 7, 0, 1);
    expect(budget.remaining).toBe(1);
    expect(budget.tryConsume()).toBe(true);
  });
});

describe('ConversationStore', () => {
  it('keeps the last N turns per client and expires them', () => {
    let now = 0;
    const store = new ConversationStore(1000, 3, () => now);
    store.append('a', { role: 'user', text: '1' }, { role: 'assistant', text: '2' });
    store.append('a', { role: 'user', text: '3' }, { role: 'assistant', text: '4' });
    expect(store.get('a').map((t) => t.text)).toEqual(['2', '3', '4']);
    expect(store.get('b')).toEqual([]);
    now = 1001;
    expect(store.get('a')).toEqual([]);
    expect(store.size).toBe(0);
  });
});

describe('loadConfig', () => {
  it('defaults to mock mode without auth', () => {
    const config = loadConfig({});
    expect(config).toMatchObject({ port: 8787, mode: 'mock', tokenSecret: undefined });
    expect(config.limits.maxExchangesPerMinute).toBe(10);
  });

  it('parses values from the environment', () => {
    const config = loadConfig({
      PORT: '9000',
      SESSION_TOKEN_SECRET: 'x'.repeat(32),
      ALLOWED_ORIGINS: 'https://a.example, https://b.example',
      MAX_EXCHANGES_PER_MINUTE: '3',
      LOG_TRANSCRIPTS: 'true',
    });
    expect(config.port).toBe(9000);
    expect(config.allowedOrigins).toEqual(['https://a.example', 'https://b.example']);
    expect(config.limits.maxExchangesPerMinute).toBe(3);
    expect(config.logTranscripts).toBe(true);
  });

  it('reads utterance and response limits within bounds', () => {
    const config = loadConfig({ MAX_UTTERANCE_MS: '10000', MAX_RESPONSE_MS: '20000' });
    expect(config.limits).toMatchObject({ maxUtteranceMs: 10_000, maxResponseMs: 20_000 });
    expect(() => loadConfig({ MAX_UTTERANCE_MS: '120000' })).toThrow(ConfigError);
    expect(() => loadConfig({ MAX_RESPONSE_MS: '1000' })).toThrow(ConfigError);
  });

  it('turns standby and renewal on by default only on Vercel', () => {
    expect(loadConfig({}).connection).toEqual({ idleDisconnectMs: 0, maxConnectionMs: 0 });
    expect(loadConfig({ VERCEL: '1' }).connection).toEqual(VERCEL_CONNECTION_POLICY);
    expect(
      loadConfig({ VERCEL: '1', IDLE_DISCONNECT_MS: '0', MAX_CONNECTION_MS: '240000' }).connection,
    ).toEqual({ idleDisconnectMs: 0, maxConnectionMs: 240_000 });
    expect(loadConfig({ IDLE_DISCONNECT_MS: '60000' }).connection.idleDisconnectMs).toBe(60_000);
    expect(loadConfig({ VERCEL: '1', IDLE_DISCONNECT_MS: '' }).connection).toEqual(
      VERCEL_CONNECTION_POLICY,
    );
    expect(() => loadConfig({ IDLE_DISCONNECT_MS: '500' })).toThrow(ConfigError);
    expect(() => loadConfig({ MAX_CONNECTION_MS: '1000' })).toThrow(ConfigError);
  });

  it('treats an empty secret as unset', () => {
    expect(loadConfig({ SESSION_TOKEN_SECRET: '' }).tokenSecret).toBeUndefined();
  });

  it('rejects short secrets and invalid values', () => {
    expect(() => loadConfig({ SESSION_TOKEN_SECRET: 'short' })).toThrow(ConfigError);
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(ConfigError);
    expect(() => loadConfig({ AI_MODE: 'turbo' })).toThrow(ConfigError);
  });

  it('refuses live mode without a token secret (no anonymous paid endpoint)', () => {
    expect(() => loadConfig({ AI_MODE: 'live' })).toThrow(/SESSION_TOKEN_SECRET/);
  });

  it('refuses to run deployed on Vercel (production or preview) without auth and origins', () => {
    for (const VERCEL_ENV of ['production', 'preview']) {
      expect(() => loadConfig({ VERCEL: '1', VERCEL_ENV })).toThrow(
        /Deployed backend \(VERCEL_ENV\) requires SESSION_TOKEN_SECRET/,
      );
    }
    expect(loadConfig({ VERCEL: '1', VERCEL_ENV: 'development' }).mode).toBe('mock');
  });

  it('refuses to run deployed on Railway without a token secret and allowed origins', () => {
    const deployed = { RAILWAY_ENVIRONMENT_ID: 'env-id' };
    expect(() => loadConfig(deployed)).toThrow(/SESSION_TOKEN_SECRET/);
    expect(() => loadConfig({ ...deployed, SESSION_TOKEN_SECRET: 'x'.repeat(32) })).toThrow(
      /ALLOWED_ORIGINS/,
    );
    const config = loadConfig({
      ...deployed,
      SESSION_TOKEN_SECRET: 'x'.repeat(32),
      ALLOWED_ORIGINS: 'https://web.example',
    });
    expect(config).toMatchObject({ mode: 'mock', allowedOrigins: ['https://web.example'] });
  });
});

describe('mock providers', () => {
  const signal = new AbortController().signal;

  it('mock STT returns empty text for silence', async () => {
    const stt = new MockSpeechToText(0);
    const text = await stt.transcribe(
      { pcm: new Int16Array(16000), sampleRate: 16000 },
      { signal, language: 'cs' },
    );
    expect(text).toBe('');
  });

  it('mock TTS squeaks one tone per word and stops when aborted', async () => {
    expect(synthesizeSqueaks('jedna dva tři').length).toBe(3 * Math.round(0.21 * 16000));
    const tts = new MockTextToSpeech(0);
    const controller = new AbortController();
    let chunks = 0;
    await expect(
      (async () => {
        for await (const _ of tts.synthesize('a b c d e f g h', { signal: controller.signal })) {
          chunks++;
          controller.abort(new Error('stop'));
        }
      })(),
    ).rejects.toThrow('stop');
    expect(chunks).toBe(1);
  });

  it('sleep rejects immediately when already aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('gone'));
    await expect(sleep(1000, controller.signal)).rejects.toThrow('gone');
  });
});

describe('UsageStats', () => {
  it('counts outcomes per UTC day and resets at midnight', () => {
    let now = Date.parse('2026-12-06T23:59:00Z');
    const stats = new UsageStats(() => now);
    stats.recordExchange({
      reason: 'completed',
      utteranceMs: 1500,
      metrics: { totalMs: 900, responseAudioMs: 2000 },
    });
    stats.recordExchange({
      reason: 'completed',
      command: true,
      utteranceMs: 1400,
      metrics: { totalMs: 300 },
    });
    stats.recordExchange({ reason: 'cancelled', utteranceMs: 500 });
    stats.recordExchange({ reason: 'error', errorCode: 'timeout', utteranceMs: 800 });
    stats.recordExchange({ reason: 'error', errorCode: 'timeout', utteranceMs: 0 });
    expect(stats.snapshot(4).today).toEqual({
      date: '2026-12-06',
      budgetUsed: 4,
      completed: 2,
      cancelled: 1,
      errors: 2,
      commands: 1,
      errorsByCode: { timeout: 2 },
      audioInS: 4.2,
      audioOutS: 2,
    });
    now += 120_000;
    const next = stats.snapshot(0);
    expect(next.today).toMatchObject({ date: '2026-12-07', completed: 0, errors: 0 });
    // Latence je klouzavé okno, ne denní.
    expect(next.latency.totalMs).toEqual({ count: 2, p50: 300, p90: 900, max: 900 });
  });

  it('keeps only the last LATENCY_SAMPLE latencies', () => {
    const stats = new UsageStats();
    for (let i = 1; i <= LATENCY_SAMPLE + 10; i++) {
      stats.recordExchange({ reason: 'completed', utteranceMs: 0, metrics: { totalMs: i } });
    }
    const { latency, latencySample } = stats.snapshot(0);
    expect(latencySample).toBe(LATENCY_SAMPLE);
    expect(latency.totalMs).toMatchObject({ count: LATENCY_SAMPLE, max: LATENCY_SAMPLE + 10 });
    expect(latency.sttMs).toBeUndefined();
  });

  it('tracks clients, newest first, and evicts disconnected ones', () => {
    let now = 1_000_000;
    const stats = new UsageStats(() => now);
    for (let i = 0; i < 25; i++) {
      now += 1000;
      stats.clientConnected(`c${i}`, 'simulator', '0.2.0');
      if (i !== 0) stats.clientDisconnected(`c${i}`);
    }
    const { clients } = stats.snapshot(0);
    expect(clients).toHaveLength(20);
    expect(clients[0]).toMatchObject({ id: 'c24', connected: false });
    // c0 je pořád připojený, proto nevypadl.
    expect(clients.find((c) => c.id === 'c0')).toMatchObject({ connected: true });
  });

  it('computes nearest-rank percentiles', () => {
    expect(percentile([], 50)).toBe(0);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9);
    expect(percentile([7], 90)).toBe(7);
  });
});

describe('resolveRoute', () => {
  it('routes by the last path segment or the `route` parameter (Vercel rewrites)', () => {
    expect(resolveRoute('/ws')).toBe('ws');
    expect(resolveRoute('/api/ws')).toBe('ws');
    expect(resolveRoute('/api/ws?route=healthz')).toBe('healthz');
    expect(resolveRoute('/healthz?x=1')).toBe('healthz');
    expect(resolveRoute('/status/')).toBe('status');
    expect(resolveRoute('/')).toBe('root');
    expect(resolveRoute(undefined)).toBe('root');
    expect(resolveRoute('/api/ws?route=root')).toBe('root');
    expect(resolveRoute('/other')).toBeUndefined();
    expect(resolveRoute('/api/ws?route=nope')).toBeUndefined();
  });
});
