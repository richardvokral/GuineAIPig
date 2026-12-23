import { describe, expect, it } from 'vitest';
import { parseTriggers, personaId } from '../lib/personas';

describe('persona form', () => {
  it('splits words by commas', () => {
    expect(parseTriggers(' Zuzka, Zuzana,,Zuzka ')).toEqual(['Zuzka', 'Zuzana']);
    expect(parseTriggers('')).toEqual([]);
  });

  it('makes a unique id in the protocol format', () => {
    expect(personaId('Děda Tomáš!', [])).toBe('deda_tomas');
    expect(personaId('Zuzka', ['zuzka', 'zuzka_2'])).toBe('zuzka_3');
    expect(personaId('🐿️', [])).toBe('osobnost');
    expect(personaId('x'.repeat(60), ['x'.repeat(28)])).toMatch(/^[a-z0-9_]{1,32}$/);
  });
});
