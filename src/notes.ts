// Bookmarks (saved views) and comments (notes pinned to a point on a level).
// Model, notes.json persistence and the pin glyphs; the side panel is in notesUi.ts.
import * as A from './actions.ts';
import { S, emit, hash, levelOpacity, levelSettings, levelTint, saveSettings, sheetShown, sheetUnder, store, toast } from './state.ts';
import type { Pt } from './types.ts';
import { view3dOn } from './view3d.ts';

export interface Bookmark {
  id: string;
  name: string;
  /** focus level name, e.g. "L3" */
  level: string;
  /** S.view when it was saved: building px -> screen px is p * zoom + (x, y) */
  view: { zoom: number; x: number; y: number };
  /** building coordinates at the centre of the window, used when the window size differs */
  centre: Pt;
  /** window size (CSS px) the view was saved at */
  viewport: [number, number];
  /** active sheet sets */
  sets: string[];
  /** ghost settings, if they were saved with the view */
  /** `depth` is the floors below the focus (and, in files written before the window had two sides, also above); `above` the floors above; `picked` exact picked floor indices */
  ghosts?: { on: boolean; depth: number; above?: number; picked?: number[]; pickedNames?: string[]; opacity: number };
  created: string;
}

export interface Comment {
  id: string;
  level: string;
  /** the drawing it was pinned on: the pin shows while that drawing's stack is shown (none: on every stack, as pins made before this were) */
  sheet?: string;
  /** building coordinates */
  x: number;
  y: number;
  text: string;
  created: string;
  resolved?: boolean;
}

export interface NotesFile {
  version: 1;
  units: string;
  bookmarks: Bookmark[];
  comments: Comment[];
}

/** What the plan is drawn on; the Renderer fits. */
export interface ViewPort {
  readonly width: number;
  readonly height: number;
  toScreen(p: Pt): Pt;
  toBuilding(sx: number, sy: number): Pt;
}

export const N = {
  bookmarks: [] as Bookmark[],
  comments: [] as Comment[],
  dirty: false,
  base: '',
  /** selected comment id */
  selected: null as string | null,
  /** hovered comment id */
  hover: null as string | null,
  /** the next click on the plan drops a comment pin */
  placing: false,
  /** a view captured with B that is waiting for its name */
  pending: null as Bookmark | null,
  /** put the keyboard focus in the comment text box at the next panel render */
  focusText: false,
};

let port: ViewPort | null = null;
export function bindPort(p: ViewPort): void {
  port = p;
}

const subs = new Set<() => void>();
export function onNotes(fn: () => void): void {
  subs.add(fn);
}
/** Redraw the plan and the notes panel. */
export function notesChanged(): void {
  emit('render');
  subs.forEach((fn) => fn());
}

// ---------------------------------------------------------------- file format
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);

export function newId(prefix: string, taken: Iterable<{ id: string }> = []): string {
  const used = new Set([...taken].map((t) => t.id));
  for (;;) {
    const id = `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 46656).toString(36).padStart(3, '0')}`;
    if (!used.has(id)) return id;
  }
}

/** Reads notes.json text. Entries that cannot be used are dropped; a missing file gives empty lists. */
export function parseNotes(text: string | null, units = ''): NotesFile {
  const out: NotesFile = { version: 1, units, bookmarks: [], comments: [] };
  if (!text || !text.trim()) return out;
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== 'object') throw new Error('not a notes file');
  // a markups.json saved by the viewer carries the bookmarks and comments under "notes"
  const j = raw.notes && typeof raw.notes === 'object' ? raw.notes : raw;
  const ids = new Set<string>();
  const idOf = (raw: unknown, prefix: string): string => {
    let id = str(raw).trim();
    if (!id || ids.has(id)) id = newId(prefix, [...ids].map((i) => ({ id: i })));
    ids.add(id);
    return id;
  };
  for (const b of Array.isArray(j.bookmarks) ? j.bookmarks : []) {
    const v = b?.view;
    if (!b || !v || !fin(v.zoom) || !fin(v.x) || !fin(v.y) || v.zoom <= 0) continue;
    const vp: [number, number] = Array.isArray(b.viewport) && fin(b.viewport[0]) && fin(b.viewport[1]) ? [b.viewport[0], b.viewport[1]] : [0, 0];
    const centre: Pt = Array.isArray(b.centre) && fin(b.centre[0]) && fin(b.centre[1])
      ? [b.centre[0], b.centre[1]]
      : [(vp[0] / 2 - v.x) / v.zoom, (vp[1] / 2 - v.y) / v.zoom];
    const bm: Bookmark = {
      id: idOf(b.id, 'bm'),
      name: str(b.name, 'Bookmark'),
      level: str(b.level),
      view: { zoom: v.zoom, x: v.x, y: v.y },
      centre,
      viewport: vp,
      sets: Array.isArray(b.sets) ? b.sets.filter((s: unknown) => typeof s === 'string') : [],
      created: str(b.created),
    };
    const g = b.ghosts;
    if (g && fin(g.depth) && fin(g.opacity)) {
      const picked = Array.isArray(g.picked) ? g.picked.filter((v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0) : undefined;
      const pickedNames = Array.isArray(g.pickedNames) && g.pickedNames.every((v: unknown) => typeof v === 'string')
        ? g.pickedNames : picked?.map((i: number) => S.levels?.[i]).filter(Boolean);
      bm.ghosts = { ...(pickedNames?.length ? { pickedNames } : {}), on: g.on !== false, depth: g.depth, ...(fin(g.above) ? { above: g.above } : {}), ...(picked ? { picked } : {}), opacity: g.opacity };
    }
    out.bookmarks.push(bm);
  }
  for (const c of Array.isArray(j.comments) ? j.comments : []) {
    if (!c || !fin(c.x) || !fin(c.y)) continue;
    const cm: Comment = { id: idOf(c.id, 'c'), level: str(c.level), x: c.x, y: c.y, text: str(c.text), created: str(c.created) };
    if (c.resolved === true) cm.resolved = true;
    if (str(c.sheet)) cm.sheet = str(c.sheet);
    out.comments.push(cm);
  }
  return out;
}

export function serializeNotes(n: { bookmarks: Bookmark[]; comments: Comment[] }, units: string): string {
  const file: NotesFile = { version: 1, units, bookmarks: n.bookmarks, comments: n.comments };
  return JSON.stringify(file, null, 2) + '\n';
}

// ---------------------------------------------------------------- persistence
interface Local {
  base: string;
  data: string;
  dirty: boolean;
}
const units = () => `px at ${S.project.dpi} dpi`;

export function saveNotesLocal(): void {
  store.set('notes', { base: N.base, data: serializeNotes(N, units()), dirty: N.dirty });
}

function adopt(file: NotesFile, dirty: boolean): void {
  N.bookmarks = file.bookmarks;
  N.comments = file.comments;
  N.dirty = dirty;
  N.selected = N.hover = N.pending = null;
  N.placing = false;
}

/**
 * Loads notes.json of the project (it may not exist), or newer local edits made on
 * top of that same file. Returns true if older unsaved local edits were set aside.
 */
export async function loadNotes(): Promise<boolean> {
  const text = await A.fetchText('notes.json');
  N.base = hash(text ?? '');
  const local = store.get<Local>('notes');
  if (text == null && local?.dirty) N.base = local.base;
  let stale = false;
  try {
    if (local && local.base === N.base) adopt(parseNotes(local.data, units()), local.dirty);
    else {
      adopt(parseNotes(text, units()), false);
      if (local?.dirty) {
        store.set('notes.previous', local);
        stale = true;
      }
    }
  } catch {
    adopt(parseNotes(null, units()), false);
    toast('notes.json could not be read; starting with no bookmarks or comments');
  }
  return stale;
}

function touched(): void {
  N.dirty = true;
  saveNotesLocal();
  notesChanged();
}

export function exportNotes(): Promise<void> {
  return A.saveFile('notes.json', serializeNotes(N, units()), 'application/json');
}

/** The bookmarks and comments, for a markups.json that carries them too. */
export function notesForFile(): { bookmarks: Bookmark[]; comments: Comment[] } {
  return { bookmarks: N.bookmarks, comments: N.comments };
}

/** Replaces the bookmarks and comments with those of a file the user opened. */
export function adoptNotesFile(parsed: NotesFile): void {
  adopt(parsed, true);
  saveNotesLocal();
  notesChanged();
}

export async function importNotes(file?: File | null): Promise<void> {
  file ??= await A.pickFile('.json');
  if (!file) return;
  try {
    const parsed = parseNotes(await file.text(), units());
    adoptNotesFile(parsed);
    toast(`Loaded ${parsed.bookmarks.length} bookmarks and ${parsed.comments.length} comments from ${file.name}`);
  } catch (err: any) {
    toast(`Could not read ${file.name}: ${err.message}`);
  }
}

export async function revertNotes(): Promise<void> {
  if (!confirm('Discard local bookmark and comment edits and reload notes.json from the project folder?')) return;
  const text = await A.fetchText('notes.json');
  if (text == null) return toast('Unable to read notes.json. Local edits kept. Check the project and try again.');
  try {
    adopt(parseNotes(text, units()), false);
  } catch {
    return toast('Invalid notes.json. Local edits kept.');
  }
  N.base = hash(text);
  store.remove('notes');
  notesChanged();
  toast('Bookmarks and comments reloaded from the project folder');
}

// ---------------------------------------------------------------- bookmarks
function captureView(): Bookmark {
  const st = S.settings;
  const w = port?.width ?? 0;
  const h = port?.height ?? 0;
  const bm: Bookmark = {
    id: newId('bm', N.bookmarks),
    name: '',
    level: S.levels[S.focus],
    view: { ...S.view },
    centre: [(w / 2 - S.view.x) / S.view.zoom, (h / 2 - S.view.y) / S.view.zoom],
    viewport: [w, h],
    sets: [...st.activeSets],
    created: new Date().toISOString(),
  };
  if (st.bookmarkGhosts) {
    bm.ghosts = {
      on: st.ghostsOn,
      depth: st.depthBelow,
      above: st.depthAbove,
      ...(st.pickedLevels ? { picked: [...st.pickedLevels], pickedNames: st.pickedLevels.map((i) => S.levels[i]) } : {}),
      opacity: st.ghostOpacity,
    };
  }
  return bm;
}

/** B: capture the current view; the panel then asks for its name. */
export function startBookmark(): void {
  const bm = captureView();
  const n = N.bookmarks.filter((b) => b.level === bm.level).length + 1;
  bm.name = `${bm.level} view ${n}`;
  N.pending = bm;
  notesChanged();
}

export function commitBookmark(name: string): void {
  const bm = N.pending;
  if (!bm) return;
  N.pending = null;
  bm.name = name.trim() || bm.name;
  N.bookmarks.push(bm);
  touched();
  toast(`Bookmark "${bm.name}" saved`);
}

export function cancelBookmark(): void {
  if (!N.pending) return;
  N.pending = null;
  notesChanged();
}

export function renameBookmark(id: string, name: string): void {
  const bm = N.bookmarks.find((b) => b.id === id);
  if (!bm || !name.trim() || bm.name === name.trim()) return notesChanged();
  bm.name = name.trim();
  touched();
}

export function deleteBookmark(id: string): void {
  N.bookmarks = N.bookmarks.filter((b) => b.id !== id);
  touched();
}

export function gotoBookmark(id: string): void {
  const bm = N.bookmarks.find((b) => b.id === id);
  if (!bm) return;
  const st = S.settings;
  const sets = S.project.sets.map((s) => s.id).filter((s) => bm.sets.includes(s));
  if (sets.length) st.activeSets = sets;
  if (bm.ghosts) {
    st.ghostsOn = bm.ghosts.on;
    const side = (v: number) => Math.max(0, Math.min(S.levels.length - 1, Math.round(v)));
    st.depthBelow = side(bm.ghosts.depth);
    st.depthAbove = side(bm.ghosts.above ?? bm.ghosts.depth); // older bookmarks: the same on both sides
    const picked = bm.ghosts.pickedNames?.map((name) => S.levels.indexOf(name)) ?? bm.ghosts.picked;
    st.pickedLevels = picked ? picked.filter((v) => Number.isInteger(v) && v >= 0 && v < S.levels.length) : null;
    st.ghostOpacity = Math.max(0, Math.min(1, bm.ghosts.opacity));
  }
  const w = port?.width ?? 0;
  const h = port?.height ?? 0;
  if (w === bm.viewport[0] && h === bm.viewport[1]) S.view = { ...bm.view };
  else {
    // another window size: keep the zoom and what was in the middle of the window
    S.view = { zoom: bm.view.zoom, x: w / 2 - bm.centre[0] * bm.view.zoom, y: h / 2 - bm.centre[1] * bm.view.zoom };
  }
  const i = S.levels.indexOf(bm.level);
  if (i >= 0) A.setFocus(i);
  else toast(`Bookmark level "${bm.level}" is not a level of this project`);
  if (S.mode === 'align') A.pickAlignSheet();
  saveSettings();
  emit('render', 'panels', 'rail', 'status');
}

// ---------------------------------------------------------------- comments
export function commentById(id: string | null): Comment | undefined {
  return id == null ? undefined : N.comments.find((c) => c.id === id);
}

/** C: the next click on the plan drops a pin (Esc cancels). */
export function togglePlacing(): void {
  if (!N.placing && (S.mode === 'align' || view3dOn())) {
    toast(`Leave ${view3dOn() ? 'the 3D view' : 'alignment mode'} to add a comment`);
    return;
  }
  N.placing = !N.placing;
  if (N.placing) toast(`Click the plan to pin a comment on ${S.levels[S.focus]} – Esc cancels`);
  emit('status');
  notesChanged();
}

export function addComment(p: Pt): Comment {
  const r = (v: number) => Math.round(v * 10) / 10;
  const c: Comment = { id: newId('c', N.comments), level: S.levels[S.focus], x: r(p[0]), y: r(p[1]), text: '', created: new Date().toISOString() };
  const sh = sheetUnder(c.level, p);
  if (sh) c.sheet = sh.id;
  N.comments.push(c);
  N.placing = false;
  N.selected = c.id;
  N.focusText = true;
  emit('status');
  touched();
  return c;
}

export function selectComment(id: string | null, focusText = false): void {
  if (N.selected === id && !focusText) return;
  N.selected = id;
  N.focusText = focusText && id != null;
  notesChanged();
}

/** Text typed in the panel: saved at once; the caller updates what it shows itself. */
export function setCommentText(id: string, text: string): void {
  const c = commentById(id);
  if (!c || c.text === text) return;
  c.text = text;
  N.dirty = true;
  saveNotesLocal();
}

export function setResolved(id: string, resolved: boolean): void {
  const c = commentById(id);
  if (!c) return;
  if (resolved) c.resolved = true;
  else delete c.resolved;
  touched();
}

export function deleteComment(id: string): void {
  N.comments = N.comments.filter((c) => c.id !== id);
  if (N.selected === id) N.selected = null;
  if (N.hover === id) N.hover = null;
  touched();
}

/** Go to the comment's level, centre the view on it and select it. */
export function gotoComment(id: string): void {
  const c = commentById(id);
  if (!c) return;
  if (port) {
    S.view.x = port.width / 2 - c.x * S.view.zoom;
    S.view.y = port.height / 2 - c.y * S.view.zoom;
  }
  N.selected = id;
  // its drawing's stack is switched on, so the pin is seen on the drawing it belongs to
  const sh = S.project.sheets.find((s) => s.id === c.sheet);
  if (sh && !S.settings.activeSets.includes(sh.set)) {
    S.settings.activeSets = S.project.sets.map((s) => s.id).filter((x) => x === sh.set || S.settings.activeSets.includes(x));
    emit('panels', 'rail');
  }
  const i = S.levels.indexOf(c.level);
  if (i >= 0) A.setFocus(i);
  else toast(`Comment level "${c.level}" is not a level of this project`);
  saveSettings();
  emit('status');
  notesChanged();
}

/** Esc: leave placement, then drop the comment selection. Returns true if it did something. */
export function escape(): boolean {
  if (N.placing) {
    N.placing = false;
    emit('status');
    notesChanged();
    return true;
  }
  if (N.pending) {
    cancelBookmark();
    return true;
  }
  if (N.selected != null) {
    selectComment(null);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- pins on the plan
// The glyph is a small speech bubble whose tail ends on the pinned point.
const BW = 19;
const BH = 14;
const TAIL = 7;

interface PinHit {
  id: string;
  /** centre of the bubble, CSS px */
  x: number;
  y: number;
  focus: boolean;
}
let pinHits: PinHit[] = [];

function bubblePath(ctx: CanvasRenderingContext2D, x: number, y: number, k = 1): void {
  const w = BW * k, h = BH * k, t = TAIL * k, r = 3.5 * k;
  const l = x - 4 * k; // the tail leaves the bubble near its left end
  const b = y - t;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(l + 3 * k, b);
  ctx.lineTo(l + r, b);
  ctx.arcTo(l, b, l, b - r, r);
  ctx.lineTo(l, b - h + r);
  ctx.arcTo(l, b - h, l + r, b - h, r);
  ctx.lineTo(l + w - r, b - h);
  ctx.arcTo(l + w, b - h, l + w, b - h + r, r);
  ctx.lineTo(l + w, b - r);
  ctx.arcTo(l + w, b, l + w - r, b, r);
  ctx.lineTo(l + 10 * k, b);
  ctx.closePath();
}

/** Which comments are drawn, and how strongly. Other levels show only while they are visible ghosts. */
function pinAlpha(c: Comment, focus: number): number {
  const st = S.settings;
  if (!st.commentPins && c.id !== N.selected) return 0;
  if (c.resolved && !st.resolvedPins && c.id !== N.selected) return 0;
  if (!sheetShown(c.sheet) && c.id !== N.selected) return 0;
  const i = S.levels.indexOf(c.level);
  if (i < 0) return 0;
  if (i === focus) return levelSettings(i).visible ? 1 : 0;
  const a = levelOpacity(i);
  return a < 0.02 ? 0 : Math.max(0.22, Math.min(0.5, a * 1.2));
}

/** Called by the renderer after the riser markers, with the context in CSS px. */
export function drawPins(ctx: CanvasRenderingContext2D, view: ViewPort): void {
  pinHits = [];
  if (!N.comments.length) return;
  const focus = Math.round(S.focusPos);
  const items = N.comments
    .map((c) => ({ c, a: pinAlpha(c, focus), onFocus: S.levels.indexOf(c.level) === focus }))
    .filter((it) => it.a > 0)
    .sort((p, q) => Number(p.onFocus) - Number(q.onFocus) || Number(p.c.id === N.selected) - Number(q.c.id === N.selected));
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.setLineDash([]);
  for (const { c, a, onFocus } of items) {
    const [x, y] = view.toScreen([c.x, c.y]);
    if (x < -40 || y < -10 || x > view.width + 30 || y > view.height + 40) continue;
    const selected = c.id === N.selected;
    const k = c.id === N.hover || selected ? 1.15 : 1;
    ctx.globalAlpha = a;
    if (selected) {
      // ring on the pinned point itself
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 212, 59, 0.45)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#111111';
      ctx.stroke();
    }
    bubblePath(ctx, x, y, k);
    ctx.lineWidth = 4.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    if (onFocus) {
      ctx.fillStyle = c.resolved ? '#e9ecef' : '#ffd43b';
      ctx.fill();
      ctx.lineWidth = selected ? 2.4 : 1.7;
      ctx.strokeStyle = c.resolved ? '#868e96' : '#1d2127';
    } else {
      // another level: outline only, in that level's tint
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.fill();
      ctx.lineWidth = 1.7;
      ctx.strokeStyle = levelTint(S.levels.indexOf(c.level));
    }
    ctx.stroke();
    const cx = x - 4 * k + (BW * k) / 2;
    const cy = y - TAIL * k - (BH * k) / 2;
    ctx.beginPath();
    if (c.resolved) {
      // a tick instead of the three "writing" dots
      ctx.moveTo(cx - 4 * k, cy);
      ctx.lineTo(cx - 1 * k, cy + 3 * k);
      ctx.lineTo(cx + 4.5 * k, cy - 3 * k);
      ctx.lineWidth = 1.8;
      ctx.stroke();
    } else {
      for (const dx of [-4.5, 0, 4.5]) {
        ctx.moveTo(cx + dx * k + 1.2, cy);
        ctx.arc(cx + dx * k, cy, 1.2, 0, Math.PI * 2);
      }
      ctx.fillStyle = ctx.strokeStyle;
      ctx.fill();
    }
    pinHits.push({ id: c.id, x: cx, y: cy, focus: onFocus });
  }
  ctx.restore();
}

/** Comment pin under a point (CSS px); focus-level pins win. */
export function hitPin(sx: number, sy: number): string | null {
  if (S.mode === 'align' || view3dOn()) return null; // no pins are drawn there
  let best: string | null = null;
  let bestD = Infinity;
  for (const h of pinHits) {
    const dx = Math.abs(h.x - sx);
    const dy = Math.abs(h.y - sy);
    // the bubble, a little generous, plus its tail below
    if (dx > BW / 2 + 4 || dy > BH / 2 + TAIL + 3) continue;
    const d = Math.hypot(dx, dy) + (h.focus ? 0 : 6);
    if (d < bestD) {
      best = h.id;
      bestD = d;
    }
  }
  return best;
}

/**
 * A plain click on the plan. Returns true if the notes used it: dropping a pin in
 * placement mode (any mode), or selecting a pin while browsing. In Edit and Align
 * mode clicks are otherwise left alone.
 */
export function planClick(sx: number, sy: number, shift = false): boolean {
  if (view3dOn()) return false; // the 3D view has its own clicks
  if (N.placing) {
    if (!port) return false;
    addComment(port.toBuilding(sx, sy));
    return true;
  }
  if (S.mode !== 'view' || shift) return false;
  const id = hitPin(sx, sy);
  if (id) {
    selectComment(id === N.selected ? null : id);
    return true;
  }
  if (N.selected != null) selectComment(null);
  return false;
}
