// The stroked straight lines of a sheet's PDF page, in sheet px, with their stroke colours and the
// page's text. Read once per sheet (pdf.js parses in its worker; the walk below runs in slices so the
// plan keeps drawing) and shared by snapping (markup/snap.ts) and auto-alignment (align/auto.ts).
import { withPdf, pdfjs, sheetPdfUrl } from '../pdfdocs.ts';
import type { SheetInfo } from '../types.ts';
import type { Linework } from './match.ts';
import type { Labels } from './similar.ts';

export interface SheetLinework extends Linework {
  /** text strings on the page (scale and level detection) */
  texts: string[];
  /** the same strings with where each starts, sheet px (the similarity search pairs labels two sheets share) */
  labels: Labels;
}

const cache = new Map<string, Promise<SheetLinework>>();

/** Lets the browser draw a frame when a long loop has run for a few ms. */
function slicer(budgetMs = 8): () => Promise<void> | null {
  let t0 = performance.now();
  return () => {
    if (performance.now() - t0 < budgetMs) return null;
    return new Promise<void>((r) =>
      setTimeout(() => {
        t0 = performance.now();
        r();
      }, 0),
    );
  };
}

const mulM = (a: number[], b: number[]): number[] => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];

const hexByte = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
function rgbHex(a: any): string {
  if (!a || !a.length) return '#000000';
  if (typeof a[0] === 'string' && a[0].startsWith('#')) return a[0].toLowerCase();
  const arr = ArrayBuffer.isView(a[0]) || Array.isArray(a[0]) ? a[0] : a;
  let r = Number(arr[0] ?? 0), g = Number(arr[1] ?? 0), b = Number(arr[2] ?? 0);
  if (r <= 1 && g <= 1 && b <= 1 && !(Number.isInteger(r) && Number.isInteger(g) && Number.isInteger(b))) {
    r *= 255;
    g *= 255;
    b *= 255;
  }
  return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`;
}

/** Linework of a sheet (cached; a failed read is retried next time). Images have none. */
export function sheetLinework(base: string, dpi: number, sheet: SheetInfo): Promise<SheetLinework> {
  const key = `${sheet.id}|${sheet.pdf}|${sheet.page ?? 1}`;
  let p = cache.get(key);
  if (!p) {
    p = read(base, dpi, sheet);
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return p;
}

export function forgetLinework(sheetId: string): void {
  for (const k of [...cache.keys()]) if (k.startsWith(sheetId + '|')) cache.delete(k);
}

async function read(base: string, dpi: number, sheet: SheetInfo): Promise<SheetLinework> {
  const unit = dpi / 72;
  if (!sheet.pdf || sheet.local === 'image') return { segs: new Float64Array(0), colorIdx: new Uint16Array(0), colors: [], unit, texts: [], labels: { strs: [], xy: new Float64Array(0) } };
  const L = await pdfjs();
  const { vp, ops, tc } = await withPdf(sheetPdfUrl(base, sheet), async (doc) => {
    const page = await doc.getPage(sheet.page ?? 1);
    const vp = page.getViewport({ scale: unit });
    const [ops, tc] = await Promise.all([page.getOperatorList(), page.getTextContent().catch(() => ({ items: [] as any[] }))]);
    return { vp, ops, tc };
  });
  const O = L.OPS as Record<string, number>;
  const strokeOps = new Set([O.stroke, O.closeStroke, O.fillStroke, O.eoFillStroke, O.closeFillStroke, O.closeEOFillStroke]);
  const clearOps = new Set([O.fill, O.eoFill, O.endPath]);
  const pause = slicer();
  let ctm = [...vp.transform];
  let stroke = '#000000';
  const stack: { ctm: number[]; stroke: string }[] = [];
  const out: number[] = [];
  const idx: number[] = [];
  const colors: string[] = [];
  const colorMap = new Map<string, number>();
  const colorOf = (c: string) => {
    let i = colorMap.get(c);
    if (i === undefined) {
      i = colors.length;
      colors.push(c);
      colorMap.set(c, i);
    }
    return i;
  };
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
  const flush = () => {
    if (pending.length) {
      const ci = colorOf(stroke);
      for (let i = 0; i < pending.length; i += 4) {
        out.push(pending[i], pending[i + 1], pending[i + 2], pending[i + 3]);
        idx.push(ci);
      }
    }
    pending = [];
    has = false;
  };
  for (let i = 0; i < ops.fnArray.length; i++) {
    if ((i & 1023) === 0) await pause();
    const fn = ops.fnArray[i];
    const a = ops.argsArray[i];
    if (fn === O.save) stack.push({ ctm: [...ctm], stroke });
    else if (fn === O.restore) {
      const s = stack.pop();
      if (s) ({ ctm, stroke } = s);
    } else if (fn === O.transform) ctm = mulM(ctm, a);
    else if (fn === O.setStrokeRGBColor) stroke = rgbHex(a);
    else if (fn === O.setStrokeGray) {
      const g = hexByte(Number(a?.[0] ?? 0) * 255);
      stroke = `#${g}${g}${g}`;
    } else if (fn === O.setStrokeCMYKColor) {
      const [c, m, y, k] = [0, 1, 2, 3].map((j) => Number(a?.[j] ?? 0));
      stroke = `#${hexByte(255 * (1 - c) * (1 - k))}${hexByte(255 * (1 - m) * (1 - k))}${hexByte(255 * (1 - y) * (1 - k))}`;
    } else if (fn === O.constructPath) {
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
        if (strokeOps.has(a[0])) {
          if (a[0] === O.closeStroke || a[0] === O.closeFillStroke || a[0] === O.closeEOFillStroke) close();
          flush();
        } else { pending = []; has = false; }
      }
    } else if (strokeOps.has(fn)) {
      if (fn === O.closeStroke || fn === O.closeFillStroke || fn === O.closeEOFillStroke) close();
      flush();
    } else if (clearOps.has(fn)) { pending = []; has = false; }
  }
  // no page.cleanup(): the document is shared, and cleanup would drop the sharp pass's cached drawing
  const texts = (tc.items as any[]).map((it) => (typeof it.str === 'string' ? it.str.trim() : '')).filter(Boolean);
  const strs: string[] = [];
  const xy: number[] = [];
  const vt = vp.transform;
  for (const it of tc.items as any[]) {
    const s = typeof it.str === 'string' ? it.str.trim() : '';
    if (!s || !it.transform) continue;
    const x = Number(it.transform[4]), y = Number(it.transform[5]);
    strs.push(s);
    xy.push(vt[0] * x + vt[2] * y + vt[4], vt[1] * x + vt[3] * y + vt[5]);
  }
  const ci = colors.length > 65535 ? new Uint32Array(idx) : new Uint16Array(idx);
  return { segs: new Float64Array(out), colorIdx: ci, colors, unit, texts, labels: { strs, xy: new Float64Array(xy) } };
}
