// Automatic alignment in the browser: where a sheet sits on the reference sheet is found from the
// drawings themselves (match.ts), in a worker. Works for the project's own sheets and for uploaded ones.
//
//   autoAlign(ids)   find scale, quarter turn and offset from scratch
//   snapAlign(id)    refine a rough manual alignment: the exact offset nearest to where the sheet is now
import { invert, mul, type Mat } from '../affine.ts';
import { guessScale } from '../local/guess.ts';
import { localPreview } from '../local/localsheets.ts';
import { S, alignMat, compareId, emit, getAlign, levelSettings, pushAlignUndo, referenceId, setAlignAuto, sheetById, toast } from '../state.ts';
import type { SheetAlign, SheetInfo } from '../types.ts';
import { MIN_RATIO, MIN_VOTES, SCALE_GUESSES, confident, rotPt, type Found, type Rot, type SearchOpts, type Shift } from './match.ts';
import { sheetLinework, type SheetLinework } from './vector.ts';

// ---------------------------------------------------------------- worker
let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
const inWorker = new Map<string, SheetLinework>();

function call<T>(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL('./alignWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; r?: unknown; error?: string }>) => {
      const w = waiting.get(e.data.id);
      if (!w) return;
      waiting.delete(e.data.id);
      if (e.data.error) w.reject(new Error(e.data.error));
      else w.resolve(e.data.r);
    };
    worker.onerror = (e) => {
      for (const w of waiting.values()) w.reject(new Error(e.message || 'alignment worker failed'));
      waiting.clear();
      worker = null;
      inWorker.clear();
    };
  }
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker!.postMessage({ id, ...msg }, transfer);
  });
}

async function lines(sheet: SheetInfo): Promise<SheetLinework> {
  const L = await sheetLinework(S.base, S.project.dpi, sheet);
  if (inWorker.get(sheet.id) !== L) {
    await call({ kind: 'lines', sheet: sheet.id, L: { segs: L.segs, colorIdx: L.colorIdx, colors: L.colors, unit: L.unit } });
    inWorker.set(sheet.id, L);
  }
  return L;
}

const find = (a: string, b: string, o: SearchOpts) => call<Found | null>({ kind: 'search', a, b, o });

// ---------------------------------------------------------------- scale
function scaleOf(sheet: SheetInfo, L: SheetLinework | null): number | null {
  return sheet.drawingScale ?? S.project.sets.find((s) => s.id === sheet.set)?.scale ?? (L ? guessScale(L.texts) : null);
}

const uniq = (v: number[]) => v.filter((x, i) => v.findIndex((y) => Math.abs(y - x) < 1e-9) === i);

/** Building transform of a sheet that sits on `target` at scale k, quarter turn rot and offset (tx, ty) in target px. */
function compose(target: SheetInfo, k: number, rot: Rot, tx: number, ty: number): SheetAlign {
  const [c, s] = rotPt(rot, 1, 0); // image of the x axis
  const rel: Mat = [k * c, k * s, -k * s, k * c, tx, ty];
  const m = mul(alignMat(target.id), rel);
  return { scale: Math.hypot(m[0], m[1]), rotation: (Math.atan2(m[1], m[0]) * 180) / Math.PI, tx: m[4], ty: m[5] };
}

export interface AlignReport {
  id: string;
  ok: boolean;
  method: string;
  against?: string;
  lines?: number;
  why?: string;
}

// ---------------------------------------------------------------- vector
async function byLinework(sheet: SheetInfo, target: SheetInfo): Promise<Found | null> {
  const [La, Lb] = [await lines(sheet), await lines(target)];
  if (La.segs.length < 4 * 30 || Lb.segs.length < 4 * 30) return null;
  const unit = Lb.unit;
  const sa = scaleOf(sheet, La);
  const sb = scaleOf(target, Lb);
  const k0 = sa && sb ? sa / sb : 1;
  const others = uniq([1, ...SCALE_GUESSES]).filter((k) => Math.abs(k - k0) > 1e-9);
  const tries: SearchOpts[] = [
    { ks: [k0], rots: [0], filters: ['grey', 'colour'], unit, first: true },
    { ks: [k0], rots: [0], filters: ['all'], unit, first: true },
    { ks: [k0], rots: [90, 270, 180], filters: ['grey', 'colour'], unit, first: true },
    { ks: others, rots: [0], filters: ['colour'], unit, first: true },
    { ks: others.slice(0, 6), rots: [90, 270, 180], filters: ['colour'], unit, first: true },
  ];
  for (const o of tries) {
    const f = await find(sheet.id, target.id, o);
    if (confident(f)) return f;
  }
  return null;
}

// ---------------------------------------------------------------- raster
function previewImage(sheet: SheetInfo): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`${sheet.id}: no picture`));
    if (sheet.local) localPreview(sheet).then((u) => (img.src = u), reject);
    else img.src = S.base + sheet.tiles.replace(/[^/]+\/?$/, 'preview.jpg');
  });
}

/** Ink density (0 paper .. 1 ink) of a sheet's picture drawn at `s` picture px per sheet px, scaled k and turned rot. */
function ink(img: HTMLImageElement, sheet: SheetInfo, n: number, s: number, k: number, rot: Rot): { data: Float32Array; ox: number; oy: number } {
  const cv = document.createElement('canvas');
  cv.width = cv.height = n;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, n, n);
  // rotated sheet's bounding box moved to the corner of the picture
  const cs = [[0, 0], [sheet.width, 0], [0, sheet.height], [sheet.width, sheet.height]].map(([x, y]) => rotPt(rot, x * k * s, y * k * s));
  const ox = -Math.min(...cs.map((c) => c[0]));
  const oy = -Math.min(...cs.map((c) => c[1]));
  const [c, si] = rotPt(rot, 1, 0);
  const f = k * s;
  ctx.setTransform(f * c, f * si, -f * si, f * c, ox, oy);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, sheet.width, sheet.height);
  const px = ctx.getImageData(0, 0, n, n).data;
  const data = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) data[i] = 1 - (px[4 * i] * 0.299 + px[4 * i + 1] * 0.587 + px[4 * i + 2] * 0.114) / 255;
  cv.width = cv.height = 0;
  return { data, ox, oy };
}

async function byPicture(sheet: SheetInfo, target: SheetInfo): Promise<{ k: number; rot: Rot; tx: number; ty: number; ratio: number; res: number } | null> {
  const [ia, ib] = await Promise.all([previewImage(sheet), previewImage(target)]);
  const sa = scaleOf(sheet, null);
  const sb = scaleOf(target, null);
  const k = sa && sb ? sa / sb : 1;
  const big = Math.max(target.width, target.height, sheet.width * k, sheet.height * k);
  const run = async (n: number, rot: Rot) => {
    const s = n / 2 / big; // each picture fills at most half the field, so any shift between them fits
    const a = ink(ia, sheet, n, s, k, rot);
    const b = ink(ib, target, n, s, 1, 0);
    const d = await call<Shift>({ kind: 'phase', a: a.data, b: b.data, n }, [a.data.buffer, b.data.buffer]);
    return { rot, tx: (a.ox + d.dx) / s, ty: (a.oy + d.dy) / s, ratio: d.ratio, res: 1 / s };
  };
  // which way up, on small pictures; then the offset on large ones
  let best: Awaited<ReturnType<typeof run>> | null = null;
  for (const rot of [0, 90, 180, 270] as Rot[]) {
    if (rot % 180 !== 0 && Math.abs(sheet.width - sheet.height) / Math.max(sheet.width, sheet.height) < 0.02) continue;
    const r = await run(512, rot);
    if (!best || r.ratio > best.ratio) best = r;
    if (rot === 0 && r.ratio > 4) break;
  }
  if (!best || best.ratio < 1.6) return null;
  const fine = await run(2048, best.rot);
  if (fine.ratio < 1.6) return null;
  return { k, ...fine };
}

// ---------------------------------------------------------------- one sheet
function locked(sheet: SheetInfo): boolean {
  return !!levelSettings(S.levels.indexOf(sheet.level))?.locked;
}

async function alignOne(sheet: SheetInfo, targets: SheetInfo[]): Promise<AlignReport> {
  let why = 'no matching linework found';
  for (const target of targets) {
    try {
      const f = await byLinework(sheet, target);
      if (f) {
        const al = compose(target, f.k, f.rot, f.tx, f.ty);
        setAlignAuto(sheet.id, al, { method: f.filter === 'grey' ? 'vector-base' : 'vector-linework', lines: f.votes, nextBest: f.runner, spreadPx: Number(f.spread.toFixed(3)), against: target.id });
        return { id: sheet.id, ok: true, method: 'linework', against: target.id, lines: f.votes };
      }
    } catch (err) {
      why = String((err as Error).message ?? err);
    }
  }
  // scans and pictures: the two images themselves
  const target = targets[0];
  try {
    const [La, Lb] = [await sheetLinework(S.base, S.project.dpi, sheet), await sheetLinework(S.base, S.project.dpi, target)];
    if (La.segs.length < 4 * 30 || Lb.segs.length < 4 * 30) {
      const p = await byPicture(sheet, target);
      if (p) {
        setAlignAuto(sheet.id, compose(target, p.k, p.rot, p.tx, p.ty), { method: 'image', lines: 0, nextBest: 0, spreadPx: Number(p.res.toFixed(2)), against: target.id });
        return { id: sheet.id, ok: true, method: 'picture', against: target.id };
      }
      why = 'the pictures do not line up clearly';
    }
  } catch (err) {
    why = String((err as Error).message ?? err);
  }
  return { id: sheet.id, ok: false, method: '', why };
}

let running = false;
export const autoAlignRunning = (): boolean => running;

/**
 * Aligns the given sheets (all but the reference) to the reference sheet; a sheet that does not match it
 * directly is tried against sheets already aligned (its own level first). One undo step for the whole run.
 */
export async function autoAlign(ids: string[], say = true): Promise<AlignReport[]> {
  if (running) {
    toast('Auto-align is already running');
    return [];
  }
  const ref = sheetById(referenceId());
  const todo = ids.map((id) => sheetById(id)).filter((s): s is SheetInfo => !!s && s.id !== ref?.id && !locked(s));
  if (!ref || !todo.length) {
    if (say) toast(ids.length && ids.every((id) => id === ref?.id) ? `${ref?.id} is the reference sheet: the others are aligned to it` : 'Nothing to align');
    return [];
  }
  running = true;
  const reports: AlignReport[] = [];
  const solved: SheetInfo[] = [];
  const pending = new Set(todo.map((s) => s.id));
  pushAlignUndo();
  try {
    let done = 0;
    for (const pass of [0, 1]) {
      for (const sheet of todo) {
        if (!pending.has(sheet.id)) continue;
        S.alignBusy = `${++done > todo.length ? todo.length : done} / ${todo.length}`;
        emit('align', 'status');
        // pass 0: the reference only. pass 1 (what is left): sheets known to be right, its own level first
        const others = [...solved, ...S.project.sheets.filter((s) => !pending.has(s.id) && s.id !== ref.id && s.id !== sheet.id && (S.alignment.sheets[s.id]?.auto || solved.includes(s)))];
        const targets = pass === 0 ? [ref] : uniqSheets([...others.filter((s) => s.level === sheet.level), ...others]).slice(0, 3);
        if (!targets.length) continue;
        const rep = await alignOne(sheet, targets);
        if (rep.ok) {
          pending.delete(sheet.id);
          solved.push(sheet);
          reports.push(rep);
          emit('render', 'align');
        } else if (pass === 1) reports.push(rep);
        else if (!reports.some((r) => r.id === sheet.id)) lastWhy.set(sheet.id, rep.why ?? '');
      }
      if (!pending.size) break;
    }
    for (const id of pending) if (!reports.some((r) => r.id === id)) reports.push({ id, ok: false, method: '', why: lastWhy.get(id) || 'no matching linework found' });
  } finally {
    running = false;
    S.alignBusy = '';
    // keep the reference's lines in the worker (the next run starts faster), let the others go
    for (const id of [...inWorker.keys()]) if (id !== ref.id) {
      inWorker.delete(id);
      void call({ kind: 'drop', sheet: id }).catch(() => {});
    }
    emit('render', 'align', 'status', 'panels');
  }
  if (say) {
    const ok = reports.filter((r) => r.ok).length;
    const bad = reports.filter((r) => !r.ok);
    toast(bad.length ? `Aligned ${ok} of ${reports.length} automatically. By hand (A): ${bad.map((r) => r.id).join(', ')}` : `Aligned ${ok} sheet${ok === 1 ? '' : 's'} automatically`);
  }
  return reports;
}
const lastWhy = new Map<string, string>();
const uniqSheets = (v: SheetInfo[]) => v.filter((s, i) => v.indexOf(s) === i);

/**
 * Refines a rough alignment: the exact offset, nearest to where the sheet is now, at which its linework
 * falls on the sheet underneath. Scale and quarter turn are taken as they are.
 */
export async function snapAlign(id: string, radiusPx = 150): Promise<boolean> {
  const sheet = sheetById(id);
  const target = sheetById(compareId());
  if (!sheet || !target || sheet === target) {
    toast('Pick a sheet other than the one underneath');
    return false;
  }
  if (locked(sheet)) {
    toast(`${sheet.level} is locked`);
    return false;
  }
  if (running) return false;
  running = true;
  S.alignBusy = 'snap';
  emit('align', 'status');
  try {
    const rel = mul(invert(alignMat(target.id)), alignMat(sheet.id));
    const k = Math.hypot(rel[0], rel[1]);
    const deg = (Math.atan2(rel[1], rel[0]) * 180) / Math.PI;
    const q = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
    if (Math.abs(deg - Math.round(deg / 90) * 90) > 0.6) {
      toast('Snap needs the sheet square to the one underneath: set the rotation first (two control points do it)');
      return false;
    }
    const [La, Lb] = [await lines(sheet), await lines(target)];
    if (La.segs.length < 4 * 30 || Lb.segs.length < 4 * 30) {
      toast('No linework to snap to (a scan or picture): use control points');
      return false;
    }
    // a scale within 0.3 % of a round ratio is meant to be that ratio
    const nice = uniq([(scaleOf(sheet, La) ?? 1) / (scaleOf(target, Lb) ?? 1), ...SCALE_GUESSES]).find((v) => Math.abs(v / k - 1) < 0.003) ?? k;
    const o: SearchOpts = { ks: [nice], rots: [q as Rot], filters: ['colour', 'all'], unit: Lb.unit, near: [rel[4], rel[5]], radius: radiusPx, minVotes: 8, minRatio: 1.3, first: true };
    const f = await find(sheet.id, target.id, o);
    if (!f || !confident(f, 8, 1.3)) {
      toast(`No clear match within ${Math.round(radiusPx)} px of here: move the sheet closer, or use control points`);
      return false;
    }
    pushAlignUndo();
    const before = getAlign(sheet.id);
    const al = compose(target, f.k, f.rot, f.tx, f.ty);
    setAlignAuto(sheet.id, al, { method: 'vector-snap', lines: f.votes, nextBest: f.runner, spreadPx: Number(f.spread.toFixed(3)), against: target.id });
    toast(`Snapped onto ${target.id}: moved ${Math.hypot(al.tx - before.tx, al.ty - before.ty).toFixed(1)} px · ${f.votes} matching lines`);
    return true;
  } catch (err) {
    toast(`Snap failed: ${(err as Error).message}`);
    return false;
  } finally {
    running = false;
    S.alignBusy = '';
    emit('render', 'align', 'status');
  }
}

export { MIN_RATIO, MIN_VOTES };
