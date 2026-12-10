import { describe, expect, it } from 'vitest';
import { detectCommand, normalizeWords } from '../src/commands.js';

describe('normalizeWords', () => {
  it('lowercases and strips diacritics and punctuation', () => {
    expect(normalizeWords('Morčátko, ZAPÍSKEJ, prosím!')).toEqual([
      'morcatko',
      'zapiskej',
      'prosim',
    ]);
    expect(normalizeWords('  …?!  ')).toEqual([]);
  });
});

describe('detectCommand', () => {
  it.each([
    'Pískej!',
    'pískej',
    'Zapískej.',
    'Morčátko, zapískej, prosím.',
    'Hej morče, pískni si!',
    'Ještě jednou zapískej nahlas.',
    'Kvíkni!',
    'Pískej, pískej!',
    'PÍSKEJ',
  ])('squeak: %s', (text) => {
    expect(detectCommand(text)?.sound).toBe('squeak');
  });

  it.each(['Vrň!', 'Morčátko, zavrň.', 'Zavrkej si.'])('purr: %s', (text) => {
    expect(detectCommand(text)?.sound).toBe('purr');
  });

  it.each<[string, number]>([
    ['Hlasitost osm.', 8],
    ['Morče, hlasitost 8', 8],
    ['Hlasitost na 10!', 10],
    ['Nastav hlasitost na trojku, prosím.', 3],
    ['Morčátko, dej hlasitost nula', 0],
    ['hlasitost deset', 10],
  ])('volume: %s', (text, volume) => {
    expect(detectCommand(text)).toMatchObject({ sound: 'squeak', volume });
  });

  it('plain sound commands carry no volume', () => {
    expect(detectCommand('Pískej!')?.volume).toBeUndefined();
  });

  it.each([
    '',
    'Hlasitost.',
    'Hlasitost 11',
    'Hlasitost 3 nebo 4',
    'Jaká je hlasitost?',
    'Hlasitost osm a pískej',
    'Osm.',
    'Proč pískáš?',
    'Umíš pískat?',
    'Nepískej!',
    'Zapískej písničku.',
    'Pískej a vrň.',
    'Ahoj morčátko, jak se máš?',
    'Před domem pískal kos.',
    'Přeď!',
    'Pískej pískej pískej pískej pískej pískej pískej pískej pískej',
  ])('not a command: %s', (text) => {
    expect(detectCommand(text)).toBeUndefined();
  });
});
