/**
 * Rozpoznání příkazů z přepisu (PRD 3.2): „Pískej!“ → lokální zvuk na zařízení místo LLM a TTS.
 *
 * Příkaz je jen krátká rozkazovací věta. Cokoli dalšího (otázka, zápor, další slovo s významem)
 * příkaz není a jde do LLM: „Proč pískáš?“, „Nepískej“, „Zapískej písničku“.
 */
import type { LocalSoundName } from '@guineaipig/protocol';

export interface Command {
  sound: LocalSoundName;
  /** Co se uloží do kontextu konverzace jako odpověď morčete. */
  historyText: string;
}

const COMMANDS: ReadonlyArray<{ verbs: readonly string[]; command: Command }> = [
  {
    // pískej, zapískej, pískni, kvíkej, zakvíkej, kvíkni, pípej, zapípej, pípni
    verbs: [
      'piskej',
      'zapiskej',
      'piskni',
      'zapiskni',
      'kvikej',
      'zakvikej',
      'kvikni',
      'zakvikni',
      'pipej',
      'zapipej',
      'pipni',
      'zapipni',
    ],
    command: { sound: 'squeak', historyText: '*zapíská: kvík kvík*' },
  },
  {
    // vrň, zavrň, vrněj, zavrněj, vrkej, zavrkej, zapřeď („přeď“ by se po odstranění diakritiky
    // pletlo s „před“)
    verbs: ['vrn', 'zavrn', 'vrnej', 'zavrnej', 'vrkej', 'zavrkej', 'zapred'],
    command: { sound: 'purr', historyText: '*spokojeně vrní*' },
  },
];

/** Slova, která na významu příkazu nic nemění (oslovení, zdvořilost, výplň). */
const FILLERS = new Set([
  'hej',
  'ahoj',
  'morce',
  'morcatko',
  'morcatka',
  'prosim',
  'prosimte',
  'tak',
  'ted',
  'no',
  'a',
  'si',
  'mi',
  'nam',
  'jeste',
  'znovu',
  'zase',
  'nahlas',
  'potichu',
  'hodne',
  'trochu',
  'vic',
  'jednou',
  'pekne',
]);

/** Delší promluva už není jednoduchý příkaz. */
const MAX_WORDS = 8;

const VERB_TO_COMMAND = new Map(
  COMMANDS.flatMap(({ verbs, command }) => verbs.map((verb) => [verb, command] as const)),
);

/** Malá písmena, bez diakritiky a interpunkce: „Zapískej, prosím!“ → ["zapiskej", "prosim"]. */
export function normalizeWords(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

export function detectCommand(transcript: string): Command | undefined {
  const words = normalizeWords(transcript);
  if (words.length === 0 || words.length > MAX_WORDS) return undefined;
  let found: Command | undefined;
  for (const word of words) {
    if (FILLERS.has(word)) continue;
    const command = VERB_TO_COMMAND.get(word);
    if (!command) return undefined; // jiné slovo s významem → není to jednoduchý příkaz
    if (found && found !== command) return undefined; // „pískej a vrň“ → nech na LLM
    found = command;
  }
  return found;
}
