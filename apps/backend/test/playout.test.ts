import { describe, expect, it } from 'vitest';
import { audioBytesToMs, msToAudioBytes } from '@guineaipig/protocol';
import { FRAME_BYTES, LEAD_MS, Playout } from '../src/playout.js';

/** Kdy přišel ze syntézy blok a jak dlouhý zvuk nese (ms). */
type Arrival = readonly [at: number, ms: number];

const steady = (count: number, everyMs: number, ms: number): Arrival[] =>
  Array.from({ length: count }, (_, i) => [i * everyMs, ms] as const);

/** Přehraje proud jako zařízení: hraje hned, co dostane, a bez zvuku je ticho. */
function play(arrivals: readonly Arrival[], useBuffer: boolean) {
  let now = 0;
  const playout = new Playout(() => now);
  const totalMs = arrivals.reduce((sum, [, ms]) => sum + ms, 0);
  playout.expect('x'.repeat(Math.round(totalMs / 70)));
  let startedAt: number | undefined;
  let endsAt = 0;
  let gaps = 0;
  let received = 0;
  const receive = (frames: Uint8Array[]) => {
    for (const frame of frames) {
      if (startedAt === undefined) startedAt = endsAt = now;
      if (now > endsAt) {
        gaps++;
        endsAt = now;
      }
      endsAt += audioBytesToMs(frame.byteLength);
      received += frame.byteLength;
    }
  };
  for (const [at, ms] of arrivals) {
    now = at;
    const bytes = new Uint8Array(msToAudioBytes(ms));
    receive(useBuffer ? playout.push(bytes) : [bytes]);
  }
  receive(playout.flush());
  expect(received).toBe(msToAudioBytes(totalMs));
  return { startedAt, gaps, playout };
}

describe('Playout', () => {
  it('does not delay a voice that delivers enough audio at once', () => {
    const { startedAt, gaps } = play([[0, 1000], ...steady(5, 100, 500).slice(1)], true);
    expect(startedAt).toBe(0);
    expect(gaps).toBe(0);
  });

  it('bridges a pause after the first short chunk', () => {
    // Tvar skutečného proudu: krátký začátek, prodleva, pak rychleji než řeč.
    const arrivals: Arrival[] = [
      [0, 80],
      [250, 300],
      [300, 300],
      [350, 600],
      [700, 1500],
    ];
    expect(play(arrivals, false).gaps).toBe(1);
    const buffered = play(arrivals, true);
    expect(buffered.gaps).toBe(0);
    expect(buffered.startedAt).toBe(300);
    expect(buffered.playout).toMatchObject({ holdMs: 300, stalls: 0, stallMs: 0 });
  });

  it('builds a bigger lead for a voice slower than speech', () => {
    const arrivals = steady(40, 110, 100); // 4 s řeči vznikají 4,3 s
    expect(play(arrivals, false).gaps).toBeGreaterThan(30);
    const { gaps, startedAt } = play(arrivals, true);
    expect(gaps).toBe(0);
    expect(startedAt).toBeGreaterThan(LEAD_MS);
    expect(startedAt).toBeLessThanOrEqual(1_600);
  });

  it('turns an unavoidable stutter into a few longer pauses and reports them', () => {
    const arrivals = steady(60, 200, 100); // poloviční rychlost řeči
    expect(play(arrivals, false).gaps).toBe(59);
    const { gaps, playout, startedAt } = play(arrivals, true);
    expect(startedAt).toBeLessThanOrEqual(1_600);
    expect(gaps).toBeLessThanOrEqual(6);
    expect(playout.stalls).toBe(gaps);
    expect(playout.stallMs).toBeGreaterThan(0);
  });

  it('sends frames that fill the playback queue of the device exactly', () => {
    let now = 0;
    const playout = new Playout(() => now);
    const frames = [...playout.push(new Uint8Array(msToAudioBytes(1000)))];
    now = 10;
    frames.push(...playout.push(new Uint8Array(msToAudioBytes(50))));
    expect(frames.length).toBeGreaterThan(10);
    for (const frame of frames) expect(frame.byteLength).toBe(FRAME_BYTES);
    expect(playout.flush().map((f) => f.byteLength)).toEqual([msToAudioBytes(1050) % FRAME_BYTES]);
    expect(playout.flush()).toEqual([]);
  });
});
