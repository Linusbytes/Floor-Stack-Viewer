// Automatic alignment in the browser: where a sheet sits on the reference sheet is found from the
// drawings themselves, in a worker: from the linework of CAD sheets (match.ts), and from the picture
// itself for scans, photos and image exports (raster.ts), whatever their resolution, scale and skew.
//
//   autoAlign(ids)   find scale, quarter turn and offset from scratch
//   snapAlign(id)    refine a rough manual alignment: the exact offset nearest to where the sheet is now
import { invert, mul, type Mat } from '../affine.ts';
import { guessScale } from '../local/guess.ts';
import { localPreview } from '../local/localsheets.ts';
import { S, alignMat, compareId, emit, getAlign, levelSettings, pushAlignUndo, referenceId, setAlignAuto, sheetById, toast } from '../state.ts';
import type { SheetAlign, SheetInfo } from '../types.ts';
import { MIN_RATIO, MIN_VOTES, SCALE_GUESSES, confident, rotPt, type Found, type Rot, type SearchOpts } from './match.ts';
import type { PairOpts, PairResult } from './pipeline.ts';
import type { SimResult } from './similar.ts';
import { similarity, toSheets, trusted, type PicFound, type PicOpts, type Refined } from './raster.ts';
import { sheetLinework, type SheetLinework } from './vector.ts';

// ---------------------------------------------------------------- worker
let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
const inWorker = new Map<string, SheetLinework>();
/** pictures handed to the worker: picture px per sheet px */
const picIn = new Map<string, { sheet: SheetInfo; scale: number }>();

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
      picIn.clear();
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
    await call({ kind: 'lines', sheet: sheet.id, L: { segs: L.segs, colorIdx: L.colorIdx, colors: L.colors, unit: L.unit, labels: L.labels } });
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
  /** placed, but another placement fits nearly as well: to be looked at */
  check?: boolean;
}

export interface AlignOpts {
  /** the sheet to align against (default: the reference sheet, then sheets already aligned) */
  against?: string;
}

// ---------------------------------------------------------------- vector
/**
 * Where a sheet sits on the target from the linework (pipeline.ts, in the worker): the exact line match, checked
 * on the line ends, then the similarity search (any scale, any turn) from shared labels or the linework alone.
 */
async function byLinework(sheet: SheetInfo, target: SheetInfo): Promise<PairResult | null> {
  const [La, Lb] = await Promise.all([lines(sheet), lines(target)]); // each PDF is read in its own worker: together, not in turn
  if (La.segs.length < 4 * 30 || Lb.segs.length < 4 * 30) return null;
  const sa = scaleOf(sheet, La);
  const sb = scaleOf(target, Lb);
  const o: PairOpts = { k0: sa && sb ? sa / sb : 1, unit: Lb.unit };
  return call<PairResult | null>({ kind: 'pair', a: sheet.id, b: target.id, o });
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

const PIC_PX = 2048;

/** Hands a sheet's picture to the worker (once); returns picture px per sheet px. */
async function picture(sheet: SheetInfo): Promise<number> {
  const had = picIn.get(sheet.id);
  if (had?.sheet === sheet) return had.scale;
  const img = await previewImage(sheet);
  const f = Math.min(1, PIC_PX / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * f));
  const h = Math.max(1, Math.round(img.naturalHeight * f));
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  cv.width = cv.height = 0;
  await call({ kind: 'pic', sheet: sheet.id, rgba: px, w, h }, [px.buffer]);
  const s = w / sheet.width;
  picIn.set(sheet.id, { sheet, scale: s });
  return s;
}

/** Where a sheet sits on the target, from the two pictures: sheet px -> target px. */
async function byPicture(sheet: SheetInfo, target: SheetInfo): Promise<PicFound | null> {
  const [sa, sb] = await Promise.all([picture(sheet), picture(target)]);
  // a scanned PDF keeps the paper's size: the stated drawing scales then give the ratio (1 when they are not stated)
  const ka = scaleOf(sheet, null);
  const kb = scaleOf(target, null);
  const hints = uniq([ka && kb ? ka / kb : 1, 1]).map((k) => (k * sb) / sa);
  const f = await call<PicFound | null>({ kind: 'picmatch', a: sheet.id, b: target.id, o: { hints } satisfies PicOpts });
  return f ? toSheets(f, sa, sb) : null;
}

/** The relative transform (sheet px -> target px) of an exact match. */
const relOf = (f: Found): Mat => {
  const [c, s] = rotPt(f.rot, 1, 0);
  return [f.k * c, f.k * s, -f.k * s, f.k * c, f.tx, f.ty];
};

const fromRel = (target: SheetInfo, rel: Mat): SheetAlign => {
  const m = mul(alignMat(target.id), rel);
  return { scale: Math.hypot(m[0], m[1]), rotation: (Math.atan2(m[1], m[0]) * 180) / Math.PI, tx: m[4], ty: m[5] };
};
// ---------------------------------------------------------------- one sheet
function locked(sheet: SheetInfo): boolean {
  return !!levelSettings(S.levels.indexOf(sheet.level))?.locked;
}

const tentative = (s: SheetInfo) => S.alignment.sheets[s.id]?.auto?.method?.endsWith('-check');
const unchanged = (s: SheetInfo, original: string) =>
  sheetById(s.id) === s && !locked(s) && JSON.stringify(getAlign(s.id)) === original;

const thin = async (s: SheetInfo): Promise<boolean> => (await sheetLinework(S.base, S.project.dpi, s)).segs.length < 4 * 30;

/** picTargets: the sheets to try as pictures when the linework gives nothing (none: linework only). */
async function alignOne(sheet: SheetInfo, targets: SheetInfo[], picTargets: SheetInfo[], original: string): Promise<AlignReport> {
  const valid = (target: SheetInfo) => unchanged(sheet, original) && sheetById(target.id) === target;
  const changed = { id: sheet.id, ok: false, method: '', why: 'sheet or alignment changed during matching' };
  let why = 'no matching linework found';
  let vecUnsure: { r: PairResult; target: SheetInfo } | null = null;
  for (const target of targets) {
    try {
      const r = await byLinework(sheet, target);
      if (!valid(target)) return changed;
      if (r?.confident) {
        setAlignAuto(sheet.id, fromRel(target, r.T), { method: r.method, lines: r.lines, nextBest: r.nextBest, spreadPx: r.spreadPx, against: target.id });
        return { id: sheet.id, ok: true, method: 'linework', against: target.id, lines: r.lines };
      }
      if (r?.check && (!vecUnsure || r.lines > vecUnsure.r.lines)) vecUnsure = { r, target };
      if (r) why = 'the linework fits, but not clearly enough';
    } catch (err) {
      why = String((err as Error).message ?? err);
    }
  }
  // the linework fits somewhere, if not beyond doubt: placed there, to be looked over (finer than any picture)
  if (vecUnsure) {
    const { r, target } = vecUnsure;
    if (!valid(target)) return changed;
    setAlignAuto(sheet.id, fromRel(target, r.T), { method: 'vector-check', lines: r.lines, nextBest: r.nextBest, spreadPx: r.spreadPx, against: target.id });
    return { id: sheet.id, ok: true, check: true, method: 'linework', against: target.id, lines: r.lines };
  }
  // scans, photos and image exports (and CAD sheets whose linework did not match): the two pictures themselves
  let unsure: { al: SheetAlign; f: PicFound; target: SheetInfo } | null = null;
  for (const target of picTargets) {
    try {
      const f = await byPicture(sheet, target);
      if (!valid(target)) return changed;
      if (!f) continue;
      const al = fromRel(target, similarity(f.k, f.deg, f.tx, f.ty));
      if (trusted(f)) {
        setAlignAuto(sheet.id, al, { method: 'image', lines: Math.round(f.agree), nextBest: Math.round(f.rival * f.agree), spreadPx: Number(f.rms.toFixed(2)), against: target.id });
        return { id: sheet.id, ok: true, method: 'picture', against: target.id, lines: Math.round(f.agree) };
      }
      // enough of the sheet agrees, but a second placement fits about as well
      if (f.agree >= 12 && f.agree >= 0.08 * f.blocks && (!unsure || f.agree > unsure.f.agree)) unsure = { al, f, target };
      why = 'the pictures do not line up clearly';
    } catch (err) {
      why = String((err as Error).message ?? err);
    }
  }
  if (unsure) {
    const { al, f, target } = unsure;
    if (!valid(target)) return changed;
    setAlignAuto(sheet.id, al, { method: 'image-check', lines: Math.round(f.agree), nextBest: Math.round(f.rival * f.agree), spreadPx: Number(f.rms.toFixed(2)), against: target.id });
    return { id: sheet.id, ok: true, check: true, method: 'picture', against: target.id, lines: Math.round(f.agree) };
  }
  return { id: sheet.id, ok: false, method: '', why };
}
let running = false;
export const autoAlignRunning = (): boolean => running;

/**
 * Aligns the given sheets (all but the reference) to the reference sheet; a sheet that does not match it
 * directly is tried against sheets already aligned (its own level first). One undo step for the whole run.
 */
export async function autoAlign(ids: string[], say = true, opts: AlignOpts = {}): Promise<AlignReport[]> {
  if (running) {
    toast('Auto-align is already running');
    return [];
  }
  // against a chosen sheet: that one stands in for the reference (the result is the same shared grid)
  const ref = (opts.against ? sheetById(opts.against) : null) ?? sheetById(referenceId());
  const root = referenceId();
  const todo = ids.map((id) => sheetById(id)).filter((s): s is SheetInfo => !!s && s.id !== ref?.id && s.id !== root && !locked(s));
  if (!ref || !todo.length) {
    if (say) toast(ids.length && ids.every((id) => id === ref?.id) ? `${ref?.id} is the reference sheet: the others are aligned to it` : 'Nothing to align');
    return [];
  }
  running = true;
  const reports: AlignReport[] = [];
  const solved: SheetInfo[] = [];
  const pending = new Set(todo.map((s) => s.id));
  const initial = new Map(todo.map((s) => [s, JSON.stringify(getAlign(s.id))]));
  pushAlignUndo();
  try {
    let done = 0;
    for (const pass of [0, 1]) {
      for (const sheet of todo) {
        if (!pending.has(sheet.id)) continue;
        S.alignBusy = `${++done > todo.length ? todo.length : done} / ${todo.length}`;
        emit('align', 'status');
        // pass 0: the reference only. pass 1 (what is left): sheets known to be right, its own level first
        const others = uniqSheets([...solved, ...S.project.sheets.filter((s) => !pending.has(s.id) && s.id !== ref.id && s.id !== sheet.id && S.alignment.sheets[s.id]?.auto)])
          .filter((s) => !tentative(s) && sheetById(s.id) === s);
        const targets = pass === 0 ? [ref] : uniqSheets([...others.filter((s) => s.level === sheet.level), ...others]).slice(0, 3);
        if (!targets.length) continue;
        // as pictures: a scan first against a placed sheet of its own level (most in common), then the reference;
        // a CAD sheet only once its linework has matched nothing
        const isPic = await thin(sheet).catch(() => true);
        const placed = (s: SheetInfo) => s.id === root || s.id === ref.id || (!pending.has(s.id) && !!S.alignment.sheets[s.id] && (!!S.alignment.sheets[s.id].auto || JSON.stringify([S.alignment.sheets[s.id].scale, S.alignment.sheets[s.id].rotation, S.alignment.sheets[s.id].tx, S.alignment.sheets[s.id].ty]) !== '[1,0,0,0]'));
        const mates = opts.against ? [] : S.project.sheets.filter((s) => s.level === sheet.level && s.id !== sheet.id && !tentative(s) && placed(s));
        const picTargets = pass === 0 ? (isPic ? uniqSheets([...mates, ref]).slice(0, 2) : []) : targets.slice(0, 2);
        const rep = await alignOne(sheet, isPic ? [] : targets, picTargets, initial.get(sheet)!);
        if (rep.ok) {
          pending.delete(sheet.id);
          if (!rep.check) solved.push(sheet);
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
    for (const id of [...picIn.keys()]) if (id !== ref.id) {
      picIn.delete(id);
      if (!inWorker.has(id)) void call({ kind: 'drop', sheet: id }).catch(() => {});
    }
    emit('render', 'align', 'status', 'panels');
  }
  if (say) {
    toast(sayReports(reports));
  }
  return reports;
}
const lastWhy = new Map<string, string>();

/** One line on what a run did and what is left for the user. */
export function sayReports(reports: AlignReport[]): string {
  const ok = reports.filter((r) => r.ok).length;
  const bad = reports.filter((r) => !r.ok);
  const check = reports.filter((r) => r.check);
  const parts = [bad.length ? `Aligned ${ok} of ${reports.length} automatically` : `Aligned ${ok} sheet${ok === 1 ? '' : 's'} automatically`];
  if (check.length) parts.push(`look over: ${check.map((r) => r.id).join(', ')}`);
  if (bad.length) parts.push(`by hand (A): ${bad.map((r) => r.id).join(', ')}`);
  return parts.join(' · ');
}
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
  const original = JSON.stringify(getAlign(sheet.id));
  const targetAlign = JSON.stringify(getAlign(target.id));
  const valid = () => unchanged(sheet, original) && sheetById(target.id) === target && JSON.stringify(getAlign(target.id)) === targetAlign;
  S.alignBusy = 'snap';
  emit('align', 'status');
  try {
    const rel = mul(invert(alignMat(target.id)), alignMat(sheet.id));
    const k = Math.hypot(rel[0], rel[1]);
    const deg = (Math.atan2(rel[1], rel[0]) * 180) / Math.PI;
    const q = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
    const [La, Lb] = await Promise.all([lines(sheet), lines(target)]); // each PDF is read in its own worker: together, not in turn
    const square = Math.abs(deg - Math.round(deg / 90) * 90) <= 0.6;
    const vector = La.segs.length >= 4 * 30 && Lb.segs.length >= 4 * 30;
    if (vector) {
      // the exact offset nearest to here (scale and quarter turn as they are), when the sheet lies square
      let exact: Found | null = null;
      if (square) {
        const nice = uniq([(scaleOf(sheet, La) ?? 1) / (scaleOf(target, Lb) ?? 1), ...SCALE_GUESSES]).find((v) => Math.abs(v / k - 1) < 0.003) ?? k;
        const o: SearchOpts = { ks: [nice], rots: [q as Rot], filters: ['colour', 'all'], unit: Lb.unit, near: [rel[4], rel[5]], radius: radiusPx, minVotes: 8, minRatio: 1.3, first: true };
        const f = await find(sheet.id, target.id, o);
        if (f && confident(f, 8, 1.3)) exact = f;
      }
      // then the line ends, from there or from where the sheet is now: scale and turn free (any angle)
      let r = exact ? await call<SimResult | null>({ kind: 'refine', a: sheet.id, b: target.id, T: relOf(exact), tol: 3 }) : null;
      // the exact offset is not borne out by the line ends (or there is none): from where the sheet lies now
      if (!r?.confident) r = await call<SimResult | null>({ kind: 'refine', a: sheet.id, b: target.id, T: rel, tol: Math.min(radiusPx, 60) });
      if (r?.confident || exact) {
        if (!valid()) return false;
        pushAlignUndo();
        const before = getAlign(sheet.id);
        const al = r?.confident ? fromRel(target, r.T) : compose(target, exact!.k, exact!.rot, exact!.tx, exact!.ty);
        if (r?.confident) setAlignAuto(sheet.id, al, { method: 'vector-snap', lines: r.n, nextBest: Math.max(r.runner, r.decoy), spreadPx: Number(r.rms.toFixed(3)), against: target.id });
        else setAlignAuto(sheet.id, al, { method: 'vector-snap', lines: exact!.votes, nextBest: exact!.runner, spreadPx: Number(exact!.spread.toFixed(3)), against: target.id });
        toast(`Snapped onto ${target.id}: moved ${Math.hypot(al.tx - before.tx, al.ty - before.ty).toFixed(1)} px · ${r?.confident ? `${r.n} line ends agree` : `${exact!.votes} matching lines`}`);
        return true;
      }
      if (square) {
        toast(`No clear match within ${Math.round(radiusPx)} px of here: move the sheet closer, or use control points`);
        return false;
      }
    }
    if (!square || !vector) {
      // a scan or picture (or a sheet lying askew): the two pictures, block by block, from where the sheet is now
      const [sa, sb] = await Promise.all([picture(sheet), picture(target)]);
      const T = mul([sb, 0, 0, sb, 0, 0], mul(rel, [1 / sa, 0, 0, 1 / sa, 0, 0]));
      const r = await call<Refined | null>({ kind: 'picrefine', a: sheet.id, b: target.id, T });
      if (!r || !trusted(r)) {
        toast('No clear fit near here: move the sheet closer (within a few per cent of its size), or use control points');
        return false;
      }
      const back = mul([1 / sb, 0, 0, 1 / sb, 0, 0], mul(r.T, [sa, 0, 0, sa, 0, 0]));
      if (!valid()) return false;
      pushAlignUndo();
      const before = getAlign(sheet.id);
      const al = fromRel(target, back);
      setAlignAuto(sheet.id, al, { method: 'image', lines: Math.round(r.agree), nextBest: Math.round(r.rival * r.agree), spreadPx: Number((r.rms / sb).toFixed(2)), against: target.id });
      toast(`Snapped onto ${target.id} by picture: moved ${Math.hypot(al.tx - before.tx, al.ty - before.ty).toFixed(1)} px · ${Math.round(r.agree)} areas agree`);
      return true;
    }
    return false;
  } catch (err) {
    toast(`Snap failed: ${(err as Error).message}`);
    return false;
  } finally {
    running = false;
    S.alignBusy = '';
    for (const pid of [...picIn.keys()]) {
      picIn.delete(pid);
      if (!inWorker.has(pid)) void call({ kind: 'drop', sheet: pid }).catch(() => {});
    }
    emit('render', 'align', 'status');
  }
}

export { MIN_RATIO, MIN_VOTES };
