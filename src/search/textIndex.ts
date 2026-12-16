// Searchable text of every sheet: the PDF text layer and annotation contents
// (incl. AutoCAD SHX text kept as Square annotations), in sheet px.
// Normally read from text/<sheetId>.json (tools/build-text.mjs); a sheet without
// an index file is extracted in the browser with pdf.js.
import { idb } from '../local/db.ts';
import { localCacheKey } from '../local/localsheets.ts';
import { pdfOpen, withPdf, pdfjs, sheetPdfUrl, type PdfDoc } from '../pdfdocs.ts';
import type { SheetInfo } from '../types.ts';

export interface TextItem {
  s: string;
  /** sheet px */
  box: [number, number, number, number];
  /** 0 = PDF text layer, 1 = annotation contents */
  kind: 0 | 1;
}

export type TextIndex = Map<string, TextItem[]>;

/** AutoCAD SHX control codes: %%c Ø, %%d °, %%p ±, %%u / %%o toggles dropped. */
export function decodeShx(s: string): string {
  return s
    .replace(/%%[cC]/g, 'Ø')
    .replace(/%%[dD]/g, '°')
    .replace(/%%[pP]/g, '±')
    .replace(/%%[uUoO]/g, '')
    .replace(/%%%/g, '%')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Parses an index file ({ v:1, sheet, items: [[str, x0, y0, x1, y1, kind]] }). */
export function parseIndexFile(j: any): TextItem[] {
  const out: TextItem[] = [];
  if (!j || !Array.isArray(j.items)) return out;
  for (const it of j.items) {
    if (!Array.isArray(it) || typeof it[0] !== 'string') continue;
    out.push({ s: it[0], box: [+it[1], +it[2], +it[3], +it[4]], kind: it[5] === 1 ? 1 : 0 });
  }
  return out;
}


const xf = (m: number[], x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
function boxOf(vt: number[], corners: [number, number][]): [number, number, number, number] {
  const p = corners.map(([x, y]) => xf(vt, x, y));
  const xs = p.map((q) => q[0]);
  const ys = p.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Browser fallback: the same extraction as tools/build-text.mjs. */
type IndexDoc = { doc: Promise<PdfDoc>; users: number };
async function extract(base: string, sheet: SheetInfo, dpi: number, own: Map<string, IndexDoc>): Promise<TextItem[]> {
  if (!sheet.pdf) return [];
  // The parsed document the plan already has open, if it has; otherwise one opened for this run and shared by
  // every page of the same file (a 16-page upload was parsed 16 times). The plan's own store of documents is
  // not used for the rest: reading every sheet through it would throw out the ones the plan is drawing from.
  const url = sheetPdfUrl(new URL(base, location.href).href, sheet);
  if (pdfOpen(url)) return withPdf(url, read);
  let entry = own.get(url);
  if (!entry) {
    entry = { doc: pdfjs().then((l) => l.getDocument({ url, verbosity: 0 }).promise), users: 0 };
    own.set(url, entry);
  }
  entry.users++;
  try {
    return await read(await entry.doc);
  } finally {
    entry.users--;
    // Keep a small idle pool for subsequent pages in the same binder.
    for (const [k, e] of own) {
      if (own.size <= 3) break;
      if (e.users || k === url) continue;
      own.delete(k);
      void e.doc.then((d) => d.destroy()).catch(() => {});
    }
  }

  async function read(doc: PdfDoc) {
    const page = await doc.getPage(sheet.page ?? 1);
    const vt = page.getViewport({ scale: dpi / 72 }).transform;
    const out: TextItem[] = [];
    const tc = await page.getTextContent();
    for (const it of tc.items as any[]) {
      if (typeof it.str !== 'string') continue;
      const s = decodeShx(it.str);
      if (!s) continue;
      const [a, b, c, d, e, f] = it.transform as number[];
      const sx = Math.hypot(a, b) || 1;
      const sy = Math.hypot(c, d) || 1;
      const w = it.width || 0;
      const h = it.height || sy;
      const ux = [a / sx, b / sx];
      const uy = [c / sy, d / sy];
      out.push({
        s,
        kind: 0,
        box: boxOf(vt, [
          [e, f],
          [e + ux[0] * w, f + ux[1] * w],
          [e + uy[0] * h, f + uy[1] * h],
          [e + ux[0] * w + uy[0] * h, f + ux[1] * w + uy[1] * h],
        ]),
      });
    }
    for (const an of (await page.getAnnotations()) as any[]) {
      const s = decodeShx(String(an.contentsObj?.str ?? an.contents ?? ''));
      if (!s || !an.rect) continue;
      const [x0, y0, x1, y1] = an.rect as number[];
      out.push({ s, kind: 1, box: boxOf(vt, [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) });
    }
    return out;
  }
}

// at most three sheets are read from their PDFs at once
let running = 0;
const waiting: (() => void)[] = [];
function slot(): Promise<void> {
  if (running < 3) {
    running++;
    return Promise.resolve();
  }
  return new Promise((r) => waiting.push(r));
}
function free(): void {
  const next = waiting.shift();
  if (next) next();
  else running--;
}

/**
 * Loads the text of every sheet (in parallel). `progress(done, total)` is called as
 * sheets arrive. Sheets that cannot be read get an empty list.
 */
export async function loadIndex(base: string, sheets: SheetInfo[], dpi = 200, progress?: (done: number, total: number) => void): Promise<TextIndex> {
  const index: TextIndex = new Map();
  const own = new Map<string, IndexDoc>();
  let done = 0;
  await Promise.all(
    sheets.map(async (sh) => {
      let items: TextItem[] | null = null;
      if (!sh.local) try {
        const res = await fetch(`${base}text/${sh.id}.json`, { cache: 'no-cache' });
        if (res.ok) {
          const t = await res.text();
          if (!/^\s*<!doctype html/i.test(t)) items = parseIndexFile(JSON.parse(t));
        }
      } catch {
        items = null;
      }
      if (!items) {
        // read from the PDF itself: a few sheets at a time (each is a whole page of text to walk through), and
        // for a drawing added in this browser the result is kept with its tiles, so it is read once, not per session
        const key = sh.local && idb.available ? localCacheKey(sh, 'text') : null;
        if (key) items = (await idb.get<TextItem[]>('tiles', key).catch(() => undefined)) ?? null;
        if (!items) {
          await slot();
          try {
            items = await extract(base, sh, dpi, own);
            if (key && localCacheKey(sh, 'text') === key) void idb.put('tiles', key, items).catch(() => {});
          } catch (err) {
            console.warn(`text index: ${sh.id} could not be read`, err);
            items = [];
          } finally {
            free();
          }
        }
      }
      index.set(sh.id, items);
      progress?.(++done, sheets.length);
    }),
  );
  for (const { doc } of own.values()) void doc.then((d) => d.destroy()).catch(() => {});
  return index;
}
