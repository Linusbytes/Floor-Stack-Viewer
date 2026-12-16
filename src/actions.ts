import { adjustAbout, apply, invert } from './affine.ts';
import { DEPTH_PRESETS, clampWindow, matchPreset, presetWindow, shownRange, togglePickedLevel, type DepthPreset, type DepthWindow } from './depth.ts';
import { viewPdf } from './exportPdf.ts';
import { Register, type Field } from './register.ts';
import type { Renderer } from './renderer.ts';
import {
  OPACITY_PRESETS,
  POINT_SLOTS,
  S,
  alignMat,
  alignmentForExport,
  emit,
  emptyAlignment,
  fitSheet,
  getAlign,
  hash,
  levelSettings,
  pointsOf,
  pushAlignUndo,
  pushUndo,
  redoAlign,
  undoAlign,
  rebuildRisers,
  referenceId,
  registerChanged,
  riserByKey,
  saveAlignmentLocal,
  saveRegisterLocal,
  saveSettings,
  setAlign,
  sheetById,
  sheetsAt,
  store,
  toast,
  type Mode,
  type Riser,
} from './state.ts';
import type { AlignmentFile, Pt } from './types.ts';

let renderer: Renderer;
export function bindRenderer(r: Renderer): void {
  renderer = r;
}

// ---------------------------------------------------------------- navigation
export function setFocus(i: number, animate = true): void {
  i = Math.max(0, Math.min(S.levels.length - 1, i));
  if (i === S.focus && !S.anim) return;
  S.focus = i;
  if (animate) S.anim = { from: S.focusPos, to: i, start: performance.now() };
  else {
    S.anim = null;
    S.focusPos = i;
  }
  if (S.mode === 'align') pickAlignSheet();
  saveSettings();
  emit('render', 'rail', 'riser', 'align', 'status');
}

/** dir = +1 moves up the building, -1 down. */
export function stepLevel(dir: number): void {
  setFocus(S.focus + dir);
}

/** 16x is 3200 dpi on screen: far past where the sharp pass has anything more to show. */
export const MAX_ZOOM = 16;

export function zoomAt(sx: number, sy: number, factor: number): void {
  const z = Math.max(0.02, Math.min(MAX_ZOOM, S.view.zoom * factor));
  const k = z / S.view.zoom;
  S.view.x = sx - (sx - S.view.x) * k;
  S.view.y = sy - (sy - S.view.y) * k;
  S.view.zoom = z;
  saveSettings();
  emit('render', 'status');
}

export function panBy(dx: number, dy: number): void {
  S.view.x += dx;
  S.view.y += dy;
  saveSettings();
  emit('render');
}

export function fitView(): void {
  const sheets = sheetsAt(S.focus).length ? sheetsAt(S.focus) : S.project.sheets.slice(0, 1);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const sh of sheets) {
    const m = alignMat(sh.id);
    for (const c of [[0, 0], [sh.width, 0], [0, sh.height], [sh.width, sh.height]] as Pt[]) {
      const p = apply(m, c);
      x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]);
      x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
    }
  }
  const W = renderer.width, H = renderer.height;
  const z = Math.min(W / (x1 - x0), H / (y1 - y0)) * 0.97;
  S.view.zoom = z;
  S.view.x = (W - (x1 + x0) * z) / 2;
  S.view.y = (H - (y1 + y0) * z) / 2;
  saveSettings();
  emit('render', 'status');
}

export function setZoom100(): void {
  zoomAt(renderer.width / 2, renderer.height / 2, 1 / S.view.zoom);
}

export function toggleGhosts(): void {
  S.settings.ghostsOn = !S.settings.ghostsOn;
  saveSettings();
  emit('render', 'rail', 'panels');
}

// ---------------------------------------------------------------- depth window
/** Sets how many floors above and below the focus are drawn. Clears picked-floor mode and turns ghosts on when range > 0. */
export function setDepth(w: DepthWindow, say = false): void {
  const n = S.levels.length;
  const c = clampWindow(w, n);
  const st = S.settings;
  const on = st.ghostsOn || c.above + c.below > 0;
  const hadPicked = st.pickedLevels !== null;
  if (!hadPicked && c.above === st.depthAbove && c.below === st.depthBelow && on === st.ghostsOn) return;
  st.depthAbove = c.above;
  st.depthBelow = c.below;
  st.pickedLevels = null;
  st.ghostsOn = on;
  saveSettings();
  if (hadPicked) emit('render', 'rail', 'panels', 'status');
  else emit('render', 'rail', 'status');
  if (say) {
    const r = shownRange(S.focus, c, n);
    toast(r.lo === r.hi ? `${S.levels[S.focus]} only` : `${S.levels[r.lo]} – ${S.levels[r.hi]}`);
  }
}

/** Ctrl+click (or the pick dot) on a rail cell: show only the picked floors alongside the focus floor. */
export function togglePickLevel(i: number): void {
  const n = S.levels.length;
  const st = S.settings;
  const { picked, focus } = togglePickedLevel(st.pickedLevels, i, S.focus, n);
  st.pickedLevels = picked;
  if (picked.some((p) => p !== focus)) st.ghostsOn = true;
  if (focus !== S.focus) setFocus(focus);
  saveSettings();
  emit('render', 'rail', 'panels', 'status');
  const shown = [...new Set([...picked, S.focus])].sort((a, b) => a - b).map((k) => S.levels[k]);
  toast(`Selected floors: ${shown.join(', ')}`);
}

/** Leave exact floor-picking mode and return to the contiguous depth range. */
export function clearPickedLevels(): void {
  if (S.settings.pickedLevels === null) return;
  S.settings.pickedLevels = null;
  saveSettings();
  emit('render', 'rail', 'panels', 'status');
  const r = shownRange(S.focus, { above: S.settings.depthAbove, below: S.settings.depthBelow }, S.levels.length);
  toast(r.lo === r.hi ? `${S.levels[S.focus]} only` : `Depth range: ${S.levels[r.lo]} – ${S.levels[r.hi]}`);
}

/** One floor more (+1) or fewer (-1) on one side of the focus. */
export function nudgeDepth(side: 'above' | 'below', by: number): void {
  const st = S.settings;
  // a side that is cut off by the end of the building steps from what is actually shown
  const r = shownRange(S.focus, { above: st.depthAbove, below: st.depthBelow }, S.levels.length);
  const shown = side === 'above' ? r.hi - S.focus : S.focus - r.lo;
  const cur = by < 0 ? shown : side === 'above' ? st.depthAbove : st.depthBelow;
  setDepth({ above: st.depthAbove, below: st.depthBelow, [side]: cur + by }, true);
}

export function depthPreset(p: DepthPreset): void {
  setDepth(presetWindow(p, S.levels.length), true);
}

/** W: the next preset (Shift+W: the previous one). */
export function cycleDepthPreset(dir = 1): void {
  const st = S.settings;
  const cur = matchPreset({ above: st.depthAbove, below: st.depthBelow }, S.levels.length);
  const k = cur ? DEPTH_PRESETS.indexOf(cur) : dir > 0 ? -1 : 0;
  depthPreset(DEPTH_PRESETS[(k + dir + DEPTH_PRESETS.length) % DEPTH_PRESETS.length]);
}

export function cycleOpacity(): void {
  const cur = S.settings.ghostOpacity;
  const next = OPACITY_PRESETS.find((p) => p > cur + 0.005) ?? OPACITY_PRESETS[0];
  S.settings.ghostOpacity = next;
  S.settings.ghostsOn = true;
  saveSettings();
  emit('render', 'rail', 'panels');
  toast(`Ghost opacity ${Math.round(next * 100)}%`);
}

export function setMode(mode: Mode): void {
  if (S.mode === mode) mode = 'view';
  S.mode = mode;
  if (mode === 'align') pickAlignSheet();
  emit('render', 'panels', 'rail', 'status');
}

// ---------------------------------------------------------------- files
export async function saveFile(name: string, data: BlobPart, mime: string): Promise<void> {
  await saveWithResult(name, data, mime);
}

export async function saveWithResult(name: string, data: BlobPart, mime: string): Promise<'saved' | 'requested' | 'cancelled'> {
  const blob = new Blob([data], { type: mime });
  const picker = (window as any).showSaveFilePicker;
  if (picker) {
    try {
      const ext = name.slice(name.lastIndexOf('.'));
      const handle = await picker({ suggestedName: name, types: [{ description: name, accept: { [mime]: [ext] } }] });
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
      toast(`Saved ${handle.name}`);
      return 'saved';
    } catch (err: any) {
      if (err?.name === 'AbortError') return 'cancelled';
      // fall through to a plain download
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`Download requested for ${name}`);
  return 'requested';
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

export async function exportPng(): Promise<void> {
  const blob = await renderer.toBlob();
  if (blob) await saveFile(`${S.project.name} ${S.levels[S.focus]}.png`.replace(/[\\/:*?"<>|]/g, '_'), blob, 'image/png');
}

/** The current view as a one-page A3 PDF (see exportPdf.ts). */
export async function exportPdf(): Promise<void> {
  const pdf = await viewPdf(renderer);
  if (pdf) await saveFile(pdf.name, pdf.bytes as BlobPart, 'application/pdf');
}

// ---------------------------------------------------------------- register
export function selectRiser(key: number | null): void {
  S.selected = key;
  emit('render', 'riser', 'rail');
}

function levelLocked(i: number): boolean {
  if (i >= 0 && levelSettings(i).locked) {
    toast(`${S.levels[i]} is locked`);
    return true;
  }
  return false;
}

/**
 * Adds a riser on the focus level. With `from` (a riser of another level that
 * was clicked) the new entry continues that riser: same XY, service and stack.
 */
export function addRiser(p: Pt, from?: Riser): void {
  if (levelLocked(S.focus)) return;
  pushUndo();
  const reg = S.register;
  const row = reg.add({
    id: reg.nextId(),
    level: S.levels[S.focus],
    x: from ? reg.get(from.row, 'x') : p[0].toFixed(1),
    y: from ? reg.get(from.row, 'y') : p[1].toFixed(1),
    service: from ? reg.get(from.row, 'service') : S.lastService,
    stack: from ? reg.get(from.row, 'stack') : '',
    include: 'Y',
  });
  S.selected = row.key;
  registerChanged();
  if (from) toast(`Continued ${from.id || 'riser'} (${S.levels[from.level]}) on ${S.levels[S.focus]}` + (from.stack ? ` in stack ${from.stack}` : ' – no stack ID set'));
}

export function moveRiser(key: number, p: Pt): void {
  const row = S.register.byKey(key);
  if (!row) return;
  S.register.set(row, 'x', p[0].toFixed(1));
  S.register.set(row, 'y', p[1].toFixed(1));
  S.regDirty = true;
  rebuildRisers();
  emit('render');
}

/** Finish a drag: `before` is the snapshot taken when the drag began. */
export function commitMove(before: string): void {
  pushUndo(before);
  registerChanged();
}

export function canEdit(key: number): boolean {
  const r = riserByKey(key);
  return !!r && !(r.level >= 0 && levelSettings(r.level).locked);
}

export function editCell(key: number, col: number, value: string): void {
  const row = S.register.byKey(key);
  if (!row || row.cells[col] === value) return;
  const r = riserByKey(key);
  if (r && levelLocked(r.level)) {
    emit('riser');
    return;
  }
  pushUndo();
  row.cells[col] = value;
  if (col === S.register.col.service) S.lastService = value.trim();
  registerChanged();
}

export function editField(key: number, field: Field, value: string): void {
  editCell(key, S.register.col[field], value);
}

export function toggleInclude(key: number): void {
  const r = riserByKey(key);
  if (r) editField(key, 'include', r.include ? 'N' : 'Y');
}

export function deleteRiser(key: number): void {
  const r = riserByKey(key);
  if (!r || levelLocked(r.level)) return;
  pushUndo();
  S.register.remove(key);
  registerChanged();
}

export function undo(): void {
  const snap = S.undo.pop();
  if (!snap) return;
  S.redo.push(S.register.snapshot());
  S.register.restore(snap);
  registerChanged();
}

export function redo(): void {
  const snap = S.redo.pop();
  if (!snap) return;
  S.undo.push(S.register.snapshot());
  S.register.restore(snap);
  registerChanged();
}

function adoptRegister(reg: Register, base: string, dirty: boolean): void {
  S.register = reg;
  S.regBase = base;
  S.regDirty = dirty;
  S.undo = [];
  S.redo = [];
  S.selected = null;
  S.hover = null;
  rebuildRisers();
  saveRegisterLocal();
  emit('render', 'panels', 'rail');
}

export async function importRegister(file?: File | null): Promise<void> {
  file ??= await pickFile('.csv,.xlsx,.txt');
  if (!file) return;
  try {
    const reg = /\.xlsx$/i.test(file.name)
      ? Register.fromXlsx(new Uint8Array(await file.arrayBuffer()))
      : Register.fromCsv(await file.text());
    adoptRegister(reg, S.regBase, true);
    toast(`Loaded ${reg.rows.length} rows from ${file.name}` + (S.badRows ? ` (${S.badRows} without a usable level/x/y)` : ''));
  } catch (err: any) {
    toast(`Could not read ${file.name}: ${err.message}`);
  }
}

export function exportCsv(): Promise<void> {
  // BOM so Excel opens UTF-8 correctly
  return saveFile('register.csv', '﻿' + S.register.toCsv(), 'text/csv');
}

export function exportXlsx(): Promise<void> {
  return saveFile('register.xlsx', S.register.toXlsx() as BlobPart, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

export async function revertRegister(): Promise<void> {
  if (!confirm('Discard local register edits and reload register.csv from the project folder?')) return;
  const text = await readText('register.csv');
  if (text == null) return toast('Unable to read register.csv. Local edits kept. Check the project and try again.');
  try {
    adoptRegister(Register.fromCsv(text), hash(text), false);
  } catch {
    return toast('Invalid register.csv. Local edits kept.');
  }
  store.remove('register');
  toast('Register reloaded from the project folder');
}

// ---------------------------------------------------------------- alignment
/** Keep the alignment target on a visible sheet of the focus level. */
export function pickAlignSheet(): void {
  const here = sheetsAt(S.focus);
  if (!here.some((s) => s.id === S.alignSheet)) S.alignSheet = here[0]?.id ?? null;
  S.alignSlot = Math.max(0, pointsOf(S.alignSheet ?? '').findIndex((p) => !p));
}

function alignLocked(id: string): boolean {
  const sh = sheetById(id);
  return !!sh && levelLocked(S.levels.indexOf(sh.level));
}

function alignChanged(): void {
  S.alignDirty = true;
  saveAlignmentLocal();
  emit('render', 'align', 'status');
}

export function setAlignPoint(building: Pt): void {
  const id = S.alignSheet;
  if (!id || alignLocked(id)) return;
  pushAlignUndo();
  const p = apply(invert(alignMat(id)), building);
  const al = { ...getAlign(id), points: pointsOf(id) };
  al.points[S.alignSlot] = p;
  S.alignment.sheets[id] = al;
  if (id !== referenceId()) fitSheet(id);
  const free = pointsOf(id).findIndex((q) => !q);
  S.alignSlot = free >= 0 ? free : (S.alignSlot + 1) % POINT_SLOTS;
  alignChanged();
}

export function clearAlignPoints(): void {
  const id = S.alignSheet;
  if (!id || alignLocked(id)) return;
  pushAlignUndo();
  S.alignment.sheets[id] = { ...getAlign(id), points: [] };
  S.alignSlot = 0;
  alignChanged();
}

export function refit(all: boolean): void {
  const ids = all ? S.project.sheets.map((s) => s.id) : S.alignSheet ? [S.alignSheet] : [];
  let n = 0;
  pushAlignUndo();
  for (const id of ids) {
    const sh = sheetById(id)!;
    if (levelSettings(S.levels.indexOf(sh.level))?.locked) continue;
    if (fitSheet(id)) n++;
  }
  toast(n ? `Refitted ${n} sheet${n > 1 ? 's' : ''} from control points` : 'Nothing to fit: sheets need points that also exist on the reference sheet');
  alignChanged();
}

export function nudge(dx: number, dy: number): void {
  const id = S.alignSheet;
  if (!id || alignLocked(id)) return;
  pushAlignUndo('nudge');
  const al = getAlign(id);
  setAlign(id, { ...al, tx: al.tx + dx, ty: al.ty + dy });
  alignChanged();
}

export function nudgeRotScale(dRot: number, kScale: number): void {
  const id = S.alignSheet;
  if (!id || alignLocked(id)) return;
  pushAlignUndo('turn');
  const centre = renderer.toBuilding(renderer.width / 2, renderer.height / 2);
  setAlign(id, adjustAbout(getAlign(id), centre, dRot, kScale));
  alignChanged();
}

export function resetAlign(): void {
  const id = S.alignSheet;
  if (!id || alignLocked(id)) return;
  pushAlignUndo();
  setAlign(id, { scale: 1, rotation: 0, tx: 0, ty: 0, points: pointsOf(id) });
  alignChanged();
}

/** Gives the other sheets of this level (all sheet sets) the same transform as the current sheet. */
export function copyAlignToLevel(): void {
  const src = sheetById(S.alignSheet);
  if (!src || alignLocked(src.id)) return;
  const { scale, rotation, tx, ty } = getAlign(src.id);
  const ref = referenceId();
  const others = S.project.sheets.filter((s) => s.level === src.level && s.id !== src.id && s.id !== ref);
  pushAlignUndo();
  for (const o of others) setAlign(o.id, { scale, rotation, tx, ty });
  alignChanged();
  toast(others.length ? `Copied to ${others.map((o) => o.id).join(', ')} – turn those sheet sets on to check them` : 'No other sheets on this level');
}

export function setReference(): void {
  if (!S.alignSheet) return;
  pushAlignUndo();
  S.alignment.reference = S.alignSheet;
  alignChanged();
  toast(`${S.alignSheet} is now the reference sheet`);
}

/** Ctrl+Z / Ctrl+Y in alignment mode: back and forward through alignment changes. */
export function alignUndoStep(redo = false): void {
  if (!(redo ? redoAlign() : undoAlign())) {
    toast(redo ? 'Nothing to redo' : 'No alignment change to undo');
    return;
  }
  if (S.mode === 'align') pickAlignSheet();
  emit('render', 'align', 'status', 'panels');
}

// ---- dragging the sheet itself (Alt+drag, or a plain drag with "Drag moves sheet" on)
let dragFrom: { id: string; al: ReturnType<typeof getAlign>; x: number; y: number; pivot: Pt; a0: number } | null = null;

/** Starts moving (or, with turn, rotating about the view centre) the sheet being aligned. Returns false if it cannot. */
export function sheetDragStart(building: Pt): boolean {
  const id = S.alignSheet;
  if (!id || alignLocked(id)) return false;
  if (id === referenceId() && S.project.sheets.length > 1 && !confirmedRefMove) {
    toast('This is the reference sheet: the others are aligned to it. Drag again to move it anyway.');
    confirmedRefMove = true;
    return false;
  }
  pushAlignUndo();
  const pivot = renderer.toBuilding(renderer.width / 2, renderer.height / 2);
  dragFrom = { id, al: { ...getAlign(id) }, x: building[0], y: building[1], pivot, a0: Math.atan2(building[1] - pivot[1], building[0] - pivot[0]) };
  return true;
}
let confirmedRefMove = false;

export function sheetDragTo(building: Pt, turn: boolean): void {
  const d = dragFrom;
  if (!d) return;
  const pts = pointsOf(d.id);
  if (turn) {
    const a = Math.atan2(building[1] - d.pivot[1], building[0] - d.pivot[0]);
    setAlign(d.id, { ...adjustAbout(d.al, d.pivot, ((a - d.a0) * 180) / Math.PI, 1), points: pts });
  } else setAlign(d.id, { ...d.al, tx: d.al.tx + building[0] - d.x, ty: d.al.ty + building[1] - d.y, points: pts });
  emit('render', 'status');
}

export function sheetDragEnd(): void {
  if (!dragFrom) return;
  dragFrom = null;
  alignChanged();
}

/** Sets scale / rotation / offset of the sheet being aligned from typed values. */
export function setAlignValues(v: Partial<{ scale: number; rotation: number; tx: number; ty: number }>): void {
  const id = S.alignSheet;
  if (!id || alignLocked(id)) return;
  const al = getAlign(id);
  const next = { ...al, ...v };
  if (![next.scale, next.rotation, next.tx, next.ty].every(Number.isFinite) || next.scale <= 0) return;
  pushAlignUndo();
  setAlign(id, next);
  alignChanged();
}

interface AlignPrefs {
  colours: boolean;
  snap: boolean;
  drag: boolean;
}
export function loadAlignPrefs(): void {
  const p = store.get<AlignPrefs>('alignPrefs');
  if (!p) return;
  S.alignColours = p.colours ?? true;
  S.alignSnap = p.snap ?? true;
  S.alignDrag = p.drag ?? false;
}
export function setAlignPref(k: 'alignColours' | 'alignSnap' | 'alignDrag', v: boolean): void {
  S[k] = v;
  if (k === 'alignSnap' && !v) S.alignHover = null;
  store.set('alignPrefs', { colours: S.alignColours, snap: S.alignSnap, drag: S.alignDrag });
  emit('render', 'align', 'status');
}

/** The sheet shown underneath in alignment mode (null: the reference sheet). */
export function setAlignCompare(id: string | null): void {
  S.alignCompare = id && id !== referenceId() ? id : null;
  emit('render', 'align');
}

/** Moves the view to control point k of the sheet being aligned. */
export function gotoAlignPoint(k: number): void {
  const id = S.alignSheet;
  const p = id ? pointsOf(id)[k] : null;
  if (!id || !p) return;
  const b = apply(alignMat(id), p);
  const z = Math.max(S.view.zoom, 1);
  S.view.zoom = z;
  S.view.x = renderer.width / 2 - b[0] * z;
  S.view.y = renderer.height / 2 - b[1] * z;
  saveSettings();
  emit('render', 'status');
}

export function exportAlignment(): Promise<void> {
  return saveFile('alignment.json', JSON.stringify(alignmentForExport(), null, 2) + '\n', 'application/json');
}

export function parseAlignment(text: string | null): AlignmentFile {
  const out = emptyAlignment();
  if (!text) return out;
  const j = JSON.parse(text);
  out.reference = typeof j.reference === 'string' ? j.reference : null;
  if (typeof j.generatedBy === 'string') out.generatedBy = j.generatedBy;
  for (const [id, a] of Object.entries<any>(j.sheets ?? {})) {
    if (![a.scale, a.rotation, a.tx, a.ty].every(Number.isFinite) || a.scale <= 0) continue;
    out.sheets[id] = { scale: a.scale, rotation: a.rotation, tx: a.tx, ty: a.ty, points: Array.isArray(a.points) ? a.points : undefined };
    // evidence of an automatic alignment (tools/auto-align.mjs); setAlign drops it on a manual change
    const au = a.auto;
    if (au && typeof au === 'object') {
      const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
      // tools/auto-align.mjs writes votes / ratio; the viewer writes lines / nextBest
      const lines = n(au.lines) || n(au.votes);
      const nextBest = n(au.nextBest) || (n(au.ratio) > 0 ? Math.round(lines / n(au.ratio)) : 0);
      out.sheets[id].auto = { method: typeof au.method === 'string' ? au.method : '', lines, nextBest, spreadPx: n(au.spreadPx), ...(typeof au.against === 'string' ? { against: au.against } : {}) };
    }
  }
  return out;
}

export async function importAlignment(): Promise<void> {
  const file = await pickFile('.json');
  if (!file) return;
  try {
    const next = parseAlignment(await file.text());
    pushAlignUndo();
    S.alignment = next;
    alignChanged();
    emit('panels');
    toast(`Loaded alignment for ${Object.keys(S.alignment.sheets).length} sheets`);
  } catch (err: any) {
    toast(`Could not read ${file.name}: ${err.message}`);
  }
}

const early = new Map<string, Promise<string | null>>();
/** Starts reading project files at once, so start-up waits for one round trip instead of one per file. */
export function prefetchText(names: string[]): void {
  // index.html has asked for them already, before this script loaded: those answers are used
  const pre = (window as { __early?: { base: string; files: Record<string, Promise<string | null>> } }).__early;
  for (const n of names) {
    if (early.has(n)) continue;
    const got = pre && pre.base === S.base ? pre.files[n] : undefined;
    early.set(n, got ? got.then((t) => (t != null && /^\s*<!doctype html/i.test(t) ? null : t)) : readText(n));
  }
  if (pre) pre.files = {};
}

export function fetchText(name: string): Promise<string | null> {
  const p = early.get(name);
  if (p) {
    early.delete(name); // used once: later reads (reload, revert) go to the server again
    return p;
  }
  return readText(name);
}

async function readText(name: string): Promise<string | null> {
  try {
    const res = await fetch(S.base + name, { cache: 'no-store' });
    if (!res.ok) return null;
    const text = await res.text();
    // a dev server may answer a missing file with its index page
    return /^\s*<!doctype html/i.test(text) ? null : text;
  } catch {
    return null;
  }
}
