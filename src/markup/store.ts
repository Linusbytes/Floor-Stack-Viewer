// Markup state: the list, selection, the active tool, undo/redo, view preferences
// and persistence (this browser + markups.json in the project folder / saved by
// the user). Geometry lives in model.ts; drawing in draw.ts; input in tools.ts.
import { apply } from '../affine.ts';
import { S, alignMat, emit, getAlign, hash, levelOpacity, levelSettings, sheetById, store, toast } from '../state.ts';
import type { Pt, SheetInfo } from '../types.ts';
import {
  FILLABLE_TYPES,
  MEASURE_TYPES,
  TEXT_TYPES,
  TOOL_NAMES,
  bbox,
  cloneMarkup,
  measureValue,
  mmPerSheetPx,
  newName,
  nowIso,
  parseMarkupFile,
  serializeMarkups,
  shadeDefaults,
  toolDefaults,
  type Markup,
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
  undo: [] as string[],
  redo: [] as string[],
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

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function saveNow(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  store.set('markups', { base: MK.base, data: serialize(), dirty: MK.dirty } satisfies Local);
}
/** Saves the markups to the browser (debounced while edits stream in; flushed when the page is hidden). */
export function saveLocal(): void {
  if (!raf) return saveNow();
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 300);
}
if (typeof addEventListener === 'function') {
  addEventListener('pagehide', () => saveTimer && saveNow());
  addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && saveTimer && saveNow());
}

export function savePrefs(): void {
  store.set('markupPrefs', MK.prefs);
}

/** Loads markups.json of the project (may not exist), or newer local edits on top of the same file. */
export async function loadMarkups(fetchText: (name: string) => Promise<string | null>): Promise<boolean> {
  MK.prefs = { ...PREFS_DEFAULT, ...(store.get<MarkupPrefs>('markupPrefs') ?? {}) };
  const text = await fetchText('markups.json');
  MK.base = hash(text ?? '');
  const local = store.get<Local>('markups');
  let stale = false;
  try {
    if (local && local.base === MK.base) adopt(local.data, local.dirty);
    else {
      adopt(text, false);
      if (local?.dirty) {
        store.set('markups.previous', local);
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
  const f = parseMarkupFile(text, units(), S.project.name);
  MK.list = f.markups;
  MK.calibration = f.calibration;
  MK.dirty = dirty;
  MK.selected = [];
  MK.hover = null;
  MK.undo = [];
  MK.redo = [];
}

/** The markups (and calibrations) as a markups.json file. */
export function markupFileText(): string {
  return serialize();
}

/** Replace everything with a markups.json the user opened. */
export function openMarkupFile(text: string): number {
  pushUndo();
  adopt(text, true);
  touched();
  return MK.list.length;
}

// ---------------------------------------------------------------- undo
function snapshot(): string {
  return JSON.stringify({ l: MK.list, c: MK.calibration });
}
function restore(s: string): void {
  const j = JSON.parse(s);
  MK.list = j.l;
  MK.calibration = j.c;
  MK.selected = MK.selected.filter((id) => MK.list.some((m) => m.id === id));
}
/** Call before a change, so it can be undone. */
export function pushUndo(snap = snapshot()): void {
  MK.undo.push(snap);
  if (MK.undo.length > 200) MK.undo.shift();
  MK.redo.length = 0;
}
export function beginEdit(): string {
  return snapshot();
}
/** Call after a change. */
export function touched(): void {
  MK.dirty = true;
  saveLocal();
  markupsChanged();
}
export function undoMarkup(): boolean {
  const s = MK.undo.pop();
  if (!s) return false;
  MK.redo.push(snapshot());
  restore(s);
  touched();
  return true;
}
export function redoMarkup(): boolean {
  const s = MK.redo.pop();
  if (!s) return false;
  MK.undo.push(snapshot());
  restore(s);
  touched();
  return true;
}

// ---------------------------------------------------------------- lookup
export function byId(id: string | null | undefined): Markup | undefined {
  return id ? MK.list.find((m) => m.id === id) : undefined;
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
  const all = S.project.sheets.filter((s) => s.level === level);
  const act = all.filter((s) => S.settings.activeSets.includes(s.set));
  const inside = (s: SheetInfo) => {
    const b = sheetBox(s);
    return p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
  };
  return act.find(inside) ?? act[0] ?? all.find(inside) ?? all[0];
}

/** mm on site per stack px for a sheet (its stated scale or calibration, over its alignment scale). */
export function mmPerStackPx(sheetId: string | undefined): number {
  const sh = sheetById(sheetId ?? null);
  if (!sh) return 0;
  const set = S.project.sets.find((s) => s.id === sh.set);
  const perSheetPx = mmPerSheetPx(S.project.dpi, set?.scale, MK.calibration[sh.id]);
  return perSheetPx / (getAlign(sh.id).scale || 1);
}

export function measureLabel(m: Markup): string | undefined {
  return measureValue(m, mmPerStackPx(m.sheet))?.label;
}

/** The scale a sheet uses, as text: "1:150" or "calibrated 1:148.7". */
export function scaleText(sheetId: string | undefined): string {
  const sh = sheetById(sheetId ?? null);
  if (!sh) return '';
  const set = S.project.sets.find((s) => s.id === sh.set);
  const cal = MK.calibration[sh.id];
  if (cal) return `cal. 1:${((cal * S.project.dpi) / 25.4).toFixed(1)}`;
  return set?.scale ? `1:${set.scale}` : 'no scale';
}

// ---------------------------------------------------------------- visibility
/** How strongly a markup is drawn for the current focus: 1 own level, faded on a ghost level (scope 'depth'), 0 hidden. */
export function markupAlpha(m: Markup, focus: number): number {
  const sel = MK.selected.includes(m.id);
  if (!sel && (m.hidden || !MK.prefs.showAll || MK.prefs.hiddenAuthors.includes(m.author))) return 0;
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
  pushUndo();
  MK.list.push(m);
  MK.selected = [m.id];
  touched();
  return m;
}

/** Edit markups in place: one undo step. */
export function editMarkups(ids: string[], fn: (m: Markup) => void, before?: string): void {
  const ms = ids.map(byId).filter((m): m is Markup => !!m);
  if (!ms.length) return;
  pushUndo(before);
  const now = nowIso();
  for (const m of ms) {
    fn(m);
    m.modified = now;
  }
  touched();
}

export function deleteMarkups(ids: string[]): void {
  const lock = ids.map(byId).filter((m) => m && levelLocked(m.level));
  if (lock.length) {
    toast(`${lock[0]!.level} is locked`);
    return;
  }
  if (!ids.some((id) => byId(id))) return;
  pushUndo();
  MK.list = MK.list.filter((m) => !ids.includes(m.id));
  MK.selected = MK.selected.filter((id) => !ids.includes(id));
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

/** The copied formatting as it applies to a markup of another kind: what that kind has no use for stays as it was. */
function formatFor(m: Markup, src: MarkupStyle): MarkupStyle {
  const s: MarkupStyle = { ...m.style, ...src };
  if (!FILLABLE_TYPES.includes(m.type)) {
    s.fill = m.style.fill;
    s.fillMode = m.style.fillMode;
    s.fillOpacity = m.style.fillOpacity;
    s.blend = m.style.blend;
  }
  if (!ENDS_TYPES.includes(m.type)) {
    s.arrowStart = m.style.arrowStart;
    s.arrowEnd = m.style.arrowEnd;
  }
  if (s.line === 'cloud' && !CLOUD_LINE.includes(m.type)) s.line = m.style.line;
  if (!TEXT_TYPES.includes(m.type)) {
    s.fontSize = m.style.fontSize;
    s.textColor = m.type === 'area' || MEASURE_TYPES.includes(m.type) ? s.stroke : m.style.textColor;
  }
  if (m.type === 'stamp') {
    s.stroke = s.textColor = m.style.stroke; // a stamp keeps its own colour
  }
  if (s.fillOpacity === undefined) delete s.fillOpacity;
  if (s.blend === undefined) delete s.blend;
  return s;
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
  pushUndo();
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
  touched();
  return out.length;
}

// ---------------------------------------------------------------- calibration
export function setCalibration(sheetId: string, mmPerSheetPx: number | null): void {
  pushUndo();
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
