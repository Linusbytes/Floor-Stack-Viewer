// One parsed copy of each sheet PDF, shared by the sharp pass (sharp.ts), snapping (markup/snap.ts)
// and the warm-up below, so a sheet is downloaded and parsed once instead of once per feature.
//
// Warm-up: while the user is idle, the PDFs of the focus level (then its ghost levels) are opened
// and their page drawn once into a 1-pixel canvas. That fills pdf.js's per-page cache of drawing
// commands, which is what makes the first sharp re-render after zooming in as quick as later ones.
import type { SheetInfo } from './types.ts';

type PdfJs = typeof import('pdfjs-dist');
export type PdfDoc = Awaited<ReturnType<PdfJs['getDocument']>['promise']>;

/** Tells the page (main.ts) that a part of the app could not be downloaded: offline, or a newer version was published. */
export function reportChunkError(err: unknown): void {
  dispatchEvent(new CustomEvent('fsv:chunkerror', { detail: err }));
}

let lib: Promise<PdfJs> | null = null;
export function pdfjs(): Promise<PdfJs> {
  lib ??= import('pdfjs-dist').then(
    (l) => {
      l.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;
      return l;
    },
    (err) => {
      // a dropped connection (or a deploy that replaced the file) must not disable the sharp pass for the rest of
      // the session: the next call asks again
      lib = null;
      reportChunkError(err);
      throw err;
    },
  );
  return lib;
}

// Parsed documents kept (each runs in its own pdf.js worker). Eight covers one sheet set with a floor either
// side; with two sets on, or a deeper window, the levels in view alone need more, and each level step would
// throw out a document the next step parses again. The renderer says how many the view needs (pdfKeep).
let KEEP = 8;
/** At least `n` parsed documents are kept (between 8 and 16). */
export function pdfKeep(n: number): void {
  KEEP = Math.max(8, Math.min(16, Math.round(n)));
}
interface DocumentEntry {
  doc: Promise<PdfDoc>;
  readers: number;
}

const docs = new Map<string, DocumentEntry>();

function trimDocs(): void {
  for (const [url, entry] of docs) {
    if (docs.size <= KEEP) break;
    if (entry.readers) continue;
    docs.delete(url);
    for (const key of warmed) if (key.startsWith(url + '#')) warmed.delete(key);
    void entry.doc.then((d) => d.destroy()).catch(() => {});
  }
}

/** Protect loading and active documents from LRU eviction until the last consumer finishes. */
export function acquirePdf(url: string) {
  let entry = docs.get(url);
  if (!entry) {
    const doc = pdfjs().then((l) => l.getDocument({ url, verbosity: 0 }).promise);
    entry = { doc, readers: 0 };
    doc.catch(() => { if (docs.get(url) === entry) docs.delete(url); });
  }
  docs.delete(url);
  docs.set(url, entry);
  entry.readers++;
  trimDocs();
  let released = false;
  return { doc: entry.doc, release() {
    if (released) return;
    released = true;
    entry.readers--;
    trimDocs();
  } };
}

export async function withPdf<T>(url: string, read: (doc: PdfDoc) => Promise<T>): Promise<T> {
  const lease = acquirePdf(url);
  try {
    return await read(await lease.doc);
  } finally {
    lease.release();
  }
}

export function pdfOpen(url: string): boolean {
  return docs.has(url);
}

export function sheetPdfUrl(base: string, sheet: SheetInfo): string {
  // an uploaded drawing is a blob: URL of the file kept in this browser (local/localsheets.ts)
  if (sheet.pdf && /^(?:blob|data|https?):/i.test(sheet.pdf)) return sheet.pdf;
  return new URL(base + sheet.pdf, location.href).href;
}

// ---------------------------------------------------------------- warm-up
const warmed = new Set<string>();
let queue: { url: string; page: number }[] = [];
let running = false;
let busyUntil = 0;
let listening = false;

let screenBusy: () => boolean = () => false;
/** Warm-up never starts a sheet while this says the screen is still loading or sharpening. */
export function holdWarmWhile(fn: () => boolean): void {
  screenBusy = fn;
}

/** The user is interacting: warm-up work waits until they stop. */
export function pdfUserBusy(ms = 600): void {
  busyUntil = performance.now() + ms;
}

/** Nothing on screen is loading or sharpening and the user is not interacting: background PDF work may run. */
export function pdfQuiet(): boolean {
  return performance.now() >= busyUntil && !screenBusy();
}

/** Sheets to have ready, most important first. Replaces the previous wish list. */
export function warmSheets(base: string, sheets: SheetInfo[]): void {
  if (!listening) {
    listening = true;
    const busy = (): void => pdfUserBusy();
    addEventListener('wheel', busy, { passive: true, capture: true });
    addEventListener('pointerdown', busy, { passive: true, capture: true });
    // any movement of the mouse, not only a drag: a moving cursor means the user is about to do something, and
    // the warm-up (pdf.js drawing a whole sheet on this thread) should not share the frames of what follows
    addEventListener('pointermove', busy, { passive: true, capture: true });
    addEventListener('keydown', busy, { passive: true, capture: true });
  }
  queue = sheets.filter((s) => s.pdf).map((s) => ({ url: sheetPdfUrl(base, s), page: s.page ?? 1 })).filter((w) => !warmed.has(w.url + '#' + w.page));
  if (!running) void pump();
}

const idle = (): Promise<void> =>
  new Promise((r) => {
    const ric = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) ric(() => r(), { timeout: 1500 });
    else setTimeout(r, 200);
  });

async function pump(): Promise<void> {
  running = true;
  try {
    while (queue.length) {
      await idle();
      if (performance.now() < busyUntil || screenBusy()) {
        await new Promise((r) => setTimeout(r, Math.max(150, busyUntil - performance.now())));
        continue;
      }
      const w = queue.shift();
      if (!w) break; // the list was replaced by an empty one while this loop waited for a quiet moment
      const key = w.url + '#' + w.page;
      if (warmed.has(key)) continue;
      const lease = acquirePdf(w.url);
      try {
        const doc = await lease.doc;
        const page = await doc.getPage(w.page);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const vp = page.getViewport({ scale: 1 / Math.max(page.view[2], page.view[3]) });
        // same intent and annotation mode as the sharp pass, so its cached drawing commands are reused
        await page.render({ canvasContext: canvas.getContext('2d')!, viewport: vp, intent: 'display' }).promise;
        warmed.add(key);
      } catch {
        /* not available: the sharp pass opens it when needed */
      } finally {
        lease.release();
      }
    }
  } finally {
    running = false;
  }
}
