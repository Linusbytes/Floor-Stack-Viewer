// Where one CAD sheet sits on another when the two were plotted at any scale, turned by any angle and moved
// anywhere: a similarity transform (scale, rotation, offset) found from the drawings, then checked.
//
//   1. Candidate placements:
//      - from the text labels the two sheets share (a label found once on each sheet is a pair of points; two
//        pairs fix a similarity; the one most pairs agree with wins, RANSAC style, so a few moved or mistyped
//        labels do not matter);
//      - from the linework alone, for sheets with few or no labels: the turn from the histograms of line
//        directions, the scale from the histograms of line lengths (on a log axis a scale is a shift), the
//        offset from the profiles of where the vertical and the horizontal lines lie;
//      - from a placement found some other way (the exact line-by-line match of match.ts).
//   2. Each candidate is refined on the ends of the lines (of the same colour) that fall on each other, by
//      least squares, with the tolerance closing in and ambiguous or far pairs left out (ICP).
//   3. A placement is trusted only when many line ends agree to a fraction of a pixel, far more than agree at
//      the same placement nudged by a few pixels (chance coincidences on a dense sheet), and far more than at
//      any clearly different placement.
//
// Pure functions: run in the alignment worker and in the tests.
import { apply, invert, mul, type Mat } from '../affine.ts';
import { colourFilter, type Filter, type Linework } from './match.ts';

export interface Labels {
  strs: string[];
  /** x y per label (the text's origin), sheet px */
  xy: ArrayLike<number>;
}

export interface SimSheet extends Linework {
  labels?: Labels;
}

// ---------------------------------------------------------------- line ends
export interface Pts {
  x: Float64Array;
  y: Float64Array;
  c: Int32Array;
  n: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  grids: Map<string, Grid>;
}

/** The distinct line ends of the lines that pass the filter (an end shared by two lines counts once). */
export function endpoints(L: Linework, filter: Filter): Pts {
  const want = colourFilter(filter);
  const ok = L.colors.map(want);
  const n = L.segs.length / 4;
  const seen = new Set<number>();
  const xs: number[] = [];
  const ys: number[] = [];
  const cs: number[] = [];
  for (let i = 0; i < n; i++) {
    const ci = L.colorIdx[i];
    if (!ok[ci]) continue;
    for (let e = 0; e < 2; e++) {
      const x = L.segs[i * 4 + e * 2];
      const y = L.segs[i * 4 + e * 2 + 1];
      const key = ((ci % 2048) * 1048576 + (Math.round(x * 8) & 1048575)) * 1048576 + (Math.round(y * 8) & 1048575);
      if (seen.has(key)) continue;
      seen.add(key);
      xs.push(x);
      ys.push(y);
      cs.push(ci);
    }
  }
  return pts(Float64Array.from(xs), Float64Array.from(ys), Int32Array.from(cs));
}

function pts(x: Float64Array, y: Float64Array, c: Int32Array): Pts {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < x.length; i++) {
    if (x[i] < minX) minX = x[i];
    if (x[i] > maxX) maxX = x[i];
    if (y[i] < minY) minY = y[i];
    if (y[i] > maxY) maxY = y[i];
  }
  return { x, y, c, n: x.length, minX, minY, maxX, maxY, grids: new Map() };
}

/** At most `max` of the points, spread evenly over the list (deterministic). */
export function sample(P: Pts, max: number): Pts {
  if (P.n <= max) return P;
  const x = new Float64Array(max), y = new Float64Array(max), c = new Int32Array(max);
  for (let k = 0; k < max; k++) {
    const i = Math.floor(((k + 0.5) * P.n) / max);
    x[k] = P.x[i];
    y[k] = P.y[i];
    c[k] = P.c[i];
  }
  return pts(x, y, c);
}

/** The points with their colour indices renamed from one sheet's colour list to another's (unknown: none). */
function remap(P: Pts, from: string[], to: string[]): Pts {
  const idx = new Map(to.map((c, i) => [c, i]));
  const c = new Int32Array(P.n);
  for (let i = 0; i < P.n; i++) c[i] = idx.get(from[P.c[i]]) ?? 2047;
  return { ...P, c, grids: new Map() };
}

// ---------------------------------------------------------------- a grid to find near points fast
interface Grid {
  cell: number;
  colour: boolean;
  ox: number;
  oy: number;
  map: Map<number, number[]>;
}

const gkey = (col: number, gx: number, gy: number) => ((col % 2048) * 2097152 + gy) * 2097152 + gx;

function gridOf(P: Pts, cell: number, colour: boolean): Grid {
  const tag = `${cell}|${colour}`;
  let g = P.grids.get(tag);
  if (g) return g;
  const ox = P.minX - 2 * cell;
  const oy = P.minY - 2 * cell;
  const map = new Map<number, number[]>();
  for (let i = 0; i < P.n; i++) {
    const k = gkey(colour ? P.c[i] : 0, Math.floor((P.x[i] - ox) / cell), Math.floor((P.y[i] - oy) / cell));
    const a = map.get(k);
    if (a) a.push(i);
    else map.set(k, [i]);
  }
  g = { cell, colour, ox, oy, map };
  if (P.grids.size > 12) P.grids.delete(P.grids.keys().next().value!);
  P.grids.set(tag, g);
  return g;
}

/** Cell sizes in use: tolerances are rounded up to these so grids are reused. */
const cellFor = (tol: number) => Math.pow(2, Math.ceil(Math.log2(Math.max(0.25, tol))));

interface Pairs {
  ia: Int32Array;
  ib: Int32Array;
  d: Float64Array;
  n: number;
}

/**
 * Each point of A (moved by T) paired with the nearest point of B (of its colour) within tol, when no other
 * point of B is nearly as near (uniq: the second nearest must be at least uniq times as far).
 */
function correspond(T: Mat, A: Pts, B: Pts, tol: number, colour: boolean, uniq: number): Pairs {
  const G = gridOf(B, cellFor(tol), colour);
  const cell = G.cell;
  const ia = new Int32Array(A.n), ib = new Int32Array(A.n), dd = new Float64Array(A.n);
  let n = 0;
  const t2 = tol * tol;
  const [a, b, c, d, e, f] = T;
  for (let i = 0; i < A.n; i++) {
    const X = a * A.x[i] + c * A.y[i] + e;
    const Y = b * A.x[i] + d * A.y[i] + f;
    const gx = Math.floor((X - G.ox) / cell);
    const gy = Math.floor((Y - G.oy) / cell);
    if (gx < 1 || gy < 1 || gx > 2097000 || gy > 2097000) continue;
    const col = colour ? A.c[i] : 0;
    let best = Infinity, second = Infinity, bi = -1;
    for (let ox = -1; ox <= 1; ox++)
      for (let oy = -1; oy <= 1; oy++) {
        const list = G.map.get(gkey(col, gx + ox, gy + oy));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const j = list[k];
          const dx = B.x[j] - X, dy = B.y[j] - Y;
          const q = dx * dx + dy * dy;
          if (q < best) {
            second = best;
            best = q;
            bi = j;
          } else if (q < second) second = q;
        }
      }
    if (bi < 0 || best > t2) continue;
    const r = Math.sqrt(best);
    if (uniq > 1 && Math.sqrt(second) < uniq * r + 0.05 * tol) continue;
    ia[n] = i;
    ib[n] = bi;
    dd[n] = r;
    n++;
  }
  return { ia, ib, d: dd, n };
}

/** Least squares similarity taking A's points onto B's points of the pairs (those with keep[k] when given). */
function fitPairs(A: Pts, B: Pts, P: Pairs, keep?: Uint8Array): Mat | null {
  let n = 0, ax = 0, ay = 0, bx = 0, by = 0;
  for (let k = 0; k < P.n; k++) {
    if (keep && !keep[k]) continue;
    n++;
    ax += A.x[P.ia[k]];
    ay += A.y[P.ia[k]];
    bx += B.x[P.ib[k]];
    by += B.y[P.ib[k]];
  }
  if (n < 3) return null;
  ax /= n; ay /= n; bx /= n; by /= n;
  let sc = 0, ss = 0, sa = 0;
  for (let k = 0; k < P.n; k++) {
    if (keep && !keep[k]) continue;
    const px = A.x[P.ia[k]] - ax, py = A.y[P.ia[k]] - ay;
    const qx = B.x[P.ib[k]] - bx, qy = B.y[P.ib[k]] - by;
    sc += px * qx + py * qy;
    ss += px * qy - py * qx;
    sa += px * px + py * py;
  }
  if (sa < 1e-9) return null;
  const ca = sc / sa, sn = ss / sa;
  return [ca, sn, -sn, ca, bx - (ca * ax - sn * ay), by - (sn * ax + ca * ay)];
}

/** Similarity from two point pairs: p1 -> q1, p2 -> q2. */
export function simFrom2(p1x: number, p1y: number, p2x: number, p2y: number, q1x: number, q1y: number, q2x: number, q2y: number): Mat | null {
  const ux = p2x - p1x, uy = p2y - p1y;
  const vx = q2x - q1x, vy = q2y - q1y;
  const den = ux * ux + uy * uy;
  if (den < 1e-9) return null;
  const ca = (ux * vx + uy * vy) / den;
  const sn = (ux * vy - uy * vx) / den;
  return [ca, sn, -sn, ca, q1x - (ca * p1x - sn * p1y), q1y - (sn * p1x + ca * p1y)];
}

export const scaleOf = (T: Mat): number => Math.hypot(T[0], T[1]);
export const degOf = (T: Mat): number => (Math.atan2(T[1], T[0]) * 180) / Math.PI;

/** Largest distance (target px) between where two transforms put the corners of a box of A. */
export function gap(T1: Mat, T2: Mat, box: [number, number, number, number]): number {
  let m = 0;
  for (const [x, y] of [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]]) {
    const p = apply(T1, [x, y]);
    const q = apply(T2, [x, y]);
    m = Math.max(m, Math.hypot(p[0] - q[0], p[1] - q[1]));
  }
  return m;
}

const boxOf = (P: Pts): [number, number, number, number] => [P.minX, P.minY, P.maxX, P.maxY];
// ---------------------------------------------------------------- refinement
export interface Fit {
  T: Mat;
  /** line ends paired at the last step */
  n: number;
  /** RMS distance of the pairs, target px */
  rms: number;
}

export interface IcpOpts {
  /** how far off the candidate may be, target px */
  tol0: number;
  tolMin?: number;
  colour: boolean;
  /** give up when fewer pairs than this are found at the first steps */
  minPairs?: number;
}

/** Refines T (A px -> B px) on the line ends that fall on each other: ICP with a closing tolerance. */
export function icp(T0: Mat, A: Pts, B: Pts, o: IcpOpts): Fit | null {
  let T = T0;
  const tolMin = o.tolMin ?? 0.6;
  let tol = Math.max(o.tol0, tolMin);
  const box = boxOf(A);
  let last: Fit | null = null;
  let atTol = 0;
  for (let step = 0; step < 40; step++) {
    const uniq = tol > 4 ? 1.4 : 2.5;
    const P = correspond(T, A, B, tol, o.colour, uniq);
    if (P.n < (step < 2 ? (o.minPairs ?? 12) : 12)) return last;
    // leave out the far pairs (beyond 2.5 times the typical distance), then fit
    const ds = Array.from(P.d.subarray(0, P.n)).sort((p, q) => p - q);
    const med = ds[ds.length >> 1];
    const cut = Math.max(2.5 * 1.4826 * med, tolMin * 0.5);
    const keep = new Uint8Array(P.n);
    let kept = 0;
    for (let k = 0; k < P.n; k++)
      if (P.d[k] <= cut) {
        keep[k] = 1;
        kept++;
      }
    const N = fitPairs(A, B, P, keep);
    if (!N) return last;
    const s = scaleOf(N);
    if (!(s > 1e-4 && s < 1e4)) return last;
    const moved = gap(N, T, box);
    T = N;
    let sse = 0;
    for (let k = 0; k < P.n; k++)
      if (keep[k]) {
        const i = P.ia[k], j = P.ib[k];
        const x = T[0] * A.x[i] + T[2] * A.y[i] + T[4] - B.x[j];
        const y = T[1] * A.x[i] + T[3] * A.y[i] + T[5] - B.y[j];
        sse += x * x + y * y;
      }
    last = { T, n: kept, rms: Math.sqrt(sse / Math.max(1, kept)) };
    atTol++;
    if (tol <= tolMin + 1e-9) {
      if (moved < 0.02 || atTol >= 4) break;
    } else if (moved < 0.25 * tol || atTol >= 3) {
      tol = Math.max(tolMin, tol / 2);
      atTol = 0;
    }
  }
  return last;
}

/**
 * The offset (target px, within r) by which a roughly right placement is off: every line end of A votes for
 * the shift to each line end of B of its colour near where it lands; the shift most agree on wins. Corrects
 * a candidate that is tens of px off before the closing refinement, which only reaches a few tolerances.
 */
export function localShift(T: Mat, A: Pts, B: Pts, r: number, colour: boolean, bin = 2, maxA = 2500): { T: Mat; votes: number; runner: number } {
  const S = sample(A, maxA);
  const G = gridOf(B, cellFor(r), colour);
  const cell = G.cell;
  const nb = Math.ceil(r / bin);
  const w = 2 * nb + 1;
  const votes = new Float32Array(w * w);
  const r2 = r * r;
  for (let i = 0; i < S.n; i++) {
    const X = T[0] * S.x[i] + T[2] * S.y[i] + T[4];
    const Y = T[1] * S.x[i] + T[3] * S.y[i] + T[5];
    const gx = Math.floor((X - G.ox) / cell), gy = Math.floor((Y - G.oy) / cell);
    if (gx < 1 || gy < 1 || gx > 2097000 || gy > 2097000) continue;
    const col = colour ? S.c[i] : 0;
    for (let ox = -1; ox <= 1; ox++)
      for (let oy = -1; oy <= 1; oy++) {
        const list = G.map.get(gkey(col, gx + ox, gy + oy));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const dx = B.x[list[k]] - X, dy = B.y[list[k]] - Y;
          if (dx * dx + dy * dy > r2) continue;
          votes[(Math.round(dy / bin) + nb) * w + Math.round(dx / bin) + nb]++;
        }
      }
  }
  // the peak after pooling each bin with its neighbours, then the mean shift around it
  let best = -1, bi = 0, bj = 0;
  for (let j = 1; j < w - 1; j++)
    for (let i = 1; i < w - 1; i++) {
      let s = 0;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) s += votes[(j + a) * w + i + b];
      if (s > best) [best, bi, bj] = [s, i, j];
    }
  let sx = 0, sy = 0, sw = 0;
  for (let a = -1; a <= 1; a++)
    for (let b = -1; b <= 1; b++) {
      const v = votes[(bj + a) * w + bi + b];
      sx += v * (bi + b - nb) * bin;
      sy += v * (bj + a - nb) * bin;
      sw += v;
    }
  if (!sw) return { T, votes: 0, runner: 0 };
  // the best clearly different shift, pooled the same way
  let runner = 0;
  for (let j = 1; j < w - 1; j++)
    for (let i = 1; i < w - 1; i++) {
      if (Math.abs(i - bi) <= 3 && Math.abs(j - bj) <= 3) continue;
      let s = 0;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) s += votes[(j + a) * w + i + b];
      if (s > runner) runner = s;
    }
  return { T: [T[0], T[1], T[2], T[3], T[4] + sx / sw, T[5] + sy / sw], votes: best, runner };
}

/**
 * Puts right a placement that is roughly right (scale within a per cent or two, turn within a degree, offset
 * within r): the shift is voted for in each of a grid of patches of A, and a similarity is fitted to where the
 * patches say they belong (pairs of patches, the fit most agree with, then least squares). A placement whose
 * scale or turn is a little off is off by different amounts in different patches; this reads both.
 */
export function patchRefine(T: Mat, A: Pts, B: Pts, r: number, colour: boolean): Mat {
  const nx = 4, ny = 4;
  const w = (A.maxX - A.minX) / nx || 1, h = (A.maxY - A.minY) / ny || 1;
  const cells: number[][] = Array.from({ length: nx * ny }, () => []);
  for (let i = 0; i < A.n; i++) {
    const cx = Math.min(nx - 1, Math.floor((A.x[i] - A.minX) / w));
    const cy = Math.min(ny - 1, Math.floor((A.y[i] - A.minY) / h));
    cells[cy * nx + cx].push(i);
  }
  const src: number[] = [], dst: number[] = [], wt: number[] = [];
  for (const idx of cells) {
    if (idx.length < 40) continue;
    const P = pts(Float64Array.from(idx.map((i) => A.x[i])), Float64Array.from(idx.map((i) => A.y[i])), Int32Array.from(idx.map((i) => A.c[i])));
    const s = localShift(T, P, B, r, colour, 2, 900);
    if (s.votes < 12 || s.votes < 1.4 * s.runner) continue;
    // the patch's middle, and where the shift puts it
    let mx = 0, my = 0;
    for (const i of idx) {
      mx += A.x[i];
      my += A.y[i];
    }
    mx /= idx.length;
    my /= idx.length;
    src.push(mx, my);
    dst.push(...apply(s.T, [mx, my]));
    wt.push(s.votes);
  }
  const n = wt.length;
  if (n === 0) return T;
  if (n < 3) {
    // too few patches to read scale and turn: the best one's shift
    let b = 0;
    for (let k = 1; k < n; k++) if (wt[k] > wt[b]) b = k;
    const p = apply(T, [src[2 * b], src[2 * b + 1]]);
    return [T[0], T[1], T[2], T[3], T[4] + dst[2 * b] - p[0], T[5] + dst[2 * b + 1] - p[1]];
  }
  const tol = Math.max(4, r / 20);
  let best: number[] = [];
  for (let p = 0; p < n; p++)
    for (let q = p + 1; q < n; q++) {
      const M = simFrom2(src[2 * p], src[2 * p + 1], src[2 * q], src[2 * q + 1], dst[2 * p], dst[2 * p + 1], dst[2 * q], dst[2 * q + 1]);
      if (!M) continue;
      // no more than a few per cent of scale and a few degrees of turn from where it started
      const ds = scaleOf(M) / scaleOf(T), dd = Math.abs(((degOf(M) - degOf(T) + 540) % 360) - 180);
      if (Math.abs(Math.log(ds)) > 0.05 || dd > 3) continue;
      const inl: number[] = [];
      for (let k = 0; k < n; k++) {
        const e = apply(M, [src[2 * k], src[2 * k + 1]]);
        if (Math.hypot(e[0] - dst[2 * k], e[1] - dst[2 * k + 1]) <= tol) inl.push(k);
      }
      if (inl.length > best.length) best = inl;
    }
  if (best.length < 3) return T;
  const P = pts(Float64Array.from(best.map((k) => src[2 * k])), Float64Array.from(best.map((k) => src[2 * k + 1])), new Int32Array(best.length));
  const Q = pts(Float64Array.from(best.map((k) => dst[2 * k])), Float64Array.from(best.map((k) => dst[2 * k + 1])), new Int32Array(best.length));
  const ids = Int32Array.from(best.keys());
  return fitPairs(P, Q, { ia: ids, ib: ids, d: new Float64Array(best.length), n: best.length }) ?? T;
}

export interface Score {
  /** line ends of A that fall within tol of a line end of B (unambiguously) */
  n: number;
  rms: number;
  /** the most found at the same placement nudged by a few px: what chance alone gives on these sheets */
  decoy: number;
  /** share of A's line ends that land on B's drawing and agree */
  cover: number;
}

/** How well a placement fits: agreeing line ends, against the same placement nudged a little. */
export function score(T: Mat, A: Pts, B: Pts, colour: boolean, tol = 0.6): Score {
  const P = correspond(T, A, B, tol, colour, 2);
  let sse = 0;
  for (let k = 0; k < P.n; k++) sse += P.d[k] * P.d[k];
  let decoy = 0;
  const nudge = Math.max(4, 8 * tol);
  for (const [dx, dy] of [[0.83, 0.55], [-0.46, 0.89], [0.71, -0.7], [-0.6, -0.8]]) {
    const D: Mat = [T[0], T[1], T[2], T[3], T[4] + dx * nudge, T[5] + dy * nudge];
    decoy = Math.max(decoy, correspond(D, A, B, tol, colour, 2).n);
  }
  let inside = 0;
  for (let i = 0; i < A.n; i++) {
    const x = T[0] * A.x[i] + T[2] * A.y[i] + T[4], y = T[1] * A.x[i] + T[3] * A.y[i] + T[5];
    if (x >= B.minX && x <= B.maxX && y >= B.minY && y <= B.maxY) inside++;
  }
  return { n: P.n, rms: P.n ? Math.sqrt(sse / P.n) : 0, decoy, cover: P.n / Math.max(1, inside) };
}

// ---------------------------------------------------------------- candidates from labels
export interface Cand {
  T: Mat;
  /** how far off it may be, target px */
  tol: number;
  via: 'labels' | 'geometry' | 'seed';
  /** support where it came from (labels agreeing, or profile match) */
  support: number;
}

const wordy = /[A-Za-z0-9]/;

/** Candidates from the labels found exactly once on each sheet (RANSAC over pairs of labels). */
export function fromLabels(a: Labels, b: Labels, diagB: number, maxIter = 4000): Cand[] {
  const once = (L: Labels) => {
    const m = new Map<string, number>();
    for (let i = 0; i < L.strs.length; i++) {
      const s = L.strs[i].trim();
      if (s.length < 2 || !wordy.test(s)) continue;
      m.set(s, m.has(s) ? -1 : i);
    }
    return m;
  };
  const ua = once(a), ub = once(b);
  const pa: number[] = [], pb: number[] = [];
  for (const [s, i] of ua) {
    const j = ub.get(s);
    if (i >= 0 && j !== undefined && j >= 0) {
      pa.push(a.xy[2 * i], a.xy[2 * i + 1]);
      pb.push(b.xy[2 * j], b.xy[2 * j + 1]);
    }
  }
  const n = pa.length / 2;
  if (n < 3) return [];
  let minAx = Infinity, maxAx = -Infinity, minAy = Infinity, maxAy = -Infinity;
  for (let i = 0; i < n; i++) {
    minAx = Math.min(minAx, pa[2 * i]);
    maxAx = Math.max(maxAx, pa[2 * i]);
    minAy = Math.min(minAy, pa[2 * i + 1]);
    maxAy = Math.max(maxAy, pa[2 * i + 1]);
  }
  const spreadA = Math.hypot(maxAx - minAx, maxAy - minAy);
  const tolL = 0.008 * diagB;
  const resid = (T: Mat, k: number) => Math.hypot(T[0] * pa[2 * k] + T[2] * pa[2 * k + 1] + T[4] - pb[2 * k], T[1] * pa[2 * k] + T[3] * pa[2 * k + 1] + T[5] - pb[2 * k + 1]);
  const inliers = (T: Mat, tol: number) => {
    const out: number[] = [];
    for (let k = 0; k < n; k++) if (resid(T, k) <= tol) out.push(k);
    return out;
  };
  const tried: { T: Mat; c: number }[] = [];
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000;
  const all = (n * (n - 1)) / 2 <= maxIter;
  const iters = all ? (n * (n - 1)) / 2 : maxIter;
  let i = 0, j = 1;
  for (let it = 0; it < iters; it++) {
    let p: number, q: number;
    if (all) {
      p = i;
      q = j;
      if (++j >= n) {
        i++;
        j = i + 1;
      }
    } else {
      p = Math.floor(rnd() * n);
      q = Math.floor(rnd() * n);
      if (p === q) continue;
    }
    const da = Math.hypot(pa[2 * q] - pa[2 * p], pa[2 * q + 1] - pa[2 * p + 1]);
    if (da < 0.1 * spreadA) continue;
    const T = simFrom2(pa[2 * p], pa[2 * p + 1], pa[2 * q], pa[2 * q + 1], pb[2 * p], pb[2 * p + 1], pb[2 * q], pb[2 * q + 1]);
    if (!T) continue;
    const s = scaleOf(T);
    if (s < 0.02 || s > 50) continue;
    let c = 0;
    for (let k = 0; k < n; k++) if (resid(T, k) <= tolL) c++;
    if (c >= 3) tried.push({ T, c });
  }
  tried.sort((u, v) => v.c - u.c);
  // refine the best few on their agreeing labels, keep the distinct ones
  const out: Cand[] = [];
  const boxA: [number, number, number, number] = [minAx, minAy, maxAx, maxAy];
  for (const t of tried.slice(0, 60)) {
    let T = t.T;
    let c = t.c;
    for (let r = 0; r < 4; r++) {
      const inl = inliers(T, r < 2 ? tolL : tolL / 3);
      if (inl.length < 3) break;
      const A = pts(Float64Array.from(inl.map((k) => pa[2 * k])), Float64Array.from(inl.map((k) => pa[2 * k + 1])), new Int32Array(inl.length));
      const B = pts(Float64Array.from(inl.map((k) => pb[2 * k])), Float64Array.from(inl.map((k) => pb[2 * k + 1])), new Int32Array(inl.length));
      const idx = Int32Array.from(inl.keys());
      const F = fitPairs(A, B, { ia: idx, ib: idx, d: new Float64Array(inl.length), n: inl.length });
      if (!F) break;
      T = F;
      c = inl.length;
    }
    if (out.some((o) => gap(o.T, T, boxA) < 0.02 * diagB)) continue;
    // how far the labels themselves are off: the starting tolerance of the refinement
    const res = inliers(T, tolL).map((k) => resid(T, k)).sort((u, v) => u - v);
    const typical = res.length ? res[Math.floor(res.length * 0.75)] : tolL;
    out.push({ T, tol: Math.min(tolL, Math.max(3, 3 * typical)), via: 'labels', support: c });
    if (out.length >= 4) break;
  }
  return out;
}
// ---------------------------------------------------------------- candidates from the linework alone
const DEG = Math.PI / 180;

/** Length-weighted histogram of line directions over 180 degrees, `bins` bins. */
function dirHist(L: Linework, ok: boolean[], bins: number): Float64Array {
  const h = new Float64Array(bins);
  const n = L.segs.length / 4;
  const minLen = 4 * L.unit;
  for (let i = 0; i < n; i++) {
    if (!ok[L.colorIdx[i]]) continue;
    const dx = L.segs[i * 4 + 2] - L.segs[i * 4];
    const dy = L.segs[i * 4 + 3] - L.segs[i * 4 + 1];
    const len = Math.hypot(dx, dy);
    if (len < minLen) continue;
    let ang = Math.atan2(dy, dx) / DEG;
    ang = ((ang % 180) + 180) % 180;
    const pos = (ang / 180) * bins;
    const k = Math.floor(pos);
    const fr = pos - k;
    const w = Math.min(len, 60 * L.unit);
    h[k % bins] += w * (1 - fr);
    h[(k + 1) % bins] += w * fr;
  }
  return h;
}

function blur(h: Float64Array, passes: number, circular: boolean): Float64Array {
  let a = h;
  const n = h.length;
  for (let p = 0; p < passes; p++) {
    const b = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const l = i > 0 ? a[i - 1] : circular ? a[n - 1] : 0;
      const r = i < n - 1 ? a[i + 1] : circular ? a[0] : 0;
      b[i] = 0.25 * l + 0.5 * a[i] + 0.25 * r;
    }
    a = b;
  }
  return a;
}

/** Peaks of a sampled function (index, value, sub-sample position), highest first. */
function peaks(v: Float64Array, circular: boolean, max: number, rel: number, minSep: number): { i: number; v: number; at: number }[] {
  const n = v.length;
  const out: { i: number; v: number; at: number }[] = [];
  let top = 0;
  for (let i = 0; i < n; i++) top = Math.max(top, v[i]);
  if (top <= 0) return out;
  for (let i = 0; i < n; i++) {
    const l = circular ? v[(i - 1 + n) % n] : i > 0 ? v[i - 1] : -Infinity;
    const r = circular ? v[(i + 1) % n] : i < n - 1 ? v[i + 1] : -Infinity;
    if (v[i] < rel * top || v[i] < l || v[i] <= r) continue;
    const den = l - 2 * v[i] + r;
    const off = isFinite(den) && den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den)) : 0;
    out.push({ i, v: v[i], at: i + off });
  }
  out.sort((p, q) => q.v - p.v);
  const kept: typeof out = [];
  for (const p of out) {
    if (kept.some((k) => {
      const d = Math.abs(k.i - p.i);
      return (circular ? Math.min(d, n - d) : d) < minSep;
    })) continue;
    kept.push(p);
    if (kept.length >= max) break;
  }
  return kept;
}

/** The direction (degrees, 0..90) most of a sheet's line length runs along, or at right angles to. */
export function mainDirection(L: Linework, ok: boolean[]): number {
  const bins = 900;
  const h = dirHist(L, ok, 2 * bins);
  const f = new Float64Array(bins);
  for (let i = 0; i < 2 * bins; i++) f[i % bins] += h[i];
  const p = peaks(blur(f, 2, true), true, 1, 0, 1)[0];
  return p ? (p.at / bins) * 90 : 0;
}

/** Turns (degrees, A to B) that bring the line directions of A onto those of B, most likely first. */
export function turnCandidates(A: Linework, B: Linework, filter: Filter, max = 3): number[] {
  const bins = 1800; // 0.1 degree
  const ha = blur(dirHist(A, A.colors.map(colourFilter(filter)), bins), 2, true);
  const hb = blur(dirHist(B, B.colors.map(colourFilter(filter)), bins), 2, true);
  const cor = new Float64Array(bins);
  for (let s = 0; s < bins; s++) {
    let t = 0;
    for (let i = 0; i < bins; i++) t += ha[i] * hb[(i + s) % bins];
    cor[s] = t;
  }
  const out: number[] = [];
  // the histograms fold directions over 180 degrees: a turn and the turn half way round look alike
  for (const p of peaks(cor, true, max, 0.7, 20)) out.push((p.at / bins) * 180, (p.at / bins) * 180 + 180);
  (globalThis as { FSV_ALIGN_DEBUG?: (s: string, a: null, b: null) => void }).FSV_ALIGN_DEBUG?.(`turns ${peaks(cor, true, 6, 0.3, 20).map((p) => ((p.at / bins) * 180).toFixed(2) + ':' + p.v.toExponential(2)).join(' ')}`, null, null);
  return out.map((d) => ((d % 360) + 360) % 360);
}

/** Line lengths on a log axis (sqrt of the counts): a change of scale is a shift. */
function lenHist(L: Linework, ok: boolean[], step: number, bins: number): Float64Array {
  const h = new Float64Array(bins);
  const n = L.segs.length / 4;
  for (let i = 0; i < n; i++) {
    if (!ok[L.colorIdx[i]]) continue;
    const len = Math.hypot(L.segs[i * 4 + 2] - L.segs[i * 4], L.segs[i * 4 + 3] - L.segs[i * 4 + 1]);
    if (len < 2) continue;
    const pos = Math.log(len) / step;
    const k = Math.floor(pos);
    if (k < 0 || k >= bins - 1) continue;
    h[k] += 1 - (pos - k);
    h[k + 1] += pos - k;
  }
  for (let i = 0; i < bins; i++) h[i] = Math.sqrt(h[i]);
  return h;
}

/** Scales (A to B) at which the line lengths of A match those of B, most likely first. */
export function scaleCandidates(A: Linework, B: Linework, filter: Filter, kMin = 0.08, kMax = 16, max = 6): number[] {
  const step = 0.004;
  const bins = Math.ceil(Math.log(40000) / step);
  const ha = blur(lenHist(A, A.colors.map(colourFilter(filter)), step, bins), 3, false);
  const hb = blur(lenHist(B, B.colors.map(colourFilter(filter)), step, bins), 3, false);
  const s0 = Math.floor(Math.log(kMin) / step);
  const s1 = Math.ceil(Math.log(kMax) / step);
  const cor = new Float64Array(s1 - s0 + 1);
  let ea = 0, eb = 0;
  for (let i = 0; i < bins; i++) {
    ea += ha[i] * ha[i];
    eb += hb[i] * hb[i];
  }
  for (let s = s0; s <= s1; s++) {
    let t = 0;
    const i0 = Math.max(0, -s), i1 = Math.min(bins, bins - s);
    for (let i = i0; i < i1; i++) t += ha[i] * hb[i + s];
    cor[s - s0] = t / Math.sqrt(ea * eb + 1e-12);
  }
  // take out the slow trend (how much the two length ranges overlap) so that sharp peaks stand out
  const w = 60;
  const pre = new Float64Array(cor.length + 1);
  for (let i = 0; i < cor.length; i++) pre[i + 1] = pre[i] + cor[i];
  const det = new Float64Array(cor.length);
  for (let i = 0; i < cor.length; i++) {
    const lo = Math.max(0, i - w), hi = Math.min(cor.length, i + w + 1);
    det[i] = cor[i] - (pre[hi] - pre[lo]) / (hi - lo);
  }
  return peaks(det, false, max, 0.05, 25).map((p) => Math.exp((p.at + s0) * step));
}

/**
 * A sheet's straight lines as seen after a turn: for each axis, where the lines that run across it lie
 * (vertical lines for x, horizontal ones for y) and how long they are. Scaling then only multiplies.
 */
interface Turned {
  pos: [Float64Array, Float64Array];
  len: [Float64Array, Float64Array];
  lo: [number, number];
  hi: [number, number];
  /** share of the line length that runs along the axes once turned (a wrong turn leaves little) */
  frac: number;
}

function turned(L: Linework, ok: boolean[], deg: number, minLen: number): Turned {
  const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
  const m = L.segs.length / 4;
  const pos: number[][] = [[], []], len: number[][] = [[], []];
  let all = 0, used = 0;
  for (let i = 0; i < m; i++) {
    if (!ok[L.colorIdx[i]]) continue;
    const sx1 = L.segs[i * 4], sy1 = L.segs[i * 4 + 1], sx2 = L.segs[i * 4 + 2], sy2 = L.segs[i * 4 + 3];
    const dx = c * (sx2 - sx1) - s * (sy2 - sy1);
    const dy = s * (sx2 - sx1) + c * (sy2 - sy1);
    const l = Math.hypot(dx, dy);
    if (l < minLen) continue;
    all += l;
    if (Math.abs(dx) <= 0.03 * l || Math.abs(dy) <= 0.03 * l) used += l;
    const mx = (sx1 + sx2) / 2, my = (sy1 + sy2) / 2;
    if (Math.abs(dx) <= 0.03 * l) {
      pos[0].push(c * mx - s * my);
      len[0].push(l);
    } else if (Math.abs(dy) <= 0.03 * l) {
      pos[1].push(s * mx + c * my);
      len[1].push(l);
    }
  }
  const P = [Float64Array.from(pos[0]), Float64Array.from(pos[1])] as [Float64Array, Float64Array];
  const lo: [number, number] = [Infinity, Infinity], hi: [number, number] = [-Infinity, -Infinity];
  for (const a of [0, 1] as const)
    for (let i = 0; i < P[a].length; i++) {
      lo[a] = Math.min(lo[a], P[a][i]);
      hi[a] = Math.max(hi[a], P[a][i]);
    }
  return { pos: P, len: [Float64Array.from(len[0]), Float64Array.from(len[1])], lo, hi, frac: all ? used / all : 0 };
}

/** Profile along one axis of lines at k * pos, binned at h from o0 (blurred a little). */
function profileOf(t: Turned, axis: 0 | 1, k: number, o0: number, h: number, n: number): Float64Array {
  const pr = new Float64Array(n);
  const P = t.pos[axis], W = t.len[axis];
  const minLen = 2 * h;
  for (let i = 0; i < P.length; i++) {
    const l = W[i] * k;
    if (l < minLen) continue;
    const p = (k * P[i] - o0) / h;
    const j = Math.floor(p);
    if (j < 0 || j >= n - 1) continue;
    const w = Math.min(l, 400 * h);
    pr[j] += w * (1 - (p - j));
    pr[j + 1] += w * (p - j);
  }
  return blur(pr, 2, false);
}

/** In-place radix-2 FFT with cached twiddles (the profile matches run thousands of these). */
const twiddles = new Map<number, { c: Float64Array; s: Float64Array; rev: Uint32Array }>();
function fastFft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  let t = twiddles.get(n);
  if (!t) {
    const c = new Float64Array(n / 2), s = new Float64Array(n / 2), rev = new Uint32Array(n);
    for (let i = 0; i < n / 2; i++) {
      c[i] = Math.cos((2 * Math.PI * i) / n);
      s[i] = Math.sin((2 * Math.PI * i) / n);
    }
    const bits = Math.round(Math.log2(n));
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      rev[i] = r;
    }
    if (twiddles.size > 8) twiddles.clear();
    twiddles.set(n, (t = { c, s, rev }));
  }
  const { c, s, rev } = t;
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (i < j) {
      const a = re[i];
      re[i] = re[j];
      re[j] = a;
      const b = im[i];
      im[i] = im[j];
      im[j] = b;
    }
  }
  const sg = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, step = n / len;
    for (let i = 0; i < n; i += len)
      for (let k = 0; k < half; k++) {
        const wr = c[k * step], wi = sg * s[k * step];
        const a = i + k, b = a + half;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
  }
}

/** Spectrum of a profile padded to N (for the profile matches). */
function spectrum(a: Float64Array, N: number): { re: Float64Array; im: Float64Array; e: number } {
  const re = new Float64Array(N), im = new Float64Array(N);
  re.set(a.subarray(0, Math.min(a.length, N)));
  let e = 0;
  for (let i = 0; i < a.length; i++) e += a[i] * a[i];
  fastFft(re, im);
  return { re, im, e };
}

/** Shift (bins) that moves profile a onto profile b (given as its spectrum), with the normalised match. */
function bestShift(a: Float64Array, B: { re: Float64Array; im: Float64Array; e: number }, N: number): { k: number; v: number } {
  const A = spectrum(a, N);
  const ar = A.re, ai = A.im;
  for (let i = 0; i < N; i++) {
    const r = ar[i] * B.re[i] + ai[i] * B.im[i]; // conj(A) * B
    const im = ar[i] * B.im[i] - ai[i] * B.re[i];
    ar[i] = r;
    ai[i] = im;
  }
  fastFft(ar, ai, true);
  let best = -Infinity, bk = 0;
  for (let i = 0; i < N; i++) if (ar[i] > best) [best, bk] = [ar[i], i];
  const l = ar[(bk - 1 + N) % N], r = ar[(bk + 1) % N];
  const den = l - 2 * best + r;
  const off = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den)) : 0;
  let k = bk + off;
  if (k > N / 2) k -= N;
  return { k, v: best / N / Math.sqrt(A.e * B.e + 1e-12) };
}

const pow2 = (v: number) => Math.pow(2, Math.ceil(Math.log2(Math.max(2, v))));
type Box = [number, number, number, number];

/** Offset at which A (turned, then scaled by k) lies on B: from the profiles of their straight lines. */
function offsetFor(tA: Turned, tB: Turned, deg: number, k: number, h: number, specs: Map<string, { re: Float64Array; im: Float64Array; e: number }>, thetaB: number): { T: Mat; v: number } {
  const t = [0, 0];
  let v = 1;
  for (const axis of [0, 1] as const) {
    if (!tA.pos[axis].length || !tB.pos[axis].length) return { T: [1, 0, 0, 1, 0, 0], v: 0 };
    const a0 = k * tA.lo[axis] - 4 * h, a1 = k * tA.hi[axis] + 4 * h;
    const b0 = tB.lo[axis] - 4 * h, b1 = tB.hi[axis] + 4 * h;
    const na = Math.ceil((a1 - a0) / h) + 2, nb = Math.ceil((b1 - b0) / h) + 2;
    if (na > 1 << 21) return { T: [1, 0, 0, 1, 0, 0], v: 0 };
    const N = pow2(na + nb);
    const key = `${axis}|${h}|${N}`;
    let sb = specs.get(key);
    if (!sb) specs.set(key, (sb = spectrum(profileOf(tB, axis, 1, b0, h, nb), N)));
    const m = bestShift(profileOf(tA, axis, k, a0, h, na), sb, N);
    t[axis] = b0 - a0 + m.k * h;
    v *= Math.max(0, m.v);
  }
  // the profiles were taken in B's own frame (B turned by -thetaB so that its lines run along the axes)
  const c = Math.cos(deg * DEG) * k, s = Math.sin(deg * DEG) * k;
  const cb = Math.cos(thetaB * DEG), sb = Math.sin(thetaB * DEG);
  return { T: [c, s, -s, c, cb * t[0] - sb * t[1], sb * t[0] + cb * t[1]], v: v * tA.frac };
}

function lineBox(L: Linework, ok: boolean[]): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < L.segs.length / 4; i++) {
    if (!ok[L.colorIdx[i]]) continue;
    for (let e = 0; e < 4; e += 2) {
      const x = L.segs[i * 4 + e], y = L.segs[i * 4 + e + 1];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return [x0, y0, x1, y1];
}

export interface GeoOpts {
  filter: Filter;
  /** scale ratios worth trying besides those the line lengths suggest (stated drawing scales) */
  ks?: number[];
  /** turns to try, degrees (default: from the line directions) */
  turns?: number[];
  max?: number;
}

/** Candidates from the linework alone: turn, scale and offset from histograms and profiles. */
export function fromGeometry(A: Linework, B: Linework, o: GeoOpts): Cand[] {
  const okA = A.colors.map(colourFilter(o.filter));
  const okB = B.colors.map(colourFilter(o.filter));
  const boxA = lineBox(A, okA), boxB = lineBox(B, okB);
  if (!isFinite(boxA[0]) || !isFinite(boxB[0])) return [];
  const turns = o.turns ?? turnCandidates(A, B, o.filter);
  const ks: number[] = [];
  const sizeA = Math.max(boxA[2] - boxA[0], boxA[3] - boxA[1]);
  const sizeB = Math.max(boxB[2] - boxB[0], boxB[3] - boxB[1]);
  // a scale that makes one drawing many times the size of the other is not worth a look
  for (const k of [...(o.ks ?? []), ...scaleCandidates(A, B, o.filter)])
    if (k > 0 && k * sizeA < 5 * sizeB && k * sizeA > sizeB / 8 && !ks.some((q) => Math.abs(Math.log(q / k)) < 0.004)) ks.push(k);
  const hC = Math.max(2, sizeB / 1000);
  const hF = Math.max(1, sizeB / 3000);
  // B's own main direction: its lines are profiled along it (a sheet lying askew has no vertical lines)
  const thetaB = mainDirection(B, okB);
  const tB = turned(B, okB, -thetaB, 2 * hF);
  const specs = new Map<string, { re: Float64Array; im: Float64Array; e: number }>();
  const found: { T: Mat; v: number; k: number }[] = [];
  for (const deg of turns) {
    const tA = turned(A, okA, deg - thetaB, (2 * hF) / Math.max(...ks, 1));
    (globalThis as { FSV_ALIGN_DEBUG?: (s: string, a: null, b: null) => void }).FSV_ALIGN_DEBUG?.(`turn ${deg.toFixed(2)} frac ${tA.frac.toFixed(3)} x ${tA.pos[0].length} y ${tA.pos[1].length} ks ${ks.map((k) => k.toFixed(4)).join(' ')}`, null, null);
    for (const k of ks) {
      // coarse, with the scale nudged within +-3 % (the line lengths read it only roughly), then finer
      let best = offsetFor(tA, tB, deg, k, hC, specs, thetaB);
      let bk = k;
      for (const f of [-0.03, -0.025, -0.02, -0.015, -0.01, -0.005, 0.005, 0.01, 0.015, 0.02, 0.025, 0.03]) {
        const r = offsetFor(tA, tB, deg, k * (1 + f), hC, specs, thetaB);
        if (r.v > best.v) [best, bk] = [r, k * (1 + f)];
      }
      let fine = offsetFor(tA, tB, deg, bk, hF, specs, thetaB);
      let fk = bk;
      for (const f of [-0.0025, 0.0025]) {
        const r = offsetFor(tA, tB, deg, bk * (1 + f), hF, specs, thetaB);
        if (r.v > fine.v) [fine, fk] = [r, bk * (1 + f)];
      }
      found.push({ T: fine.T, v: fine.v, k: fk });
    }
  }
  found.sort((p, q) => q.v - p.v);
  return found.slice(0, o.max ?? 8).map((f) => ({ T: f.T, tol: Math.max(8, 0.002 * f.k * sizeA + 4 * hF), via: 'geometry' as const, support: f.v }));
}
// ---------------------------------------------------------------- the whole search
export interface SimOpts {
  /** scale ratio from the stated drawing scales, if known */
  k0?: number;
  /** placements found some other way, to be refined and to compete */
  seeds?: Mat[];
  /** how far off the seeds may be, target px (default 3) */
  seedTol?: number;
  /** only the seeds: no candidates from labels or linework (snapping) */
  seedsOnly?: boolean;
  /** budget of A's line ends in the refinement */
  maxPts?: number;
}

export interface SimResult {
  T: Mat;
  via: Cand['via'];
  filter: Filter;
  /** line ends that agree at the end (within 0.6 px) */
  n: number;
  /** RMS distance of those, target px */
  rms: number;
  /** most agreeing line ends at any clearly different placement tried */
  runner: number;
  /** most at the placement nudged by a few px */
  decoy: number;
  /** share of the line ends (of the sheet with fewer) landing on the other's drawing that agree */
  cover: number;
  /** trusted: placed without asking */
  confident: boolean;
  /** probably right, to be looked over */
  check: boolean;
  /** distinct placements refined */
  candidates: number;
}

/** What it takes to trust a placement. */
export const SIM_MIN = 80;
export const SIM_DECOY = 5;
export const SIM_RUNNER = 2;
export const SIM_RMS = 0.45;
/**
 * Share of the moved sheet's line ends (on the other's drawing) that must agree. Two sheets of one building
 * share far more than this; a paper frame and title block alone, or a symmetric column grid, far less.
 */
export const SIM_COVER = 0.03;

export function verdict(r: { n: number; decoy: number; runner: number; rms: number; cover: number }): { confident: boolean; check: boolean } {
  const confident = r.n >= SIM_MIN && r.n >= SIM_DECOY * Math.max(1, r.decoy) && r.n >= SIM_RUNNER * r.runner && r.rms <= SIM_RMS && r.cover >= SIM_COVER;
  const check = !confident && r.n >= 30 && r.n >= 2.5 * Math.max(1, r.decoy) && r.n >= 1.25 * r.runner && r.cover >= SIM_COVER / 2;
  return { confident, check };
}

function pickFilter(L: Linework): Filter {
  const ok = L.colors.map(colourFilter('colour'));
  let c = 0;
  for (let i = 0; i < L.colorIdx.length; i++) if (ok[L.colorIdx[i]]) c++;
  return c >= 300 ? 'colour' : 'all';
}

/** Line ends of a sheet for the search (cached by the caller under its own key). */
function endsOf(L: Linework, filter: Filter, key: string, cache?: Map<string, Pts>): Pts {
  const k = `${key}|${filter}`;
  let p = cache?.get(k);
  if (!p) {
    p = endpoints(L, filter);
    cache?.set(k, p);
  }
  return p;
}

/**
 * Similarity transform (A px -> B px) that puts sheet A on sheet B, from labels and linework, judged as
 * above. Null when nothing at all agrees. `cache` keeps line ends (and their grids) between calls: keys
 * 'a|...' are A's, 'b|...' B's, so one cache belongs to one pair of sheets.
 */
export function solveSimilarity(A: SimSheet, B: SimSheet, o: SimOpts = {}, cache?: Map<string, Pts>): SimResult | null {
  // the sheet with fewer line ends is the one moved: more of its ends have a partner on the other
  const filter: Filter = pickFilter(A) === 'colour' && pickFilter(B) === 'colour' ? 'colour' : 'all';
  const na = endsOf(A, filter, 'a', cache).n, nb = endsOf(B, filter, 'b', cache).n;
  if (na <= 1.5 * nb) return solveDirected(A, B, o, filter, cache);
  const swapped = cache && ({
    get: (k: string) => cache.get(k.startsWith('a|') ? 'b' + k.slice(1) : 'a' + k.slice(1)),
    set: (k: string, v: Pts) => cache.set(k.startsWith('a|') ? 'b' + k.slice(1) : 'a' + k.slice(1), v),
  } as unknown as Map<string, Pts>);
  const r = solveDirected(B, A, { ...o, k0: o.k0 ? 1 / o.k0 : undefined, seeds: o.seeds?.map(invert) }, filter, swapped);
  return r && { ...r, T: invert(r.T) };
}

function solveDirected(A: SimSheet, B: SimSheet, o: SimOpts, filter: Filter, cache?: Map<string, Pts>): SimResult | null {
  const PA = endsOf(A, filter, 'a', cache);
  const PB = endsOf(B, filter, 'b', cache);
  if (PA.n < 20 || PB.n < 20) return null;
  // colours are matched only when the two sheets share most of them (by name: A's indices renamed to B's)
  const colB = new Set<string>();
  for (let i = 0; i < PB.n; i++) colB.add(B.colors[PB.c[i]]);
  let shared = 0;
  for (let i = 0; i < PA.n; i++) if (colB.has(A.colors[PA.c[i]])) shared++;
  const colour = shared >= 0.5 * PA.n;
  const SA = sample(colour ? remap(PA, A.colors, B.colors) : PA, o.maxPts ?? 24000);
  const diagB = Math.hypot(PB.maxX - PB.minX, PB.maxY - PB.minY);
  const box = boxOf(SA);
  const SI = sample(SA, 8000);
  const quick = sample(SA, 3000);

  const results: (Fit & { via: Cand['via']; sc: Score })[] = [];
  const tryCands = (cands: Cand[]) => {
    for (const cd of cands) {
      if (results.some((r) => gap(r.T, cd.T, box) < 0.25 * cd.tol)) continue;
      // a candidate that may be tens of px off is first put right by a vote over shifts
      let start = cd.T;
      // (labels may be those of the paper's title block, which sits where the paper is, not the building)
      if (cd.tol > 6 || cd.via === 'labels') {
        start = patchRefine(start, SA, PB, Math.min(250, Math.max(150, 4 * cd.tol)), colour);
        start = patchRefine(start, SA, PB, 40, colour);
      }
      const dbg = (globalThis as { FSV_ALIGN_DEBUG?: (s: string, T0: Mat, T: Mat | null) => void }).FSV_ALIGN_DEBUG;
      // a quick look on a few line ends first: most wrong candidates end here
      const q = score(start, quick, PB, colour, 3);
      if (q.n < 12 || q.n < 2 * q.decoy) {
        dbg?.(`${cd.via} support ${cd.support.toFixed(4)} tol ${cd.tol.toFixed(1)}: dropped at a first look (${q.n} vs ${q.decoy} nudged)`, cd.T, start);
        continue;
      }
      const f0 = icp(start, SI, PB, { tol0: cd.tol > 6 || cd.via === 'labels' ? 8 : cd.tol, colour, minPairs: 20 });
      // the last steps on all the line ends in use
      const f = f0 && (icp(f0.T, SA, PB, { tol0: 1.2, colour, minPairs: 20 }) ?? f0);
      if (!f) {
        dbg?.(`${cd.via} support ${cd.support.toFixed(4)} tol ${cd.tol.toFixed(1)}: refinement lost it`, cd.T, null);
        continue;
      }
      const sc = score(f.T, SA, PB, colour);
      dbg?.(`${cd.via} support ${cd.support.toFixed(4)} tol ${cd.tol.toFixed(1)}: n ${sc.n} decoy ${sc.decoy} cover ${sc.cover.toFixed(3)} rms ${sc.rms.toFixed(3)}`, cd.T, f.T);
      if (results.some((r) => gap(r.T, f.T, box) < 1.5)) continue;
      results.push({ ...f, via: cd.via, sc });
    }
  };
  const judge = () => {
    const b = results.reduce<(typeof results)[number] | null>((m, r) => (!m || r.sc.n > m.sc.n ? r : m), null);
    if (!b) return null;
    const runner = results.filter((r) => r !== b && gap(r.T, b.T, box) > 3).reduce((m, r) => Math.max(m, r.sc.n), 0);
    return { b, runner, ...verdict({ n: b.sc.n, decoy: b.sc.decoy, runner, rms: b.sc.rms, cover: b.sc.cover }) };
  };
  for (const T of o.seeds ?? []) tryCands([{ T, tol: o.seedTol ?? 3, via: 'seed', support: 0 }]);
  if (!o.seedsOnly) {
    if (A.labels && B.labels) tryCands(fromLabels(A.labels, B.labels, diagB));
    // the linework alone, unless what is in hand is already clear (twice the bar)
    const j = judge();
    if (!j || !j.confident || j.b.sc.n < 2 * SIM_MIN) tryCands(fromGeometry(A, B, { filter, ks: o.k0 ? [o.k0] : [], max: 8 }));
  }
  const j = judge();
  if (!j) return null;
  const { b, runner, confident, check } = j;
  return { T: b.T, via: b.via, filter, n: b.sc.n, rms: b.sc.rms, runner, decoy: b.sc.decoy, cover: b.sc.cover, confident, check, candidates: results.length };
}

/**
 * Snapping: refines a placement that is roughly right (within tol px) and judges it against the fits found
 * from starts a little to each side.
 */
export function refineSimilarity(A: SimSheet, B: SimSheet, T0: Mat, tol: number, cache?: Map<string, Pts>): SimResult | null {
  const seeds = [T0, ...[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => mul([1, 0, 0, 1, dx * tol * 0.8, dy * tol * 0.8], T0))];
  return solveSimilarity(A, B, { seeds, seedTol: tol, seedsOnly: true }, cache);
}