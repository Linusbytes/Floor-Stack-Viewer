// Markup state: the list, selection, the active tool, undo/redo, view preferences
// and persistence (this browser + markups.json in the project folder / saved by
// the user). Geometry lives in model.ts; drawing in draw.ts; input in tools.ts.
import { apply } from '../affine.ts';
import { S, alignMat, emit, getAlign, hash, levelOpacity, levelSettings, sheetById, sheetShown, sheetUnder, store, toast } from '../state.ts';
import { idb } from '../local/db.ts';
import type { Pt, SheetInfo } from '../types.ts';
import {
  CLOSED_TYPES,
  FILLABLE_TYPES,
  MARKUP_TYPES,
  MEASURE_TYPES,
  TEXT_TYPES,
  TOOL_NAMES,
  bbox,
  cloneMarkup,
  measureValue,
  mmPerSheetPx,
  newName,
  normaliseStyle,
  nowIso,
  parseMarkupFile,
  serializeMarkups,
  shadeDefaults,
  toolDefaults,
  type Markup,
  type MarkupFile,
  type MarkupStyle,
  type MarkupType,
} from './model.ts';

export type Tool = MarkupType | 'eraser' | 'calibrate';

export interface MarkupPrefs {
  author: string;
  /** markups of other levels: never, or faded while their level is a visible ghost */
  scope: 'level' | 'depth';
  /** all comments shown (false = hidden; the selected one still shows) */
  showAll: boolean;
  hiddenAuthors: string[];
  /** "Set as default" styles per tool */
  defaults: Partial<Record<MarkupType, MarkupStyle>>;
  customStamps: string[];
  stamp: string;
  discipline: string;
  /** snap measurements to the drawing's linework */
  snap: boolean;
  /** Area tool: measure (m² label) or shade (a plain filled polygon that only demarcates) */
  areaMode?: 'measure' | 'shade';
  /** "Set as default" style of the shade */
  shadeStyle?: MarkupStyle;
}

const PREFS_DEFAULT: MarkupPrefs = {
  author: '',
  scope: 'depth',
  showAll: true,
  hiddenAuthors: [],
  defaults: {},
  customStamps: [],
  stamp: 'APPROVED',
  discipline: 'ACMV',
  snap: true,
};

export const MK = {
  list: [] as Markup[],
  calibration: {} as Record<string, number>,
  base: '',
  dirty: false,
  prefs: { ...PREFS_DEFAULT } as MarkupPrefs,
  selected: [] as string[],
  hover: null as string | null,
  tool: null as Tool | null,
  /** style the active tool draws with (its default, changed in the properties bar) */
  toolStyle: null as MarkupStyle | null,
  undo: [] as UndoEntry[],
  redo: [] as UndoEntry[],
  /**
   * Counts every change the drawing cache cannot follow by itself: markups added by a file, deleted,
   * reordered, undone. Edits of known markups go through `hot` instead and leave it alone.
   */
  rev: 0,
  /**
   * Markups being edited (dragged, restyled, just drawn). The plan keeps every other markup as a
   * ready-made picture and draws only these afresh each frame (draw.ts); settle() empties it.
   */
  hot: new Set<string>(),
  hotRev: 0,
  /** counts the edits of known markups (touched with ids) */
  editRev: 0,
  clip: [] as Markup[],
  /** copied formatting (Ctrl+Alt+C / format painter) */
  styleClip: null as MarkupStyle | null,
  /** format painter on: a click on a markup gives it styleClip */
  painter: false,
  /** markup flashing after a jump */
  flash: null as null | { id: string; until: number },
};

// ---------------------------------------------------------------- change notification
const subs = new Set<() => void>();
export function onMarkups(fn: () => void): void {
  subs.add(fn);
}
// Panels (comments, issues, search, ribbon) and the local save are rebuilt at most once per frame, so a
// slider drag, an eraser stroke or a burst of edits does not redo them for every input event.
const raf: ((cb: () => void) => unknown) | null = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null;
let panelsDue = false;
/** Redraw the plan and every markup panel. */
export function markupsChanged(): void {
  emit('render', 'status');
  if (!raf) return subs.forEach((fn) => fn());
  if (panelsDue) return;
  panelsDue = true;
  raf(() => {
    panelsDue = false;
    subs.forEach((fn) => fn());
  });
}

// ---------------------------------------------------------------- persistence
interface Local {
  base: string;
  data: string;
  dirty: boolean;
}
const units = () => `px at ${S.project.dpi} dpi (stack)`;

function serialize(): string {
  return serializeMarkups({ units: units(), project: S.project.name, markups: MK.list, calibration: MK.calibration });
}

// Saved to the browser one markup at a time (IndexedDB): an edit writes the markups it touched, not the
// whole list, so saving costs the same with ten markups as with ten thousand. (The whole list as one
// string in localStorage, as before, took tens of ms per edit at a few thousand markups and stopped
// fitting at all near 5 MB.) Without IndexedDB (tests, a locked-down browser) the old way is used.
const useDb = idb.available && typeof requestAnimationFrame === 'function';
const dbKey = (s: string) => `${S.project?.name ?? ''}/${s}`;
interface Meta {
  base: string;
  dirty: boolean;
  calibration: Record<string, number>;
  /** ids in drawing order */
  order: string[];
}
/** ids whose record in the browser is out of date; null = all of them */
let unsaved: Set<string> | null = new Set();
/** ids that have a record in the browser */
let stored = new Set<string>();

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saving = 0;
export async function saveNow(): Promise<boolean> {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  if (!useDb) {
    return store.set('markups', { base: MK.base, data: serialize(), dirty: MK.dirty } satisfies Local);
  }
  const all = unsaved === null || saving > 0;
  const want = unsaved;
  unsaved = new Set();
  const now = new Set<string>();
  const puts: [string, unknown][] = [];
  for (const m of MK.list) {
    now.add(m.id);
    if (all || want!.has(m.id) || !stored.has(m.id)) puts.push([dbKey('m/' + m.id), m]);
  }
  const dels: string[] = [];
  for (const id of stored) if (!now.has(id)) dels.push(dbKey('m/' + id));
  const meta: Meta = { base: MK.base, dirty: MK.dirty, calibration: MK.calibration, order: MK.list.map((m) => m.id) };
  puts.push([dbKey('meta'), meta]);
  saving++;
  try {
    await idb.batch('markups', puts, dels);
    stored = now;
    store.remove('markups');
    return true;
  } catch {
    unsaved = null;
    return store.set('markups', { base: MK.base, data: serialize(), dirty: MK.dirty } satisfies Local);
  } finally {
    saving--;
  }
}
/** Saves the markups to the browser (debounced while edits stream in; flushed when the page is hidden). */
export function saveLocal(): void {
  if (!raf) return void saveNow();
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 300);
}
if (typeof addEventListener === 'function') {
  addEventListener('pagehide', () => saveTimer && saveNow());
  addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && saveTimer && saveNow());
}

/** What this browser holds for the project: the markups it saved, as the text of a markups.json. */
async function readLocal(): Promise<Local | null> {
  // in localStorage: saved by an earlier version, or while the database could not be written (so newer than it)
  const old = store.get<Local>('markups');
  if (!useDb) return old;
  if (!old) try {
    const meta = await idb.get<Meta>('markups', dbKey('meta'));
    if (meta) {
      const rows = await idb.all<Markup>('markups', dbKey('m/'));
      const by = new Map(rows.map((m) => [m.id, m]));
      const list = meta.order.map((id) => by.get(id)).filter((m): m is Markup => !!m);
      stored = new Set(rows.map((m) => m.id));
      return { base: meta.base, dirty: meta.dirty, data: serializeMarkups({ units: units(), project: S.project.name, markups: list, calibration: meta.calibration }) };
    }
  } catch { /* storage blocked: fall through to what localStorage has */ }
  if (old) {
    // moved over; the old copy goes when the new one has been written (saveNow)
    setTimeout(() => {
      unsaved = null;
      saveNow();
    }, 2000);
  }
  return old;
}
export function savePrefs(): void {
  store.set('markupPrefs', MK.prefs);
}

/** Loads markups.json of the project (may not exist), or newer local edits on top of the same file. */
export async function loadMarkups(fetchText: (name: string) => Promise<string | null>): Promise<boolean> {
  MK.prefs = { ...PREFS_DEFAULT, ...(store.get<MarkupPrefs>('markupPrefs') ?? {}) };
  const text = await fetchText('markups.json');
  MK.base = hash(text ?? '');
  const local = await readLocal();
  if (text == null && local?.dirty) MK.base = local.base;
  let stale = false;
  try {
    if (local && local.base === MK.base) adopt(local.data, local.dirty);
    else {
      adopt(text, false);
      if (local?.dirty) {
        if (useDb) void idb.put('markups', dbKey('previous'), local).catch(() => {});
        else store.set('markups.previous', local);
        unsaved = null;
        stale = true;
      }
    }
  } catch {
    adopt(null, false);
    toast('markups.json could not be read; starting with no markups');
  }
  return stale;
}

function adopt(text: string | null, dirty: boolean): void {
  applyReview(parseMarkupFile(text, units(), S.project.name), dirty);
  MK.undo = [];
  MK.redo = [];
}

function applyReview(f: MarkupFile, dirty: boolean): void {
  MK.list = f.markups;
  MK.calibration = f.calibration;
  MK.dirty = dirty;
  MK.selected = [];
  MK.hover = null;
  MK.hot.clear();
  MK.rev++;
  unsaved = null;
}

/** The markups (and calibrations) as a markups.json file. */
export function markupFileText(): string {
  return serialize();
}

/** Validate before replacing any part of a review. A calibration-only file leaves the drawing intact. */
export function openMarkupFile(text: string, swapNotes?: () => void): number {
  const raw = JSON.parse(text);
  const f = parseMarkupFile(text, units(), S.project.name);
  if (raw.markups != null && (!Array.isArray(raw.markups) || raw.markups.length !== f.markups.length))
    throw new Error('Invalid markup records. The current review was preserved.');
  for (const [i, m] of f.markups.entries()) {
    const rec = raw.markups[i];
    const min = m.type === 'note' ? 1 : m.type === 'callout' ? 4 : CLOSED_TYPES.includes(m.type) ? 3 : 2;
    const invalid = m.type === 'ink'
      ? m.inks?.length !== rec.inks?.length || m.inks?.some((stroke, j) => stroke.length !== rec.inks[j]?.length)
      : m.pts.length < min || m.pts.length !== rec.pts?.length;
    if (invalid) throw new Error('Invalid geometry in markup ' + (i + 1));
  }
  if (raw.calibration != null && (typeof raw.calibration !== 'object' || Array.isArray(raw.calibration) ||
      Object.keys(raw.calibration).length !== Object.keys(f.calibration).length))
    throw new Error('Invalid calibration data');
  if (!f.markups.length && !Object.keys(f.calibration).length && !swapNotes) return 0;
  const before = beginEdit(f.markups.length ? undefined : []);
  if (swapNotes) before.swapNotes = swapNotes;
  pushUndo(before);
  if (f.markups.length) applyReview(f, true);
  else MK.calibration = { ...MK.calibration, ...f.calibration };
  swapNotes?.();
  touched();
  return f.markups.length;
}

// ---------------------------------------------------------------- undo
// One step back holds the markups the step changed (as they were) and the drawing order, not a copy of
// every markup: a copy of everything per edit took tens of ms and megabytes at a few thousand markups.
export interface UndoEntry {
  /** Exchanges the live notes with the previous snapshot for a combined file import. */
  swapNotes?: () => void;
  /** every id, in drawing order, as it was */
  order: string[];
  /** the markups that differ from now, as they were (also those that have since been deleted) */
  items: Map<string, Markup>;
  cal: Record<string, number>;
}
let orderOf: { list: Markup[]; n: number; ids: string[] } | null = null;
function orderNow(): string[] {
  // shared between steps while the list is the same (add and delete make a new one)
  if (!orderOf || orderOf.list !== MK.list || orderOf.n !== MK.list.length) orderOf = { list: MK.list, n: MK.list.length, ids: MK.list.map((m) => m.id) };
  return orderOf.ids;
}
const copyOf = (m: Markup): Markup => JSON.parse(JSON.stringify(m));

/**
 * The state before an edit, to hand to pushUndo once the edit is made. `ids`: the markups the edit
 * will change (none for an edit that only adds or reorders); left out, every markup is kept.
 */
export function beginEdit(ids?: string[]): UndoEntry {
  const items = new Map<string, Markup>();
  if (ids) for (const id of ids) {
    const m = byId(id);
    if (m) items.set(id, copyOf(m));
  }
  else for (const m of MK.list) items.set(m.id, copyOf(m));
  return { order: orderNow(), items, cal: { ...MK.calibration } };
}
/** As beginEdit, for markups about to be removed: they are kept as they are (nothing else holds them afterwards). */
export function beginRemove(ms: Markup[]): UndoEntry {
  return { order: orderNow(), items: new Map(ms.map((m) => [m.id, m])), cal: { ...MK.calibration } };
}
function restore(e: UndoEntry): UndoEntry {
  const cur = new Map(MK.list.map((m) => [m.id, m]));
  const was = new Set(e.order);
  // the way back: what this step is about to replace or remove
  const back: UndoEntry = { order: orderNow(), items: new Map(), cal: MK.calibration };
  if (e.swapNotes) {
    back.swapNotes = e.swapNotes;
    e.swapNotes();
  }
  for (const id of e.items.keys()) {
    const m = cur.get(id);
    if (m) back.items.set(id, m);
  }
  for (const m of MK.list) if (!was.has(m.id)) back.items.set(m.id, m);
  MK.list = e.order.map((id) => e.items.get(id) ?? cur.get(id)).filter((m): m is Markup => !!m);
  MK.calibration = { ...e.cal };
  MK.selected = MK.selected.filter((id) => was.has(id));
  MK.rev++;
  for (const id of e.items.keys()) unsaved?.add(id);
  return back;
}
/** Call before a change, so it can be undone. */
export function pushUndo(snap: UndoEntry = beginEdit()): void {
  MK.undo.push(snap);
  if (MK.undo.length > 200) MK.undo.shift();
  MK.redo.length = 0;
}
/**
 * Call after a change. `ids`: the markups that changed, when they are known and still in the list:
 * the plan then redraws only those. Without it (markups removed, reordered, replaced) everything is redone.
 */
export function touched(ids?: string[]): void {
  MK.dirty = true;
  if (ids) {
    for (const id of ids) unsaved?.add(id);
    MK.editRev++;
    heat(ids);
  } else {
    MK.rev++;
    unsaved = null;
  }
  saveLocal();
  markupsChanged();
}
/**
 * Markups changed with their drawing (it was put on another floor): saved and redrawn, with no undo step of
 * their own, and the steps taken before are dropped (they would put the markups back on the old floor).
 */
export function markupsMoved(ids: string[]): void {
  MK.undo.length = MK.redo.length = 0;
  for (const id of ids) unsaved?.add(id);
  MK.dirty = true;
  MK.rev++;
  saveLocal();
  markupsChanged();
}
/** Marks markups as being edited: drawn afresh each frame, on top, until the plan settles. */
export function heat(ids: string[]): void {
  let grew = false;
  for (const id of ids) if (!MK.hot.has(id)) {
    MK.hot.add(id);
    grew = true;
  }
  if (grew) MK.hotRev++;
  // back into the picture once nothing has been edited for a moment (a drag keeps calling this)
  if (!raf) return;
  if (coolTimer) clearTimeout(coolTimer);
  coolTimer = setTimeout(() => {
    coolTimer = null;
    settle();
    emit('render');
  }, 700);
}
let coolTimer: ReturnType<typeof setTimeout> | null = null;
/** Editing has paused: the edited markups go back into the ready-made picture, in their drawing order. */
export function settle(): void {
  if (!MK.hot.size) return;
  MK.hot.clear();
  MK.hotRev++;
}
export function undoMarkup(): boolean {
  const s = MK.undo.pop();
  if (!s) return false;
  MK.redo.push(restore(s));
  MK.dirty = true;
  saveLocal();
  markupsChanged();
  return true;
}
export function redoMarkup(): boolean {
  const s = MK.redo.pop();
  if (!s) return false;
  MK.undo.push(restore(s));
  MK.dirty = true;
  saveLocal();
  markupsChanged();
  return true;
}
// ---------------------------------------------------------------- lookup
let index: { list: Markup[]; n: number; rev: number; by: Map<string, Markup> } | null = null;
export function byId(id: string | null | undefined): Markup | undefined {
  if (!id) return undefined;
  if (!index || index.list !== MK.list || index.n !== MK.list.length || index.rev !== MK.rev) index = { list: MK.list, n: MK.list.length, rev: MK.rev, by: new Map(MK.list.map((m) => [m.id, m])) };
  return index.by.get(id);
}
export function selectedMarkups(): Markup[] {
  return MK.selected.map(byId).filter((m): m is Markup => !!m);
}
export function author(): string {
  return MK.prefs.author.trim() || 'EWC';
}

// ---------------------------------------------------------------- sheets and scale
function sheetBox(sh: SheetInfo): [number, number, number, number] {
  const m = alignMat(sh.id);
  const cs = ([[0, 0], [sh.width, 0], [0, sh.height], [sh.width, sh.height]] as Pt[]).map((p) => apply(m, p));
  return [Math.min(...cs.map((c) => c[0])), Math.min(...cs.map((c) => c[1])), Math.max(...cs.map((c) => c[0])), Math.max(...cs.map((c) => c[1]))];
}

/** The sheet of a level a point lies on: active sheet sets first, in project order. */
export function sheetAt(level: string, p: Pt): SheetInfo | undefined {
  return sheetUnder(level, p);
}

function statedScale(sh: SheetInfo): number | undefined {
  return sh.drawingScale ?? S.project.sets.find((s) => s.id === sh.set)?.scale;
}

/** mm on site per stack px for a sheet (its stated scale or calibration, over its alignment scale). */
export function mmPerStackPx(sheetId: string | undefined): number {
  const sh = sheetById(sheetId ?? null);
  if (!sh) return 0;
  const perSheetPx = mmPerSheetPx(S.project.dpi, statedScale(sh), MK.calibration[sh.id]);
  return perSheetPx / (getAlign(sh.id).scale || 1);
}

export function measureLabel(m: Markup): string | undefined {
  return measureValue(m, mmPerStackPx(m.sheet))?.label;
}

/** The scale a sheet uses, as text: "1:150" or "calibrated 1:148.7". */
export function scaleText(sheetId: string | undefined): string {
  const sh = sheetById(sheetId ?? null);
  if (!sh) return '';
  const scale = statedScale(sh);
  const cal = MK.calibration[sh.id];
  if (cal) return `cal. 1:${((cal * S.project.dpi) / 25.4).toFixed(1)}`;
  return scale ? `1:${scale}` : 'no scale';
}

// ---------------------------------------------------------------- visibility
/** How strongly a markup is drawn for the current focus: 1 own level, faded on a ghost level (scope 'depth'), 0 hidden. */
export function markupAlpha(m: Markup, focus: number): number {
  const sel = MK.selected.includes(m.id);
  if (!sel && (m.hidden || !MK.prefs.showAll || MK.prefs.hiddenAuthors.includes(m.author) || !sheetShown(m.sheet))) return 0;
  const i = S.levels.indexOf(m.level);
  if (i < 0) return 0;
  if (i === focus) return levelSettings(i).visible ? 1 : 0;
  if (MK.prefs.scope !== 'depth') return 0;
  const a = levelOpacity(i);
  return a < 0.02 ? 0 : Math.max(0.18, Math.min(0.4, a));
}

// ---------------------------------------------------------------- edits
export function styleFor(type: MarkupType): MarkupStyle {
  return { ...(MK.prefs.defaults[type] ?? toolDefaults(type)) };
}

/** The area tool draws shades (no measurement) instead of measured areas. */
export function shadeMode(): boolean {
  return MK.prefs.areaMode === 'shade';
}
export function shadeStyle(): MarkupStyle {
  return { ...(MK.prefs.shadeStyle ?? shadeDefaults()) };
}
/** Switch the area tool between measure and shade (keeps the tool active with the mode's style). */
export function setAreaMode(mode: 'measure' | 'shade'): void {
  MK.prefs.areaMode = mode;
  savePrefs();
  if (MK.tool === 'area') MK.toolStyle = mode === 'shade' ? shadeStyle() : styleFor('area');
  markupsChanged();
}

export function addMarkup(type: MarkupType, pts: Pt[], extra: Partial<Markup> = {}): Markup {
  const level = S.levels[S.focus];
  const now = nowIso();
  const m: Markup = {
    id: newName(),
    type,
    level,
    pts,
    text: '',
    style: { ...(MK.tool === type && MK.toolStyle ? MK.toolStyle : styleFor(type)) },
    author: author(),
    subject: TOOL_NAMES[type],
    created: now,
    modified: now,
    state: 'None',
    replies: [],
    ...extra,
  };
  const anchor = type === 'ink' ? (m.inks?.[0]?.[0] ?? pts[0]) : pts[0];
  const sh = anchor ? sheetAt(level, anchor) : undefined;
  if (sh) m.sheet = sh.id;
  pushUndo(beginEdit([]));
  MK.list.push(m);
  MK.selected = [m.id];
  touched([m.id]);
  return m;
}

/** Edit markups in place: one undo step. */
export function editMarkups(ids: string[], fn: (m: Markup) => void, before?: UndoEntry): void {
  const ms = ids.map(byId).filter((m): m is Markup => !!m);
  if (!ms.length) return;
  pushUndo(before ?? beginEdit(ms.map((m) => m.id)));
  const now = nowIso();
  for (const m of ms) {
    fn(m);
    m.modified = now;
  }
  touched(ms.map((m) => m.id));
}

export function deleteMarkups(ids: string[]): void {
  const lock = ids.map(byId).filter((m) => m && levelLocked(m.level));
  if (lock.length) {
    toast(`${lock[0]!.level} is locked`);
    return;
  }
  const gone = ids.map(byId).filter((m): m is Markup => !!m);
  if (!gone.length) return;
  pushUndo(beginRemove(gone));
  const out = new Set(ids);
  MK.list = MK.list.filter((m) => !out.has(m.id));
  MK.selected = MK.selected.filter((id) => !out.has(id));
  touched();
}

export function levelLocked(level: string): boolean {
  const i = S.levels.indexOf(level);
  return i >= 0 && levelSettings(i).locked;
}

export function select(ids: string[]): void {
  MK.selected = ids;
  markupsChanged();
}

export function setTool(t: Tool | null): void {
  if (MK.tool === t) t = null;
  MK.tool = t;
  MK.toolStyle = t && t !== 'eraser' && t !== 'calibrate' ? (t === 'area' && shadeMode() ? shadeStyle() : styleFor(t)) : null;
  if (t) {
    MK.selected = [];
    MK.painter = false;
    document.body.dataset.painter = '';
  }
  document.body.dataset.tool = t ?? '';
  markupsChanged();
}

// ---------------------------------------------------------------- formatting: copy / paste / painter
const ENDS_TYPES: readonly MarkupType[] = ['line', 'arrow', 'polyline', 'callout', 'distance', 'perimeter'];
const CLOUD_LINE: readonly MarkupType[] = ['polygon', 'cloud', 'area'];

/** Copies the formatting of the (first) selected markup. */
export function copyFormat(): boolean {
  const m = selectedMarkups()[0];
  if (!m) return false;
  MK.styleClip = { ...m.style };
  return true;
}

/**
 * A style (copied formatting, a saved preset) as it applies to a markup type that has the style `own`:
 * what that type has no use for stays as it was.
 */
export function adaptStyle(type: MarkupType, own: MarkupStyle, src: MarkupStyle): MarkupStyle {
  const s: MarkupStyle = { ...own, ...src };
  if (!FILLABLE_TYPES.includes(type)) {
    s.fill = own.fill;
    s.fillMode = own.fillMode;
    s.fillOpacity = own.fillOpacity;
    s.blend = own.blend;
  }
  if (!ENDS_TYPES.includes(type)) {
    s.arrowStart = own.arrowStart;
    s.arrowEnd = own.arrowEnd;
  }
  if (s.line === 'cloud' && !CLOUD_LINE.includes(type)) s.line = own.line;
  // the dash pattern and the cloud size belong to the border style they came with
  const from = s.line === src.line ? src : own;
  if (s.line === 'dashed' && from.dash) s.dash = [...from.dash];
  else delete s.dash;
  if (s.line === 'cloud' && from.cloud) s.cloud = from.cloud;
  else delete s.cloud;
  if (!TEXT_TYPES.includes(type)) {
    s.fontSize = own.fontSize;
    s.textColor = type === 'area' || MEASURE_TYPES.includes(type) ? s.stroke : own.textColor;
  }
  if (type === 'stamp') {
    s.stroke = s.textColor = own.stroke; // a stamp keeps its own colour
  }
  if (type === 'highlight') {
    s.width = own.width; // a highlight is a fill only
    s.fill = s.fill ?? own.fill;
  }
  if (type === 'note') s.fill = s.fill ?? own.fill;
  if (s.fillOpacity === undefined) delete s.fillOpacity;
  if (s.blend === undefined) delete s.blend;
  return s;
}
function formatFor(m: Markup, src: MarkupStyle): MarkupStyle {
  return adaptStyle(m.type, m.style, src);
}

// ---------------------------------------------------------------- saved style presets
// Named styles kept in this browser (not in the project, so they follow the user from project to project).
export interface StylePreset {
  name: string;
  /** the kind of markup the style was saved from (it can be applied to any kind: adaptStyle) */
  type: MarkupType;
  style: MarkupStyle;
}
const PRESET_KEY = 'floor-stack-viewer/stylePresets';
let presets: StylePreset[] | null = null;

export function stylePresets(): StylePreset[] {
  if (presets) return presets;
  presets = [];
  try {
    const j = JSON.parse(localStorage.getItem(PRESET_KEY) ?? '[]');
    for (const p of Array.isArray(j) ? j : []) {
      const type = MARKUP_TYPES.find((t) => t === p?.type);
      if (type && typeof p.name === 'string' && p.name.trim()) presets.push({ name: p.name.trim(), type, style: normaliseStyle(p.style, type) });
    }
  } catch { /* none saved, or storage blocked */ }
  return presets;
}
function writePresets(): void {
  try {
    localStorage.setItem(PRESET_KEY, JSON.stringify(presets ?? []));
  } catch { /* storage full or blocked: the presets last for this session */ }
}
/** Saves a style under a name; a preset of the same name is replaced. */
export function saveStylePreset(name: string, type: MarkupType, style: MarkupStyle): void {
  const list = stylePresets();
  const p: StylePreset = { name: name.trim(), type, style: { ...style } };
  const i = list.findIndex((x) => x.name.toLowerCase() === p.name.toLowerCase());
  if (i >= 0) list[i] = p;
  else list.push(p);
  writePresets();
}
export function deleteStylePreset(name: string): void {
  presets = stylePresets().filter((p) => p.name !== name);
  writePresets();
}

/** Gives markups the copied formatting (one undo step). */
export function pasteFormat(ids: string[]): number {
  const src = MK.styleClip;
  if (!src) return 0;
  const ok = ids.filter((id) => {
    const m = byId(id);
    return m && !levelLocked(m.level);
  });
  if (!ok.length) return 0;
  editMarkups(ok, (m) => {
    m.style = formatFor(m, src);
  });
  return ok.length;
}

/** Format painter: copies the selection's formatting, then each markup clicked takes it (Esc or the button again ends). */
export function setPainter(on: boolean): boolean {
  if (on && !copyFormat()) return false;
  MK.painter = on;
  document.body.dataset.painter = on ? '1' : '';
  markupsChanged();
  return true;
}

// ---------------------------------------------------------------- clipboard
export function copySelected(): number {
  MK.clip = selectedMarkups().map(cloneMarkup);
  return MK.clip.length;
}

/** Pastes onto the focus level at the same stack position (offset a little when pasting onto the same level). */
export function paste(): number {
  if (!MK.clip.length) return 0;
  const level = S.levels[S.focus];
  if (levelLocked(level)) {
    toast(`${level} is locked`);
    return 0;
  }
  pushUndo(beginEdit([]));
  const now = nowIso();
  const out: Markup[] = [];
  for (const c of MK.clip) {
    const m = cloneMarkup(c);
    const same = m.level === level;
    m.id = newName();
    m.level = level;
    m.created = m.modified = now;
    m.author = author();
    m.replies = [];
    m.state = 'None';
    delete m.issue;
    delete m.pdfName;
    delete m.exported;
    delete m.missing;
    delete m.origin;
    if (same) {
      const d = 20;
      m.pts = m.pts.map((p) => [p[0] + d, p[1] + d] as Pt);
      if (m.inks) m.inks = m.inks.map((s) => s.map((p) => [p[0] + d, p[1] + d] as Pt));
    }
    const b = bbox(m);
    m.sheet = sheetAt(level, [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2])?.id;
    out.push(m);
  }
  MK.list.push(...out);
  MK.selected = out.map((m) => m.id);
  touched(out.map((m) => m.id));
  return out.length;
}

// ---------------------------------------------------------------- calibration
export function setCalibration(sheetId: string, mmPerSheetPx: number | null): void {
  pushUndo(beginEdit([]));
  if (mmPerSheetPx && mmPerSheetPx > 0) MK.calibration[sheetId] = mmPerSheetPx;
  else delete MK.calibration[sheetId];
  touched();
}

export function isMeasure(m: Markup): boolean {
  return MEASURE_TYPES.includes(m.type);
}

export function flash(id: string, ms = 1600): void {
  MK.flash = { id, until: performance.now() + ms };
  const tick = () => {
    emit('render');
    if (MK.flash && performance.now() < MK.flash.until) requestAnimationFrame(tick);
    else MK.flash = null;
  };
  requestAnimationFrame(tick);
}
