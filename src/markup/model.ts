// Markup data model: every markup (comment, shape, stamp, measurement) and the
// issue / reply / review-state data hung on it. Pure: no DOM, no renderer, so it
// is shared by the drawing tools, the PDF/XFDF round-trip, the issue register,
// search and the tests.
//
// Coordinates: all geometry is in STACK coordinates (building px, the shared
// space every aligned sheet is drawn into; see alignment.json). A markup belongs
// to one level and, optionally, one sheet of that level; the sheet decides which
// PDF it is exported to and which scale its measurements use.
//
// Geometry by type (pts):
//   note                              [anchor]                    (icon's top-left)
//   textbox typewriter rect ellipse
//   highlight stamp                   [corner, opposite corner]
//   callout                           [tip, knee, boxCorner, boxOppositeCorner]
//   line arrow distance               [start, end]
//   polygon cloud area polyline
//   perimeter                         [v0, v1, ...]               (polygon types are closed implicitly)
//   ink                               pts unused; inks = strokes
import type { Pt } from '../types.ts';

export const MARKUP_TYPES = [
  'note', 'textbox', 'callout', 'typewriter',
  'line', 'arrow', 'rect', 'ellipse', 'polygon', 'polyline', 'cloud', 'ink',
  'highlight', 'stamp',
  'distance', 'perimeter', 'area',
] as const;
export type MarkupType = (typeof MARKUP_TYPES)[number];

export const MEASURE_TYPES: readonly MarkupType[] = ['distance', 'perimeter', 'area'];
export const TEXT_TYPES: readonly MarkupType[] = ['textbox', 'callout', 'typewriter'];
export const BOX_TYPES: readonly MarkupType[] = ['textbox', 'typewriter', 'rect', 'ellipse', 'highlight', 'stamp'];
export const POLY_TYPES: readonly MarkupType[] = ['polygon', 'cloud', 'area', 'polyline', 'perimeter'];
export const CLOSED_TYPES: readonly MarkupType[] = ['polygon', 'cloud', 'area'];
export const FILLABLE_TYPES: readonly MarkupType[] = ['rect', 'ellipse', 'polygon', 'cloud', 'highlight', 'area', 'textbox', 'callout'];

/** PDF line-ending names (LE). */
export type LineEnd = 'None' | 'OpenArrow' | 'ClosedArrow' | 'Circle' | 'Square' | 'Butt' | 'Diamond' | 'Slash';
export const LINE_ENDS: LineEnd[] = ['None', 'OpenArrow', 'ClosedArrow', 'Circle', 'Square', 'Diamond', 'Butt', 'Slash'];

export interface MarkupStyle {
  /** border / line colour #rrggbb */
  stroke: string;
  /** interior colour #rrggbb, or null for none */
  fill: string | null;
  /** fill drawn solid (translucent via fillOpacity) or as 45° hatch in the fill colour */
  fillMode: 'solid' | 'hatch';
  /** opacity of the whole markup, 0..1 (PDF CA) */
  opacity: number;
  /** line width in PDF points (as on the printed sheet) */
  width: number;
  /** border style; 'cloud' = cloudy border (PDF BE /S /C) */
  line: 'solid' | 'dashed' | 'cloud';
  /** dash pattern of a dashed border, in line widths (on, off, on, off ...); unset: 3 on, 3 off */
  dash?: number[];
  /** size of a cloudy border's arcs: 2 = large (PDF BE /I 2); unset: 1 */
  cloud?: number;
  arrowStart: LineEnd;
  arrowEnd: LineEnd;
  /** text size in PDF points */
  fontSize: number;
  /** text colour #rrggbb */
  textColor: string;
  /**
   * Strength of the fill relative to `opacity`. Unset: shapes keep the light 25 % fill they always
   * had; a shade sets 1, so its fill follows the opacity setting as in PDF-XChange.
   */
  fillOpacity?: number;
  /** how the markup mixes with the drawing: multiply keeps the linework visible under a fill (PDF /BM) */
  blend?: 'normal' | 'multiply';
}

/** Colours of the shape-style gallery (as PDF-XChange's Format > Shape Style). */
export const SHAPE_COLOURS: readonly { name: string; hex: string }[] = [
  { name: 'Red', hex: '#e03131' },
  { name: 'Purple', hex: '#9c36b5' },
  { name: 'Indigo', hex: '#3b5bdb' },
  { name: 'Blue', hex: '#1c7ed6' },
  { name: 'Green', hex: '#2f9e44' },
  { name: 'Yellow', hex: '#fcc419' },
];

/** The area tool in Shade mode: a filled polygon that marks out an area, without a measurement. */
export function shadeDefaults(): MarkupStyle {
  return { ...toolDefaults('polygon'), stroke: '#2f9e44', fill: '#2f9e44', fillOpacity: 1, opacity: 0.45, blend: 'multiply', width: 1 };
}

/** PDF review states (StateModel Review). */
export type ReviewState = 'None' | 'Accepted' | 'Rejected' | 'Cancelled' | 'Completed';
export const REVIEW_STATES: ReviewState[] = ['None', 'Accepted', 'Rejected', 'Cancelled', 'Completed'];

export interface Reply {
  /** unique name (NM) */
  id: string;
  author: string;
  /** ISO date */
  date: string;
  text: string;
}

export type IssueStatus = 'Open' | 'In progress' | 'Closed' | 'Rejected';
export const ISSUE_STATUSES: IssueStatus[] = ['Open', 'In progress', 'Closed', 'Rejected'];
export type Priority = 'Low' | 'Medium' | 'High' | 'Critical';
export const PRIORITIES: Priority[] = ['Low', 'Medium', 'High', 'Critical'];
export const CATEGORIES = ['Riser', 'Discrepancy', 'Missing info', 'Clash', 'Access', 'Coordination', 'Other'];

export interface Issue {
  /** e.g. L5-ACMV-012 */
  id: string;
  title: string;
  status: IssueStatus;
  owner: string;
  /** YYYY-MM-DD or '' */
  due: string;
  priority: Priority;
  category: string;
  discipline: string;
  /** ISO date the markup became an issue */
  raised: string;
}

export interface Markup {
  /** unique name, written to PDF as /NM; stable across round trips */
  id: string;
  /** Original page-local PDF name when it collides with a different sheet's markup. */
  pdfName?: string;
  type: MarkupType;
  /** level name, e.g. "L3" */
  level: string;
  /** sheet id (e.g. ACMV03_01): the PDF it is exported to and whose scale a measurement uses */
  sheet?: string;
  pts: Pt[];
  /** pencil strokes */
  inks?: Pt[][];
  /** text shown in the box / note contents (PDF /Contents, without the issue line) */
  text: string;
  style: MarkupStyle;
  author: string;
  /** PDF /Subj; defaults to the tool name */
  subject: string;
  created: string;
  modified: string;
  /** review status of the comment (PDF StateModel Review) */
  state: ReviewState;
  replies: Reply[];
  issue?: Issue;
  /** stamp label (preset or custom) */
  stamp?: string;
  /** hidden on screen (per markup); author-wide hiding is a view setting */
  hidden?: boolean;
  /** sheet ids this markup was last exported to (used to flag deletions on import) */
  exported?: string[];
  /** set on import when the markup was exported to a sheet and is no longer in that sheet's file: never deleted silently */
  missing?: { since: string; file: string };
  /** where the markup came from, when imported */
  origin?: { file: string; date: string };
  /**
   * Extension hooks (item 8 and later): free-form data owned by other modules,
   * keyed by module name. Kept through every save, export and import
   * (exported inside the /EWC_Markup JSON of the PDF annotation).
   */
  ext?: Record<string, unknown>;
}

export const DEFAULT_STYLE: MarkupStyle = {
  stroke: '#e03131',
  fill: null,
  fillMode: 'solid',
  opacity: 1,
  width: 1,
  line: 'solid',
  arrowStart: 'None',
  arrowEnd: 'None',
  fontSize: 10,
  textColor: '#e03131',
};

/** Style each tool starts with, PDF-XChange-like: red shapes, yellow notes and highlights, blue measurements. */
export function toolDefaults(type: MarkupType): MarkupStyle {
  const s = { ...DEFAULT_STYLE };
  switch (type) {
    case 'note': return { ...s, stroke: '#000000', fill: '#ffd43b' };
    case 'typewriter': return { ...s, stroke: '#000000', textColor: '#1c3fd8', fontSize: 10 };
    case 'textbox': return { ...s, fill: '#ffffff', textColor: '#e03131' };
    case 'callout': return { ...s, fill: '#ffffff', textColor: '#e03131', arrowStart: 'OpenArrow' };
    case 'arrow': return { ...s, arrowEnd: 'OpenArrow' };
    case 'cloud': return { ...s, line: 'cloud' };
    case 'highlight': return { ...s, stroke: '#ffd43b', fill: '#ffd43b', opacity: 0.35, width: 0 };
    case 'stamp': return { ...s, stroke: '#c92a2a', textColor: '#c92a2a', width: 2, fontSize: 16 };
    case 'ink': return { ...s, width: 1.5 };
    case 'distance': case 'perimeter': return { ...s, stroke: '#1971c2', textColor: '#1971c2', arrowStart: 'Butt', arrowEnd: 'Butt' };
    case 'area': return { ...s, stroke: '#1971c2', textColor: '#1971c2', fill: '#1971c2', opacity: 1 };
    default: return s;
  }
}

export const TOOL_NAMES: Record<MarkupType, string> = {
  note: 'Sticky Note', textbox: 'Text Box', callout: 'Callout', typewriter: 'Typewriter',
  line: 'Line', arrow: 'Arrow', rect: 'Rectangle', ellipse: 'Oval', polygon: 'Polygon', polyline: 'Polygonal Line',
  cloud: 'Cloud', ink: 'Pencil', highlight: 'Highlight Area', stamp: 'Stamp',
  distance: 'Distance', perimeter: 'Perimeter', area: 'Area',
};

export const STAMP_PRESETS = ['APPROVED', 'REJECTED', 'FOR INFO', 'REVISE & RESUBMIT', 'NOT IN SCOPE', 'VERIFY ON SITE'];
/** Preset stamp colours: green for approved, red for rejected/revise, blue for information. */
export function stampColour(label: string): string {
  const t = label.toUpperCase();
  if (t.startsWith('APPROVED')) return '#2b8a3e';
  if (t.startsWith('REJECTED') || t.startsWith('REVISE')) return '#c92a2a';
  if (t.startsWith('FOR INFO') || t.startsWith('VERIFY')) return '#1c3fd8';
  if (t.startsWith('NOT IN SCOPE')) return '#5f3dc4';
  return '#c92a2a';
}

// ---------------------------------------------------------------- ids
let seq = 0;
/** A unique annotation name: stable, PDF-safe, unique across sessions and machines. */
export function newName(prefix = 'fsv'): string {
  seq = (seq + 1) % 1296;
  const rnd = Math.floor(Math.random() * 36 ** 6).toString(36).padStart(6, '0');
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36).padStart(2, '0')}${rnd}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

// ---------------------------------------------------------------- geometry
export function bbox(m: Pick<Markup, 'pts' | 'inks'>): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (p: Pt) => {
    if (p[0] < x0) x0 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[0] > x1) x1 = p[0];
    if (p[1] > y1) y1 = p[1];
  };
  m.pts.forEach(add);
  m.inks?.forEach((s) => s.forEach(add));
  if (!Number.isFinite(x0)) return [0, 0, 0, 0];
  return [x0, y0, x1, y1];
}

export function polyLength(pts: Pt[], closed = false): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  if (closed && pts.length > 2) L += Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]);
  return L;
}

/** Shoelace area (absolute). */
export function polyArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]);
  return Math.abs(a) / 2;
}

export function translate(m: Markup, dx: number, dy: number): void {
  m.pts = m.pts.map((p) => [p[0] + dx, p[1] + dy] as Pt);
  if (m.inks) m.inks = m.inks.map((s) => s.map((p) => [p[0] + dx, p[1] + dy] as Pt));
}

/** Rectangle corners normalised to [min, max]. */
export function normRect(a: Pt, b: Pt): [Pt, Pt] {
  return [
    [Math.min(a[0], b[0]), Math.min(a[1], b[1])],
    [Math.max(a[0], b[0]), Math.max(a[1], b[1])],
  ];
}

// ---------------------------------------------------------------- measurement
/**
 * Scale of a sheet: millimetres on site per sheet pixel. From the sheet's stated
 * drawing scale (1:N at dpi) unless the sheet was calibrated.
 */
export function mmPerSheetPx(dpi: number, scaleN: number | undefined, calibrated?: number): number {
  if (calibrated && calibrated > 0) return calibrated;
  if (!scaleN || !dpi) return 0;
  return (25.4 / dpi) * scaleN;
}

export interface MeasureValue {
  /** metres (length) or square metres (area) */
  value: number;
  kind: 'length' | 'area';
  /** short label drawn on the plan, e.g. "8 400 mm", "12.35 m", "23.4 m²" */
  label: string;
}

/** Formats a length in metres: below 10 m in whole mm, above in m with 2 decimals. */
export function fmtLength(m: number): string {
  if (!Number.isFinite(m)) return '–';
  if (Math.abs(m) < 10) return `${Math.round(m * 1000).toLocaleString('en-GB').replace(/,/g, ' ')} mm`;
  return `${m.toFixed(2)} m`;
}

export function fmtArea(m2: number): string {
  if (!Number.isFinite(m2)) return '–';
  return `${m2 < 100 ? m2.toFixed(2) : m2.toFixed(1)} m²`;
}

/**
 * Value of a measurement markup. `stackToMm` is millimetres per stack px for the
 * markup's sheet (sheet scale / that sheet's alignment scale).
 */
export function measureValue(m: Markup, stackToMm: number): MeasureValue | null {
  if (!MEASURE_TYPES.includes(m.type) || !(stackToMm > 0)) return null;
  if (m.type === 'area') {
    const a = (polyArea(m.pts) * stackToMm * stackToMm) / 1e6;
    return { value: a, kind: 'area', label: fmtArea(a) };
  }
  const L = (polyLength(m.pts, false) * stackToMm) / 1000;
  return { value: L, kind: 'length', label: fmtLength(L) };
}

// ---------------------------------------------------------------- issues
/** Next issue id for a level and discipline: L5-ACMV-012 style, 3 digits, never reusing a number. */
export function nextIssueId(level: string, discipline: string, existing: Iterable<string>): string {
  const prefix = `${level}-${discipline}-`;
  let max = 0;
  for (const id of existing) {
    if (!id.startsWith(prefix)) continue;
    const n = parseInt(id.slice(prefix.length), 10);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(3, '0')}`;
}

export function isOverdue(issue: Issue, today = new Date()): boolean {
  if (!issue.due || issue.status === 'Closed' || issue.status === 'Rejected') return false;
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const d = new Date(issue.due + 'T00:00:00');
  return Number.isFinite(d.getTime()) && d < t;
}

/** The readable issue line kept in PDF /Contents, so nothing is lost if a tool drops the custom key. */
export function issueLine(i: Issue): string {
  return `[${i.id}] ${i.title} | Status: ${i.status} | Owner: ${i.owner || '-'} | Due: ${i.due || '-'} | Priority: ${i.priority} | Category: ${i.category || '-'} | Discipline: ${i.discipline}`;
}

/** Parses an issue line back (the inverse of issueLine). Returns null if the text has none. */
export function parseIssueLine(text: string): { issue: Issue; rest: string } | null {
  const lines = text.split(/\r\n|\r|\n/);
  const k = lines.findIndex((l) => /^\[[^\]]+\]/.test(l.trim()) && /\|\s*Status:/.test(l));
  if (k < 0) return null;
  const l = lines[k].trim();
  const id = /^\[([^\]]+)\]/.exec(l)![1].trim();
  const parts = l.replace(/^\[[^\]]+\]\s*/, '').split(/\s*\|\s*/);
  const title = parts[0] ?? '';
  const field = (name: string) => {
    const p = parts.find((x) => x.toLowerCase().startsWith(name.toLowerCase() + ':'));
    const v = p ? p.slice(name.length + 1).trim() : '';
    return v === '-' ? '' : v;
  };
  const status = ISSUE_STATUSES.find((s) => s.toLowerCase() === field('Status').toLowerCase()) ?? 'Open';
  const priority = PRIORITIES.find((p) => p.toLowerCase() === field('Priority').toLowerCase()) ?? 'Medium';
  const issue: Issue = {
    id, title, status, priority,
    owner: field('Owner'), due: field('Due'), category: field('Category'), discipline: field('Discipline') || 'ACMV', raised: '',
  };
  lines.splice(k, 1);
  return { issue, rest: lines.join('\n').trim() };
}

/** PDF /Contents of a markup: its text, plus the issue line when it is an issue, plus the measured value. */
export function contentsOf(m: Markup, measureLabel?: string): string {
  const parts: string[] = [];
  if (m.issue) parts.push(issueLine(m.issue));
  if (measureLabel && !m.text.includes(measureLabel)) parts.push(measureLabel);
  if (m.text) parts.push(m.text);
  if (m.stamp && !m.text) parts.push(m.stamp);
  return parts.join('\n');
}

// ---------------------------------------------------------------- file
export interface MarkupFile {
  version: 1;
  units: string;
  project: string;
  markups: Markup[];
  /** per-sheet calibration: mm on site per sheet px (overrides the stated scale) */
  calibration: Record<string, number>;
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const isPt = (p: unknown): p is Pt => Array.isArray(p) && p.length >= 2 && fin(p[0]) && fin(p[1]);
const colour = (v: unknown, d: string): string => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : d);

export function normaliseStyle(s: any, type: MarkupType): MarkupStyle {
  const d = toolDefaults(type);
  if (!s || typeof s !== 'object') return d;
  return {
    stroke: colour(s.stroke, d.stroke),
    fill: s.fill === null ? null : colour(s.fill, d.fill ?? '') || d.fill,
    fillMode: s.fillMode === 'hatch' ? 'hatch' : 'solid',
    opacity: fin(s.opacity) ? Math.max(0, Math.min(1, s.opacity)) : d.opacity,
    width: fin(s.width) ? Math.max(0, Math.min(50, s.width)) : d.width,
    line: s.line === 'dashed' || s.line === 'cloud' ? s.line : 'solid',
    arrowStart: LINE_ENDS.includes(s.arrowStart) ? s.arrowStart : d.arrowStart,
    arrowEnd: LINE_ENDS.includes(s.arrowEnd) ? s.arrowEnd : d.arrowEnd,
    fontSize: fin(s.fontSize) ? Math.max(4, Math.min(144, s.fontSize)) : d.fontSize,
    textColor: colour(s.textColor, d.textColor),
    // optional: only present when set, so older markups stay exactly as they were
    ...(fin(s.fillOpacity) ? { fillOpacity: Math.max(0, Math.min(1, s.fillOpacity)) } : {}),
    ...(s.blend === 'multiply' || s.blend === 'normal' ? { blend: s.blend as 'normal' | 'multiply' } : {}),
    ...(s.line === 'dashed' && Array.isArray(s.dash) && s.dash.length >= 2 && s.dash.length <= 8 && s.dash.every((d: unknown) => fin(d) && (d as number) > 0 && (d as number) <= 64) ? { dash: s.dash.map(Number) } : {}),
    ...(s.line === 'cloud' && s.cloud === 2 ? { cloud: 2 } : {}),
  };
}

/** The border styles offered (as PDF-XChange's Border list): name, line, dash pattern in line widths. */
export const BORDER_STYLES: readonly { name: string; line: MarkupStyle['line']; dash?: number[]; cloud?: number }[] = [
  { name: 'Solid', line: 'solid' },
  { name: 'Dashed (2 on, 2 off)', line: 'dashed', dash: [2, 2] },
  { name: 'Dashed (3 on, 3 off)', line: 'dashed', dash: [3, 3] },
  { name: 'Dashed (4 on, 4 off)', line: 'dashed', dash: [4, 4] },
  { name: 'Dashed (4-3-2-3)', line: 'dashed', dash: [4, 3, 2, 3] },
  { name: 'Dashed (4-3-16-3)', line: 'dashed', dash: [4, 3, 16, 3] },
  { name: 'Dashed (8-4-4-4)', line: 'dashed', dash: [8, 4, 4, 4] },
  { name: 'Cloudy', line: 'cloud' },
  { name: 'Cloudy Extra', line: 'cloud', cloud: 2 },
];

/** Dash pattern of a style in the unit w stands for (points for a PDF, px on screen); null when not dashed. */
export function dashOf(st: Pick<MarkupStyle, 'line' | 'dash'>, w: number): number[] | null {
  if (st.line !== 'dashed') return null;
  const u = Math.max(1, w);
  return (st.dash?.length ? st.dash : [3, 3]).map((d) => d * u);
}

/** Validates one markup from a file or a PDF's /EWC_Markup. Returns null if it cannot be used. */
export function normaliseMarkup(j: any): Markup | null {
  if (!j || typeof j !== 'object') return null;
  const type = MARKUP_TYPES.find((t) => t === j.type);
  if (!type) return null;
  const pts = Array.isArray(j.pts) ? j.pts.filter(isPt).map((p: Pt) => [p[0], p[1]] as Pt) : [];
  const inks = Array.isArray(j.inks) ? j.inks.map((s: unknown) => (Array.isArray(s) ? s.filter(isPt).map((p: Pt) => [p[0], p[1]] as Pt) : [])).filter((s: Pt[]) => s.length) : undefined;
  if (type === 'ink' ? !inks?.length : !pts.length) return null;
  const m: Markup = {
    id: str(j.id) || newName(),
    type,
    level: str(j.level),
    ...(str(j.sheet) ? { sheet: str(j.sheet) } : {}),
    pts,
    ...(inks ? { inks } : {}),
    text: str(j.text),
    style: normaliseStyle(j.style, type),
    author: str(j.author),
    subject: str(j.subject, TOOL_NAMES[type]),
    created: str(j.created),
    modified: str(j.modified),
    state: REVIEW_STATES.includes(j.state) ? j.state : 'None',
    replies: Array.isArray(j.replies)
      ? j.replies.filter((r: any) => r && typeof r === 'object').map((r: any) => ({ id: str(r.id) || newName('r'), author: str(r.author), date: str(r.date), text: str(r.text) }))
      : [],
  };
  if (j.issue && typeof j.issue === 'object') {
    const i = j.issue;
    m.issue = {
      id: str(i.id),
      title: str(i.title),
      status: ISSUE_STATUSES.includes(i.status) ? i.status : 'Open',
      owner: str(i.owner),
      due: /^\d{4}-\d{2}-\d{2}$/.test(str(i.due)) ? i.due : '',
      priority: PRIORITIES.includes(i.priority) ? i.priority : 'Medium',
      category: str(i.category),
      discipline: str(i.discipline, 'ACMV') || 'ACMV',
      raised: str(i.raised),
    };
  }
  if (str(j.pdfName)) m.pdfName = str(j.pdfName);
  if (str(j.stamp)) m.stamp = str(j.stamp);
  if (j.hidden === true) m.hidden = true;
  if (Array.isArray(j.exported)) m.exported = j.exported.filter((s: unknown) => typeof s === 'string');
  if (j.missing && typeof j.missing === 'object') m.missing = { since: str(j.missing.since), file: str(j.missing.file) };
  if (j.origin && typeof j.origin === 'object') m.origin = { file: str(j.origin.file), date: str(j.origin.date) };
  if (j.ext && typeof j.ext === 'object' && !Array.isArray(j.ext)) m.ext = j.ext;
  return m;
}

export function parseMarkupFile(text: string | null, units = '', project = ''): MarkupFile {
  const out: MarkupFile = { version: 1, units, project, markups: [], calibration: {} };
  if (!text || !text.trim()) return out;
  const j = JSON.parse(text);
  if (!j || typeof j !== 'object') throw new Error('not a markup file');
  const seen = new Set<string>();
  for (const raw of Array.isArray(j.markups) ? j.markups : []) {
    const m = normaliseMarkup(raw);
    if (!m) continue;
    if (seen.has(m.id)) m.id = newName();
    seen.add(m.id);
    out.markups.push(m);
  }
  if (j.calibration && typeof j.calibration === 'object') {
    for (const [k, v] of Object.entries(j.calibration)) if (fin(v) && v > 0) out.calibration[k] = v;
  }
  return out;
}

export function serializeMarkups(f: Omit<MarkupFile, 'version'>): string {
  return JSON.stringify({ version: 1, ...f }, null, 1) + '\n';
}

export function cloneMarkup(m: Markup): Markup {
  return JSON.parse(JSON.stringify(m));
}
