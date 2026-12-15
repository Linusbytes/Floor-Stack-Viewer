// One sheet onto another from their linework: what the alignment worker runs for auto-align.
//
//   1. The exact match (match.ts): the stated scale ratio, then quarter turns, then round scale guesses. Fast,
//      and right for sheets plotted from the same CAD file at round scales.
//   2. Its answer is checked on the line ends (similar.ts, refined from where it put the sheet): when the line
//      ends say it is a little off (a scale not quite round, a turn of a fraction of a degree) the refined
//      placement is taken instead.
//   3. When the exact match finds nothing it trusts: the similarity search (labels, then the linework alone).
//
// Pure: run in the worker and in tools/bench-align.mjs.
import type { Mat } from '../affine.ts';
import { SCALE_GUESSES, confident, rotPt, search, type Found, type SearchOpts } from './match.ts';
import { gap, solveSimilarity, type Pts, type SimResult, type SimSheet } from './similar.ts';

export interface PairOpts {
  /** scale ratio from the stated drawing scales (1 when not known) */
  k0: number;
  /** sheet px per PDF point of the target */
  unit: number;
  /** false: the exact match only (as before the similarity search existed) */
  similarity?: boolean;
}

export interface PairResult {
  /** sheet px of A -> sheet px of B */
  T: Mat;
  method: 'vector-base' | 'vector-linework' | 'vector-similarity';
  /** agreeing lines (exact) or line ends (similarity) */
  lines: number;
  nextBest: number;
  spreadPx: number;
  confident: boolean;
  /** placed, but to be looked over */
  check: boolean;
  /** where the similarity placement came from */
  via?: SimResult['via'];
  /** chance level of the similarity score (line ends agreeing a few px off) */
  decoy?: number;
  /** share of the moved sheet's line ends on the other's drawing that agree */
  cover?: number;
}

/** Placements closer than this (target px, anywhere on the sheet) count as the same. */
const SAME_PX = 1.5;

const uniq = (v: number[]) => v.filter((x, i) => v.findIndex((y) => Math.abs(y - x) < 1e-9) === i);

/** The exact match's tries, most likely first (as auto.ts has always run them). */
export function exactTries(k0: number, unit: number): SearchOpts[] {
  const others = uniq([1, ...SCALE_GUESSES]).filter((k) => Math.abs(k - k0) > 1e-9);
  return [
    { ks: [k0], rots: [0], filters: ['grey', 'colour'], unit, first: true },
    { ks: [k0], rots: [0], filters: ['all'], unit, first: true },
    { ks: [k0], rots: [90, 270, 180], filters: ['grey', 'colour'], unit, first: true },
    { ks: others, rots: [0], filters: ['colour'], unit, first: true },
    { ks: others.slice(0, 6), rots: [90, 270, 180], filters: ['colour'], unit, first: true },
  ];
}

export const foundMat = (f: Found): Mat => {
  const [c, s] = rotPt(f.rot, 1, 0);
  return [f.k * c, f.k * s, -f.k * s, f.k * c, f.tx, f.ty];
};

const fromSim = (r: SimResult): PairResult => ({
  T: r.T,
  method: 'vector-similarity',
  lines: r.n,
  nextBest: Math.max(r.runner, r.decoy),
  spreadPx: Number(r.rms.toFixed(3)),
  confident: r.confident,
  check: r.check,
  via: r.via,
  decoy: r.decoy,
  cover: r.cover,
});

export function alignPair(A: SimSheet, B: SimSheet, o: PairOpts, sigCache?: Map<string, Map<number, number[]>>, ptsCache?: Map<string, Pts>): PairResult | null {
  if (A.segs.length < 4 * 30 || B.segs.length < 4 * 30) return null;
  let exact: Found | null = null;
  for (const t of exactTries(o.k0, o.unit)) {
    const f = search(A, B, t, sigCache);
    if (confident(f)) {
      exact = f;
      break;
    }
  }
  if (o.similarity === false) return exact ? { T: foundMat(exact), method: exact.filter === 'grey' ? 'vector-base' : 'vector-linework', lines: exact.votes, nextBest: exact.runner, spreadPx: Number(exact.spread.toFixed(3)), confident: true, check: false } : null;
  if (exact) {
    const Te = foundMat(exact);
    const asExact: PairResult = { T: Te, method: exact.filter === 'grey' ? 'vector-base' : 'vector-linework', lines: exact.votes, nextBest: exact.runner, spreadPx: Number(exact.spread.toFixed(3)), confident: true, check: false };
    const box: [number, number, number, number] = [0, 0, 0, 0];
    {
      // the box of A's linework, to measure how far two placements differ
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < A.segs.length; i += 2) {
        x0 = Math.min(x0, A.segs[i]);
        x1 = Math.max(x1, A.segs[i]);
        y0 = Math.min(y0, A.segs[i + 1]);
        y1 = Math.max(y1, A.segs[i + 1]);
      }
      box.splice(0, 4, x0, y0, x1, y1);
    }
    // checked on the line ends from where it put the sheet: sub-pixel differences are left to the exact match
    const v = solveSimilarity(A, B, { seeds: [Te], seedTol: 3, seedsOnly: true, maxPts: 12000 }, ptsCache);
    if (v && v.confident) return gap(v.T, Te, box) < SAME_PX ? asExact : fromSim(v);
    (globalThis as { FSV_ALIGN_DEBUG?: (s: string, a: null, b: null) => void }).FSV_ALIGN_DEBUG?.(`exact votes ${exact.votes} ratio ${exact.ratio.toFixed(2)}; line ends there: ${v ? `n ${v.n} decoy ${v.decoy} cover ${v.cover.toFixed(3)} runner ${v.runner}` : 'none'}`, null, null);
    // many lines agreeing, far more than anywhere else: as trusted as it always was
    if (exact.votes >= 100 && exact.ratio >= 4) return asExact;
    // a weak exact match the line ends do not back: the full search, which may find better
    const s = solveSimilarity(A, B, { k0: o.k0, seeds: [Te], seedTol: 3, maxPts: 12000 }, ptsCache);
    if (s && gap(s.T, Te, box) >= SAME_PX && (s.confident || s.n > 3 * (v?.n ?? 0))) return fromSim(s);
    if (s && s.confident) return asExact;
    // nothing else either. The base plan's lines at the stated scale, square (the case the exact match was made
    // for: plans of different floors share little else) stay trusted as they always were; a match of other
    // lines, or at a guessed scale or a turn, is placed but to be looked over: on the benchmark every wrong
    // exact match was of that kind
    if (exact.filter === 'grey' && exact.rot === 0 && Math.abs(exact.k - o.k0) < 1e-9) return asExact;
    return { ...asExact, confident: false, check: true };
  }
  const s = solveSimilarity(A, B, { k0: o.k0 }, ptsCache);
  return s ? fromSim(s) : null;
}