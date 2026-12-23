import { describe, expect, it } from 'vitest';
import type { ExchangeRecord } from '@guineaipig/protocol';
import { groupBySpeed } from '../lib/speed';

const record = (extra: Partial<ExchangeRecord> = {}): ExchangeRecord => ({
  at: '2026-12-23T20:00:00.000Z',
  clientId: 'atom-1',
  kind: 'device',
  reason: 'completed',
  utteranceMs: 1000,
  models: { stt: 'stt', llm: 'llm', tts: 'tts' },
  sttMs: 400,
  firstAudioMs: 1000,
  ...extra,
});

describe('groupBySpeed', () => {
  it('averages spoken answers and counts the stuttering ones', () => {
    const [group, ...others] = groupBySpeed([
      record({ firstAudioMs: 1000, sttMs: 300, stalls: 0 }),
      record({ firstAudioMs: 3000, sttMs: 500, stalls: 2, stallMs: 700 }),
      record({ reason: 'error', errorCode: 'tts_failed' }),
      record({ command: true, firstAudioMs: 10 }),
      record({ reason: 'cancelled' }),
    ]);
    expect(others).toEqual([]);
    expect(group).toMatchObject({
      clientId: 'atom-1',
      count: 2,
      firstAudioMs: 2000,
      slowMs: 3000,
      stalled: 1,
      stallMs: 700,
      phases: { settingsMs: 0, sttMs: 400 },
    });
  });

  it('separates toys, models and voices, but not simulators', () => {
    const groups = groupBySpeed([
      record({ voice: 'a' }),
      record(),
      record({ clientId: 'atom-2' }),
      record({ models: { stt: 'stt', llm: 'other', tts: 'tts' } }),
      record({ kind: 'simulator', clientId: 'sim-1' }),
      record({ kind: 'simulator', clientId: 'sim-2' }),
    ]);
    expect(groups.map((g) => [g.clientId, g.models.llm, g.voice, g.count])).toEqual([
      ['atom-1', 'llm', 'a', 1],
      ['atom-1', 'llm', undefined, 1],
      ['atom-2', 'llm', undefined, 1],
      ['atom-1', 'other', undefined, 1],
      [undefined, 'llm', undefined, 2],
    ]);
  });
});
