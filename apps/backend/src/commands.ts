/**
 * Rozpoznání příkazů z přepisu (PRD 3.2): „Pískej!“ → lokální zvuk na zařízení místo LLM a TTS.
 *
 * „Hlasitost osm“ → stejný pokyn s novou hlasitostí zařízení (0–10).
 *
 * Příkaz je jen krátká rozkazovací věta. Cokoli dalšího (otázka, zápor, další slovo s významem)
 * příkaz není a jde do LLM: „Proč pískáš?“, „Nepískej“, „Zapískej písničku“.
 */
import { MAX_VOLUME_LEVEL, type LocalSoundName } from '@guineaipig/protocol';

export interface Command {
  sound: LocalSoundName;
  /** Příkaz „hlasitost 8“: nová hlasitost zařízení 0–10. */
  volume?: number;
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
export const FILLERS: ReadonlySet<string> = new Set([
  'hej',
  'ahoj',
  'morce',
  'morcatko',
  'morcatka',
  'veverko',
  'veverka',
  'veverku',
  'veverce',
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

/** „hlasitost osm“, „hlasitost na 8“, „nastav hlasitost na desítku“. */
const VOLUME_WORDS = new Set(['hlasitost', 'hlasitosti']);
const VOLUME_FILLERS = new Set(['na', 'nastav', 'dej', 'zmen', 'uroven', 'stupen', 'cislo']);
const NUMBER_WORDS: ReadonlyArray<readonly string[]> = [
  ['nula', 'nulu'],
  ['jedna', 'jednu', 'jednicku', 'jednicka'],
  ['dva', 'dve', 'dvojku', 'dvojka'],
  ['tri', 'trojku', 'trojka'],
  ['ctyri', 'ctyrku', 'ctyrka'],
  ['pet', 'petku', 'petka'],
  ['sest', 'sestku', 'sestka'],
  ['sedm', 'sedmicku', 'sedmicka'],
  ['osm', 'osmicku', 'osmicka'],
  ['devet', 'devitku', 'devitka'],
  ['deset', 'desitku', 'desitka'],
];
const WORD_TO_NUMBER = new Map(
  NUMBER_WORDS.flatMap((words, value) => words.map((word) => [word, value] as const)),
);

function detectVolume(words: readonly string[]): Command | undefined {
  if (!words.some((word) => VOLUME_WORDS.has(word))) return undefined;
  let level: number | undefined;
  for (const word of words) {
    if (VOLUME_WORDS.has(word) || VOLUME_FILLERS.has(word) || FILLERS.has(word)) continue;
    const value = /^\d{1,2}$/.test(word) ? Number(word) : WORD_TO_NUMBER.get(word);
    // Jiné slovo, druhé číslo nebo číslo mimo rozsah → není to jednoduchý příkaz.
    if (value === undefined || value > MAX_VOLUME_LEVEL || level !== undefined) return undefined;
    level = value;
  }
  if (level === undefined) return undefined;
  return {
    sound: 'squeak',
    volume: level,
    historyText: `*nastaví si hlasitost na ${level} z ${MAX_VOLUME_LEVEL}*`,
  };
}

export function detectCommand(transcript: string): Command | undefined {
  const words = normalizeWords(transcript);
  if (words.length === 0 || words.length > MAX_WORDS) return undefined;
  const volume = detectVolume(words);
  if (volume) return volume;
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
