// Pictures of drawings added in this browser, made on demand from the file itself: there are no prebuilt
// tiles for them. Same pyramid layout as the Deep Zoom tiles (512 px, 1 px overlap), so the compositor,
// the 2D fallback and the sharp pass treat them like any other sheet.
//
// Latency:
//  - A file is opened once (one pdf.js document per file, shared with the sharp pass, snapping and
//    auto-alignment), and its page is rendered once at up to 4096 px ("stage 1"). That starts while the
//    upload dialog is still open (prewarm), so the drawing is usually ready the moment it is added.
//  - Every tile up to that size, and the locator / 3D previews, are cut from stage 1 at once.
//  - A finer tile is first handed out enlarged from stage 1 (instant, slightly soft), and rendered from
//    the PDF only when the screen is idle; the compositor then swaps it in. The view itself is made crisp
//    by the sharp pass (sharp.ts), exactly as for the project's own sheets.
//  - Heavy PDF work runs one job at a time, what is on screen first.
//  - Stage 1 and the finer tiles are kept in IndexedDB: a reload draws them without pdf.js.
import { acquirePdf, pdfQuiet, type PdfDoc } from '../pdfdocs.ts';
import type { SheetInfo } from '../types.ts';
import { idb } from './db.ts';

export const TILE = 512;
const OV = 1;
const STAGE1_PX = 4096;
const CHUNK = 4; // tiles per chunk side
const MEM_LIMIT = 160 * 1024 * 1024; // finer-tile bytes kept in memory
const STAGE1_KEEP = 5; // decoded stage-1 pictures kept (about 30 MB each)
const DRAFT_MS = [350, 1200, 2500, 4000]; // waits between showings of a picture still being drawn

interface Src {
  sheet: SheetInfo;
  kind: 'pdf' | 'image';
  blob: Blob;
  url: string;
  cachePrefix: string;
  /** pyramid level of the stage-1 picture */
  lp: number;
  stage1: Promise<ImageBitmap> | null;
  /** the stage-1 picture, compressed (kept; the decoded one may be let go) */
  stage1Blob: Promise<Blob | null> | null;
  preview: Promise<string> | null;
  /** the small whole-sheet picture for the locator (localThumb) */
  thumb: Promise<string> | null;
  /** image sheets: the picture at full sheet size */
  full: Promise<ImageBitmap> | null;
  used: number;
  /** the stage-1 picture is decoded and in memory */
  decoded: boolean;
  /** the stage-1 picture as far as it is drawn (a dense page takes seconds: it is shown while it fills in) */
  draft: ImageBitmap | null;
  /** settles at the first draft */
  look: Promise<void> | null;
  lookDone: (() => void) | null;
}

const srcs = new Map<string, Src>();
/** what was rendered and how long it took (newest last; for the console: fsv.localLog) */
export const localLog: string[] = [];
function logTime(what: string, t0: number): void {
  localLog.push(`${what} ${Math.round(performance.now() - t0)}ms`);
  if (localLog.length > 60) localLog.shift();
}
let prefix = 'default/';
let tick = 0;

/** IndexedDB keys of the open project's drawings start with this. */
/** Key, in the 'tiles' store, of something derived from an uploaded sheet (it goes when the sheet is removed or replaced). */
export function localCacheKey(sheet: SheetInfo, what: string): string | null {
  const src = srcs.get(sheet.id);
  return src?.sheet === sheet ? src.cachePrefix + what : null;
}

export function setLocalProject(name: string): void {
  prefix = encodeURIComponent(name) + '/';
}

export function maxLevelFor(w: number, h: number): number {
  return Math.ceil(Math.log2(Math.max(w, h, 1)));
}

/** The pyramid level whose picture fits in STAGE1_PX. */
function stage1Level(width: number, height: number, maxLevel: number): number {
  const big = Math.max(width, height);
  return Math.max(0, maxLevel - Math.max(0, Math.ceil(Math.log2(big / STAGE1_PX))));
}

// ---------------------------------------------------------------- one URL (so one parsed document) per file
const urls = new Map<Blob, { url: string; n: number }>();
export function retainUrl(blob: Blob): string {
  let u = urls.get(blob);
  if (!u) urls.set(blob, (u = { url: URL.createObjectURL(blob), n: 0 }));
  u.n++;
  return u.url;
}
export function releaseUrl(blob: Blob): void {
  const u = urls.get(blob);
  if (!u || --u.n > 0) return;
  urls.delete(blob);
  // later, not now: a render of this file may still be finishing
  setTimeout(() => URL.revokeObjectURL(u.url), 30000);
}

// ---------------------------------------------------------------- heavy PDF work: one job at a time
interface Job {
  run: () => Promise<void>;
  /** background refinement: waits for a quiet screen and for every other job */
  idle: boolean;
}
const lane: Job[] = [];
let laneBusy = false;
let laneTimer = 0;

function heavy<T>(fn: () => Promise<T>, o: { front?: boolean; idle?: boolean } = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const job: Job = { run: () => fn().then(resolve, reject), idle: !!o.idle };
    if (o.front) lane.unshift(job);
    else lane.push(job);
    pumpLane();
  });
}

function pumpLane(): void {
  if (laneBusy || !lane.length) return;
  let i = lane.findIndex((j) => !j.idle);
  if (i < 0) {
    // only refinements left: when nothing else wants the processor, newest request first
    if (!pdfQuiet()) {
      clearTimeout(laneTimer);
      laneTimer = window.setTimeout(pumpLane, 250);
      return;
    }
    i = lane.length - 1;
  }
  const [job] = lane.splice(i, 1);
  laneBusy = true;
  void job.run().finally(() => {
    laneBusy = false;
    pumpLane();
  });
}

// ---------------------------------------------------------------- geometry
function sizeAt(width: number, height: number, maxLevel: number, level: number): [number, number] {
  const f = 2 ** (maxLevel - level);
  return [Math.ceil(width / f), Math.ceil(height / f)];
}
const levelSize = (sheet: SheetInfo, level: number) => sizeAt(sheet.width, sheet.height, sheet.maxLevel, level);

/** Level-px rectangle of a tile, with the overlap (as tiles.ts lays them out). */
function tileRect(sheet: SheetInfo, level: number, c: number, r: number): [number, number, number, number] {
  const [lw, lh] = levelSize(sheet, level);
  const x0 = c * TILE - (c > 0 ? OV : 0);
  const y0 = r * TILE - (r > 0 ? OV : 0);
  const x1 = Math.min((c + 1) * TILE + OV, lw);
  const y1 = Math.min((r + 1) * TILE + OV, lh);
  return [x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)];
}

const encode = (c: HTMLCanvasElement): Promise<Blob | null> => new Promise((r) => c.toBlob(r, 'image/webp', 0.95));

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Part of a PDF page at a pyramid level: (x0, y0, w, h) in that level's px. */
async function renderPage(url: string, pageNo: number, sheetWidth: number, maxLevel: number, level: number, x0: number, y0: number, w: number, h: number): Promise<HTMLCanvasElement> {
  return (await startRender(url, pageNo, sheetWidth, maxLevel, level, x0, y0, w, h)).done;
}

/** The same, with the canvas handed over at once: it fills in while `done` is pending. */
async function startRender(url: string, pageNo: number, sheetWidth: number, maxLevel: number, level: number, x0: number, y0: number, w: number, h: number): Promise<{ cv: HTMLCanvasElement; done: Promise<HTMLCanvasElement> }> {
  const lease = acquirePdf(url);
  try {
    const { cv, done } = await beginPage(await lease.doc, pageNo, sheetWidth, maxLevel, level, x0, y0, w, h);
    return { cv, done: done.finally(lease.release) };
  } catch (err) {
    lease.release();
    throw err;
  }
}

async function beginPage(doc: PdfDoc, pageNo: number, sheetWidth: number, maxLevel: number, level: number, x0: number, y0: number, w: number, h: number) {
  const page = await doc.getPage(pageNo);
  const base = page.getViewport({ scale: 1 });
  // sheet px are page points x dpi / 72; this level is 2^(level - maxLevel) of that
  const k = (sheetWidth / base.width) * 2 ** (level - maxLevel);
  const vp = page.getViewport({ scale: k, offsetX: -x0, offsetY: -y0 });
  const cv = canvas(w, h);
  const ctx = cv.getContext('2d', { alpha: false })!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  return { cv, done: page.render({ canvasContext: ctx, viewport: vp, intent: 'display' }).promise.then(() => cv) };
}

// ---------------------------------------------------------------- prewarm (while the upload dialog is open)
interface Pre {
  p: Promise<HTMLCanvasElement>;
  cancelled: boolean;
  /** the canvas being drawn */
  live: HTMLCanvasElement | null;
}
const prewarmed = new Map<Blob, Map<number, Pre>>();

/** Starts rendering stage 1 of a page of a file that is about to be added. */
export function prewarm(blob: Blob, page: number, width: number, height: number): void {
  let m = prewarmed.get(blob);
  if (!m) prewarmed.set(blob, (m = new Map()));
  if (m.has(page)) return;
  const maxLevel = maxLevelFor(width, height);
  const lp = stage1Level(width, height, maxLevel);
  const [w, h] = sizeAt(width, height, maxLevel, lp);
  const url = retainUrl(blob);
  const pre: Pre = { p: null as unknown as Promise<HTMLCanvasElement>, cancelled: false, live: null };
  const p = heavy(async () => {
    if (pre.cancelled) throw new Error('not needed'); // the dialog was cancelled meanwhile
    const t0 = performance.now();
    const run = await startRender(url, page, width, maxLevel, lp, 0, 0, w, h);
    pre.live = run.cv;
    const cv = await run.done;
    logTime(`prewarm p${page} ${w}x${h}`, t0);
    return cv;
  });
  pre.p = p;
  p.catch(() => {}).finally(() => releaseUrl(blob));
  m.set(page, pre);
}

/** The upload was cancelled (or is done): what was prepared and not taken is let go. */
export function dropPrewarm(blob: Blob): void {
  const m = prewarmed.get(blob);
  prewarmed.delete(blob);
  if (m)
    for (const pre of m.values()) {
      pre.cancelled = true;
      void pre.p.then((cv) => (cv.width = cv.height = 0)).catch(() => {});
    }
}

// ---------------------------------------------------------------- registry
/** Makes a sheet drawable from its file. Its `pdf` becomes a blob: URL of the file (read by pdf.js). */
export function registerLocal(sheet: SheetInfo, blob: Blob, kind: 'pdf' | 'image', fileKey: string): void {
  if (srcs.has(sheet.id)) dropLocal(sheet.id, false);
  const url = retainUrl(blob);
  if (kind === 'pdf') sheet.pdf = url;
  else delete sheet.pdf;
  sheet.local = kind;
  const lp = kind === 'image' ? sheet.maxLevel : stage1Level(sheet.width, sheet.height, sheet.maxLevel);
  // A late write from another tab or an old render can never serve a replacement.
  const cachePrefix = prefix + sheet.id + '/' + encodeURIComponent(fileKey) + '/' + (sheet.page ?? 1) + '/';
  srcs.set(sheet.id, { sheet, kind, blob, url, cachePrefix, lp, stage1: null, stage1Blob: null, preview: null, thumb: null, full: null, used: 0, decoded: false, draft: null, look: null, lookDone: null });
}

export function isRegistered(id: string): boolean {
  return srcs.has(id);
}

/** Forgets a sheet's pictures (removed, or its file replaced). */
export function dropLocal(id: string, alsoStored = true): void {
  const s = srcs.get(id);
  if (s) {
    releaseUrl(s.blob);
    void s.preview?.then((u) => URL.revokeObjectURL(u)).catch(() => {});
    void s.thumb?.then((u) => URL.revokeObjectURL(u)).catch(() => {});
    srcs.delete(id);
  }
  for (const k of [...mem.keys()]) if (k.startsWith(id + '/')) memDel(k);
  for (const k of [...provisional]) if (k.startsWith(id + '/')) provisional.delete(k);
  for (const k of [...rough]) if (k.startsWith(id + '/')) rough.delete(k);
  if (alsoStored) void idb.delPrefix('tiles', prefix + id + '/').catch(() => {});
}

// ---------------------------------------------------------------- memory cache of finer tiles
const mem = new Map<string, Blob>();
let memBytes = 0;
function memPut(k: string, b: Blob): void {
  memDel(k);
  mem.set(k, b);
  memBytes += b.size;
  for (const [key, v] of mem) {
    if (memBytes <= MEM_LIMIT) break;
    mem.delete(key);
    memBytes -= v.size;
  }
}
function memDel(k: string): void {
  const b = mem.get(k);
  if (b) {
    mem.delete(k);
    memBytes -= b.size;
  }
}
function memGet(k: string): Blob | undefined {
  const b = mem.get(k);
  if (b) {
    mem.delete(k);
    mem.set(k, b); // LRU
  }
  return b;
}

// ---------------------------------------------------------------- stage 1
function fullImage(s: Src): Promise<ImageBitmap> {
  s.full ??= createImageBitmap(s.blob, { resizeWidth: s.sheet.width, resizeHeight: s.sheet.height, resizeQuality: 'high' });
  return s.full;
}

/** tiles cut from a draft (sheet/level/c_r): asked for again at every newer draft, and at the finished picture */
const rough = new Set<string>();
function redoRough(id: string): void {
  for (const k of [...rough]) {
    if (!k.startsWith(id + '/')) continue;
    rough.delete(k);
    const [, level, cr] = k.slice(id.length).split('/');
    const [c, r] = cr.split('_').map(Number);
    refinedSubs.forEach((fn) => fn(id, Number(level), c, r));
  }
}
function setDraft(s: Src, bmp: ImageBitmap | null): void {
  const old = s.draft;
  s.draft = bmp;
  // a tile may still be being cut from the old one
  if (old) setTimeout(() => old.close(), 3000);
  if (bmp && !old) localLog.push(`${s.sheet.id} first look @${Math.round(performance.now())}`);
  if (bmp) s.lookDone?.();
  redoRough(s.sheet.id);
}
/** While a stage-1 canvas is being drawn, a copy of it becomes the draft every so often. */
function watchDraft(s: Src, live: () => HTMLCanvasElement | null | undefined): () => void {
  // soon at first, then rarely: every draft costs the drawing itself some time
  let on = true;
  let n = 0;
  let t = 0;
  const step = (): void => {
    t = window.setTimeout(() => {
      const cv = live();
      if (!cv || !cv.width || srcs.get(s.sheet.id) !== s) return step();
      n++;
      createImageBitmap(cv)
        .then((b) => (on ? setDraft(s, b) : b.close()))
        .catch(() => {})
        .finally(() => on && step());
    }, DRAFT_MS[Math.min(n, DRAFT_MS.length - 1)]);
  };
  step();
  return () => {
    on = false;
    clearTimeout(t);
  };
}

function stage1(s: Src, urgent = false): Promise<ImageBitmap> {
  s.used = ++tick;
  if (s.stage1) return s.stage1;
  s.look = new Promise<void>((r) => (s.lookDone = r));
  const key = s.cachePrefix + 'stage1';
  const had = s.stage1Blob;
  // what the upload dialog prepared is claimed now (it is let go as soon as the dialog closes)
  const pageNo = s.sheet.page ?? 1;
  const pre = s.kind === 'pdf' ? prewarmed.get(s.blob)?.get(pageNo) : undefined;
  if (pre) prewarmed.get(s.blob)!.delete(pageNo);
  s.stage1 = (async () => {
    // already made: in this session, or on an earlier visit
    const stored = (had ? await had : null) ?? (await idb.get<Blob>('tiles', key).catch(() => undefined));
    if (stored) {
      s.stage1Blob = Promise.resolve(stored);
      try {
        const bmp = await createImageBitmap(stored);
        s.decoded = true;
        return bmp;
      } catch {
        /* unreadable: render again */
      }
    }
    const [w, h] = levelSize(s.sheet, s.lp);
    let pic: HTMLCanvasElement | ImageBitmap;
    if (s.kind === 'image') {
      const full = await fullImage(s);
      pic = s.lp === s.sheet.maxLevel ? full : await createImageBitmap(full, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
    } else {
      let own: HTMLCanvasElement | null = null;
      const stop = watchDraft(s, () => (pre && !pre.cancelled ? pre.live : own));
      try {
        const ready = pre ? await pre.p.catch(() => null) : null;
        if (ready && ready.width === w && ready.height === h) pic = ready;
        else {
          pic = await heavy(async () => {
            const t0 = performance.now();
            const run = await startRender(s.url, pageNo, s.sheet.width, s.sheet.maxLevel, s.lp, 0, 0, w, h);
            own = run.cv;
            const cv = await run.done;
            logTime(`${s.sheet.id} stage1 ${w}x${h}`, t0);
            return cv;
          }, { front: urgent });
        }
      } finally {
        stop();
      }
    }
    const bmp = pic instanceof ImageBitmap ? pic : await createImageBitmap(pic);
    s.decoded = true;
    setDraft(s, null); // tiles cut from a draft are asked for again, now from the finished picture
    // kept for the next visit, for the locator / 3D previews, and to decode again after the picture was let go
    s.stage1Blob = (async () => {
      let cv: HTMLCanvasElement;
      if (pic instanceof HTMLCanvasElement) cv = pic;
      else {
        cv = canvas(w, h);
        cv.getContext('2d')!.drawImage(pic, 0, 0);
      }
      const blob = await encode(cv);
      cv.width = cv.height = 0;
      if (blob && srcs.get(s.sheet.id) === s) void idb.put('tiles', key, blob).catch(() => {});
      return blob;
    })();
    return bmp;
  })();
  void s.stage1.then(trimStage1, () => { s.stage1 = null; s.full = null; });
  return s.stage1;
}

/** Decoded stage-1 pictures of sheets not used lately are let go (they decode again from the kept blob). */
function trimStage1(): void {
  const live = [...srcs.values()].filter((s) => s.stage1 && s.decoded && s.stage1Blob).sort((a, b) => a.used - b.used);
  for (const s of live.slice(0, Math.max(0, live.length - STAGE1_KEEP))) {
    s.stage1 = null;
    s.full = null;
    s.decoded = false;
  }
}
/** Whole-sheet picture for the locator and the 3D view (an object URL). */
export function localPreview(sheet: SheetInfo): Promise<string> {
  const s = srcs.get(sheet.id);
  if (!s) return Promise.reject(new Error('not a local sheet'));
  s.preview ??= stage1(s)
    .then(() => s.stage1Blob!)
    .then((b) => {
      if (!b) throw new Error('no preview');
      return URL.createObjectURL(b);
    });
  return s.preview;
}

/** Longest side of the locator's picture: what preview.jpg of a project sheet has. */
const THUMB_PX = 1600;
/**
 * A small whole-sheet picture for the locator (an object URL). The stage-1 picture is up to 4096 px, and a
 * picture that size is decoded on the main thread the first time the locator draws it: 0.7 to 1.4 s with the
 * page not answering (docs/performance-report.md, fix 7). This one is reduced off the main thread, once.
 */
export function localThumb(sheet: SheetInfo): Promise<string> {
  const s = srcs.get(sheet.id);
  if (!s) return Promise.reject(new Error('not a local sheet'));
  s.thumb ??= stage1(s)
    .then(() => s.stage1Blob!)
    .then(async (b) => {
      if (!b) throw new Error('no preview');
      if (typeof OffscreenCanvas === 'undefined') return URL.createObjectURL(b);
      const wide = sheet.width >= sheet.height;
      const bmp = await createImageBitmap(b, { ...(wide ? { resizeWidth: THUMB_PX } : { resizeHeight: THUMB_PX }), resizeQuality: 'medium' });
      try {
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        c.getContext('2d')!.drawImage(bmp, 0, 0);
        return URL.createObjectURL(await c.convertToBlob({ type: 'image/webp', quality: 0.85 }));
      } finally {
        bmp.close();
      }
    });
  return s.thumb;
}

/** Renders stage 1 ahead of need (a sheet was added: it should appear as soon as possible). */
export function warmLocal(sheet: SheetInfo, urgent = false): Promise<void> {
  const s = srcs.get(sheet.id);
  return s ? stage1(s, urgent).then(() => {}, () => {}) : Promise.resolve();
}

// ---------------------------------------------------------------- finer tiles: refined in idle time
type Refined = (sheetId: string, level: number, c: number, r: number) => void;
const refinedSubs = new Set<Refined>();
/** Called when a tile that was handed out enlarged from stage 1 now exists rendered from the PDF: ask for it again. */
export function onLocalRefined(fn: Refined): void {
  refinedSubs.add(fn);
}

/** tiles handed out enlarged (sheet/level/c_r) */
const provisional = new Set<string>();
const chunksQueued = new Set<string>();

function refineChunk(s: Src, level: number, c: number, r: number): void {
  const cc = Math.floor(c / CHUNK);
  const cr = Math.floor(r / CHUNK);
  const ck = `${s.sheet.id}/${level}/${cc}_${cr}`;
  if (chunksQueued.has(ck)) return;
  chunksQueued.add(ck);
  void heavy(() => runChunk(s, level, cc, cr), { idle: true })
    .catch((err) => console.warn('local tiles:', ck, err))
    .finally(() => chunksQueued.delete(ck));
}

async function runChunk(s: Src, level: number, cc: number, cr: number): Promise<void> {
  const sheet = s.sheet;
  if (srcs.get(sheet.id) !== s) return;
  const [lw, lh] = levelSize(sheet, level);
  const x0 = Math.max(0, cc * CHUNK * TILE - OV);
  const y0 = Math.max(0, cr * CHUNK * TILE - OV);
  const x1 = Math.min(lw, (cc + 1) * CHUNK * TILE + OV);
  const y1 = Math.min(lh, (cr + 1) * CHUNK * TILE + OV);
  const t0 = performance.now();
  const cv = await renderPage(s.url, sheet.page ?? 1, sheet.width, sheet.maxLevel, level, x0, y0, x1 - x0, y1 - y0);
  logTime(`${sheet.id} chunk L${level} ${cc}_${cr}`, t0);
  const cols = Math.ceil(lw / TILE);
  const rows = Math.ceil(lh / TILE);
  const jobs: Promise<void>[] = [];
  for (let r = cr * CHUNK; r < Math.min(rows, (cr + 1) * CHUNK); r++) {
    for (let c = cc * CHUNK; c < Math.min(cols, (cc + 1) * CHUNK); c++) {
      const [tx, ty, tw, th] = tileRect(sheet, level, c, r);
      const tc = canvas(tw, th);
      tc.getContext('2d', { alpha: false })!.drawImage(cv, tx - x0, ty - y0, tw, th, 0, 0, tw, th);
      const key = `${sheet.id}/${level}/${c}_${r}`;
      jobs.push(
        encode(tc).then((b) => {
          tc.width = tc.height = 0;
          if (!b || srcs.get(sheet.id) !== s) return;
          memPut(key, b);
          void idb.put('tiles', s.cachePrefix + key, b).catch(() => {});
          if (provisional.delete(key)) refinedSubs.forEach((fn) => fn(sheet.id, level, c, r));
        }),
      );
    }
  }
  cv.width = cv.height = 0;
  await Promise.all(jobs);
}

// ---------------------------------------------------------------- tiles
/** Kept for callers that treat a pushed-out request specially (none is produced any more). */
export const isDropped = (e: unknown): boolean => e instanceof Error && e.name === 'Dropped';

/** A tile of an uploaded sheet as a fresh ImageBitmap (the caller owns it). */
export async function localTile(sheet: SheetInfo, level: number, c: number, r: number): Promise<ImageBitmap> {
  const s = srcs.get(sheet.id);
  if (!s) throw new Error(`${sheet.id}: file not loaded`);
  const [tx, ty, tw, th] = tileRect(sheet, level, c, r);
  if (s.kind === 'image' && level > s.lp) {
    const full = await fullImage(s);
    const f = 2 ** (sheet.maxLevel - level);
    return createImageBitmap(full, tx * f, ty * f, tw * f, th * f, { resizeWidth: tw, resizeHeight: th, resizeQuality: 'high' });
  }
  if (level > s.lp) {
    const key = `${sheet.id}/${level}/${c}_${r}`;
    let blob = memGet(key);
    if (!blob) {
      blob = await idb.get<Blob>('tiles', s.cachePrefix + key).catch(() => undefined);
      if (srcs.get(sheet.id) !== s) throw new Error('Dropped');
      if (blob) memPut(key, blob);
    }
    if (blob) {
      try {
        return await createImageBitmap(blob);
      } catch {
        memDel(key);
      }
    }
    // not rendered yet: enlarged from stage 1 now, the real one when the screen is idle
    provisional.add(key);
    refineChunk(s, level, c, r);
  }
  // cut from stage 1 (reduced for coarser levels, enlarged for a provisional finer tile)
  const whole = stage1(s, true);
  if (!s.decoded) await Promise.race([whole, s.look]);
  let pic = s.decoded ? await whole : s.draft;
  if (pic && pic === s.draft) rough.add(`${sheet.id}/${level}/${c}_${r}`);
  pic ??= await whole;
  const f = 2 ** (s.lp - level); // stage-1 px per level px
  const sx = Math.min(pic.width - 1, tx * f);
  const sy = Math.min(pic.height - 1, ty * f);
  const sw = Math.max(1, Math.min(tw * f, pic.width - sx));
  const sh = Math.max(1, Math.min(th * f, pic.height - sy));
  if (pic === s.draft && f !== 1) {
    // a draft is replaced soon: cut quickly
    return createImageBitmap(pic, sx, sy, sw, sh, { resizeWidth: tw, resizeHeight: th, resizeQuality: 'low' });
  }
  if (f < 1) {
    // enlarging: the source rectangle falls between stage-1 pixels, which only a canvas draw places exactly
    const oc = new OffscreenCanvas(tw, th);
    const g = oc.getContext('2d', { alpha: false })!;
    g.imageSmoothingQuality = 'high';
    g.drawImage(pic, tx * f, ty * f, tw * f, th * f, 0, 0, tw, th);
    return oc.transferToImageBitmap();
  }
  return createImageBitmap(pic, sx, sy, sw, sh, f === 1 ? undefined : { resizeWidth: tw, resizeHeight: th, resizeQuality: 'high' });
}
