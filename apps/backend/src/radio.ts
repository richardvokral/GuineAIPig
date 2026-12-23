/**
 * Internetové rádio (PRD 3.5): seznam stanic a rozpoznání věty „Pusť rádio Beat“ z přepisu.
 * Zvuk přes backend neteče, zařízení dostane jen adresu (PROTOCOL.md 4.8).
 */
import { FILLERS, normalizeWords } from './commands.js';

export interface Station {
  /** Název pro uživatele. */
  name: string;
  /** Veřejný stream stanice, HTTPS, MP3 nebo AAC (ADTS). */
  url: string;
  /** Jak se stanici říká: malá písmena bez diakritiky, mezer a slova „rádio“; i v 4. pádě. */
  aliases: readonly string[];
}

/** Ověřeno 22. 12. 2026: každá adresa odpovídá 200 a posílá dekódovatelný zvuk. */
export const STATIONS: readonly Station[] = [
  {
    name: 'Radiožurnál',
    url: 'https://rozhlas.stream/radiozurnal.mp3',
    aliases: ['radiozurnal', 'zurnal'],
  },
  { name: 'Dvojka', url: 'https://rozhlas.stream/dvojka.mp3', aliases: ['dvojka', 'dvojku'] },
  { name: 'Vltava', url: 'https://rozhlas.stream/vltava.mp3', aliases: ['vltava', 'vltavu'] },
  { name: 'Plus', url: 'https://rozhlas.stream/plus.mp3', aliases: ['plus'] },
  { name: 'Pohoda', url: 'https://rozhlas.stream/pohoda.mp3', aliases: ['pohoda', 'pohodu'] },
  { name: 'Jazz', url: 'https://rozhlas.stream/jazz.mp3', aliases: ['jazz', 'jazzu', 'dzez'] },
  {
    name: 'D-dur',
    url: 'https://rozhlas.stream/ddur.mp3',
    aliases: ['ddur', 'dedur', 'klasickouhudbu', 'vaznouhudbu'],
  },
  { name: 'Junior', url: 'https://rozhlas.stream/radio_junior.mp3', aliases: ['junior'] },
  {
    name: 'Beat',
    url: 'https://icecast2.play.cz/beat128aac',
    aliases: ['beat', 'bit', 'biit', 'beet'],
  },
  {
    name: 'Classic Praha',
    url: 'https://icecast8.play.cz/classic128.mp3',
    aliases: ['classic', 'classicpraha', 'klasik', 'klasikpraha', 'klasikapraha'],
  },
  {
    name: 'Color',
    url: 'https://icecast8.play.cz/color128.mp3',
    aliases: ['color', 'kolor', 'colour', 'hudbu', 'muziku'],
  },
  {
    name: 'Evropa 2',
    url: 'https://ice.actve.net/fm-evropa2-128',
    aliases: ['evropa2', 'evropu2', 'evropadva', 'evropudva', 'europa2', 'europadva'],
  },
  {
    name: 'Frekvence 1',
    url: 'https://ice.actve.net/fm-frekvence1-128',
    aliases: ['frekvence1', 'frekvenci1', 'frekvencejedna', 'frekvencijedna'],
  },
  {
    name: 'Blaník',
    url: 'https://ice.abradio.cz/blanikcz128.mp3',
    aliases: ['blanik'],
  },
  {
    name: 'Rock Radio',
    url: 'https://ice.abradio.cz/rockradio128.mp3',
    aliases: ['rock', 'rok', 'rockradio', 'rokradio'],
  },
  {
    name: 'Country',
    url: 'https://icecast4.play.cz/country128.mp3',
    aliases: ['country', 'kantry', 'countryradio', 'kantryradio'],
  },
  {
    name: 'Pohádka',
    url: 'https://ice3.radia.cz/pohadka128.mp3',
    aliases: ['pohadka', 'pohadku'],
  },
];

/** „Pusť rádio“ bez názvu stanice. */
export const DEFAULT_STATION = STATIONS[0]!;

export function stationByName(name: string | undefined): Station | undefined {
  return STATIONS.find((station) => station.name === name);
}

/** `unknown` = chtěl stanici, kterou neznáme; `list` = ptá se, co umíme. */
export type RadioRequest =
  { type: 'play'; station: Station } | { type: 'unknown' } | { type: 'list' };

const PLAY_VERBS = new Set([
  'pust',
  'pustte',
  'zapni',
  'zapnete',
  'hraj',
  'zahraj',
  'prehraj',
  'nalad',
]);
/** Jen se slovem „rádio“: „Chci pohádku“ znamená vyprávěj, ne pusť Rádio Pohádka. */
const WEAK_VERBS = new Set(['dej', 'chci']);
/** „Pusť Český rozhlas“ je taky rádio bez názvu stanice. */
const RADIO_WORDS = new Set([
  'radio',
  'radia',
  'radiu',
  'radii',
  'radijko',
  'stanice',
  'stanici',
  'rozhlas',
]);
const RADIO_FILLERS = new Set([
  'cesky',
  'na',
  'tam',
  'nejake',
  'nejakou',
  'me',
  'poslouchat',
  'slyset',
]);
const LIST_WORDS = new Set(['jaka', 'jake', 'ktera', 'ktere', 'umis', 'znas', 'mas', 'vsechna']);
/** Delší věta už není jednoduchý příkaz. */
const MAX_WORDS = 10;

const ALIAS_TO_STATION = new Map(
  STATIONS.flatMap((station) => station.aliases.map((alias) => [alias, station] as const)),
);

/**
 * Věta o rádiu, nebo undefined (jde do LLM). Bez názvu stanice musí zaznít slovo „rádio“;
 * samotné „Rádio Beat“ stačí i bez slovesa. `defaultStation` hraje, když název nezazní.
 */
export function detectRadio(
  transcript: string,
  defaultStation: Station = DEFAULT_STATION,
): RadioRequest | undefined {
  const words = normalizeWords(transcript);
  if (words.length === 0 || words.length > MAX_WORDS) return undefined;
  const mentionsRadio = words.some((word) => RADIO_WORDS.has(word));
  const wantsPlay = words.some(
    (word) => PLAY_VERBS.has(word) || (mentionsRadio && WEAK_VERBS.has(word)),
  );
  const rest = words.filter(
    (word) =>
      !PLAY_VERBS.has(word) &&
      !WEAK_VERBS.has(word) &&
      !RADIO_WORDS.has(word) &&
      !RADIO_FILLERS.has(word) &&
      !FILLERS.has(word),
  );
  const station = ALIAS_TO_STATION.get(rest.join(''));
  if (station && (wantsPlay || mentionsRadio)) return { type: 'play', station };
  if (!mentionsRadio) return undefined;
  if (rest.length > 0 && rest.every((word) => LIST_WORDS.has(word))) return { type: 'list' };
  if (!wantsPlay) return undefined;
  return rest.length === 0 ? { type: 'play', station: defaultStation } : { type: 'unknown' };
}

const names = STATIONS.map((station) => station.name);

/** Pevné odpovědi, které přečte TTS (bez LLM). */
export const RADIO_REPLIES = {
  unsupported: 'Rádio ještě neumím. Potřebuju k tomu novější verzi.',
  unknown: `Tohle rádio neznám. Umím třeba ${names.slice(8, 12).join(', ')} nebo ${names[0]!}.`,
  list: `Umím tahle rádia: ${names.slice(0, -1).join(', ')} a ${names.at(-1)!}. Vypneš mě tlačítkem.`,
} as const;
