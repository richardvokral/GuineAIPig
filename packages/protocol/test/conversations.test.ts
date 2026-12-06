import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeClientMessage, ServerMessageSchema, ErrorCodeSchema } from '../src/index.js';

interface Step {
  from: 'client' | 'server';
  message?: unknown;
  expectType?: string;
  binaryBytes?: number;
  expectBinary?: boolean;
}

const dir = new URL('../fixtures/conversations/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
const serverTypes = new Set(ServerMessageSchema.options.map((o) => o.shape.type.value));

describe('conversation fixtures are well-formed', () => {
  it('there is at least one conversation', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)('%s', (file) => {
    const data = JSON.parse(readFileSync(new URL(file, dir), 'utf8')) as { steps: Step[] };
    expect(data.steps[0]?.message).toMatchObject({ type: 'hello' });
    for (const step of data.steps) {
      if (step.from === 'client' && step.message !== undefined) {
        const decoded = decodeClientMessage(JSON.stringify(step.message));
        expect(decoded.ok, JSON.stringify(step.message)).toBe(true);
      }
      if (step.from === 'client' && step.binaryBytes !== undefined) {
        expect(step.binaryBytes % 2).toBe(0);
      }
      if (step.from === 'server' && step.expectType !== undefined) {
        expect(serverTypes.has(step.expectType as never)).toBe(true);
      }
    }
  });

  it('error codes are documented in PROTOCOL.md', () => {
    const doc = readFileSync(new URL('../PROTOCOL.md', import.meta.url), 'utf8');
    for (const code of ErrorCodeSchema.options) {
      expect(doc, code).toContain(`\`${code}\``);
    }
  });
});
