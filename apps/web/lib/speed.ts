import type { ExchangeRecord } from '@guineaipig/protocol';

/** Z čeho se skládá čekání na první zvuk, v pořadí, jak jdou za sebou. */
export const PHASES = [
  { key: 'settingsMs', label: 'Čekání na databázi' },
  { key: 'sttMs', label: 'Přepis' },
  { key: 'llmMs', label: 'Odpověď' },
  { key: 'ttsMs', label: 'Hlas' },
  { key: 'bufferMs', label: 'Zásoba zvuku' },
] as const;

export type PhaseKey = (typeof PHASES)[number]['key'];

/** Odpovědi stejné hračky se stejnými modely a hlasem. */
export interface SpeedGroup {
  key: string;
  /** Hračka, nebo undefined pro simulátor. */
  clientId: string | undefined;
  models: ExchangeRecord['models'];
  voice: string | undefined;
  fastMode: boolean | undefined;
  count: number;
  /** Průměry v ms. */
  firstAudioMs: number;
  phases: Record<PhaseKey, number>;
  /** Do téhle doby zazněl první zvuk u 9 z 10 odpovědí. */
  slowMs: number;
  /** Odpovědi, během kterých hračce došel zvuk, a jak dlouhé bylo ticho celkem v průměru. */
  stalled: number;
  stallMs: number;
}

const average = (values: number[]) =>
  values.length === 0 ? 0 : values.reduce((sum, v) => sum + v, 0) / values.length;

/** Mluvené odpovědi po skupinách; naposledy použitá skupina první. */
export function groupBySpeed(records: readonly ExchangeRecord[]): SpeedGroup[] {
  const groups = new Map<string, ExchangeRecord[]>();
  for (const record of records) {
    if (record.reason !== 'completed' || record.command) continue;
    if (record.firstAudioMs === undefined) continue;
    const { stt, llm, tts } = record.models;
    const who = record.kind === 'device' ? record.clientId : '';
    const key = [who, stt, llm, tts, record.voice ?? '', record.fastMode ?? ''].join('|');
    groups.set(key, [...(groups.get(key) ?? []), record]);
  }
  return [...groups].map(([key, items]) => {
    const [latest] = items as [ExchangeRecord];
    const first = items.map((r) => r.firstAudioMs ?? 0).sort((a, b) => a - b);
    const stalled = items.filter((r) => (r.stalls ?? 0) > 0);
    return {
      key,
      clientId: latest.kind === 'device' ? latest.clientId : undefined,
      models: latest.models,
      voice: latest.voice,
      fastMode: latest.fastMode,
      count: items.length,
      firstAudioMs: average(first),
      phases: Object.fromEntries(
        PHASES.map((phase) => [phase.key, average(items.map((r) => r[phase.key] ?? 0))]),
      ) as Record<PhaseKey, number>,
      slowMs: first[Math.ceil(first.length * 0.9) - 1] ?? 0,
      stalled: stalled.length,
      stallMs: average(stalled.map((r) => r.stallMs ?? 0)),
    };
  });
}
