import { IDENTITY, apply, fitSimilarity, matOf, residualsOf, type Mat } from './affine.ts';
import { LOCATOR_DEFAULTS, type LocatorSettings } from './orientmath.ts';
import { tintFor } from './palette.ts';
import { Register, parseDirection, parseInclude, type Dirs, type Row } from './register.ts';
import type { AlignmentFile, Project, Pt, SheetAlign, SheetInfo } from './types.ts';

export type Mode = 'view' | 'edit' | 'align';

export interface LevelSettings {
  visible: boolean;
  opacity: number; // 0..1 multiplier
  tint: string; // #rrggbb
  locked: boolean;
}

export interface Settings {
  ghostOpacity: number; // 0..1, opacity of the +/-1 levels
  /** depth window: how many levels above the focus are drawn as ghosts (an offset: it travels with the focus) */
  depthAbove: number;
  /** depth window: how many levels below the focus are drawn as ghosts */
  depthBelow: number;
  /** exact floor selection (e.g. [1, 6] for L1 + L6 only), or null when using the contiguous depthAbove/depthBelow range */
  pickedLevels: number[] | null;
  ghostsOn: boolean;
  wheelInverted: boolean;
  /** locator (overview of the sheet with the current viewport) shown, or collapsed to its icon */
  minimap: boolean;
  /** locator place, size, opacity, ghost floors, viewport rectangle style (minimap.ts) */
  locator: LocatorSettings;
  /** the floor badge on the plan also shows the legend */
  whereLegend: boolean;
  /** compare view: fixed level index the focus level is compared with, or null for the neighbour in diffDir */
  diffWith: number | null;
  /** spyglass lens at the cursor, or a split swipe, showing another level alone */
  lens: 'off' | 'lens' | 'swipe';
  /** which level the lens shows, relative to the focus level (-1 = the level below) */
  lensOffset: number;
  /** layers (sheet sets) left out inside the lens / right of the swipe divider; with any, the lens compares layers instead of levels */
  lensSets: string[];
  /** two stacks (sheet sets) set against each other by swipe, lens and compare: [left / outside / red, right / inside / blue] (stacks.ts) */
  lensPair: [string[], string[]] | null;
  /** the wheel flips between stacks instead of changing floor, through wheelPool (stacks.ts) */
  wheelStacks: boolean;
  wheelPool: string[];
  /** order of the stack tabs over the plan (set ids) */
  tabOrder: string[];
  /** lens radius, CSS px */
  lensRadius: number;
  /** swipe divider position, 0..1 of the plan width */
  swipe: number;
  /** cross-floor crosshair at the cursor */
  crosshair: boolean;
  /** diff view: focus level against one neighbour */
  diff: boolean;
  /** the diff compares with the level below (-1) or above (+1) */
  diffDir: -1 | 1;
  /** 3D exploded view camera: yaw and tilt in degrees, gap between levels as a fraction of the plan width */
  view3d: { yaw: number; tilt: number; gap: number };
  activeSets: string[];
  /** opacity of each sheet set ("layer": one system), 0..1; a set not listed is at 1 */
  setOpacity: Record<string, number>;
  /** which layer lies on top, per floor: level name -> set ids, top first ('*' = floors without an order of their own) */
  layerOrder: Record<string, string[]>;
  levels: Record<string, LevelSettings>;
  hiddenServices: string[];
  showExcluded: boolean;
  ghostRisers: boolean;
  /** draw comment pins on the plan */
  commentPins: boolean;
  /** also draw pins of resolved comments */
  resolvedPins: boolean;
  /** bookmarks also save and restore ghost on/off, depth and opacity */
  bookmarkGhosts: boolean;
  focus: number;
  view: { zoom: number; x: number; y: number } | null;
}

export interface Riser {
  key: number;
  row: Row;
  id: string;
  level: number; // index into S.levels, -1 if the register level is unknown
  x: number;
  y: number;
  service: string;
  dirs: Dirs;
  stack: string;
  include: boolean;
}

export interface Stack {
  id: string;
  members: Riser[];
  /** level index -> members on that level */
  byLevel: Map<number, Riser[]>;
  min: number;
  max: number;
  /** level indices between min and max with no included member */
  breaks: number[];
}

export const OPACITY_PRESETS = [0.15, 0.35, 0.6, 1];
export const GHOST_FALLOFF = 0.6;
export const POINT_SLOTS = 3;

export const S = {
  base: './project/',
  project: null as unknown as Project,
  levels: [] as string[],
  settings: null as unknown as Settings,
  focus: 0,
  focusPos: 0,
  capturingIssue: false,
  anim: null as null | { from: number; to: number; start: number },
  view: { zoom: 1, x: 0, y: 0 },
  mode: 'view' as Mode,

  alignment: null as unknown as AlignmentFile,
  alignDirty: false,
  alignBase: '',
  alignSheet: null as string | null,
  alignSlot: 0,
  /** alignment states to go back / forward to (Ctrl+Z / Ctrl+Y in alignment mode) */
  alignUndo: [] as string[],
  alignRedo: [] as string[],
  /** alignment mode: the sheet shown underneath to align against (null = the reference sheet) */
  alignCompare: null as string | null,
  /** alignment mode: the two sheets in contrasting colours (red over blue), so a mismatch shows as a double line */
  alignColours: true,
  /** alignment mode: clicks snap to the drawing's linework */
  alignSnap: true,
  /** alignment mode: a plain drag moves the sheet instead of the view */
  alignDrag: false,
  /** linework point under the cursor in alignment mode (building px), drawn as a marker */
  alignHover: null as null | { p: Pt; kind: 'end' | 'mid' | 'int' },
  /** auto-alignment running: "3 / 16" style progress, or '' */
  alignBusy: '',

  register: null as unknown as Register,
  regDirty: false,
  regBase: '',
  risers: [] as Riser[],
  stacks: new Map<string, Stack>(),
  services: [] as string[],
  badRows: 0,
  selected: null as number | null,
  hover: null as number | null,
  undo: [] as string[],
  redo: [] as string[],
  lastService: '',

  cursor: null as Pt | null,
};

// ---------------------------------------------------------------- events
export type Ev = 'render' | 'rail' | 'panels' | 'riser' | 'status' | 'align' | 'toast';
const subs = new Map<Ev, Set<(arg?: unknown) => void>>();
export function on(ev: Ev, fn: (arg?: any) => void): void {
  if (!subs.has(ev)) subs.set(ev, new Set());
  subs.get(ev)!.add(fn);
}
export function emit(...evs: Ev[]): void {
  for (const ev of evs) subs.get(ev)?.forEach((fn) => fn());
}
export function toast(msg: string): void {
  subs.get('toast')?.forEach((fn) => fn(msg));
}

// ---------------------------------------------------------------- storage
export function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16) + ':' + s.length;
}

const lsKey = (name: string) => `floor-stack-viewer/${S.project?.name ?? ''}/${name}`;
export const store = {
  get<T>(name: string): T | null {
    try {
      const v = localStorage.getItem(lsKey(name));
      return v ? (JSON.parse(v) as T) : null;
    } catch {
      return null;
    }
  },
  set(name: string, value: unknown): boolean {
    try {
      localStorage.setItem(lsKey(name), JSON.stringify(value));
      return true;
    } catch {
      if (typeof window !== 'undefined' && name !== 'settings') toast(`Could not keep ${name} in this browser. Save a file before leaving.`);
      return false;
    }
  },
  remove(name: string): void {
    try {
      localStorage.removeItem(lsKey(name));
    } catch {
      /* ignore */
    }
  },
};

let saveTimer = 0;
export function flushSettings(): void {
  clearTimeout(saveTimer);
  if (S.capturingIssue) return;
  S.settings.focus = S.focus;
  S.settings.view = { ...S.view };
  store.set('settings', S.settings);
}
export function saveSettings(): void {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flushSettings, 250);
}

// ---------------------------------------------------------------- colours
export function hslToHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

export function defaultTint(i: number): string {
  // golden-angle hue steps so neighbouring levels get clearly different hues
  return hslToHex((i * 137.5 + 205) % 360, 0.95, 0.4);
}

const SERVICE_COLOURS = ['#0b6bcb', '#d9480f', '#2b8a3e', '#9c36b5', '#c2255c', '#0c8599', '#8d6708', '#5f3dc4', '#a61e4d', '#364fc7'];
export const SHAPES = ['circle', 'square', 'diamond', 'triangle', 'hexagon'] as const;
export type Shape = (typeof SHAPES)[number];

export function serviceStyle(service: string): { color: string; shape: Shape } {
  const i = S.services.indexOf(service);
  if (!service || i < 0) return { color: '#495057', shape: 'circle' };
  return { color: SERVICE_COLOURS[i % SERVICE_COLOURS.length], shape: SHAPES[i % SHAPES.length] };
}

// ---------------------------------------------------------------- levels & sheets
export function defaultSettings(p: Project): Settings {
  const levels: Record<string, LevelSettings> = {};
  p.levels.forEach((l, i) => (levels[l] = { visible: true, opacity: 1, tint: defaultTint(i), locked: false }));
  return {
    ghostOpacity: 0.35,
    depthAbove: 1,
    depthBelow: 1,
    pickedLevels: null,
    ghostsOn: true,
    wheelInverted: false,
    minimap: true,
    locator: { ...LOCATOR_DEFAULTS },
    whereLegend: true,
    diffWith: null,
    lens: 'off',
    lensOffset: -1,
    lensSets: [],
    lensPair: null,
    wheelStacks: false,
    wheelPool: [],
    tabOrder: [],
    lensRadius: 150,
    swipe: 0.5,
    crosshair: false,
    diff: false,
    diffDir: -1,
    view3d: { yaw: -30, tilt: 35, gap: 0.16 },
    activeSets: [...p.defaultSets],
    setOpacity: {},
    layerOrder: {},
    levels,
    hiddenServices: [],
    showExcluded: true,
    ghostRisers: true,
    commentPins: true,
    resolvedPins: true,
    bookmarkGhosts: true,
    focus: Math.min(1, p.levels.length - 1),
    view: null,
  };
}

export function levelSettings(i: number): LevelSettings {
  return S.settings.levels[S.levels[i]];
}

/** Indicator colour for level i during a transition (used by overlays such as stack rings and comment pins). */
export function levelTint(i: number): string {
  return tintFor('direction', i, S.focusPos, '');
}

/** Settled indicator colour for level i on the level rail and floor badge. */
export function levelColour(i: number): string {
  return tintFor('direction', i, S.focus, '');
}

/** Maps a register level value ("3", "L03", "b1", "L3") to a level index, or -1. */
export function levelIndex(name: string): number {
  const canon = (s: string) => {
    const t = s.trim().toUpperCase().replace(/\s+/g, '');
    let m = /^(?:L|LEVEL|LVL)?0*(\d+)$/.exec(t);
    if (m) return 'L' + m[1];
    m = /^(?:B|BASEMENT)0*(\d+)$/.exec(t);
    if (m) return 'B' + m[1];
    return t;
  };
  const want = canon(name);
  if (!want) return -1;
  return S.levels.findIndex((l) => canon(l) === want);
}

/**
 * The sheet sets ("layers") of a floor, top first: the floor's own order, else the common one. Until an
 * order is chosen, and for a set added since, the newest set lies on top (a drawing just added is seen).
 */
export function layerOrder(level: string): string[] {
  const all = S.project.sets.map((s) => s.id).reverse();
  const saved = (S.settings.layerOrder?.[level] ?? S.settings.layerOrder?.['*'] ?? []).filter((id) => all.includes(id));
  return saved.length ? [...all.filter((id) => !saved.includes(id)), ...saved] : all;
}

/** Opacity of a sheet set (layer), 0..1. */
export function setOpacity(set: string): number {
  return S.settings.setOpacity?.[set] ?? 1;
}

/** The shown sheets of a level in the order they are drawn: the bottom layer first, the top layer last. */
export function sheetsAt(level: number): SheetInfo[] {
  const name = S.levels[level];
  const list = S.project.sheets.filter((s) => s.level === name && S.settings.activeSets.includes(s.set));
  if (list.length < 2) return list;
  const order = layerOrder(name);
  return list.sort((a, b) => order.indexOf(b.set) - order.indexOf(a.set));
}

export function sheetById(id: string | null): SheetInfo | undefined {
  return id ? S.project.sheets.find((s) => s.id === id) : undefined;
}

/**
 * A comment or markup belongs to one drawing: is that drawing's stack (sheet set) shown? True for one that
 * belongs to no drawing, or to a drawing that is no longer in the project (it is then shown as before).
 */
export function sheetShown(id: string | undefined): boolean {
  if (!id) return true;
  const sh = S.project.sheets.find((s) => s.id === id);
  return !sh || S.settings.activeSets.includes(sh.set);
}

/**
 * The drawing of a level a point lies on. Of the shown stacks the one lying on top wins, so with one stack
 * shown a new comment goes to that stack's drawing; a level with nothing shown falls back to any drawing of it.
 */
export function sheetUnder(level: string, p: Pt): SheetInfo | undefined {
  const all = S.project.sheets.filter((s) => s.level === level);
  const order = layerOrder(level); // top first
  const act = all.filter((s) => S.settings.activeSets.includes(s.set)).sort((a, b) => order.indexOf(a.set) - order.indexOf(b.set));
  const inside = (s: SheetInfo) => {
    const m = alignMat(s.id);
    const cs = ([[0, 0], [s.width, 0], [0, s.height], [s.width, s.height]] as Pt[]).map((c) => apply(m, c));
    const xs = cs.map((c) => c[0]), ys = cs.map((c) => c[1]);
    return p[0] >= Math.min(...xs) && p[0] <= Math.max(...xs) && p[1] >= Math.min(...ys) && p[1] <= Math.max(...ys);
  };
  return act.find(inside) ?? act[0] ?? all.find(inside) ?? all[0];
}

/** Opacity of a ghost k floors from the focus, on the side above or below it (before the level's own opacity). */
function ghostBase(k: number, above: boolean): number {
  const st = S.settings;
  if (!st.ghostsOn || k > (above ? st.depthAbove : st.depthBelow)) return 0;
  return st.ghostOpacity * Math.pow(GHOST_FALLOFF, k - 1);
}

function pickedBase(i: number, focusIdx: number): number {
  const st = S.settings;
  if (i === focusIdx) return 1;
  return st.ghostsOn && st.pickedLevels?.includes(i) ? st.ghostOpacity : 0;
}

/** 1 when level i is the focus floor (and so untinted on the drawing), 0 when it is a ghost; cross-fades cleanly even across non-adjacent jumps. */
export function focusAmount(i: number): number {
  if (S.settings.pickedLevels !== null && S.anim) {
    const from = Math.round(S.anim.from);
    const to = S.anim.to;
    if (from === to) return i === to ? 1 : 0;
    const t = Math.max(0, Math.min(1, (S.focusPos - S.anim.from) / (to - S.anim.from)));
    return (i === from ? 1 - t : 0) + (i === to ? t : 0);
  }
  return Math.max(0, 1 - Math.abs(i - S.focusPos));
}

/** Drawn opacity of a level for the current (possibly mid-transition) focus position. */
export function levelOpacity(i: number): number {
  const ls = levelSettings(i);
  if (!ls.visible) return 0;
  if (S.settings.pickedLevels !== null) {
    if (S.anim && Math.round(S.anim.from) !== S.anim.to) {
      const from = Math.round(S.anim.from);
      const to = S.anim.to;
      const t = Math.max(0, Math.min(1, (S.focusPos - S.anim.from) / (to - S.anim.from)));
      const a0 = pickedBase(i, from);
      const a1 = pickedBase(i, to);
      return (a0 + (a1 - a0) * t) * ls.opacity;
    }
    return pickedBase(i, S.focus) * ls.opacity;
  }
  const above = i > S.focusPos;
  const d = Math.abs(i - S.focusPos);
  const k = Math.floor(d);
  const f = d - k;
  const w0 = k === 0 ? 1 : ghostBase(k, above);
  const w1 = ghostBase(k + 1, above);
  return (w0 + (w1 - w0) * f) * ls.opacity;
}

/** Opacity a level is drawn at once the focus has settled: 1 for the focus level, 0 outside the depth window or picked set. */
export function settledOpacity(i: number): number {
  const ls = levelSettings(i);
  if (!ls.visible) return 0;
  if (S.settings.pickedLevels !== null) return pickedBase(i, S.focus) * ls.opacity;
  const k = Math.abs(i - S.focus);
  return (k === 0 ? 1 : ghostBase(k, i > S.focus)) * ls.opacity;
}

/** Is this level a ghost for the settled focus level (used by the rail, badge and locator)? */
export function isGhost(i: number): boolean {
  return i !== S.focus && settledOpacity(i) > 0;
}

/** How far from the focus any active ghost floor sits. */
export function depthReach(): number {
  if (S.settings.pickedLevels !== null) {
    return S.settings.pickedLevels.reduce((m, i) => (i !== S.focus ? Math.max(m, Math.abs(i - S.focus)) : m), 0);
  }
  return Math.max(S.settings.depthAbove, S.settings.depthBelow);
}

// ---------------------------------------------------------------- alignment
export function emptyAlignment(): AlignmentFile {
  return { version: 1, units: `px at ${S.project.dpi} dpi`, reference: null, sheets: {} };
}

export function getAlign(id: string): SheetAlign {
  return S.alignment.sheets[id] ?? IDENTITY;
}

export function alignMat(id: string): Mat {
  return matOf(getAlign(id));
}

/** Sets a sheet's transform by hand (nudge, refit, reset, copy): it is then no longer an automatic alignment. */
export function setAlign(id: string, al: SheetAlign): void {
  S.alignment.sheets[id] = { ...al, points: al.points ?? S.alignment.sheets[id]?.points };
  delete S.alignment.sheets[id].auto;
  S.alignDirty = true;
  saveAlignmentLocal();
}

export function referenceId(): string {
  const ref = S.alignment.reference;
  if (ref && sheetById(ref)) return ref;
  // default: the middle level of the first sheet set
  const set = S.project.sets[0]?.id;
  const mid = S.levels[Math.floor(S.levels.length / 2)];
  const sheet = S.project.sheets.find((s) => s.set === set && s.level === mid) ?? S.project.sheets[0];
  return sheet?.id ?? ''; // no sheet at all: every drawing was just discarded and the start screen is on its way
}

export function pointsOf(id: string): (Pt | null)[] {
  const pts = S.alignment.sheets[id]?.points ?? [];
  return Array.from({ length: POINT_SLOTS }, (_, k) => pts[k] ?? null);
}

/** Building coordinates each control-point slot should land on (from the reference sheet). */
export function targets(): (Pt | null)[] {
  const ref = referenceId();
  const m = alignMat(ref);
  return pointsOf(ref).map((p) => (p ? apply(m, p) : null));
}

function pairs(id: string): { src: Pt[]; dst: Pt[]; slots: number[] } {
  const tg = targets();
  const src: Pt[] = [];
  const dst: Pt[] = [];
  const slots: number[] = [];
  pointsOf(id).forEach((p, k) => {
    if (p && tg[k]) {
      src.push(p);
      dst.push(tg[k]!);
      slots.push(k);
    }
  });
  return { src, dst, slots };
}

export interface Residual {
  n: number;
  rms: number;
  max: number;
  per: (number | null)[];
}

export function residual(id: string): Residual {
  const { src, dst, slots } = pairs(id);
  const per: (number | null)[] = Array(POINT_SLOTS).fill(null);
  if (!src.length) return { n: 0, rms: 0, max: 0, per };
  const res = residualsOf(getAlign(id), src, dst);
  res.forEach((r, i) => (per[slots[i]] = r));
  return { n: res.length, rms: Math.sqrt(res.reduce((a, r) => a + r * r, 0) / res.length), max: Math.max(...res), per };
}

/** Recomputes a sheet's transform from its control points. Returns false if it cannot. */
export function fitSheet(id: string): boolean {
  if (id === referenceId()) return false;
  const { src, dst } = pairs(id);
  const fit = fitSimilarity(src, dst, getAlign(id));
  if (!fit) return false;
  setAlign(id, fit);
  return true;
}

const alignSaved = new Set<() => void>();
/** Called whenever the alignment is saved (uploaded drawings keep a copy of theirs with the file). */
export function onAlignSaved(fn: () => void): void {
  alignSaved.add(fn);
}

export function saveAlignmentLocal(): void {
  store.set('alignment', { base: S.alignBase, data: JSON.stringify(S.alignment), dirty: S.alignDirty });
  alignSaved.forEach((fn) => fn());
}

/** Sets a sheet's transform from an automatic match, keeping the evidence (lines, spread). */
export function setAlignAuto(id: string, al: SheetAlign, auto: NonNullable<SheetAlign['auto']>): void {
  S.alignment.sheets[id] = { scale: al.scale, rotation: al.rotation, tx: al.tx, ty: al.ty, points: S.alignment.sheets[id]?.points, auto };
  S.alignDirty = true;
  saveAlignmentLocal();
}

// ---- undo / redo of alignment changes
let lastUndoTag = '';
let lastUndoAt = 0;
/**
 * Call before changing the alignment. Changes with the same tag within a second (a run of nudges, a drag)
 * are one step.
 */
export function pushAlignUndo(tag = ''): void {
  const now = Date.now();
  if (tag && tag === lastUndoTag && now - lastUndoAt < 1000) {
    lastUndoAt = now;
    return;
  }
  lastUndoTag = tag;
  lastUndoAt = now;
  S.alignUndo.push(JSON.stringify(S.alignment));
  if (S.alignUndo.length > 100) S.alignUndo.shift();
  S.alignRedo.length = 0;
}

function swapAlign(from: string[], to: string[]): boolean {
  const snap = from.pop();
  if (!snap) return false;
  to.push(JSON.stringify(S.alignment));
  S.alignment = JSON.parse(snap) as AlignmentFile;
  lastUndoTag = '';
  S.alignDirty = true;
  saveAlignmentLocal();
  return true;
}
export const undoAlign = (): boolean => swapAlign(S.alignUndo, S.alignRedo);
export const redoAlign = (): boolean => swapAlign(S.alignRedo, S.alignUndo);

/** The sheet drawn underneath in alignment mode: the chosen one, else the reference sheet. */
export function compareId(): string {
  const c = S.alignCompare;
  return c && sheetById(c) && c !== S.alignSheet ? c : referenceId();
}

/** Rounded copy for writing to alignment.json. */
export function alignmentForExport(): AlignmentFile {
  const r = (v: number, d: number) => Number(v.toFixed(d));
  const sheets: Record<string, SheetAlign> = {};
  for (const sh of S.project.sheets) {
    const al = S.alignment.sheets[sh.id];
    if (!al) continue;
    const out: SheetAlign = { scale: r(al.scale, 8), rotation: r(al.rotation, 6), tx: r(al.tx, 3), ty: r(al.ty, 3) };
    if (al.points?.some(Boolean)) out.points = al.points.map((p) => (p ? [r(p[0], 2), r(p[1], 2)] : null));
    // untouched automatic alignments keep their evidence
    if (al.auto) out.auto = { ...al.auto };
    sheets[sh.id] = out;
  }
  const by = S.alignment.generatedBy && Object.values(sheets).some((s) => s.auto) ? { generatedBy: S.alignment.generatedBy } : {};
  return { version: 1, units: `px at ${S.project.dpi} dpi`, reference: referenceId(), ...by, sheets };
}

// ---------------------------------------------------------------- risers
const coordinate = (s: string) => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s.trim()) ? Number(s) : NaN;

export function rebuildRisers(): void {
  const reg = S.register;
  const risers: Riser[] = [];
  const stacks = new Map<string, Stack>();
  const services = new Set<string>();
  let bad = 0;
  for (const row of reg.rows) {
    const level = levelIndex(reg.get(row, 'level'));
    const x = coordinate(reg.get(row, 'x'));
    const y = coordinate(reg.get(row, 'y'));
    if (level < 0 || !Number.isFinite(x) || !Number.isFinite(y)) bad++;
    const r: Riser = {
      key: row.key,
      row,
      id: reg.get(row, 'id'),
      level,
      x,
      y,
      service: reg.get(row, 'service').trim(),
      dirs: parseDirection(reg.get(row, 'direction')),
      stack: reg.get(row, 'stack').trim(),
      include: parseInclude(reg.get(row, 'include')),
    };
    risers.push(r);
    if (r.service) services.add(r.service);
    if (r.stack) {
      let st = stacks.get(r.stack);
      if (!st) stacks.set(r.stack, (st = { id: r.stack, members: [], byLevel: new Map(), min: 0, max: 0, breaks: [] }));
      st.members.push(r);
    }
  }
  for (const st of stacks.values()) {
    const present = new Set<number>();
    for (const m of st.members) {
      if (m.level < 0) continue;
      if (!st.byLevel.has(m.level)) st.byLevel.set(m.level, []);
      st.byLevel.get(m.level)!.push(m);
      if (m.include && Number.isFinite(m.x) && Number.isFinite(m.y)) present.add(m.level);
    }
    const lv = [...present];
    st.min = lv.length ? Math.min(...lv) : -1;
    st.max = lv.length ? Math.max(...lv) : -1;
    for (let i = st.min + 1; i < st.max; i++) if (!present.has(i)) st.breaks.push(i);
  }
  S.risers = risers;
  S.stacks = stacks;
  S.services = [...services].sort((a, b) => a.localeCompare(b));
  S.badRows = bad;
}

export function riserByKey(key: number | null): Riser | undefined {
  return key == null ? undefined : S.risers.find((r) => r.key === key);
}

export function highlightedStack(): Stack | undefined {
  const r = riserByKey(S.selected);
  return r?.stack ? S.stacks.get(r.stack) : undefined;
}

export function riserVisible(r: Riser): boolean {
  if (r.level < 0 || !Number.isFinite(r.x) || !Number.isFinite(r.y)) return false;
  if (!r.include && !S.settings.showExcluded) return false;
  return !S.settings.hiddenServices.includes(r.service);
}

export function saveRegisterLocal(): void {
  store.set('register', { base: S.regBase, data: S.register.toCsv(), dirty: S.regDirty });
}

/** Call before mutating the register so the change can be undone. */
export function pushUndo(snapshot = S.register.snapshot()): void {
  S.undo.push(snapshot);
  if (S.undo.length > 200) S.undo.shift();
  S.redo.length = 0;
}

/** Call after mutating the register. */
export function registerChanged(): void {
  S.regDirty = true;
  rebuildRisers();
  saveRegisterLocal();
  if (S.selected != null && !S.register.byKey(S.selected)) S.selected = null;
  S.hover = null;
  emit('render', 'panels', 'rail');
}
