// Matching runs here, off the main thread, so the plan stays responsive while sheets are aligned.
import type { Mat } from '../affine.ts';
import { phaseCorrelate, search, type SearchOpts } from './match.ts';
import { alignPair, type PairOpts } from './pipeline.ts';
import { inkOf, matchPictures, prepare, refine, type PicOpts, type Prepared } from './raster.ts';
import { refineSimilarity, type Pts, type SimSheet } from './similar.ts';

const lines = new Map<string, SimSheet>();
const sigs = new Map<string, Map<string, Map<number, number[]>>>();
const pics = new Map<string, Prepared>();
/** line ends of each sheet (and their search grids), by filter */
const ends = new Map<string, Map<string, Pts>>();

type Msg =
  | { id: number; kind: 'lines'; sheet: string; L: SimSheet }
  | { id: number; kind: 'drop'; sheet: string }
  | { id: number; kind: 'search'; a: string; b: string; o: SearchOpts }
  | { id: number; kind: 'pair'; a: string; b: string; o: PairOpts }
  | { id: number; kind: 'refine'; a: string; b: string; T: Mat; tol: number }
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

/** The similarity search's cache for a pair: its 'a|' keys go to the moving sheet's line ends, 'b|' to the target's. */
function endsFor(a: string, b: string): Map<string, Pts> {
  const of = (s: string) => {
    let m = ends.get(s);
    if (!m) ends.set(s, (m = new Map()));
    return m;
  };
  const route = (k: string): [Map<string, Pts>, string] => [of(k.startsWith('a|') ? a : b), k.slice(2)];
  return {
    get: (k: string) => {
      const [m, kk] = route(k);
      return m.get(kk);
    },
    set: (k: string, v: Pts) => {
      const [m, kk] = route(k);
      m.set(kk, v);
    },
  } as unknown as Map<string, Pts>;
}

self.onmessage = (e: MessageEvent<Msg>) => {
  const m = e.data;
  try {
    if (m.kind === 'lines') {
      lines.set(m.sheet, m.L);
      ends.delete(m.sheet);
      for (const k of [...sigs.keys()]) if (k.startsWith(m.sheet + '>') || k.endsWith('>' + m.sheet)) sigs.delete(k);
      postMessage({ id: m.id, r: true });
    } else if (m.kind === 'drop') {
      lines.delete(m.sheet);
      pics.delete(m.sheet);
      ends.delete(m.sheet);
      postMessage({ id: m.id, r: true });
    } else if (m.kind === 'search' || m.kind === 'pair' || m.kind === 'refine') {
      const a = lines.get(m.a);
      const b = lines.get(m.b);
      if (!a || !b) throw new Error('linework not loaded');
      if (m.kind === 'search') postMessage({ id: m.id, r: search(a, b, m.o, cacheFor(m.a, m.b)) });
      else if (m.kind === 'pair') postMessage({ id: m.id, r: alignPair(a, b, m.o, cacheFor(m.a, m.b), endsFor(m.a, m.b)) });
      else postMessage({ id: m.id, r: refineSimilarity(a, b, m.T, m.tol, endsFor(m.a, m.b)) });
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