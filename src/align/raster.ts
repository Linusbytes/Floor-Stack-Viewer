// Finding where a PICTURE of a drawing (a scan, a photo of a print, an image export) sits on another sheet.
// Nothing is known about it beforehand: not its resolution, not its drawing scale, not which way up it is,
// and it may lie a few degrees askew on the scanner glass.
//
//   1. ink       paper shade, shadows and inverted (white on black) pictures are taken out: what is left is ink
//   2. skew      the direction most lines run in, to a fraction of a degree (each picture on its own)
//   3. search    every scale and quarter turn: the two squared-up pictures are phase-correlated small
//   4. refine    the sheet is cut into blocks; each block finds its own small shift; the scale, rotation and
//                offset that most blocks agree on is the answer, and how many agree is the confidence
//
// Step 4 alone refines a placement that is already roughly right (snap).
// Pure functions: run in a worker (alignWorker.ts) and in the tests.
import { invert, mul, type Mat } from '../affine.ts';

export interface Pic {
  data: Float32Array;
  w: number;
  h: number;
}

/** A picture prepared for matching. Coordinates are continuous picture px (a pixel's centre is at +0.5). */
export interface Prepared {
  /** ink density, halved at each step */
  pyr: Pic[];
  /** the same with the paper's edge faded out (frames and borders sit at the same place on every sheet) */
  soft: Pic[];
  /** direction(s) the lines run in, degrees in (-45, 45], strongest first */
  skews: number[];
  w: number;
  h: number;
}

// ---------------------------------------------------------------- ink
/** Ink density (0 paper .. 1 ink) of an RGBA picture, whatever the paper's shade; white-on-black is inverted. */
export function inkOf(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Pic {
  const n = w * h;
  const lum = new Float32Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const v = (rgba[4 * i] * 77 + rgba[4 * i + 1] * 150 + rgba[4 * i + 2] * 29) >> 8;
    lum[i] = v;
    hist[v]++;
  }
  let acc = 0;
  let median = 0;
  for (; median < 256 && (acc += hist[median]) < n / 2; median++);
  if (median < 96) for (let i = 0; i < n; i++) lum[i] = 255 - lum[i]; // drawn light on dark
  // the paper's own brightness, cell by cell (a shadow across a photo, a yellowed print)
  const cell = Math.max(16, Math.round(Math.max(w, h) / 24));
  const gw = Math.ceil(w / cell);
  const gh = Math.ceil(h / cell);
  const bg = new Float32Array(gw * gh);
  const hh = new Uint32Array(64);
  for (let gy = 0; gy < gh; gy++)
    for (let gx = 0; gx < gw; gx++) {
      hh.fill(0);
      let c = 0;
      const x1 = Math.min(w, (gx + 1) * cell);
      const y1 = Math.min(h, (gy + 1) * cell);
      for (let y = gy * cell; y < y1; y += 2) for (let x = gx * cell; x < x1; x += 2, c++) hh[lum[y * w + x] >> 2]++;
      let a = 0;
      let b = 63;
      for (; b > 0 && (a += hh[b]) < c * 0.2; b--);
      bg[gy * gw + gx] = b * 4 + 2;
    }
  // a cell filled with ink takes its neighbours' paper
  const bg2 = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++)
    for (let gx = 0; gx < gw; gx++) {
      let m = 0;
      for (let oy = -1; oy <= 1; oy++)
        for (let ox = -1; ox <= 1; ox++) {
          const x = gx + ox;
          const y = gy + oy;
          if (x >= 0 && y >= 0 && x < gw && y < gh) m = Math.max(m, bg[y * gw + x]);
        }
      bg2[gy * gw + gx] = m;
    }
  const data = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(gh - 1, Math.max(0, (y + 0.5) / cell - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(gh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(gw - 1, Math.max(0, (x + 0.5) / cell - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(gw - 1, x0 + 1);
      const tx = fx - x0;
      const p = (bg2[y0 * gw + x0] * (1 - tx) + bg2[y0 * gw + x1] * tx) * (1 - ty) + (bg2[y1 * gw + x0] * (1 - tx) + bg2[y1 * gw + x1] * tx) * ty;
      // paper grain and JPEG haze (within 6 % of the paper) are not ink
      // ... and a pale line (the grey background plan, which every floor shares) counts like a black one
      const v = (p - lum[y * w + x] - 0.06 * p) / Math.max(24, 0.16 * p);
      data[y * w + x] = v <= 0 ? 0 : v >= 1 ? 1 : v;
    }
  }
  return { data, w, h };
}

function half(p: Pic): Pic {
  const w = p.w >> 1;
  const h = p.h >> 1;
  const d = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const r0 = 2 * y * p.w;
    const r1 = r0 + p.w;
    for (let x = 0; x < w; x++) d[y * w + x] = 0.25 * (p.data[r0 + 2 * x] + p.data[r0 + 2 * x + 1] + p.data[r1 + 2 * x] + p.data[r1 + 2 * x + 1]);
  }
  return { data: d, w, h };
}

function pyramid(p: Pic): Pic[] {
  const out = [p];
  while (Math.min(out[out.length - 1].w, out[out.length - 1].h) >= 32) out.push(half(out[out.length - 1]));
  return out;
}

/**
 * Direction(s) the lines of a picture run in, degrees in (-45, 45] (0 = square to the picture). Looked at
 * along the right direction, the ink of a drawing piles up in a few rows and columns (walls, grids, frames):
 * the direction at which the piles are sharpest is it. Coarse to fine: whole degrees, then hundredths.
 */
export function skewOf(pyr: Pic[]): number[] {
  const t0 = performance.now();
  try {
    return skewOf0(pyr);
  } finally {
    prof.skew = (prof.skew ?? 0) + performance.now() - t0;
  }
}
function skewOf0(pyr: Pic[]): number[] {
  const at = (maxSide: number): Pic => {
    let l = 0;
    while (l < pyr.length - 1 && Math.max(pyr[l].w, pyr[l].h) > maxSide) l++;
    return pyr[l];
  };
  // the inked px of a level: x, y, ink
  const dots = (p: Pic): Float32Array => {
    const v: number[] = [];
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) if (p.data[y * p.w + x] > 0.08) v.push(x - p.w / 2, y - p.h / 2, p.data[y * p.w + x]);
    return Float32Array.from(v);
  };
  const sharp = (d: Float32Array, size: number, deg: number): number => {
    const r = (deg * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    const n = Math.ceil(size * 1.5) + 4;
    const pu = new Float32Array(n);
    const pv = new Float32Array(n);
    const o = n / 2;
    for (let i = 0; i < d.length; i += 3) {
      const u = -d[i] * s + d[i + 1] * c + o; // constant along lines running at `deg`
      const v = d[i] * c + d[i + 1] * s + o; // and along those square to them
      const u0 = Math.floor(u);
      const v0 = Math.floor(v);
      const w = d[i + 2];
      pu[u0] += w * (u0 + 1 - u);
      pu[u0 + 1] += w * (u - u0);
      pv[v0] += w * (v0 + 1 - v);
      pv[v0 + 1] += w * (v - v0);
    }
    // lightly smoothed: square to the picture the px fall exactly on rows, which would favour 0 for no reason
    let e = 0;
    // ... and how steeply the piles rise, not how much ink there is: that is the same at every direction
    for (let i = 2; i < n - 2; i++) {
      const a = 0.5 * (pu[i + 1] - pu[i - 1]) + 0.25 * (pu[i + 2] - pu[i - 2]);
      const b = 0.5 * (pv[i + 1] - pv[i - 1]) + 0.25 * (pv[i + 2] - pv[i - 2]);
      e += a * a + b * b;
    }
    return e;
  };
  const small = at(420);
  const ds = dots(small);
  if (ds.length < 3 * 200) return [0];
  const size = Math.max(small.w, small.h);
  const scan: number[] = [];
  const STEPS = 360; // quarter degrees: half a step smears a line by under a px at this size
  for (let i = 0; i < STEPS; i++) scan.push(sharp(ds, size, -45 + i / 4));
  const sorted = [...scan].sort((p, q) => p - q);
  const floor = sorted[STEPS / 2];
  const peak = (skip: number | null): number => {
    let b = -1;
    for (let i = 0; i < STEPS; i++) {
      if (skip != null && Math.min(Math.abs(i - skip), STEPS - Math.abs(i - skip)) < 24) continue;
      if (b < 0 || scan[i] > scan[b]) b = i;
    }
    return b;
  };
  const first = peak(null);
  // no direction stands out (a photo of something else): leave the picture as it is
  const mad = sorted.map((v) => Math.abs(v - floor)).sort((p, q) => p - q)[STEPS / 2];
  if (scan[first] - floor < 6 * mad || scan[first] < 1.002 * floor) return [0];
  const mid = at(900);
  const dm = dots(mid);
  const big = at(1800);
  const db = big === mid ? dm : dots(big);
  const exact = (i: number): number => {
    let best = -45 + i / 4;
    const climb = (d: Float32Array, size2: number, span: number, step: number) => {
      let top = -1;
      let arg = best;
      for (let a = best - span; a <= best + span + 1e-9; a += step) {
        const e = sharp(d, size2, a);
        if (e > top) [top, arg] = [e, a];
      }
      best = arg;
    };
    climb(dm, Math.max(mid.w, mid.h), 0.3, 0.05);
    climb(db, Math.max(big.w, big.h), 0.06, 0.01);
    return best > 45 ? best - 90 : best <= -45 ? best + 90 : best;
  };
  const out = [exact(first)];
  const second = peak(first);
  if (second >= 0 && scan[second] - floor > 0.5 * (scan[first] - floor)) out.push(exact(second)); // a building set at an angle on its sheet
  return out;
}

export function prepare(ink: Pic): Prepared {
  const pyr = pyramid(ink);
  // the search works small: the faded copy starts where the picture is about 700 px
  let lv = 0;
  while (lv < pyr.length - 1 && Math.max(pyr[lv].w, pyr[lv].h) > 900) lv++;
  const src = pyr[lv];
  const d = Float32Array.from(src.data);
  const m = 0.07 * Math.min(src.w, src.h);
  for (let y = 0; y < src.h; y++) {
    const fy = Math.min(1, Math.min(y + 0.5, src.h - y - 0.5) / m);
    for (let x = 0; x < src.w; x++) {
      const fx = Math.min(1, Math.min(x + 0.5, src.w - x - 0.5) / m);
      const f = fx * fy;
      if (f < 1) d[y * src.w + x] *= f * f * (3 - 2 * f);
    }
  }
  const soft: Pic[] = new Array(lv).fill(null as unknown as Pic);
  soft.push(...pyramid({ data: d, w: src.w, h: src.h }));
  return { pyr, soft, skews: skewOf(pyr), w: ink.w, h: ink.h };
}

/** where the time went, ms (for the console and the tests) */
export const prof: Record<string, number> = {};
const clock = (k: string, t0: number) => (prof[k] = (prof[k] ?? 0) + performance.now() - t0);

// ---------------------------------------------------------------- resampling
/** A W x H picture whose px (x, y) shows level-0 point m * (x + .5, y + .5) of the pyramid. */
export function warp(pyr: Pic[], W: number, H: number, m: Mat, from = 0): Float32Array {
  const t0 = performance.now();
  const s = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])); // source px per output px
  let lv = from;
  while (lv < pyr.length - 1 && s / 2 ** lv > 1.5) lv++;
  const p = pyr[lv];
  const f = 1 / 2 ** lv;
  const out = new Float32Array(W * H);
  const a = m[0] * f;
  const b = m[1] * f;
  const c = m[2] * f;
  const d = m[3] * f;
  const { data, w, h } = p;
  for (let y = 0; y < H; y++) {
    let u = a * 0.5 + c * (y + 0.5) + m[4] * f - 0.5;
    let v = b * 0.5 + d * (y + 0.5) + m[5] * f - 0.5;
    for (let x = 0; x < W; x++, u += a, v += b) {
      if (u <= -1 || v <= -1 || u >= w || v >= h) continue;
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      const tx = u - x0;
      const ty = v - y0;
      const x1 = x0 + 1;
      const y1 = y0 + 1;
      const i00 = x0 >= 0 && y0 >= 0 ? data[y0 * w + x0] : 0;
      const i10 = x1 < w && y0 >= 0 ? data[y0 * w + x1] : 0;
      const i01 = x0 >= 0 && y1 < h ? data[y1 * w + x0] : 0;
      const i11 = x1 < w && y1 < h ? data[y1 * w + x1] : 0;
      out[y * W + x] = (i00 * (1 - tx) + i10 * tx) * (1 - ty) + (i01 * (1 - tx) + i11 * tx) * ty;
    }
  }
  clock('warp', t0);
  return out;
}

// ---------------------------------------------------------------- Fourier
const twiddles = new Map<number, { c: Float32Array; s: Float32Array; rev: Uint32Array }>();
function tw(n: number) {
  let t = twiddles.get(n);
  if (!t) {
    const c = new Float32Array(n / 2);
    const s = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      c[i] = Math.cos((2 * Math.PI * i) / n);
      s[i] = Math.sin((2 * Math.PI * i) / n);
    }
    const rev = new Uint32Array(n);
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      rev[i] = j;
    }
    twiddles.set(n, (t = { c, s, rev }));
  }
  return t;
}

/** In-place FFT of n values starting at `o` with stride `st`. */
function fft1(re: Float32Array, im: Float32Array, o: number, st: number, n: number, inverse: boolean): void {
  const { c, s, rev } = tw(n);
  for (let i = 1; i < n; i++) {
    const j = rev[i];
    if (i < j) {
      const a = o + i * st;
      const b = o + j * st;
      let t = re[a];
      re[a] = re[b];
      re[b] = t;
      t = im[a];
      im[a] = im[b];
      im[b] = t;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const step = n / len;
    const hl = len >> 1;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < hl; k++) {
        const wr = c[k * step];
        const wi = sign * s[k * step];
        const a = o + (i + k) * st;
        const b = a + hl * st;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
    }
  }
}

function fft2(re: Float32Array, im: Float32Array, n: number, inverse: boolean): void {
  const t0 = performance.now();
  for (let y = 0; y < n; y++) fft1(re, im, y * n, 1, n, inverse);
  for (let x = 0; x < n; x++) fft1(re, im, x, n, n, inverse);
  clock('fft', t0);
}

interface Spec {
  re: Float32Array;
  im: Float32Array;
}
function spectrum(img: Float32Array, n: number): Spec {
  const re = Float32Array.from(img);
  const im = new Float32Array(n * n);
  fft2(re, im, n, false);
  return { re, im };
}

/** Fine detail counts less than the broad layout: scan noise lives in the fine detail. */
const lows = new Map<number, { w: Float32Array; sum: number }>();
function lowpass(n: number): { w: Float32Array; sum: number } {
  let l = lows.get(n);
  if (!l) {
    const w = new Float32Array(n * n);
    let sum = 0;
    const k = 1 / (2 * 0.2 * 0.2);
    for (let y = 0; y < n; y++) {
      const fy = (y < n / 2 ? y : y - n) / n;
      for (let x = 0; x < n; x++) {
        const fx = (x < n / 2 ? x : x - n) / n;
        sum += w[y * n + x] = Math.exp(-(fx * fx + fy * fy) * k);
      }
    }
    w[0] = 0; // the overall shade says nothing about position
    lows.set(n, (l = { w, sum }));
  }
  return l;
}

interface Peak {
  dx: number;
  dy: number;
  /** 0 .. 1: share of the two pictures that agrees at this shift */
  peak: number;
  /** over the next clear peak */
  ratio: number;
}

const scratch = new Map<number, Spec>();
/** Shift that moves picture a onto picture b (both n x n), from their spectra. */
function correlate(a: Spec, b: Spec, n: number): Peak {
  const t0 = performance.now();
  let t = scratch.get(n);
  if (!t) scratch.set(n, (t = { re: new Float32Array(n * n), im: new Float32Array(n * n) }));
  const { re, im } = t;
  const { w, sum } = lowpass(n);
  for (let i = 0; i < n * n; i++) {
    const r = b.re[i] * a.re[i] + b.im[i] * a.im[i];
    const q = b.im[i] * a.re[i] - b.re[i] * a.im[i];
    const k = w[i] / (Math.sqrt(r * r + q * q) + 1e-12);
    re[i] = r * k;
    im[i] = q * k;
  }
  fft2(re, im, n, true);
  let best = -Infinity;
  let at = 0;
  for (let i = 0; i < n * n; i++) if (re[i] > best) [best, at] = [re[i], i];
  const py = Math.floor(at / n);
  const px = at % n;
  const v = (x: number, y: number) => re[((y + n) % n) * n + ((x + n) % n)];
  const sub = (l: number, c: number, r: number) => {
    const d = l - 2 * c + r;
    return d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / d)) : 0;
  };
  const fx = px + sub(v(px - 1, py), best, v(px + 1, py));
  const fy = py + sub(v(px, py - 1), best, v(px, py + 1));
  let second = 0;
  for (let y = 0; y < n; y++) {
    const dy = Math.min(Math.abs(y - py), n - Math.abs(y - py));
    for (let x = 0; x < n; x++) {
      if (dy <= 5 && Math.min(Math.abs(x - px), n - Math.abs(x - px)) <= 5) continue;
      if (re[y * n + x] > second) second = re[y * n + x];
    }
  }
  const wrap = (d: number) => (d > n / 2 ? d - n : d);
  clock('correlate', t0);
  return { dx: wrap(fx), dy: wrap(fy), peak: best / sum, ratio: best / Math.max(1e-9, second) };
}

// ---------------------------------------------------------------- small matrices
const rotScale = (k: number, deg: number): Mat => {
  const r = (deg * Math.PI) / 180;
  return [k * Math.cos(r), k * Math.sin(r), -k * Math.sin(r), k * Math.cos(r), 0, 0];
};
const shift = (x: number, y: number): Mat => [1, 0, 0, 1, x, y];
const chain = (...m: Mat[]): Mat => m.reduce((a, b) => mul(a, b));
export const similarity = (k: number, deg: number, tx: number, ty: number): Mat => {
  const m = rotScale(k, deg);
  m[4] = tx;
  m[5] = ty;
  return m;
};

// ---------------------------------------------------------------- search: scale and quarter turn
interface Candidate {
  /** A px -> B px */
  T: Mat;
  k: number;
  deg: number;
  peak: number;
  ratio: number;
}

/**
 * Every scale and quarter turn, on small squared-up copies. `fills`: how large the sheet may be beside the
 * target (long side over long side).
 */
function coarse(A: Prepared, B: Prepared, n: number, ks: number[], turns: number[], skewsA: number[]): Candidate[] {
  const bigA = Math.max(A.w, A.h);
  const bigB = Math.max(B.w, B.h);
  const cA: [number, number] = [A.w / 2, A.h / 2];
  const cB: [number, number] = [B.w / 2, B.h / 2];
  const skewB = B.skews[0];
  const out: Candidate[] = [];
  const specB = new Map<number, Spec>();
  for (const k of ks) {
    // the larger of the two fills half the field: any shift between them then fits in it
    const s = n / 2 / Math.max(bigB, bigA * k);
    const key = Math.round(s * 1e9);
    let sb = specB.get(key);
    if (!sb) {
      // field px -> B px:  p = cB + R(skewB) (q - n/2) / s
      const m = chain(shift(cB[0], cB[1]), rotScale(1 / s, skewB), shift(-n / 2, -n / 2));
      sb = spectrum(warp(B.soft, n, n, m, firstLevel(B.soft)), n);
      if (specB.size > 2) specB.clear();
      specB.set(key, sb);
    }
    for (const skewA of skewsA)
      for (const turn of turns) {
        const ang = turn - skewA; // drawn turned by this in the field
        const m = chain(shift(cA[0], cA[1]), rotScale(1 / (s * k), -ang), shift(-n / 2, -n / 2));
        const pk = correlate(spectrum(warp(A.soft, n, n, m, firstLevel(A.soft)), n), sb, n);
        // p_B = cB + k R(deg) (p_A - cA) + R(skewB) d / s
        const deg = ang + skewB;
        const r = (skewB * Math.PI) / 180;
        const dx = (Math.cos(r) * pk.dx - Math.sin(r) * pk.dy) / s;
        const dy = (Math.sin(r) * pk.dx + Math.cos(r) * pk.dy) / s;
        const T = chain(shift(cB[0] + dx, cB[1] + dy), rotScale(k, deg), shift(-cA[0], -cA[1]));
        out.push({ T, k, deg, peak: pk.peak, ratio: pk.ratio });
      }
  }
  return out;
}
const firstLevel = (soft: Pic[]): number => soft.findIndex((p) => p);

// ---------------------------------------------------------------- refine: block by block
export interface Refined {
  /** A px -> B px */
  T: Mat;
  /** blocks whose shift agrees with the answer / blocks with ink in both pictures */
  agree: number;
  blocks: number;
  /** scatter of the agreeing blocks, B px */
  rms: number;
  /** share of the target's inked area the agreeing blocks cover */
  cover: number;
  /**
   * 0 .. 1: how well a second, different placement fits, against the one given. Near 1 the two cannot be
   * told apart (typically: the plans line up at one, the papers' frames and title blocks at the other).
   */
  rival: number;
}

const hanns = new Map<number, Float32Array>();
function hann(n: number): Float32Array {
  let h = hanns.get(n);
  if (!h) {
    h = new Float32Array(n * n);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) h[y * n + x] = 0.25 * (1 - Math.cos((2 * Math.PI * (x + 0.5)) / n)) * (1 - Math.cos((2 * Math.PI * (y + 0.5)) / n));
    hanns.set(n, h);
  }
  return h;
}

interface Tie {
  x: number;
  y: number;
  dx: number;
  dy: number;
  /** a block at the paper's edge counts a fifth: frames and title blocks line up paper to paper, not plan to plan */
  w: number;
}
const weigh = (v: Tie[]): number => v.reduce((s, t) => s + t.w, 0);

/** The similarity most ties agree on (p -> p + d), by consensus of pairs, then least squares on those that agree. */
function consensus(ties: Tie[], tol: number, maxTurn = 4, maxStretch = 0.06): { m: Mat; inl: Tie[]; rms: number } | null {
  if (ties.length < 3) return null;
  const t0 = performance.now();
  try {
    return consensus0(ties, tol, maxTurn, maxStretch);
  } finally {
    clock('consensus', t0);
  }
}
function consensus0(ties: Tie[], tol: number, maxTurn: number, maxStretch: number): { m: Mat; inl: Tie[]; rms: number } | null {
  const from2 = (a: Tie, b: Tie): Mat | null => {
    const px = b.x - a.x;
    const py = b.y - a.y;
    const qx = px + b.dx - a.dx;
    const qy = py + b.dy - a.dy;
    const den = px * px + py * py;
    if (den < 1) return null;
    const c = (px * qx + py * qy) / den;
    const s = (px * qy - py * qx) / den;
    return [c, s, -s, c, a.x + a.dx - (c * a.x - s * a.y), a.y + a.dy - (s * a.x + c * a.y)];
  };
  const sane = (m: Mat) => Math.abs(Math.hypot(m[0], m[1]) - 1) <= maxStretch && Math.abs((Math.atan2(m[1], m[0]) * 180) / Math.PI) <= maxTurn;
  const err = (m: Mat, t: Tie) => Math.hypot(m[0] * t.x + m[2] * t.y + m[4] - t.x - t.dx, m[1] * t.x + m[3] * t.y + m[5] - t.y - t.dy);
  let best: Tie[] = [];
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const tries = Math.min(600, ties.length * ties.length);
  for (let i = 0; i < tries; i++) {
    const a = ties[Math.floor(rnd() * ties.length)];
    const b = ties[Math.floor(rnd() * ties.length)];
    if (a === b) continue;
    const m = from2(a, b);
    if (!m || !sane(m)) continue;
    const inl = ties.filter((t) => err(m, t) <= tol);
    if (weigh(inl) > weigh(best)) best = inl;
  }
  if (best.length < 3) return null;
  let m: Mat = [1, 0, 0, 1, 0, 0];
  for (let round = 0; round < 3; round++) {
    let sx = 0, sy = 0, qx = 0, qy = 0;
    for (const t of best) {
      sx += t.x;
      sy += t.y;
      qx += t.x + t.dx;
      qy += t.y + t.dy;
    }
    const n = best.length;
    sx /= n; sy /= n; qx /= n; qy /= n;
    let nc = 0, ns = 0, den = 0;
    for (const t of best) {
      const px = t.x - sx;
      const py = t.y - sy;
      const ux = t.x + t.dx - qx;
      const uy = t.y + t.dy - qy;
      nc += px * ux + py * uy;
      ns += px * uy - py * ux;
      den += px * px + py * py;
    }
    if (den < 1) return null;
    const c = nc / den;
    const s = ns / den;
    m = [c, s, -s, c, qx - (c * sx - s * sy), qy - (s * sx + c * sy)];
    if (!sane(m)) return null;
    const again = ties.filter((t) => err(m, t) <= tol);
    if (again.length < 3) return null;
    best = again;
  }
  const rms = Math.sqrt(best.reduce((s, t) => s + err(m, t) ** 2, 0) / best.length);
  return { m, inl: best, rms };
}

/**
 * One pass: both pictures drawn in the target's frame (its long side `N` px), cut into blocks, each block's
 * own shift found, and the correction most blocks agree on applied to T.
 */
function refineOnce(A: Prepared, B: Prepared, T: Mat, N: number, block: number, tol: number, lap = 0.5): Refined | null {
  const g = Math.min(1, N / Math.max(B.w, B.h)); // frame px per B px
  const W = Math.max(block, Math.round(B.w * g));
  const H = Math.max(block, Math.round(B.h * g));
  const toB: Mat = [1 / g, 0, 0, 1 / g, 0, 0];
  const bw = warp(B.pyr, W, H, toB);
  const aw = warp(A.pyr, W, H, mul(invert(T), toB));
  const win = hann(block);
  const stride = Math.round(block * lap);
  const ties: Tie[] = [];
  let blocks = 0;
  const toA = invert(T);
  const edgeA = 0.07 * Math.max(A.w, A.h);
  const edgeB = 0.07 * Math.max(B.w, B.h);
  const weightAt = (fx: number, fy: number): number => {
    const bx = fx / g;
    const by = fy / g;
    const ax = toA[0] * bx + toA[2] * by + toA[4];
    const ay = toA[1] * bx + toA[3] * by + toA[5];
    return Math.min(bx, by, B.w - bx, B.h - by) < edgeB || Math.min(ax, ay, A.w - ax, A.h - ay) < edgeA ? 0.2 : 1;
  };
  const ba = new Float32Array(block * block);
  const bb = new Float32Array(block * block);
  const minInk = block * block * 0.004;
  const inkOfTie = new Map<Tie, number>();
  let inkAll = 0;
  for (let y0 = 0; y0 + block <= H; y0 += stride)
    for (let x0 = 0; x0 + block <= W; x0 += stride) {
      let sa = 0;
      let sb = 0;
      for (let y = 0; y < block; y++) {
        const o = (y0 + y) * W + x0;
        for (let x = 0; x < block; x++) {
          const i = y * block + x;
          sa += ba[i] = aw[o + x] * win[i];
          sb += bb[i] = bw[o + x] * win[i];
        }
      }
      if (sb >= minInk) inkAll += sb;
      if (sa < minInk || sb < minInk) continue;
      const w = weightAt(x0 + block / 2, y0 + block / 2);
      blocks += w;
      const pk = correlate(spectrum(ba, block), spectrum(bb, block), block);
      if (pk.ratio < 1.25 || Math.hypot(pk.dx, pk.dy) > block * 0.4) continue;
      const t = { x: x0 + block / 2, y: y0 + block / 2, dx: pk.dx, dy: pk.dy, w };
      ties.push(t);
      inkOfTie.set(t, sb);
    }
  const fit = consensus(ties, tol);
  if (!fit) return null;
  // the correction is in frame px: C' = toB C toB^-1
  const C = chain(toB, fit.m, invert(toB));
  const cover = fit.inl.reduce((s, t) => s + (inkOfTie.get(t) ?? 0), 0) / Math.max(1e-9, inkAll);
  // is there another placement the rest of the blocks agree on?
  const rest = ties.filter((t) => !fit.inl.includes(t));
  const other = consensus(rest, tol);
  const rival = other ? weigh(other.inl) / Math.max(1e-9, weigh(fit.inl)) : 0;
  return { T: mul(C, T), agree: Math.round(weigh(fit.inl) * 10) / 10, blocks: Math.round(blocks * 10) / 10, rms: fit.rms / g, cover, rival };
}

/** Refines a placement that is roughly right (within a few per cent of the sheet). */
export function refine(A: Prepared, B: Prepared, T: Mat, wide = true): Refined | null {
  const big = Math.max(B.w, B.h);
  let cur: Refined | null = null;
  let t = T;
  // coarse to fine: a block of the first pass spans an eighth of the sheet and catches large errors
  const passes: [number, number, number, number][] = wide ? [[512, 64, 2, 0.5], [1024, 128, 1.4, 0.5]] : [[1024, 128, 1.4, 0.5]];
  // the last pass at the picture's own size (blocks side by side: four times fewer of them)
  passes.push(big > 1400 ? [Math.min(big, 2048), 128, 1.2, 1] : [1024, 128, 1.2, 0.5]);
  for (const [i, [N, block, tol, lap0]] of passes.entries()) {
    // the last pass at the picture's own size: blocks side by side, unless few agreed so far
    const lap = i === passes.length - 1 && cur && cur.agree < 60 ? 0.5 : lap0;
    const r = refineOnce(A, B, t, N, block, tol, lap);
    if (!r) {
      if (!cur) continue; // a later, finer pass may still catch on
      break;
    }
    cur = r;
    t = r.T;
  }
  return cur;
}

// ---------------------------------------------------------------- the whole search
export interface PicFound extends Refined {
  k: number;
  deg: number;
  tx: number;
  ty: number;
}

export interface PicOpts {
  /** scale ratios (A px -> B px) worth trying first: from stated drawing scales and usual scan resolutions */
  hints?: number[];
  /** quarter turns to try (default all four) */
  turns?: number[];
}

/** Agreement needed for a match to be taken without asking. */
export function trusted(r: Refined | null): boolean {
  return !!r && r.agree >= 12 && r.agree >= 0.08 * r.blocks && r.rival < 0.6;
}

const describe = (T: Mat, r: Refined): PicFound => ({ ...r, k: Math.hypot(T[0], T[1]), deg: (Math.atan2(T[1], T[0]) * 180) / Math.PI, tx: T[4], ty: T[5] });

export function matchPictures(A: Prepared, B: Prepared, o: PicOpts = {}): PicFound | null {
  const bigA = Math.max(A.w, A.h);
  const bigB = Math.max(B.w, B.h);
  const turns = o.turns ?? [0, 90, 180, 270];
  // a candidate is looked at cheaply (one pass of small blocks); only the one taken is refined all the way
  const look = (c: Candidate): Refined | null => refineOnce(A, B, c.T, 512, 64, 2);
  const finish = (r: Refined): PicFound | null => {
    const f = refine(A, B, r.T, false) ?? r;
    return describe(f.T, f);
  };
  const top = (list: Candidate[], n: number): Candidate[] => {
    const out: Candidate[] = [];
    for (const c of [...list].sort((p, q) => q.peak - p.peak)) {
      // one per scale-and-turn neighbourhood
      if (out.some((x) => Math.abs(Math.log(x.k / c.k)) < 0.05 && Math.abs(((x.deg - c.deg + 540) % 360) - 180) < 5)) continue;
      out.push(c);
      if (out.length >= n) break;
    }
    return out;
  };
  const strong = (r: Refined | null): r is Refined => !!r && r.agree >= 12 && r.agree >= 0.25 * r.blocks;
  // 1. the likely scales, the right way up: a scan of a sheet of the same series usually is one of these
  const likely = [bigB / bigA, ...(o.hints ?? [])].filter((k, i, v) => k > 0 && isFinite(k) && v.findIndex((x) => Math.abs(x / k - 1) < 0.01) === i);
  if (turns.includes(0))
    for (const c of top(coarse(A, B, 256, likely, [0], A.skews.slice(0, 1)), 1)) {
      const r = c.ratio >= 1.4 ? look(c) : null;
      if (strong(r)) return finish(r);
    }
  // 2. every scale (the sheet from a third of the target's size to twice its size, in 4.5 % steps), one way
  //    up after the other: first as the pictures' shapes suggest (both wide, or one wide and one tall)
  const ks: number[] = [];
  for (let f = 0.3; f <= 2.001; f *= 1.045) ks.push((f * bigB) / bigA);
  const same = A.w >= A.h === B.w >= B.h;
  const order = (same ? [0, 180, 90, 270] : [90, 270, 0, 180]).filter((t) => turns.includes(t));
  let best: Refined | null = null;
  for (const turn of order) {
    for (const c of top(coarse(A, B, 256, ks, [turn], A.skews), 3)) {
      const r = look(c);
      if (r && (!best || r.agree > best.agree)) best = r;
      if (strong(r)) return finish(r);
    }
  }
  return best ? finish(best) : null;
}
/** From sheet px: the pictures are `sa` / `sb` picture px per sheet px. Returns sheet A px -> sheet B px. */
export function toSheets(f: PicFound, sa: number, sb: number): PicFound {
  return { ...f, k: (f.k * sa) / sb, tx: f.tx / sb, ty: f.ty / sb, rms: f.rms / sb };
}
