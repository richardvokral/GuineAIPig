/**
 * Přehraje konverzace z packages/protocol/fixtures/conversations proti mock backendu,
 * aby fixtures (sdílené s firmwarem) odpovídaly skutečnému chování.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { RunningServer } from '../src/server.js';
import { delay, start, TestClient } from './helpers.js';

interface Step {
  from: 'client' | 'server';
  message?: Record<string, unknown>;
  binaryBytes?: number;
  repeat?: number;
  expectType?: string;
  expectBinary?: boolean;
  exchangeId?: string;
  reason?: string;
  text?: string;
  sound?: string;
}

const dir = new URL('../../../packages/protocol/fixtures/conversations/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.json'));

let server: RunningServer | undefined;
let client: TestClient | undefined;

afterEach(async () => {
  client?.close();
  await server?.close();
  server = client = undefined;
});

describe('protocol conversation fixtures replayed against the mock backend', () => {
  it.each(files)('%s', async (file) => {
    const { steps } = JSON.parse(readFileSync(new URL(file, dir), 'utf8')) as { steps: Step[] };
    server = await start();
    client = await TestClient.connect(server.port);
    for (const step of steps) {
      if (step.from === 'client') {
        if (step.message) client.send(step.message);
        if (step.binaryBytes !== undefined) {
          for (let i = 0; i < (step.repeat ?? 1); i++)
            client.audio((step.binaryBytes / 32000) * 1000);
        }
        continue;
      }
      if (step.expectBinary) {
        for (let i = 0; i < 100 && client.binaryBytes() === 0; i++) await delay(20);
        expect(client.binaryBytes()).toBeGreaterThan(0);
        continue;
      }
      const message = await client.next(step.expectType as never);
      const expected: Record<string, unknown> = {};
      for (const key of ['exchangeId', 'reason', 'text', 'sound'] as const) {
        if (step[key] !== undefined) expected[key] = step[key];
      }
      expect(message).toMatchObject(expected);
    }
  });
});
