// Matching runs here, off the main thread, so the plan stays responsive while sheets are aligned.
import type { Mat } from '../affine.ts';
import { phaseCorrelate, search, type Linework, type SearchOpts } from './match.ts';
import { inkOf, matchPictures, prepare, refine, type PicOpts, type Prepared } from './raster.ts';

const lines = new Map<string, Linework>();
const sigs = new Map<string, Map<string, Map<number, number[]>>>();
const pics = new Map<string, Prepared>();

type Msg =
  | { id: number; kind: 'lines'; sheet: string; L: Linework }
  | { id: number; kind: 'drop'; sheet: string }
  | { id: number; kind: 'search'; a: string; b: string; o: SearchOpts }
  | { id: number; kind: 'phase'; a: Float32Array; b: Float32Array; n: number }
  | { id: number; kind: 'pic'; sheet: string; rgba: Uint8ClampedArray; w: number; h: number }
  | { id: number; kind: 'picmatch'; a: string; b: string; o: PicOpts }
  | { id: number; kind: 'picrefine'; a: string; b: string; T: Mat };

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
      pics.delete(m.sheet);
      postMessage({ id: m.id, r: true });
    } else if (m.kind === 'search') {
      const a = lines.get(m.a);
      const b = lines.get(m.b);
      if (!a || !b) throw new Error('linework not loaded');
      postMessage({ id: m.id, r: search(a, b, m.o, cacheFor(m.a, m.b)) });
    } else if (m.kind === 'phase') {
      postMessage({ id: m.id, r: phaseCorrelate(m.a, m.b, m.n) });
    } else if (m.kind === 'pic') {
      pics.set(m.sheet, prepare(inkOf(m.rgba, m.w, m.h)));
      postMessage({ id: m.id, r: true });
    } else if (m.kind === 'picmatch' || m.kind === 'picrefine') {
      const a = pics.get(m.a);
      const b = pics.get(m.b);
      if (!a || !b) throw new Error('picture not loaded');
      postMessage({ id: m.id, r: m.kind === 'picmatch' ? matchPictures(a, b, m.o) : refine(a, b, m.T, false) });
    }
  } catch (err) {
    postMessage({ id: m.id, error: String((err as Error)?.message ?? err) });
  }
};
