// Matching runs here, off the main thread, so the plan stays responsive while sheets are aligned.
import { phaseCorrelate, search, type Linework, type SearchOpts } from './match.ts';

const lines = new Map<string, Linework>();
const sigs = new Map<string, Map<string, Map<number, number[]>>>();

type Msg =
  | { id: number; kind: 'lines'; sheet: string; L: Linework }
  | { id: number; kind: 'drop'; sheet: string }
  | { id: number; kind: 'search'; a: string; b: string; o: SearchOpts }
  | { id: number; kind: 'phase'; a: Float32Array; b: Float32Array; n: number };

/** One signature cache per pair of sheets: 'a' entries belong to the moving sheet, 'b' to the target. */
function cacheFor(a: string, b: string): Map<string, Map<number, number[]>> {
  const key = `${a}>${b}`;
  let c = sigs.get(key);
  if (!c) {
    c = new Map();
    sigs.set(key, c);
    // keep a few pairs only: signatures of a dense sheet are tens of MB
    if (sigs.size > 6) sigs.delete(sigs.keys().next().value!);
  }
  return c;
}

self.onmessage = (e: MessageEvent<Msg>) => {
  const m = e.data;
  try {
    if (m.kind === 'lines') {
      lines.set(m.sheet, m.L);
      for (const k of [...sigs.keys()]) if (k.startsWith(m.sheet + '>') || k.endsWith('>' + m.sheet)) sigs.delete(k);
      postMessage({ id: m.id, r: true });
    } else if (m.kind === 'drop') {
      lines.delete(m.sheet);
      postMessage({ id: m.id, r: true });
    } else if (m.kind === 'search') {
      const a = lines.get(m.a);
      const b = lines.get(m.b);
      if (!a || !b) throw new Error('linework not loaded');
      postMessage({ id: m.id, r: search(a, b, m.o, cacheFor(m.a, m.b)) });
    } else if (m.kind === 'phase') {
      postMessage({ id: m.id, r: phaseCorrelate(m.a, m.b, m.n) });
    }
  } catch (err) {
    postMessage({ id: m.id, error: String((err as Error)?.message ?? err) });
  }
};
