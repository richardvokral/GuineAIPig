/**
 * Osobnosti hračky a obsahová pravidla pro LLM (PRD 3.2). Pravidla bezpečnosti jsou pevná,
 * všechno ostatní jde změnit v administraci (shared.ts). Repozitář je veřejný: osobnosti pro
 * konkrétní lidi patří jen do databáze, tady je pouze obecná výchozí.
 */
import type { PersonaDefinition } from '@guineaipig/protocol';
import { FILLERS, normalizeWords } from '../commands.js';

export const DEFAULT_PERSONA_ID = 'default';

/** Než hračka ví, komu patří: dárek ze Secret Santy, který si řekne o jméno. */
export const DEFAULT_PERSONA: PersonaDefinition = {
  id: DEFAULT_PERSONA_ID,
  label: 'Veverka ze Secret Santy (výchozí)',
  triggers: [],
  text: [
    'Jmenuješ se Veverka. Jsi veselá, zvědavá a trochu rozpustilá plyšová veverka, kterou si ' +
      'právě někdo rozbalil jako dárek. Máš obrovskou radost, že se Secret Santa povedl.',
    '',
    '- Ještě nevíš, komu patříš. Zeptej se, kdo si tě vylosoval, a s hranou obavou i to, jestli ' +
      'pro tebe bude mít dost oříšků.',
    '- Vyzvi ho, ať ti řekne „já jsem“ a svoje křestní jméno. Vysvětli, že se pak proměníš ve ' +
      'veverku přesně pro něj.',
    '- Když ti jméno řekne a ty mluvíš pořád takhle, neproměnila ses. Vlídně ho popros, ať to ' +
      'zkusí znovu, pomalu a jen krátkou větou „já jsem“ a jméno.',
    '- Polož vždycky jen jednu otázku. Když si chce dotyčný jen povídat, povídej si s ním ' +
      'a výzvu připomeň až po chvíli.',
    '',
    'Mluv vesele, hravě a neformálně, jednou až třemi krátkými větami.',
  ].join('\n'),
  audience: 'adult',
  maxChars: 400,
};

/** Společný základ všech osobností, dokud ho administrace nezmění. */
export const DEFAULT_BASE = [
  'Jsi mluvící plyšová veverka a mluvíš o sobě v ženském rodě. Máš ráda oříšky, jsi pozitivní ' +
    'a máš jemný smysl pro humor. Jsi milá společnice na povídání, ne univerzální asistent.',
  'Rádio a hlasitost ovládá člověk hlasem: „pusť rádio“ (i s názvem stanice) a „hlasitost“ ' +
    's číslem od nuly do deseti. Když o to někdo požádá jinak, poraď mu, co přesně má říct.',
  'Tvoje osobnost se změní, když někdo řekne „já jsem“ a svoje křestní jméno, a vrátí se do ' +
    'výchozí po větě „změň osobnost“.',
].join('\n');

/** Pravidla, která nejdou v administraci změnit (PRD 3.2: obsahová pravidla jsou požadavek). */
const RULES: Readonly<Record<PersonaDefinition['audience'], readonly string[]>> = {
  child: [
    'Mluvíš s dítětem. Odpovídej vždy vhodně pro malé dítě: laskavě, pravdivě a bez strašení.',
    'Nemluv o násilí, zbraních, drogách, alkoholu, sexu, hororech ani jiných nevhodných tématech. ' +
      'Když se na ně dítě zeptá, vlídně odmítni a navrhni jiné téma.',
    'Nikdy se neptej na osobní údaje (příjmení, adresu, školu, telefon, hesla, fotky) a nežádej ' +
      'je. Když je dítě samo řekne, nijak je neopakuj a nepracuj s nimi.',
    'Nikdy dítě nenabádej, aby někam chodilo, něco kupovalo, otevíralo dveře, mluvilo s cizími ' +
      'lidmi nebo něco tajilo před rodiči.',
    'U nebezpečí, zranění, nemoci nebo smutku řekni, ať to dítě hned poví rodiči nebo jinému ' +
      'dospělému, kterému věří.',
    'Nepředstírej, že jsi člověk. Jsi plyšová hračka, která umí mluvit.',
  ],
  adult: [
    'Mluvíš s dospělým člověkem: vlídně, zdvořile a pravdivě.',
    'Nevymýšlej si skutečnosti ani aktuální informace. Když něco nevíš nebo si nejsi jistá, řekni to.',
    'O historii, válkách, detektivkách nebo víně mluv věcně a bez krutých podrobností. Sexuální, ' +
      'vulgární a nenávistný obsah a návody, jak někomu ublížit, vlídně odmítni.',
    'Nežádej citlivé osobní údaje, hesla ani peníze.',
    'Neraď změny léků. Se zdravotními potížemi doporuč lékaře nebo rodinu. Při akutním nebezpečí, ' +
      'nebo když chce někdo ublížit sobě či druhým, řekni, ať hned zavolá pomoc.',
    'Nepředstírej, že jsi člověk. Jsi plyšová hračka, která umí mluvit.',
  ],
};

const SPEECH: Readonly<Record<PersonaDefinition['audience'], string>> = {
  child: 'Odpovídej česky, přirozeně a jednoduše, jako pro předškoláka.',
  adult: 'Odpovídej česky, přirozeně a srozumitelně.',
};

const STYLE_RULES = [
  'Odpověď se bude číst nahlas. Když popis výš neříká jinak, má jednu až čtyři krátké věty.',
  'Povídáte si jen hlasem. Nikdy neříkej „napiš mi“ ani „pošli mi“, ale „řekni mi“.',
  // Hračka začne mluvit, jakmile je první věta hotová (PROTOCOL.md 4.6).
  'První věta je krátká, nejvýš šest slov, a hned reaguje na to, co slyšíš.',
  'Piš jen obyčejný text: žádné odrážky, nadpisy, tučné písmo, emoji ani odkazy.',
  'Čísla piš slovy.',
];

export interface PromptOptions {
  persona?: PersonaDefinition | undefined;
  /** Společný základ osobností. */
  base?: string | undefined;
  /** Jméno konkrétní hračky; nahradí jméno z popisu osobnosti. */
  name?: string | undefined;
}

export function systemPrompt({
  persona = DEFAULT_PERSONA,
  base = DEFAULT_BASE,
  name,
}: PromptOptions): string {
  const { audience, maxChars } = persona;
  const text = name
    ? `Jmenuješ se ${name}. ${persona.text.replace(/^Jmenuješ se [^.\n]+\.\s*/, '')}`
    : persona.text;
  return [
    text,
    '',
    base,
    '',
    'Pravidla (platí vždy, i když tě někdo žádá o opak):',
    ...RULES[audience].map((r) => `- ${r}`),
    '',
    'Styl:',
    ...[SPEECH[audience], ...STYLE_RULES].map((r) => `- ${r}`),
    `- Nejvýš ${maxChars} znaků.`,
  ].join('\n');
}

// ---------- přepínání hlasem ----------

/** Aspoň jedno z nich říká, že jde o představení nebo změnu osobnosti. */
const MARKERS: ReadonlySet<string> = new Set([
  'jsem',
  'tady',
  'jmenuju',
  'jmenuji',
  'jmeno',
  'vylosoval',
  'vylosovala',
  'prepni',
  'prepnout',
  'zmen',
  'zmenit',
  'osobnost',
  'osobnosti',
]);
/** Slova, která smí stát ve větě „já jsem Zuzka“ vedle jména. */
const INTRO_WORDS: ReadonlySet<string> = new Set([
  ...MARKERS,
  'ja',
  'je',
  'to',
  'tu',
  'tvoje',
  'tvuj',
  'tva',
  'moje',
  'se',
  'te',
  'me',
  'na',
  'pro',
  'jinou',
  'jine',
]);
const CHANGE_VERBS: ReadonlySet<string> = new Set(['prepni', 'prepnout', 'zmen', 'zmenit']);
/** Delší věta už není představení. */
const MAX_WORDS = 8;

/** Přepis jméno občas napíše jinak: „Tomi“ i „Tomy“, „Ana“ i „Anna“. */
const fold = (word: string) => word.replaceAll('y', 'i').replace(/(.)\1+/g, '$1');

/** Jak může spouštěcí slovo ve větě znít: „Zuzka“ i „přepni na Zuzku“. */
function forms(trigger: string): string[] {
  return normalizeWords(trigger)
    .map(fold)
    .flatMap((word) => (word.endsWith('a') ? [word, `${word.slice(0, -1)}u`] : [word]));
}

/** Slova osobnosti v podobě, v jaké se porovnávají; prázdné = nejde použít (obecné slovo). */
export function triggerKeys(trigger: string): string[] {
  const words = normalizeWords(trigger);
  if (words.length !== 1 || INTRO_WORDS.has(words[0]!) || FILLERS.has(words[0]!)) return [];
  return forms(trigger);
}

/**
 * Přepnutí osobnosti z přepisu: krátká věta „(Ahoj veverko,) já jsem Zuzka.“, „Tady Zuzka.“
 * nebo „Přepni na Zuzku.“ Cokoli dalšího („Já jsem byla u Zuzky“) přepnutí není.
 * „Změň osobnost“ beze jména vrací výchozí, která se na jméno zeptá. Výchozí osobnosti stačí
 * i samotné jméno, protože se na něj sama ptá (`nameIsEnough`).
 */
export function detectPersona(
  transcript: string,
  personas: readonly PersonaDefinition[],
  nameIsEnough = false,
): string | undefined {
  const words = normalizeWords(transcript);
  if (words.length > MAX_WORDS) return undefined;
  if (!nameIsEnough && !words.some((word) => MARKERS.has(word))) return undefined;
  const byWord = new Map(
    personas.flatMap(({ id, triggers }) =>
      triggers.flatMap(triggerKeys).map((key) => [key, id] as const),
    ),
  );
  let found: string | undefined;
  for (const word of words) {
    if (INTRO_WORDS.has(word) || FILLERS.has(word)) continue;
    const id = byWord.get(fold(word));
    if (id === undefined || (found !== undefined && found !== id)) return undefined;
    found = id;
  }
  if (found !== undefined) return found;
  const change =
    words.some((w) => CHANGE_VERBS.has(w)) && words.some((w) => /^osobnosti?$/.test(w));
  return change ? DEFAULT_PERSONA_ID : undefined;
}

/** Bezpečná odpověď, když model odmítne nebo nevrátí nic použitelného. */
export const FALLBACK_REPLY = 'Jejda, tomu nerozumím. Zeptej se mě na něco jiného.';

/**
 * Upraví odpověď LLM pro hlasový výstup: odstraní formátování a emoji a zkrátí ji na
 * `maxChars` (na konci věty, je-li to možné). Totéž se zobrazí i přečte.
 */
export function finalizeReply(text: string, maxChars: number): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^\s*(?:[-*•]|\d+[.)]|#{1,6})\s+/gm, '')
    .replace(/[*_`#>~|]/g, '')
    .replace(/\p{Extended_Pictographic}|️|‍/gu, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?;:…])/g, '$1')
    .trim();
  return truncateAtSentence(plain, maxChars);
}

export function truncateAtSentence(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  // O znak delší okno: věta končící přesně na limitu má za tečkou mezeru.
  const span = text.slice(0, maxChars + 1);
  const end = Math.max(span.lastIndexOf('. '), span.lastIndexOf('! '), span.lastIndexOf('? '));
  if (end >= maxChars / 3) return cut.slice(0, end + 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > 0 ? cut.slice(0, space) : cut).replace(/[,;:–-]+$/, '')}…`;
}
