/**
 * Pomůcky pro odpověď po částech (PROTOCOL.md 4.6): první věta jde do TTS hned, zbytek za ní.
 */

/** Kratší první část se neposílá zvlášť: samotné „Kvík!“ zní z TTS nepřirozeně. */
export const FIRST_SEGMENT_MIN_CHARS = 24;

/**
 * Kde v dosud napsaném textu končí první část: za koncem věty, za kterou už následuje další
 * text. Vrací index za interpunkcí, nebo undefined, dokud taková věta není.
 */
export function firstSegmentEnd(
  raw: string,
  minChars = FIRST_SEGMENT_MIN_CHARS,
): number | undefined {
  const pattern = /[.!?…]+["“”')\]]*(?=\s+\S)/g;
  for (let match = pattern.exec(raw); match; match = pattern.exec(raw)) {
    const end = match.index + match[0].length;
    if (raw.slice(0, end).trim().length >= minChars) return end;
  }
  return undefined;
}

/**
 * Začne zdroj číst hned a bloky drží, dokud si je odběratel nevyzvedne. Syntéza druhé části
 * tak běží už během přehrávání první. Chyba zdroje se projeví až při čtení.
 */
export function prefetch<T>(source: AsyncIterable<T>): AsyncIterable<T> {
  const items: T[] = [];
  let done = false;
  let failure: { error: unknown } | undefined;
  let wake: (() => void) | undefined;
  void (async () => {
    try {
      for await (const item of source) {
        items.push(item);
        wake?.();
      }
    } catch (error) {
      failure = { error };
    } finally {
      done = true;
      wake?.();
    }
  })();
  return {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const item = items.shift();
        if (item !== undefined) {
          yield item;
          continue;
        }
        if (failure) throw failure.error;
        if (done) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  };
}
