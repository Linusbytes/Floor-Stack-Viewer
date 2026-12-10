// Finding where one drawing sits on another, from the drawings themselves.
//
// Vector (CAD) sheets: every straight line of one sheet that also appears on the other votes for the
// offset between them (a line is keyed by its direction vector, so only identical lines meet), and the
// offset thousands of lines agree on wins; it is then refined to the median of the exact offsets around
// the peak. The same method as tools/auto-align.mjs, extended to other drawing scales and to sheets
// turned by a quarter turn. Raster sheets (scans, images): phase correlation of the two pictures.
//
// Pure functions: run in a worker (alignWorker.ts) and in the tests.

export interface Linework {
  /** x1 y1 x2 y2 per segment, sheet px */
  segs: Float64Array;
  /** stroke colour index per segment */
  colorIdx: Uint16Array | Uint32Array;
  colors: string[];
  /** sheet px per PDF point (dpi / 72) */
  unit: number;
}

export type Rot = 0 | 90 | 180 | 270;
export type Filter = 'grey' | 'colour' | 'all';

export interface Offset {
  tx: number;
  ty: number;
  /** lines that agree with the offset (within 0.25 pt) */
  votes: number;
  /** most votes for any clearly different offset */
  runner: number;
  ratio: number;
  /** RMS scatter of the agreeing lines, sheet px */
  spread: number;
}

export interface Found extends Offset {
  k: number;
  rot: Rot;
  filter: Filter;
}

/** Thresholds for an automatic match to count (the CLI tool's defaults). */
export const MIN_VOTES = 25;
export const MIN_RATIO = 2.5;

function hexRGB(c: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

/**
 * Which lines take part. Title blocks and borders are drawn in black on every sheet at the same place on the
 * paper, so black never votes (it would pull every sheet to the paper's own offset). 'grey': the pale
 * background plan (an architectural xref is usually plotted grey); 'colour': any colour but black and white;
 * 'all': everything but white.
 */
export function colourFilter(filter: Filter): (c: string) => boolean {
  return (c) => {
    const rgb = hexRGB(c);
    if (!rgb) return filter === 'all';
    const [r, g, b] = rgb;
    const white = r > 247 && g > 247 && b > 247;
    const black = r < 24 && g < 24 && b < 24;
    if (white) return false;
    if (filter === 'all') return true;
    if (black) return false;
    if (filter === 'colour') return true;
    return Math.max(r, g, b) - Math.min(r, g, b) < 14 && r >= 96;
  };
}

/** Rotates (x, y) by a quarter-turn multiple (sheet px, y down: 90 = clockwise on screen). */
export function rotPt(rot: Rot, x: number, y: number): [number, number] {
  if (rot === 90) return [-y, x];
  if (rot === 180) return [-x, -y];
  if (rot === 270) return [y, -x];
  return [x, y];
}

const KEYM = 100003;

/** Lines grouped by their direction vector (binned), after scaling by k and turning by rot. */
export function signatures(L: Linework, k: number, rot: Rot, filter: Filter): Map<number, number[]> {
  const want = colourFilter(filter);
  const ok = L.colors.map(want);
  const bin = 0.1 * L.unit;
  const minLen = 3 * L.unit;
  const m = new Map<number, number[]>();
  const n = L.segs.length / 4;
  for (let i = 0; i < n; i++) {
    if (!ok[L.colorIdx[i]]) continue;
    let [x1, y1] = rotPt(rot, L.segs[i * 4] * k, L.segs[i * 4 + 1] * k);
    let [x2, y2] = rotPt(rot, L.segs[i * 4 + 2] * k, L.segs[i * 4 + 3] * k);
    if (x2 < x1 || (x2 === x1 && y2 < y1)) [x1, y1, x2, y2] = [x2, y2, x1, y1];
    const dx = x2 - x1;
    const dy = y2 - y1;
    if (Math.hypot(dx, dy) < minLen) continue;
    const key = Math.round(dx / bin) * KEYM + Math.round(dy / bin);
    let a = m.get(key);
    if (!a) m.set(key, (a = []));
    a.push(x1, y1, dx, dy);
  }
  return m;
}

export interface MatchOpts {
  /** sheet px per PDF point of the target (the bin and tolerances are 0.1 / 0.06 / 0.25 pt) */
  unit: number;
  /** only offsets within `radius` of this one count (refining a rough manual alignment) */
  near?: [number, number];
  radius?: number;
}

/** Offset (in b's frame) that moves the lines of a onto those of b, with vote statistics. */
export function matchOffset(a: Map<number, number[]>, b: Map<number, number[]>, o: MatchOpts): Offset | null {
  const bin = 0.1 * o.unit;
  const tol = 0.06 * o.unit;
  const near = o.near;
  const r2 = o.radius != null ? o.radius * o.radius : Infinity;
  const votes = new Map<number, number>();
  const px: number[] = [];
  const py: number[] = [];
  for (const [key, sa] of a) {
    for (const dk of [0, 1, -1, KEYM, -KEYM]) {
      const sb = b.get(key + dk);
      if (!sb || sa.length * sb.length > 16 * (near ? 2500 : 400)) continue;
      for (let i = 0; i < sa.length; i += 4)
        for (let j = 0; j < sb.length; j += 4) {
          if (Math.abs(sa[i + 2] - sb[j + 2]) > tol || Math.abs(sa[i + 3] - sb[j + 3]) > tol) continue;
          const tx = sb[j] - sa[i];
          const ty = sb[j + 1] - sa[i + 1];
          if (near && (tx - near[0]) ** 2 + (ty - near[1]) ** 2 > r2) continue;
          const v = Math.round(tx / bin) * KEYM + Math.round(ty / bin);
          votes.set(v, (votes.get(v) ?? 0) + 1);
          px.push(tx);
          py.push(ty);
        }
    }
  }
  if (!votes.size) return null;
  // the peak, after pooling each bin with its 8 neighbours (an offset on a bin edge splits its votes)
  let best = 0;
  let bestKey = 0;
  for (const [k] of votes) {
    const kx = Math.round(k / KEYM);
    const ky = k - kx * KEYM;
    let s = 0;
    for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) s += votes.get((kx + ox) * KEYM + ky + oy) ?? 0;
    if (s > best) [best, bestKey] = [s, k];
  }
  const bx = Math.round(bestKey / KEYM);
  const by = bestKey - bx * KEYM;
  const cx = bx * bin;
  const cy = by * bin;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < px.length; i++)
    if (Math.abs(px[i] - cx) <= 2 * bin && Math.abs(py[i] - cy) <= 2 * bin) {
      xs.push(px[i]);
      ys.push(py[i]);
    }
  if (!xs.length) return null;
  const med = (v: number[]) => v.sort((p, q) => p - q)[v.length >> 1];
  const tx = med(xs);
  const ty = med(ys);
  let inl = 0;
  let sum = 0;
  for (let i = 0; i < px.length; i++) {
    const d = Math.hypot(px[i] - tx, py[i] - ty);
    if (d <= 2.5 * bin) {
      inl++;
      sum += d * d;
    }
  }
  let runner = 0;
  for (const [k, c] of votes) {
    const kx = Math.round(k / KEYM);
    const ky = k - kx * KEYM;
    if (Math.abs(kx - bx) > 3 || Math.abs(ky - by) > 3) runner = Math.max(runner, c);
  }
  return { tx, ty, votes: inl, runner, ratio: inl / Math.max(1, runner), spread: inl ? Math.sqrt(sum / inl) : 0 };
}

export function confident(o: Offset | null, minVotes = MIN_VOTES, minRatio = MIN_RATIO): boolean {
  return !!o && o.votes >= minVotes && o.ratio >= minRatio;
}

/** Scale ratios worth trying when the drawing scales are not written on the sheets. */
export const SCALE_GUESSES = [1, 2, 0.5, 1.5, 2 / 3, 4 / 3, 0.75, 2.5, 0.4, 1.25, 0.8, 5, 0.2];

export interface SearchOpts {
  /** scale ratios to try, most likely first */
  ks: number[];
  rots: Rot[];
  filters: Filter[];
  unit: number;
  near?: [number, number];
  radius?: number;
  minVotes?: number;
  minRatio?: number;
  /** stop at the first confident match (in the order tried) */
  first?: boolean;
}

/**
 * Tries scale ratios, quarter turns and line filters (most likely first) and returns the best match found:
 * the first confident one when `first`, else the one with most agreeing lines.
 */
export function search(a: Linework, b: Linework, o: SearchOpts, sigCache?: Map<string, Map<number, number[]>>): Found | null {
  const sig = (L: Linework, tag: string, k: number, rot: Rot, f: Filter) => {
    const key = `${tag}|${k}|${rot}|${f}`;
    let s = sigCache?.get(key);
    if (!s) {
      s = signatures(L, k, rot, f);
      sigCache?.set(key, s);
    }
    return s;
  };
  let best: Found | null = null;
  const better = (f: Found) => !best || (confident(f, o.minVotes, o.minRatio) && !confident(best, o.minVotes, o.minRatio)) || (confident(f, o.minVotes, o.minRatio) === confident(best, o.minVotes, o.minRatio) && f.votes * Math.min(f.ratio, 10) > best.votes * Math.min(best.ratio, 10));
  for (const f of o.filters) {
    const sb = sig(b, 'b', 1, 0, f);
    if (!sb.size) continue;
    for (const k of o.ks) {
      for (const rot of o.rots) {
        const sa = sig(a, 'a', k, rot, f);
        if (!sa.size) continue;
        const m = matchOffset(sa, sb, { unit: o.unit, near: o.near, radius: o.radius });
        if (!m) continue;
        const found: Found = { ...m, k, rot, filter: f };
        if (better(found)) best = found;
        if (o.first && confident(found, o.minVotes, o.minRatio)) return found;
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------- raster: phase correlation
/** In-place radix-2 FFT of n complex values (re, im), n a power of two. inverse: unscaled. */
export function fft(re: Float32Array | Float64Array, im: Float32Array | Float64Array, inverse = false): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci;
        const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

function fft2(re: Float32Array, im: Float32Array, n: number, inverse: boolean): void {
  const rr = new Float32Array(n);
  const ri = new Float32Array(n);
  for (let y = 0; y < n; y++) {
    const o = y * n;
    fft(re.subarray(o, o + n), im.subarray(o, o + n), inverse);
  }
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) {
      rr[y] = re[y * n + x];
      ri[y] = im[y * n + x];
    }
    fft(rr, ri, inverse);
    for (let y = 0; y < n; y++) {
      re[y * n + x] = rr[y];
      im[y * n + x] = ri[y];
    }
  }
}

export interface Shift {
  dx: number;
  dy: number;
  /** peak height over the next clear peak */
  ratio: number;
}

/**
 * Shift (in px of these n x n pictures) that moves picture a onto picture b. Inputs are ink density
 * (0 paper .. 1 ink), row-major. Sub-pixel by a parabola through the peak and its neighbours.
 */
export function phaseCorrelate(a: Float32Array, b: Float32Array, n: number): Shift {
  const ar = Float32Array.from(a);
  const ai = new Float32Array(n * n);
  const br = Float32Array.from(b);
  const bi = new Float32Array(n * n);
  fft2(ar, ai, n, false);
  fft2(br, bi, n, false);
  // cross-power spectrum B * conj(A), normalised
  for (let i = 0; i < n * n; i++) {
    const r = br[i] * ar[i] + bi[i] * ai[i];
    const im = bi[i] * ar[i] - br[i] * ai[i];
    const mag = Math.hypot(r, im) + 1e-9;
    ar[i] = r / mag;
    ai[i] = im / mag;
  }
  fft2(ar, ai, n, true);
  let best = -Infinity;
  let bi0 = 0;
  for (let i = 0; i < n * n; i++) if (ar[i] > best) [best, bi0] = [ar[i], i];
  const py = Math.floor(bi0 / n);
  const pxx = bi0 % n;
  const at = (x: number, y: number) => ar[((y + n) % n) * n + ((x + n) % n)];
  const sub = (l: number, c: number, r: number) => {
    const d = l - 2 * c + r;
    return d < 0 ? (0.5 * (l - r)) / d : 0;
  };
  const fx = pxx + Math.max(-0.5, Math.min(0.5, -sub(at(pxx - 1, py), best, at(pxx + 1, py))));
  const fy = py + Math.max(-0.5, Math.min(0.5, -sub(at(pxx, py - 1), best, at(pxx, py + 1))));
  let second = 0;
  for (let i = 0; i < n * n; i++) {
    const y = Math.floor(i / n);
    const x = i % n;
    const ddx = Math.min(Math.abs(x - pxx), n - Math.abs(x - pxx));
    const ddy = Math.min(Math.abs(y - py), n - Math.abs(y - py));
    if (ddx > 3 || ddy > 3) second = Math.max(second, ar[i]);
  }
  const wrap = (v: number) => (v > n / 2 ? v - n : v);
  return { dx: wrap(fx), dy: wrap(fy), ratio: best / Math.max(1e-9, second) };
}
