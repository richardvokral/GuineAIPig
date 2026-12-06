import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';
import { ConversationStore } from '../src/history.js';
import { DailyBudget, RateLimiter } from '../src/limits.js';
import { MockSpeechToText, MockTextToSpeech, synthesizeSqueaks } from '../src/providers/mock.js';
import { sleep } from '../src/providers/types.js';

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
