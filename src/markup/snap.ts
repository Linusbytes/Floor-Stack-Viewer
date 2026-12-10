// Snapping to the drawing's own linework: endpoints, midpoints and intersections
// of the vector segments in the sheet PDF (read once per sheet with pdf.js, in
// its worker; the tiles are only pictures). Used by the measure tools and Calibrate.
import { apply, type Mat } from '../affine.ts';
import { pdfDoc, pdfjs, sheetPdfUrl } from '../pdfdocs.ts';
import { S, alignMat, sheetById } from '../state.ts';
import type { Pt, SheetInfo } from '../types.ts';

export type SnapKind = 'end' | 'mid' | 'int';
export interface Snap {
  p: Pt;
  kind: SnapKind;
}

const CELL = 48; // stack px

interface Index {
  sig: string;
  /** segments in stack px: x1 y1 x2 y2 */
  segs: Float64Array;
  pts: Map<string, number[]>; // cell -> [x, y, kind(0 end, 1 mid), ...]
  cells: Map<string, number[]>; // cell -> segment indices
}

const indexes = new Map<string, Index | Promise<Index | null> | null>();

/** Lets the browser draw a frame when a long loop has run for a few ms (keeps the plan responsive). */
function slicer(budgetMs = 8): () => Promise<void> | null {
  let t0 = performance.now();
  return () => {
    if (performance.now() - t0 < budgetMs) return null;
    return new Promise<void>((r) => setTimeout(() => {
      t0 = performance.now();
      r();
    }, 0));
  };
}

const mulM = (a: number[], b: number[]): number[] => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];

/** Stroked straight segments of a page in sheet px (same walk as tools/lib/vector.mjs). */
async function readSegments(sheet: SheetInfo): Promise<number[]> {
  const L = await pdfjs();
  const doc = await pdfDoc(sheetPdfUrl(S.base, sheet)); // shared with the sharp pass: no second download or parse
  const pause = slicer();
  {
    const page = await doc.getPage(sheet.page ?? 1);
    const vp = page.getViewport({ scale: S.project.dpi / 72 });
    const ops = await page.getOperatorList();
    const O = L.OPS as Record<string, number>;
    const strokeOps = new Set([O.stroke, O.closeStroke, O.fillStroke, O.eoFillStroke, O.closeFillStroke, O.closeEOFillStroke]);
    const clearOps = new Set([O.fill, O.eoFill, O.endPath]);
    let ctm = [...vp.transform];
    const stack: number[][] = [];
    const out: number[] = [];
    let pending: number[] = [];
    let sx = 0, sy = 0, cx = 0, cy = 0, has = false;
    const xf = (x: number, y: number) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
    const move = (x: number, y: number) => { sx = cx = x; sy = cy = y; has = true; };
    const line = (x: number, y: number) => {
      if (!has) return move(x, y);
      const a = xf(cx, cy), b = xf(x, y);
      if (a[0] !== b[0] || a[1] !== b[1]) pending.push(a[0], a[1], b[0], b[1]);
      cx = x; cy = y;
    };
    const close = () => { if (has && (cx !== sx || cy !== sy)) line(sx, sy); };
    const rect = (x: number, y: number, w: number, h: number) => { move(x, y); line(x + w, y); line(x + w, y + h); line(x, y + h); close(); };
    const flush = () => { for (const v of pending) out.push(v); pending = []; has = false; };
    for (let i = 0; i < ops.fnArray.length; i++) {
      if ((i & 1023) === 0) await pause();
      const fn = ops.fnArray[i];
      const a = ops.argsArray[i];
      if (fn === O.save) stack.push([...ctm]);
      else if (fn === O.restore) ctm = stack.pop() ?? ctm;
      else if (fn === O.transform) ctm = mulM(ctm, a);
      else if (fn === O.constructPath) {
        if (Array.isArray(a[0])) {
          const sub = a[0], co = a[1];
          let p = 0;
          for (const op of sub) {
            if (op === O.moveTo) move(co[p++], co[p++]);
            else if (op === O.lineTo) line(co[p++], co[p++]);
            else if (op === O.rectangle) rect(co[p++], co[p++], co[p++], co[p++]);
            else if (op === O.curveTo) { p += 4; cx = co[p++]; cy = co[p++]; }
            else if (op === O.curveTo2 || op === O.curveTo3) { p += 2; cx = co[p++]; cy = co[p++]; }
            else if (op === O.closePath) close();
          }
        } else if (typeof a[0] === 'number' && a[1]?.[0]) {
          const buf = a[1][0];
          for (let p = 0; p < buf.length;) {
            const c = buf[p++];
            if (c === 0) move(buf[p++], buf[p++]);
            else if (c === 1) line(buf[p++], buf[p++]);
            else if (c === 2) { p += 4; cx = buf[p++]; cy = buf[p++]; }
            else if (c === 3) close();
            else break;
          }
          if (strokeOps.has(a[0])) flush();
          else { pending = []; has = false; }
        }
      } else if (strokeOps.has(fn)) {
        if (fn === O.closeStroke || fn === O.closeFillStroke || fn === O.closeEOFillStroke) close();
        flush();
      } else if (clearOps.has(fn)) { pending = []; has = false; }
    }
    // no page.cleanup(): the document is shared, and cleanup would drop the sharp pass's cached drawing
    return out;
  }
}

function key(cx: number, cy: number): string {
  return cx + ',' + cy;
}

function build(raw: number[], m: Mat, sig: string): Index {
  const idx: Index = { sig, segs: new Float64Array(raw.length), pts: new Map(), cells: new Map() };
  addSegments(idx, raw, m, 0, raw.length / 4);
  return idx;
}

/** Same as build, in slices that leave the browser free to draw between them. */
async function buildSliced(raw: number[], m: Mat, sig: string): Promise<Index> {
  const idx: Index = { sig, segs: new Float64Array(raw.length), pts: new Map(), cells: new Map() };
  const n = raw.length / 4;
  const pause = slicer();
  for (let i = 0; i < n; i += 2000) {
    addSegments(idx, raw, m, i, Math.min(n, i + 2000));
    await pause();
  }
  return idx;
}

function addSegments(idx: Index, raw: number[], m: Mat, from: number, to: number): void {
  const { segs, pts, cells } = idx;
  const addPt = (x: number, y: number, kind: number, len: number) => {
    const k = key(Math.floor(x / CELL), Math.floor(y / CELL));
    let a = pts.get(k);
    if (!a) pts.set(k, (a = []));
    a.push(x, y, kind, len);
  };
  for (let i = from; i < to; i++) {
    const a = apply(m, [raw[4 * i], raw[4 * i + 1]]);
    const b = apply(m, [raw[4 * i + 2], raw[4 * i + 3]]);
    segs.set([a[0], a[1], b[0], b[1]], 4 * i);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    addPt(a[0], a[1], 0, len);
    addPt(b[0], b[1], 0, len);
    if (len > 4) addPt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 1, len);
    // segment -> the cells it passes through (sampled at half a cell)
    const steps = Math.max(1, Math.ceil(len / (CELL / 2)));
    let last = '';
    for (let s = 0; s <= steps; s++) {
      const x = a[0] + ((b[0] - a[0]) * s) / steps;
      const y = a[1] + ((b[1] - a[1]) * s) / steps;
      const k = key(Math.floor(x / CELL), Math.floor(y / CELL));
      if (k === last) continue;
      last = k;
      let c = cells.get(k);
      if (!c) cells.set(k, (c = []));
      if (c[c.length - 1] !== i) c.push(i);
    }
  }
}

/** Starts reading the linework of a sheet (no-op if it is loaded or loading). */
export function prefetch(sheetId: string | undefined): void {
  void indexFor(sheetId);
}

async function indexFor(sheetId: string | undefined): Promise<Index | null> {
  const sh = sheetById(sheetId ?? null);
  if (!sh?.pdf) return null;
  const m = alignMat(sh.id);
  const sig = m.join(',');
  const have = indexes.get(sh.id);
  if (have && !(have instanceof Promise) && have.sig === sig) return have;
  if (have instanceof Promise) return have;
  const p = readSegments(sh)
    .then(async (raw) => {
      const idx = await buildSliced(raw, m, sig);
      indexes.set(sh.id, idx);
      return idx;
    })
    .catch((err) => {
      console.warn('snap: could not read linework of', sh.id, err);
      indexes.set(sh.id, null);
      return null;
    });
  indexes.set(sh.id, p);
  return p;
}

/** True once a sheet's linework is ready to snap to. */
export function snapReady(sheetId: string | undefined): boolean {
  const v = sheetId ? indexes.get(sheetId) : undefined;
  return !!v && !(v instanceof Promise);
}

/** Builds a snap index from raw sheet-px segments (x1 y1 x2 y2 …) and the sheet's alignment (tests use this directly). */
export function buildSnapIndex(raw: number[], m: Mat): Index {
  return build(raw, m, m.join(','));
}
export type { Index as SnapIndex };

/** Nearest snap point within tol (stack px) on the given sheets, or null. Synchronous: uses what is loaded. */
export function snapAt(sheetIds: string[], p: Pt, tol: number): Snap | null {
  const list = sheetIds.map((id) => indexes.get(id)).filter((v): v is Index => !!v && !(v instanceof Promise));
  return snapIn(list, p, tol);
}

export function snapIn(list: Index[], p: Pt, tol: number): Snap | null {
  // candidates: distance (midpoints penalised) and weight = length of the linework forming them
  const cand: { p: Pt; kind: SnapKind; d: number; w: number }[] = [];
  const consider = (x: number, y: number, kind: SnapKind, w = 0) => {
    const d = Math.hypot(x - p[0], y - p[1]) + (kind === 'mid' ? tol * 0.25 : 0);
    if (d <= tol + (kind === 'mid' ? tol * 0.25 : 0)) cand.push({ p: [x, y], kind, d, w });
  };
  const segLen = (s: Float64Array, i: number) => Math.hypot(s[4 * i + 2] - s[4 * i], s[4 * i + 3] - s[4 * i + 1]);
  const c0x = Math.floor((p[0] - tol) / CELL), c1x = Math.floor((p[0] + tol) / CELL);
  const c0y = Math.floor((p[1] - tol) / CELL), c1y = Math.floor((p[1] + tol) / CELL);
  for (const idx of list) {
    const near = new Set<number>();
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cy = c0y; cy <= c1y; cy++) {
        const k = key(cx, cy);
        const a = idx.pts.get(k);
        if (a) for (let i = 0; i < a.length; i += 4) consider(a[i], a[i + 1], a[i + 2] === 0 ? 'end' : 'mid', a[i + 3]);
        const c = idx.cells.get(k);
        if (c) for (const s of c) near.add(s);
      }
    }
    // intersections of the segments passing close by
    const S4 = idx.segs;
    const list = [...near].filter((s) => distSeg(p, S4, s) <= tol).slice(0, 120);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const q = intersect(S4, list[i], list[j]);
        if (q) consider(q[0], q[1], 'int', Math.min(segLen(S4, list[i]), segLen(S4, list[j])));
      }
    }
  }
  if (!cand.length) return null;
  // nearest wins; among those nearly as near (within a quarter of the tolerance), the one formed by the
  // longest linework (gridlines, walls) beats short ticks and hatching that happen to cross close by
  const dMin = Math.min(...cand.map((c) => c.d));
  let best = cand[0];
  let bw = -1;
  for (const c of cand) if (c.d <= dMin + tol * 0.25 && (c.w > bw || (c.w === bw && c.d < best.d))) { best = c; bw = c.w; }
  return { p: best.p, kind: best.kind };
}

function distSeg(p: Pt, s: Float64Array, i: number): number {
  const ax = s[4 * i], ay = s[4 * i + 1], bx = s[4 * i + 2], by = s[4 * i + 3];
  const dx = bx - ax, dy = by - ay;
  const L = dx * dx + dy * dy;
  let t = L ? ((p[0] - ax) * dx + (p[1] - ay) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy);
}

function intersect(s: Float64Array, i: number, j: number): Pt | null {
  const x1 = s[4 * i], y1 = s[4 * i + 1], x2 = s[4 * i + 2], y2 = s[4 * i + 3];
  const x3 = s[4 * j], y3 = s[4 * j + 1], x4 = s[4 * j + 2], y4 = s[4 * j + 3];
  const d = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(d) < 1e-9) return null;
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / d;
  const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / d;
  const e = 1e-6;
  if (t < -e || t > 1 + e || u < -e || u > 1 + e) return null;
  return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
}

/** Draws the snap marker: square = endpoint, triangle = midpoint, X = intersection (CAD convention). */
export function drawSnap(ctx: CanvasRenderingContext2D, s: Snap, sp: Pt): void {
  const [x, y] = sp;
  ctx.save();
  ctx.strokeStyle = '#2f9e44';
  ctx.lineWidth = 2;
  ctx.beginPath();
  if (s.kind === 'end') ctx.rect(x - 6, y - 6, 12, 12);
  else if (s.kind === 'mid') {
    ctx.moveTo(x, y - 7);
    ctx.lineTo(x + 7, y + 5);
    ctx.lineTo(x - 7, y + 5);
    ctx.closePath();
  } else {
    ctx.moveTo(x - 6, y - 6);
    ctx.lineTo(x + 6, y + 6);
    ctx.moveTo(x + 6, y - 6);
    ctx.lineTo(x - 6, y + 6);
  }
  ctx.stroke();
  ctx.restore();
}
