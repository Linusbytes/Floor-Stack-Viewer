// Appearance streams (PDF /AP /N) for markups, and the shared geometry of the
// details every viewer must draw the same way: cloud bumps, line endings,
// hatching, text wrapping. Pure: no DOM, no pdf-lib. The geometry helpers work
// in any 2D frame (PDF points with y up, or canvas px with y down), so the
// on-screen renderer can use them too and look the same as the exported PDF.
import type { Pt } from '../types.ts';
import { CLOSED_TYPES, dashOf, type LineEnd, type Markup, type MarkupStyle } from './model.ts';

// ---------------------------------------------------------------- shared geometry
/** Radius of a cloud bump, in the same unit as the line width (points). */
export function cloudRadius(widthPt: number): number {
  return 4 + 1.5 * Math.max(0, widthPt);
}

/** Length of a line ending (arrow head, circle, square), in the line-width unit. */
export function lineEndSize(widthPt: number): number {
  return Math.max(6, 5 * Math.max(0, widthPt));
}

/** Spacing of the 45° hatch lines, in points. */
export const HATCH_SPACING = 6;

/** Fill opacity relative to the markup's own opacity: shapes are translucent so the drawing shows through. */
export function fillAlphaOf(m: Pick<Markup, 'type' | 'style'>): number {
  const own = m.style.fillOpacity;
  if (typeof own === 'number' && Number.isFinite(own)) return Math.max(0, Math.min(1, own));
  return ['rect', 'ellipse', 'polygon', 'cloud', 'area'].includes(m.type) ? 0.25 : 1;
}

const KAPPA = 0.5522847498;

/** Signed area (positive = counter-clockwise in a y-up frame). */
function signedArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  return a / 2;
}

/**
 * The cloudy border of a closed polygon as cubic Bézier segments [start, c1, c2, end],
 * bulging outwards. Works in either axis orientation.
 */
export function cloudBeziers(pts: Pt[], radius: number): [Pt, Pt, Pt, Pt][] {
  const out: [Pt, Pt, Pt, Pt][] = [];
  if (pts.length < 2) return out;
  const s = signedArea(pts) >= 0 ? 1 : -1;
  for (let i = 0; i < pts.length; i++) {
    const A = pts[i];
    const B = pts[(i + 1) % pts.length];
    const dx = B[0] - A[0], dy = B[1] - A[1];
    const L = Math.hypot(dx, dy);
    if (L < 1e-9) continue;
    const n = Math.max(1, Math.round(L / (2 * radius)));
    const ux = dx / L, uy = dy / L;
    // outward normal: right of the edge for a counter-clockwise polygon
    const nx = s * uy, ny = -s * ux;
    const c = L / n;
    const R = c / 2;
    for (let k = 0; k < n; k++) {
      const P: Pt = [A[0] + ux * c * k, A[1] + uy * c * k];
      const Q: Pt = [A[0] + ux * c * (k + 1), A[1] + uy * c * (k + 1)];
      const M: Pt = [(P[0] + Q[0]) / 2, (P[1] + Q[1]) / 2];
      const N: Pt = [M[0] + nx * R, M[1] + ny * R];
      const u: Pt = [P[0] - M[0], P[1] - M[1]]; // M -> P
      const v: Pt = [nx * R, ny * R]; // M -> N
      // P -> N, then N -> Q (u' = -u)
      out.push([P, [P[0] + KAPPA * v[0], P[1] + KAPPA * v[1]], [N[0] + KAPPA * u[0], N[1] + KAPPA * u[1]], N]);
      out.push([N, [N[0] - KAPPA * u[0], N[1] - KAPPA * u[1]], [Q[0] + KAPPA * v[0], Q[1] + KAPPA * v[1]], Q]);
    }
  }
  return out;
}

export type EndShape =
  | { kind: 'poly'; pts: Pt[]; closed: boolean; filled: boolean }
  | { kind: 'circle'; c: Pt; r: number; filled: boolean };

/** Shape of a line ending at `tip`, for a line arriving from `from`. */
export function lineEnding(kind: LineEnd, tip: Pt, from: Pt, size: number): EndShape | null {
  if (kind === 'None') return null;
  const dx = tip[0] - from[0], dy = tip[1] - from[1];
  const L = Math.hypot(dx, dy) || 1;
  const ux = dx / L, uy = dy / L; // along the line, towards the tip
  const px = -uy, py = ux; // perpendicular
  const at = (a: number, b: number): Pt => [tip[0] + ux * a + px * b, tip[1] + uy * a + py * b];
  const half = size * Math.tan(Math.PI / 6) * 0.9; // ~30° half angle
  switch (kind) {
    case 'OpenArrow': return { kind: 'poly', pts: [at(-size, half), tip, at(-size, -half)], closed: false, filled: false };
    case 'ClosedArrow': return { kind: 'poly', pts: [at(-size, half), tip, at(-size, -half)], closed: true, filled: true };
    case 'Circle': return { kind: 'circle', c: tip, r: size / 2.5, filled: false };
    case 'Square': return { kind: 'poly', pts: [at(-size / 2.5, size / 2.5), at(size / 2.5, size / 2.5), at(size / 2.5, -size / 2.5), at(-size / 2.5, -size / 2.5)], closed: true, filled: false };
    case 'Diamond': return { kind: 'poly', pts: [at(-size / 2, 0), at(0, size / 2), at(size / 2, 0), at(0, -size / 2)], closed: true, filled: false };
    case 'Butt': return { kind: 'poly', pts: [at(0, size / 2), at(0, -size / 2)], closed: false, filled: false };
    case 'Slash': return { kind: 'poly', pts: [at(-size / 4, -size / 2), at(size / 4, size / 2)], closed: false, filled: false };
    default: return null;
  }
}

/** Hatch lines at 45° covering a box; clip them to the shape. */
export function hatchLines(box: [number, number, number, number], spacing = HATCH_SPACING): [Pt, Pt][] {
  const [x0, y0, x1, y1] = box;
  const out: [Pt, Pt][] = [];
  const h = y1 - y0;
  for (let x = x0 - h; x <= x1; x += spacing) out.push([[x, y0], [x + h, y1]]);
  return out;
}

// ---------------------------------------------------------------- text metrics (Helvetica AFM, /1000 em)
// prettier-ignore
const HELV = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
// prettier-ignore
const HELVB = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

/** Width of a string in Helvetica (or Helvetica-Bold) at a font size. */
export function textWidth(s: string, fontSize: number, bold = false): number {
  const t = bold ? HELVB : HELV;
  let w = 0;
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    w += c >= 32 && c <= 126 ? t[c - 32] : 556;
  }
  return (w * fontSize) / 1000;
}

/** Word-wraps text into lines no wider than maxWidth (explicit newlines kept). */
export function wrapText(text: string, maxWidth: number, fontSize: number, bold = false): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r\n|\r|\n/)) {
    if (maxWidth <= 0) {
      out.push(para);
      continue;
    }
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      if (!word) continue;
      const next = line + word;
      if (line && textWidth(next.trimEnd(), fontSize, bold) > maxWidth) {
        out.push(line.trimEnd());
        line = /^\s+$/.test(word) ? '' : word;
        // a single word longer than the line: break it
        while (textWidth(line, fontSize, bold) > maxWidth && line.length > 1) {
          let k = line.length - 1;
          while (k > 1 && textWidth(line.slice(0, k), fontSize, bold) > maxWidth) k--;
          out.push(line.slice(0, k));
          line = line.slice(k);
        }
      } else line = next;
    }
    out.push(line.trimEnd());
  }
  return out;
}

export const LINE_HEIGHT = 1.2;
/** Padding between a text box border and its text, points. */
export const TEXT_PAD = 2;

// ---------------------------------------------------------------- PDF content helpers
const f = (v: number): string => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
};
export function rgbOps(hex: string | null | undefined): string {
  const h = (hex ?? '#000000').replace('#', '');
  const n = parseInt(h.length === 6 ? h : '000000', 16);
  return `${f(((n >> 16) & 255) / 255)} ${f(((n >> 8) & 255) / 255)} ${f((n & 255) / 255)}`;
}
export function rgbArray(hex: string | null | undefined): number[] {
  const h = (hex ?? '#000000').replace('#', '');
  const n = parseInt(h.length === 6 ? h : '000000', 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((v) => Math.round(v * 10000) / 10000);
}

const WIN_ANSI: Record<string, number> = {
  '€': 128, '‚': 130, 'ƒ': 131, '„': 132, '…': 133, '†': 134, '‡': 135, 'ˆ': 136, '‰': 137, 'Š': 138, '‹': 139, 'Œ': 140, 'Ž': 142,
  '‘': 145, '’': 146, '“': 147, '”': 148, '•': 149, '–': 150, '—': 151, '˜': 152, '™': 153, 'š': 154, '›': 155, 'œ': 156, 'ž': 158, 'Ÿ': 159,
};
/** A PDF literal string in WinAnsi (the encoding of the /Helv font resource). */
export function pdfLiteral(s: string): string {
  let out = '(';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    const b = WIN_ANSI[ch] ?? ((cp >= 32 && cp < 127) || (cp >= 160 && cp <= 255) ? cp : 63);
    if (b === 40 || b === 41 || b === 92) out += '\\';
    out += b < 128 ? String.fromCharCode(b) : `\\${b.toString(8).padStart(3, '0')}`;
  }
  return out + ')';
}

function pathOps(pts: Pt[], closed: boolean): string {
  if (!pts.length) return '';
  let s = `${f(pts[0][0])} ${f(pts[0][1])} m\n`;
  for (let i = 1; i < pts.length; i++) s += `${f(pts[i][0])} ${f(pts[i][1])} l\n`;
  return closed ? s + 'h\n' : s;
}
function bezOps(segs: [Pt, Pt, Pt, Pt][]): string {
  if (!segs.length) return '';
  let s = `${f(segs[0][0][0])} ${f(segs[0][0][1])} m\n`;
  for (const [, c1, c2, e] of segs) s += `${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(e[0])} ${f(e[1])} c\n`;
  return s + 'h\n';
}
function ellipseOps(x0: number, y0: number, x1: number, y1: number): string {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
  const kx = rx * KAPPA, ky = ry * KAPPA;
  return (
    `${f(cx + rx)} ${f(cy)} m\n` +
    `${f(cx + rx)} ${f(cy + ky)} ${f(cx + kx)} ${f(cy + ry)} ${f(cx)} ${f(cy + ry)} c\n` +
    `${f(cx - kx)} ${f(cy + ry)} ${f(cx - rx)} ${f(cy + ky)} ${f(cx - rx)} ${f(cy)} c\n` +
    `${f(cx - rx)} ${f(cy - ky)} ${f(cx - kx)} ${f(cy - ry)} ${f(cx)} ${f(cy - ry)} c\n` +
    `${f(cx + kx)} ${f(cy - ry)} ${f(cx + rx)} ${f(cy - ky)} ${f(cx + rx)} ${f(cy)} c\nh\n`
  );
}
function circleOps(c: Pt, r: number): string {
  return ellipseOps(c[0] - r, c[1] - r, c[0] + r, c[1] + r);
}
function rectOps(x0: number, y0: number, x1: number, y1: number): string {
  return `${f(x0)} ${f(y0)} ${f(x1 - x0)} ${f(y1 - y0)} re\n`;
}

// ---------------------------------------------------------------- appearance
export interface ApInput {
  /** geometry already mapped to PDF space (same conventions as Markup.pts / inks) */
  pts: Pt[];
  inks?: Pt[][];
  /** measured value text drawn on measurement markups */
  label?: string;
}

export interface ApResult {
  /** content stream */
  ops: string;
  /** bounding box of everything drawn, PDF space: use as BBox and Rect */
  bbox: [number, number, number, number];
  /** inner box (text box, rectangle) for RD, when the type has one */
  inner?: [number, number, number, number];
  /** callout line points (tip, knee, box edge) for /CL */
  callout?: [Pt, Pt, Pt];
  usesFont: boolean;
  usesBold: boolean;
  /** non-stroking alpha used by fills, relative to the markup opacity */
  fillAlpha: number;
}

class Bounds {
  x0 = Infinity; y0 = Infinity; x1 = -Infinity; y1 = -Infinity;
  add(p: Pt, pad = 0): void {
    this.x0 = Math.min(this.x0, p[0] - pad); this.y0 = Math.min(this.y0, p[1] - pad);
    this.x1 = Math.max(this.x1, p[0] + pad); this.y1 = Math.max(this.y1, p[1] + pad);
  }
  box(): [number, number, number, number] {
    if (!Number.isFinite(this.x0)) return [0, 0, 1, 1];
    return [this.x0, this.y0, this.x1, this.y1];
  }
}

const NOTE_W = 20, NOTE_H = 20;
/** Size of the sticky-note icon in points (the anchor is its top-left corner). */
export const NOTE_SIZE: [number, number] = [NOTE_W, NOTE_H];

function strokeSetup(st: MarkupStyle): string {
  let s = `${rgbOps(st.stroke)} RG ${f(st.width)} w 1 j 1 J\n`;
  const dash = dashOf(st, st.width);
  if (dash) s += `[${dash.map(f).join(' ')}] 0 d\n`;
  return s;
}

function endingOps(e: EndShape | null, st: MarkupStyle): string {
  if (!e) return '';
  let s = '[] 0 d\n';
  if (e.kind === 'circle') s += circleOps(e.c, e.r);
  else s += pathOps(e.pts, e.closed);
  if (e.filled) s += `${rgbOps(st.stroke)} rg B\n`;
  else s += 'S\n';
  return s;
}

/** Text lines placed top-left inside a box. */
function textBlock(lines: string[], x0: number, yTop: number, fs: number, colour: string, bold = false): string {
  if (!lines.length || (lines.length === 1 && !lines[0])) return '';
  let s = `BT /${bold ? 'HelvB' : 'Helv'} ${f(fs)} Tf ${rgbOps(colour)} rg ${f(fs * LINE_HEIGHT)} TL\n`;
  s += `${f(x0)} ${f(yTop - fs * 0.93)} Td\n`;
  lines.forEach((l, i) => (s += `${i ? 'T* ' : ''}${pdfLiteral(l)} Tj\n`));
  return s + 'ET\n';
}

/** A label centred on a point, along an angle (radians, y-up), on a white backing. */
function labelOps(text: string, at: Pt, angle: number, fs: number, colour: string, b: Bounds): string {
  // keep the text upright
  if (angle > Math.PI / 2) angle -= Math.PI;
  if (angle < -Math.PI / 2) angle += Math.PI;
  const w = textWidth(text, fs);
  const h = fs * 1.15;
  const c = Math.cos(angle), s = Math.sin(angle);
  const corners: Pt[] = [[-w / 2 - 1.5, -h / 2], [w / 2 + 1.5, -h / 2], [w / 2 + 1.5, h / 2], [-w / 2 - 1.5, h / 2]].map(
    ([x, y]) => [at[0] + x * c - y * s, at[1] + x * s + y * c] as Pt,
  );
  corners.forEach((p) => b.add(p, 0.5));
  let o = `q 1 1 1 rg ${pathOps(corners, true)}f Q\n`;
  o += `BT /Helv ${f(fs)} Tf ${rgbOps(colour)} rg ${f(c)} ${f(s)} ${f(-s)} ${f(c)} ${f(at[0] + (-w / 2) * c - -fs * 0.33 * s)} ${f(at[1] + (-w / 2) * s + -fs * 0.33 * c)} Tm ${pdfLiteral(text)} Tj ET\n`;
  return o;
}

function centroid(pts: Pt[]): Pt {
  const A = signedArea(pts);
  if (Math.abs(A) < 1e-9) return [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
  let cx = 0, cy = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const k = pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
    cx += (pts[j][0] + pts[i][0]) * k;
    cy += (pts[j][1] + pts[i][1]) * k;
  }
  return [cx / (6 * A), cy / (6 * A)];
}

/** Nearest point on a box's edge midpoints to p (where a callout's leader meets its box). */
export function calloutEdgePoint(box: [number, number, number, number], p: Pt): Pt {
  const [x0, y0, x1, y1] = box;
  const cands: Pt[] = [[(x0 + x1) / 2, y0], [(x0 + x1) / 2, y1], [x0, (y0 + y1) / 2], [x1, (y0 + y1) / 2]];
  return cands.reduce((best, c) => (Math.hypot(c[0] - p[0], c[1] - p[1]) < Math.hypot(best[0] - p[0], best[1] - p[1]) ? c : best));
}

function normBox(a: Pt, b: Pt): [number, number, number, number] {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}

/** Lay out text, callouts, icons and labels in the page's displayed orientation.
 * /Rotate is clockwise on display. The inverse turn inside the form keeps its
 * content upright while /Rect, /BBox, /RD and /CL stay in native PDF coordinates.
 * Quarter turns need no translation here since we rotate about the same origin twice.
 */
export function buildAppearance(m: Markup, g: ApInput, rotation = 0): ApResult {
  if (!rotation) return uprightAppearance(m, g);
  const c = rotation === 180 ? -1 : 0, s = rotation === 90 ? 1 : rotation === 270 ? -1 : 0;
  const upright = ([x, y]: Pt): Pt => [c * x + s * y, -s * x + c * y];
  const page = ([x, y]: Pt): Pt => [c * x - s * y, s * x + c * y];
  const box = ([x0, y0, x1, y1]: ApResult['bbox']) => normBox(page([x0, y0]), page([x1, y1]));
  const ap = uprightAppearance(m, { pts: g.pts.map(upright), inks: g.inks?.map(line => line.map(upright)), label: g.label });
  return {
    ...ap,
    ops: `q ${c} ${s} ${-s} ${c} 0 0 cm\n${ap.ops}Q\n`,
    bbox: box(ap.bbox),
    inner: ap.inner && box(ap.inner),
    callout: ap.callout && [page(ap.callout[0]), page(ap.callout[1]), page(ap.callout[2])],
  };
}

function uprightAppearance(m: Markup, g: ApInput): ApResult {
  const st = m.style;
  const w = st.width;
  const b = new Bounds();
  const fillAlpha = fillAlphaOf(m);
  let ops = '';
  let usesFont = false;
  let usesBold = false;
  let inner: [number, number, number, number] | undefined;
  let callout: [Pt, Pt, Pt] | undefined;
  const pad = w / 2 + 1;
  const end = lineEndSize(w);

  const fillShape = (path: string, box: [number, number, number, number]) => {
    if (!st.fill) return;
    if (st.fillMode === 'hatch') {
      ops += `q ${path}W n ${rgbOps(st.fill)} RG ${f(Math.max(0.5, w * 0.6))} w [] 0 d\n`;
      for (const [p, q] of hatchLines(box)) ops += `${f(p[0])} ${f(p[1])} m ${f(q[0])} ${f(q[1])} l\n`;
      ops += 'S Q\n';
    } else {
      ops += `q /GSf gs ${rgbOps(st.fill)} rg ${path}f Q\n`;
    }
  };

  switch (m.type) {
    case 'note': {
      const [ax, ay] = g.pts[0];
      const x0 = ax, y1 = ay, x1 = ax + NOTE_W, y0 = ay - NOTE_H;
      b.add([x0, y0]); b.add([x1, y1]);
      // speech bubble: body in the top 15 pt, tail down to the bottom-left
      const by = y0 + 5;
      const body: Pt[] = [[x0 + 1, y1 - 1], [x1 - 1, y1 - 1], [x1 - 1, by], [x0 + 9, by], [x0 + 4, y0 + 1], [x0 + 5, by], [x0 + 1, by]];
      ops += `${rgbOps(st.fill ?? '#ffd43b')} rg 0 0 0 RG 1 w 1 j\n${pathOps(body, true)}B\n`;
      ops += `0 0 0 RG 1 w\n`;
      for (const yy of [y1 - 5, y1 - 8.5, y1 - 12]) ops += `${f(x0 + 4)} ${f(yy)} m ${f(x1 - 4)} ${f(yy)} l\n`;
      ops += 'S\n';
      break;
    }
    case 'textbox':
    case 'typewriter':
    case 'callout': {
      const boxPts = m.type === 'callout' ? [g.pts[2], g.pts[3]] : [g.pts[0], g.pts[1]];
      const box = normBox(boxPts[0], boxPts[1]);
      inner = box;
      b.add([box[0], box[1]], m.type === 'typewriter' ? 0 : pad);
      b.add([box[2], box[3]], m.type === 'typewriter' ? 0 : pad);
      if (m.type === 'callout') {
        const tip = g.pts[0];
        const knee = g.pts[1];
        const edge = calloutEdgePoint(box, knee);
        callout = [tip, knee, edge];
        b.add(tip, end + pad); b.add(knee, pad);
        ops += strokeSetup({ ...st, line: 'solid' }) + pathOps([tip, knee, edge], false) + 'S\n';
        ops += endingOps(lineEnding(st.arrowStart, tip, knee, end), st);
      }
      if (m.type !== 'typewriter') {
        if (st.fill) ops += `q ${rgbOps(st.fill)} rg ${rectOps(...box)}f Q\n`;
        if (w > 0) ops += strokeSetup(st) + rectOps(...box) + 'S\n';
      }
      const tp = m.type === 'typewriter' ? 0 : TEXT_PAD + w / 2;
      const lines = m.type === 'typewriter' ? m.text.split(/\r\n|\r|\n/) : wrapText(m.text, box[2] - box[0] - 2 * tp, st.fontSize);
      if (m.text) {
        usesFont = true;
        ops += `q ${rectOps(box[0], box[1] - (m.type === 'typewriter' ? st.fontSize : 0), box[2] + (m.type === 'typewriter' ? 1000 : 0), box[3])}W n\n`;
        ops += textBlock(lines, box[0] + tp, box[3] - tp, st.fontSize, st.textColor);
        ops += 'Q\n';
        if (m.type === 'typewriter') {
          const tw = Math.max(...lines.map((l) => textWidth(l, st.fontSize)));
          b.add([box[0] + tw, box[3] - lines.length * st.fontSize * LINE_HEIGHT]);
        }
      }
      break;
    }
    case 'line':
    case 'arrow':
    case 'distance': {
      const [p, q] = g.pts;
      b.add(p, pad + end); b.add(q, pad + end);
      ops += strokeSetup(st) + pathOps([p, q], false) + 'S\n';
      ops += endingOps(lineEnding(st.arrowStart, p, q, end), st);
      ops += endingOps(lineEnding(st.arrowEnd, q, p, end), st);
      if (m.type === 'distance' && g.label) {
        usesFont = true;
        const ang = Math.atan2(q[1] - p[1], q[0] - p[0]);
        const up = ang > Math.PI / 2 || ang < -Math.PI / 2 ? -1 : 1;
        const off = st.fontSize * 0.75 + w;
        const mid: Pt = [(p[0] + q[0]) / 2 - Math.sin(ang) * off * up, (p[1] + q[1]) / 2 + Math.cos(ang) * off * up];
        ops += labelOps(g.label, mid, ang, st.fontSize, st.textColor, b);
      }
      break;
    }
    case 'rect':
    case 'highlight':
    case 'stamp': {
      const box = normBox(g.pts[0], g.pts[1]);
      inner = box;
      b.add([box[0], box[1]], pad); b.add([box[2], box[3]], pad);
      if (m.type === 'stamp') {
        const label = (m.stamp || m.text || 'STAMP').toUpperCase();
        const r = Math.min(6, (box[3] - box[1]) / 4);
        const [x0, y0, x1, y1] = box;
        const rr = `${f(x0 + r)} ${f(y0)} m ${f(x1 - r)} ${f(y0)} l ${f(x1)} ${f(y0)} ${f(x1)} ${f(y0 + r)} v ${f(x1)} ${f(y1 - r)} l ${f(x1)} ${f(y1)} ${f(x1 - r)} ${f(y1)} v ${f(x0 + r)} ${f(y1)} l ${f(x0)} ${f(y1)} ${f(x0)} ${f(y1 - r)} v ${f(x0)} ${f(y0 + r)} l ${f(x0)} ${f(y0)} ${f(x0 + r)} ${f(y0)} v h\n`;
        ops += `q 1 1 1 rg /GSf gs ${rr}f Q\n`;
        ops += strokeSetup({ ...st, line: 'solid' }) + rr + 'S\n';
        const fs = Math.max(4, Math.min((y1 - y0) * 0.55, ((x1 - x0) * 0.88 * st.fontSize) / Math.max(1, textWidth(label, st.fontSize, true))));
        const tw = textWidth(label, fs, true);
        usesBold = true;
        ops += `BT /HelvB ${f(fs)} Tf ${rgbOps(st.textColor)} rg ${f((x0 + x1) / 2 - tw / 2)} ${f((y0 + y1) / 2 - fs * 0.35)} Td ${pdfLiteral(label)} Tj ET\n`;
      } else if (m.type === 'highlight') {
        ops += `q /GSf gs ${rgbOps(st.fill ?? st.stroke)} rg ${rectOps(...box)}f Q\n`;
        if (w > 0) ops += strokeSetup(st) + rectOps(...box) + 'S\n';
      } else {
        fillShape(rectOps(...box), box);
        if (w > 0) ops += strokeSetup(st) + rectOps(...box) + 'S\n';
      }
      break;
    }
    case 'ellipse': {
      const box = normBox(g.pts[0], g.pts[1]);
      inner = box;
      b.add([box[0], box[1]], pad); b.add([box[2], box[3]], pad);
      const path = ellipseOps(...box);
      fillShape(path, box);
      if (w > 0) ops += strokeSetup(st) + path + 'S\n';
      break;
    }
    case 'polygon':
    case 'cloud':
    case 'area':
    case 'polyline':
    case 'perimeter': {
      const closed = CLOSED_TYPES.includes(m.type);
      const pts = g.pts;
      const cloud = closed && (m.type === 'cloud' || st.line === 'cloud');
      const R = cloudRadius(w) * (st.cloud === 2 ? 1.8 : 1);
      pts.forEach((p) => b.add(p, pad + (cloud ? R * 1.1 : 0) + (closed ? 0 : end)));
      const pb = new Bounds();
      pts.forEach((p) => pb.add(p));
      const path = cloud ? bezOps(cloudBeziers(pts, R)) : pathOps(pts, closed);
      if (closed) fillShape(pathOps(pts, true), pb.box());
      if (w > 0) ops += strokeSetup({ ...st, line: cloud ? 'solid' : st.line }) + path + 'S\n';
      if (!closed && pts.length > 1) {
        ops += endingOps(lineEnding(st.arrowStart, pts[0], pts[1], end), st);
        ops += endingOps(lineEnding(st.arrowEnd, pts[pts.length - 1], pts[pts.length - 2], end), st);
      }
      if (g.label && (m.type === 'area' || m.type === 'perimeter')) {
        usesFont = true;
        if (m.type === 'area') ops += labelOps(g.label, centroid(pts), 0, st.fontSize, st.textColor, b);
        else {
          let k = 0, best = -1;
          for (let i = 1; i < pts.length; i++) {
            const L = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
            if (L > best) { best = L; k = i; }
          }
          const p = pts[k - 1] ?? pts[0], q = pts[k] ?? pts[0];
          const ang = Math.atan2(q[1] - p[1], q[0] - p[0]);
          const up = ang > Math.PI / 2 || ang < -Math.PI / 2 ? -1 : 1;
          const off = st.fontSize * 0.75 + w;
          ops += labelOps(g.label, [(p[0] + q[0]) / 2 - Math.sin(ang) * off * up, (p[1] + q[1]) / 2 + Math.cos(ang) * off * up], ang, st.fontSize, st.textColor, b);
        }
      }
      break;
    }
    case 'ink': {
      ops += strokeSetup({ ...st, line: 'solid' });
      for (const s of g.inks ?? []) {
        s.forEach((p) => b.add(p, pad));
        if (s.length === 1) ops += `${f(s[0][0])} ${f(s[0][1])} m ${f(s[0][0] + 0.01)} ${f(s[0][1])} l\n`;
        else ops += pathOps(s, false);
      }
      ops += 'S\n';
      break;
    }
  }
  const bb = b.box();
  return { ops: `q /GS0 gs\n${ops}Q\n`, bbox: bb, inner, callout, usesFont, usesBold, fillAlpha };
}
