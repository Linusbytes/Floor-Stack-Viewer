// The neutral form of a PDF annotation ("spec"): what pdfio.ts writes into /
// reads from a PDF page, and what xfdf.ts writes into / reads from XFDF. Holds the
// markup <-> annotation mapping both directions, the reply / review-state folding
// and the import merge. No pdf-lib here, so XFDF works without loading it.
import type { Mat } from '../affine.ts';
import type { Pt } from '../types.ts';
import { buildAppearance, rgbArray } from './appearance.ts';
import {
  CLOSED_TYPES,
  LINE_ENDS,
  MEASURE_TYPES,
  REVIEW_STATES,
  TOOL_NAMES,
  contentsOf,
  newName,
  normaliseMarkup,
  parseIssueLine,
  toolDefaults,
  type Issue,
  type LineEnd,
  dashOf,
  type Markup,
  type MarkupType,
  type ReviewState,
} from './model.ts';
import { mapPts, matScale, pdfToStack, stackToPdf, type PageGeom } from './pagemap.ts';

export interface SheetCtx {
  /** One-based page in the source PDF. */
  page?: number;
  id: string;
  level: string;
  dpi: number;
  /** sheet px -> stack px (the sheet's alignment) */
  align: Mat;
  /** file name of the sheet PDF (for XFDF <f href> and origin records) */
  fileName: string;
  /** millimetres on site per stack px for this sheet (for the PDF Measure dictionary); 0/undefined = no Measure dict */
  mmPerStackPx?: number;
}

export interface Spec {
  subtype: string;
  /** PDF page space [x0 y0 x1 y1] */
  rect: number[];
  nm: string;
  t?: string;
  subj?: string;
  contents?: string;
  rc?: string;
  da?: string;
  rotate?: number;
  ds?: string;
  c?: number[];
  ic?: number[];
  ca?: number;
  bs?: { w: number; s: string; d?: number[] };
  be?: { s: string; i: number };
  /** Line/PolyLine: [start, end]; FreeText callout: [tip] */
  le?: string[];
  l?: number[];
  vertices?: number[];
  inkList?: number[][];
  cl?: number[];
  /** [left, top, right, bottom] */
  rd?: number[];
  it?: string;
  /** Text icon / Stamp name */
  name?: string;
  measure?: { r: string; mmPerPt: number };
  ewc?: string;
  ewcIssue?: string;
  f: number;
  m?: Date;
  creation?: Date;
  irtNm?: string;
  rt?: string;
  stateModel?: string;
  state?: string;
  ap?: { ops: string; bbox: number[]; font: boolean; bold: boolean; ca: number; fillCa: number; bm?: 'Multiply' };
}

export interface ImportedAnnot {
  /** null = not representable as a markup (link, widget, text markup, ...) */
  markup: Markup | null;
  subtype: string;
  author: string;
  subject: string;
  /** existing drawing text exported by AutoCAD as Square annotations: not user markups */
  isShx: boolean;
  /** a reply or review state folded into its parent */
  isReplyOrState: boolean;
}

export interface MergeResult {
  markups: Markup[];
  added: number;
  updated: number;
  unchanged: number;
  missing: number;
}

// ---------------------------------------------------------------- export: markup -> specs
const fixed = (v: number) => Math.round(v * 1000) / 1000;
const flat = (pts: Pt[]) => pts.flatMap((p) => [fixed(p[0]), fixed(p[1])]);
const dateOf = (iso: string | undefined): Date | undefined => {
  if (!iso) return undefined;
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d : undefined;
};
const hex = (c: number[]) => '#' + c.slice(0, 3).map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');
const escXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function richText(text: string, fontSize: number, colour: string): string {
  const paras = text.split(/\r\n|\r|\n/).map((p) => `<p dir="ltr">${escXml(p) || '<br/>'}</p>`).join('');
  return (
    '<?xml version="1.0"?><body xmlns="http://www.w3.org/1999/xhtml" xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/" ' +
    `xfa:APIVersion="Acrobat:11.0.0" xfa:spec="2.0.2" style="font-size:${fontSize}pt;text-align:left;color:${colour};font-weight:normal;font-style:normal;font-family:Helvetica;font-stretch:normal">` +
    paras +
    '</body>'
  );
}

/** Text of an XHTML rich-text string. */
export function plainOfRich(rc: string): string {
  return rc
    .replace(/<\?xml[^>]*\?>/g, '')
    .replace(/<br\s*\/?>/gi, '')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+|x[\da-f]+);/gi, (entity, digits: string) => {
      const code = Number(/^x/i.test(digits) ? '0' + digits : digits);
      return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : entity;
    })
    .replace(/&amp;/g, '&')
    .trim();
}

function rdOf(rect: number[], inner?: number[]): number[] | undefined {
  if (!inner) return undefined;
  return [inner[0] - rect[0], rect[3] - inner[3], rect[2] - inner[2], inner[1] - rect[1]].map((v) => fixed(Math.max(0, v)));
}

const pageRotation = (geom: PageGeom) => geom.rotate % 90 === 0 ? (geom.rotate % 360 + 360) % 360 : 0;

/** Annotation specs for a set of markups (parents, then their replies and review states). */
export function buildSpecs(sheet: SheetCtx, geom: PageGeom, markups: Markup[], label?: (m: Markup) => string | undefined): Spec[] {
  const T = stackToPdf(geom, sheet.dpi, sheet.align);
  const rotation = pageRotation(geom);
  const k = matScale(T); // pt per stack px
  const mmPerPt = sheet.mmPerStackPx && sheet.mmPerStackPx > 0 ? sheet.mmPerStackPx / k : 0;
  const out: Spec[] = [];
  for (const m of markups) {
    const lab = MEASURE_TYPES.includes(m.type) ? label?.(m) : undefined;
    const pts = mapPts(T, m.pts);
    const inks = m.inks?.map((s) => mapPts(T, s));
    const ap = buildAppearance(m, { pts, inks, label: lab }, rotation);
    const rect = ap.bbox.map(fixed);
    const st = m.style;
    const ewcJson = { ...m };
    delete (ewcJson as Partial<Markup>).missing;
    const s: Spec = {
      subtype: 'Square',
      rect,
      nm: m.pdfName ?? m.id,
      t: m.author,
      subj: m.subject || TOOL_NAMES[m.type],
      contents: contentsOf(m, lab),
      c: rgbArray(st.stroke),
      ca: fixed(st.opacity),
      bs: { w: fixed(st.width), s: st.line === 'dashed' ? 'D' : 'S', ...(st.line === 'dashed' ? { d: dashOf(st, st.width)!.map(fixed) } : {}) },
      f: 4,
      m: dateOf(m.modified) ?? dateOf(m.created) ?? new Date(),
      creation: dateOf(m.created),
      ewc: JSON.stringify(ewcJson),
      ...(m.issue ? { ewcIssue: JSON.stringify(m.issue) } : {}),
      ap: { ops: ap.ops, bbox: rect, font: ap.usesFont, bold: ap.usesBold, ca: st.opacity, fillCa: st.opacity * ap.fillAlpha, ...(st.blend === 'multiply' || m.type === 'highlight' ? { bm: 'Multiply' as const } : {}) },
    };
    const ic = st.fill ? rgbArray(st.fill) : undefined;
    const measure = mmPerPt ? { r: `1 mm = ${fixed((mmPerPt * 72) / 25.4)} mm`, mmPerPt } : undefined;
    switch (m.type) {
      case 'note':
        s.subtype = 'Text';
        s.name = 'Comment';
        s.c = rgbArray(st.fill ?? '#ffd43b');
        // The appearance already compensates for /Rotate. Avoid a second turn by a NoRotate-aware reader.
        s.f = rotation ? 12 : 28;
        delete s.bs;
        break;
      case 'textbox':
      case 'typewriter':
      case 'callout':
        s.subtype = 'FreeText';
        if (rotation) s.rotate = rotation; // editors that regenerate the text after an edit
        s.c = m.type !== 'typewriter' && st.fill ? rgbArray(st.fill) : undefined;
        s.da = `${rgbArray(st.textColor).join(' ')} rg /Helv ${fixed(st.fontSize)} Tf`;
        s.ds = `font: Helvetica ${fixed(st.fontSize)}pt; text-align:left; color:${st.textColor}`;
        s.rc = richText(m.text, st.fontSize, st.textColor);
        s.rd = rdOf(rect, ap.inner);
        if (m.type === 'typewriter') {
          s.it = 'FreeTextTypewriter';
          s.bs = { w: 0, s: 'S' };
        }
        if (m.type === 'callout') {
          s.it = 'FreeTextCallout';
          s.cl = ap.callout ? flat(ap.callout) : undefined;
          s.le = [st.arrowStart];
        }
        break;
      case 'line':
      case 'arrow':
      case 'distance':
        s.subtype = 'Line';
        s.l = flat(pts.slice(0, 2));
        s.le = [st.arrowStart, st.arrowEnd];
        if (st.arrowStart === 'ClosedArrow' || st.arrowEnd === 'ClosedArrow') s.ic = rgbArray(st.stroke);
        if (m.type === 'distance') {
          s.it = 'LineDimension';
          s.measure = measure;
        }
        break;
      case 'rect':
      case 'highlight':
        s.subtype = 'Square';
        s.ic = m.type === 'highlight' ? rgbArray(st.fill ?? st.stroke) : ic;
        s.rd = rdOf(rect, ap.inner);
        break;
      case 'ellipse':
        s.subtype = 'Circle';
        s.ic = ic;
        s.rd = rdOf(rect, ap.inner);
        break;
      case 'polygon':
      case 'cloud':
      case 'area':
        s.subtype = 'Polygon';
        s.vertices = flat(pts);
        s.ic = ic;
        if (m.type === 'cloud' || st.line === 'cloud') {
          s.be = { s: 'C', i: st.cloud === 2 ? 2 : 1 };
          s.bs = { w: fixed(st.width), s: 'S' };
        }
        if (m.type === 'area') {
          s.it = 'PolygonDimension';
          s.measure = measure;
        }
        break;
      case 'polyline':
      case 'perimeter':
        s.subtype = 'PolyLine';
        s.vertices = flat(pts);
        s.le = [st.arrowStart, st.arrowEnd];
        if (m.type === 'perimeter') {
          s.it = 'PolyLineDimension';
          s.measure = measure;
        }
        break;
      case 'ink':
        s.subtype = 'Ink';
        s.inkList = (inks ?? []).map((st2) => flat(st2));
        break;
      case 'stamp':
        s.subtype = 'Stamp';
        s.name = (m.stamp || m.text || 'Stamp').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'Stamp';
        s.rd = rdOf(rect, ap.inner);
        break;
    }
    out.push(s);
    // replies and the review state: hidden Text annotations "in reply to" the markup
    const at = [rect[0], rect[3] - 20, rect[0] + 20, rect[3]];
    for (const r of m.replies) {
      out.push({
        subtype: 'Text', rect: at, nm: r.id, t: r.author, subj: 'Reply', contents: r.text, f: 28, name: 'Comment',
        m: dateOf(r.date) ?? new Date(), creation: dateOf(r.date), irtNm: m.pdfName ?? m.id, rt: 'R', c: rgbArray('#ffd43b'),
        ap: { ops: '', bbox: at, font: false, bold: false, ca: 1, fillCa: 1 },
      });
    }
    if (m.state && m.state !== 'None') {
      out.push({
        subtype: 'Text', rect: at, nm: `${m.pdfName ?? m.id}-state`, t: m.author, subj: 'Status', contents: `${m.state} set by ${m.author || 'user'}`,
        f: 30, name: 'Comment', m: dateOf(m.modified) ?? new Date(), irtNm: m.pdfName ?? m.id, rt: 'R', stateModel: 'Review', state: m.state,
        ap: { ops: '', bbox: at, font: false, bold: false, ca: 1, fillCa: 1 },
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- import: specs -> markups
const SUPPORTED = new Set(['Text', 'FreeText', 'Line', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Ink', 'Stamp']);

function typeOf(s: Spec): MarkupType | null {
  const it = (s.it ?? '').replace(/^\//, '');
  switch (s.subtype) {
    case 'Text': return 'note';
    case 'FreeText': return it === 'FreeTextTypewriter' ? 'typewriter' : it === 'FreeTextCallout' ? 'callout' : 'textbox';
    case 'Line':
      if (it === 'LineDimension' || s.measure) return 'distance';
      return (s.le ?? []).some((e) => e && e !== 'None') ? 'arrow' : 'line';
    case 'Square': return /highlight/i.test(s.subj ?? '') ? 'highlight' : 'rect';
    case 'Circle': return 'ellipse';
    case 'Polygon':
      if (it === 'PolygonDimension') return 'area';
      return s.be?.s === 'C' ? 'cloud' : 'polygon';
    case 'PolyLine': return it === 'PolyLineDimension' ? 'perimeter' : 'polyline';
    case 'Ink': return 'ink';
    case 'Stamp': return 'stamp';
  }
  return null;
}

const MEASURE_LINE = /^[-\d\s.,']+\s*(mm|cm|m|km|m²|m2|sq m|in|ft|")$/i;

function pairs(a: number[] | undefined): Pt[] {
  const out: Pt[] = [];
  if (!a) return out;
  for (let i = 0; i + 1 < a.length; i += 2) out.push([a[i], a[i + 1]]);
  return out;
}

function innerOf(s: Spec, fallbackPad: number): [number, number, number, number] {
  const [x0, y0, x1, y1] = s.rect;
  const rd = s.rd;
  if (rd && rd.length === 4) return [x0 + rd[0], y0 + rd[3], x1 - rd[2], y1 - rd[1]];
  return [x0 + fallbackPad, y0 + fallbackPad, x1 - fallbackPad, y1 - fallbackPad];
}

function sortedBox(T: Mat, box: [number, number, number, number]): Pt[] {
  const [a, b] = mapPts(T, [[box[0], box[3]], [box[2], box[1]]]);
  return [
    [Math.min(a[0], b[0]), Math.min(a[1], b[1])],
    [Math.max(a[0], b[0]), Math.max(a[1], b[1])],
  ];
}

function daStyle(da: string | undefined): { fontSize?: number; colour?: string } {
  if (!da) return {};
  const fs = /([\d.]+)\s+Tf/.exec(da);
  const rg = /([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg/.exec(da);
  const g = /(^|\s)([\d.]+)\s+g(\s|$)/.exec(da);
  return {
    fontSize: fs ? Number(fs[1]) : undefined,
    colour: rg ? hex([Number(rg[1]), Number(rg[2]), Number(rg[3])]) : g ? hex([Number(g[2]), Number(g[2]), Number(g[2])]) : undefined,
  };
}

function iso(d: Date | undefined): string {
  return d && Number.isFinite(d.getTime()) ? d.toISOString() : '';
}

/** One spec (no reply / state) as a markup, or null when it is not representable. */
function markupOf(s: Spec, sheet: SheetCtx, geom: PageGeom): Markup | null {
  if (!SUPPORTED.has(s.subtype)) return null;
  let base: Markup | null = null;
  if (s.ewc) {
    try {
      base = normaliseMarkup(JSON.parse(s.ewc));
    } catch {
      base = null;
    }
  }
  const pdfType = typeOf(s);
  if (!pdfType) return null;
  // trust our own type when the annotation subtype still agrees with it
  const type: MarkupType = base && subtypeOfType(base.type) === s.subtype ? base.type : pdfType;
  const T = pdfToStack(geom, sheet.dpi, sheet.align);
  const k = matScale(T); // stack px per pt
  const style = { ...(base?.style ?? toolDefaults(type)) };
  // ---- style from the PDF keys (another editor may have changed them)
  // a typewriter is written without a border (BS /W 0): its own width is kept
  if (s.bs && type !== 'typewriter') {
    style.width = s.bs.w;
    if (style.line !== 'cloud') style.line = s.bs.s === 'D' ? 'dashed' : 'solid';
    // the pattern as written (in line widths), unless it is the plain 3-3 one
    const d = s.bs.s === 'D' && Array.isArray(s.bs.d) && s.bs.d.length >= 2 ? s.bs.d.map((v: number) => Math.round((v / Math.max(1, s.bs!.w)) * 100) / 100) : null;
    if (style.line === 'dashed' && d && d.join() !== '3,3' && d.every((v: number) => v > 0)) style.dash = d;
    else delete style.dash;
  }
  if (s.be?.s === 'C') {
    style.line = 'cloud';
    if (s.be.i === 2) style.cloud = 2;
    else delete style.cloud;
  }
  else if (style.line === 'cloud' && s.subtype === 'Polygon' && !s.be) style.line = 'solid';
  if (typeof s.ca === 'number') style.opacity = s.ca;
  if (s.subtype === 'FreeText') {
    if (s.c && s.c.length >= 3 && type !== 'typewriter') style.fill = hex(s.c);
    const da = daStyle(s.da);
    if (da.fontSize) style.fontSize = da.fontSize;
    if (da.colour) style.textColor = da.colour;
    if (type === 'callout' && s.le?.[0] && LINE_ENDS.includes(s.le[0] as LineEnd)) style.arrowStart = s.le[0] as LineEnd;
  } else if (s.subtype === 'Text') {
    if (s.c && s.c.length >= 3) style.fill = hex(s.c);
  } else {
    if (s.c && s.c.length >= 3) style.stroke = hex(s.c);
    if (['Square', 'Circle', 'Polygon'].includes(s.subtype)) style.fill = s.ic && s.ic.length >= 3 ? hex(s.ic) : null;
    if (s.le) {
      if (s.le[0] && LINE_ENDS.includes(s.le[0] as LineEnd)) style.arrowStart = s.le[0] as LineEnd;
      if (s.le[1] && LINE_ENDS.includes(s.le[1] as LineEnd)) style.arrowEnd = s.le[1] as LineEnd;
    }
    if (type === 'stamp' && s.c && s.c.length >= 3) style.textColor = hex(s.c);
  }
  // ---- geometry
  let pts: Pt[] = [];
  let inks: Pt[][] | undefined;
  const pad = (s.bs?.w ?? 1) / 2 + 1;
  switch (s.subtype) {
    case 'Text': {
      // Our earlier NoRotate notes anchored the unrotated rectangle's top left.
      const angle = s.f & 16 ? 0 : pageRotation(geom);
      const x = angle === 180 || angle === 270 ? s.rect[2] : s.rect[0];
      const y = angle === 90 || angle === 180 ? s.rect[1] : s.rect[3];
      pts = mapPts(T, [[x, y]]);
      break;
    }
    case 'FreeText': {
      const box = innerOf(s, type === 'typewriter' ? 0 : pad);
      const bp = sortedBox(T, box);
      if (type === 'callout') {
        const cl = pairs(s.cl);
        const tip = cl[0] ?? [box[0], box[1]];
        const knee = cl.length >= 3 ? cl[1] : (cl[1] ?? tip);
        pts = [...mapPts(T, [tip, knee]), ...bp];
      } else pts = bp;
      break;
    }
    case 'Square':
    case 'Circle':
    case 'Stamp':
      pts = sortedBox(T, innerOf(s, pad));
      break;
    case 'Line':
      pts = mapPts(T, pairs(s.l).slice(0, 2));
      break;
    case 'Polygon':
    case 'PolyLine':
      pts = mapPts(T, pairs(s.vertices));
      break;
    case 'Ink':
      inks = (s.inkList ?? []).map((a) => mapPts(T, pairs(a))).filter((x) => x.length);
      break;
  }
  if (type === 'ink' ? !inks?.length : !pts.length) return null;
  // ---- text: contents without the issue line and the measured value
  let text = s.contents ?? '';
  if (!text && s.rc) text = plainOfRich(s.rc);
  const parsed = parseIssueLine(text);
  if (parsed) text = parsed.rest;
  if (MEASURE_TYPES.includes(type)) {
    const lines = text.split('\n');
    if (lines.length && MEASURE_LINE.test(lines[0].trim())) lines.shift();
    text = lines.join('\n').trim();
  }
  let stamp = base?.stamp;
  if (type === 'stamp') {
    stamp ??= text || s.name?.replace(/_/g, ' ');
    if (text === stamp) text = '';
  }
  // ---- issue: our JSON key, with the readable line in Contents winning where present
  let issue: Issue | undefined = base?.issue;
  if (s.ewcIssue) {
    try {
      const j = JSON.parse(s.ewcIssue);
      const n = normaliseMarkup({ type: 'note', pts: [[0, 0]], issue: j });
      if (n?.issue) issue = n.issue;
    } catch {
      /* keep */
    }
  }
  if (parsed) issue = { ...parsed.issue, raised: issue?.raised || parsed.issue.raised, discipline: parsed.issue.discipline || issue?.discipline || 'ACMV' };
  const m: Markup = {
    ...(base ?? ({} as Markup)),
    id: s.nm || base?.id || newName('pdf'),
    type,
    level: sheet.level,
    sheet: sheet.id,
    pts: type === 'ink' ? [] : pts,
    ...(inks ? { inks } : {}),
    text,
    style,
    author: s.t ?? base?.author ?? '',
    subject: s.subj ?? base?.subject ?? TOOL_NAMES[type],
    created: iso(s.creation) || base?.created || '',
    modified: iso(s.m) || base?.modified || '',
    state: base?.state ?? 'None',
    replies: base?.replies ? base.replies.map((r) => ({ ...r })) : [],
  };
  if (type !== 'ink') delete m.inks;
  if (issue) m.issue = issue;
  else delete m.issue;
  if (stamp) m.stamp = stamp;
  delete m.missing;
  void k;
  return m;
}

export function subtypeOfType(t: MarkupType): string {
  switch (t) {
    case 'note': return 'Text';
    case 'textbox': case 'typewriter': case 'callout': return 'FreeText';
    case 'line': case 'arrow': case 'distance': return 'Line';
    case 'rect': case 'highlight': return 'Square';
    case 'ellipse': return 'Circle';
    case 'polygon': case 'cloud': case 'area': return 'Polygon';
    case 'polyline': case 'perimeter': return 'PolyLine';
    case 'ink': return 'Ink';
    case 'stamp': return 'Stamp';
  }
}

/** Specs read from a PDF page or an XFDF file, as markups with their replies and review states folded in. */
export function importSpecs(specs: Spec[], sheet: SheetCtx, geom: PageGeom): ImportedAnnot[] {
  const out: ImportedAnnot[] = [];
  const byNm = new Map<string, Markup>();
  const children: Spec[] = [];
  for (const s of specs) {
    const author = s.t ?? '';
    const isShx = /^autocad shx text$/i.test(author.trim());
    if (s.irtNm && s.subtype === 'Text') {
      children.push(s);
      out.push({ markup: null, subtype: s.subtype, author, subject: s.subj ?? '', isShx: false, isReplyOrState: true });
      continue;
    }
    const m = isShx ? null : markupOf(s, sheet, geom);
    if (m) {
      // our own replies arrive again as separate annotations: start from those
      m.replies = [];
      m.state = 'None';
      byNm.set(m.id, m);
    }
    out.push({ markup: m, subtype: s.subtype, author, subject: s.subj ?? '', isShx, isReplyOrState: false });
  }
  // replies and states, oldest first so the latest state wins
  const stateTime = new Map<string, number>();
  children.sort((a, b) => (a.m?.getTime() ?? 0) - (b.m?.getTime() ?? 0));
  for (const c of children) {
    const parent = byNm.get(c.irtNm!);
    if (!parent) continue;
    if (c.stateModel || c.state) {
      if ((c.stateModel ?? 'Review') !== 'Review') continue;
      const st = REVIEW_STATES.find((x) => x.toLowerCase() === (c.state ?? '').toLowerCase()) as ReviewState | undefined;
      const t = c.m?.getTime() ?? 0;
      if (st && t >= (stateTime.get(parent.id) ?? -Infinity)) {
        parent.state = st;
        stateTime.set(parent.id, t);
      }
    } else if (!parent.replies.some((r) => r.id === c.nm)) {
      parent.replies.push({ id: c.nm || newName('r'), author: c.t ?? '', date: iso(c.m), text: c.contents ?? (c.rc ? plainOfRich(c.rc) : '') });
    }
  }
  return out;
}

// ---------------------------------------------------------------- merge
const sig = (m: Markup) =>
  JSON.stringify({
    t: m.type, l: m.level, s: m.sheet, p: m.pts.map((p) => p.map((v) => Math.round(v * 100) / 100)), i: m.inks?.map((x) => x.map((p) => p.map((v) => Math.round(v * 100) / 100))),
    x: m.text, st: m.style, a: m.author, su: m.subject, rs: m.state, r: m.replies.map((r) => [r.id, r.author, r.text]), is: m.issue && { ...m.issue, raised: '' }, sp: m.stamp, mi: !!m.missing,
  });

/**
 * Merges markups read from a file into the existing list: matched by id (PDF /NM).
 * Matches are updated, new ones added, and markups that were exported to one of
 * `sheetIds` but are no longer in the file are flagged `missing` (never deleted).
 */
export function mergeImport(existing: Markup[], imported: Markup[], sheetIds: string[], file: string): MergeResult {
  const now = new Date().toISOString();
  // /NM is scoped to the page. Keep an independent viewer identity for each sheet.
  const key = (m: Markup) => JSON.stringify([m.sheet ?? '', m.pdfName ?? m.id]);
  const byId = new Map(imported.map((m) => [key(m), m]));
  const used = new Set(existing.map((m) => m.id));
  let added = 0, updated = 0, unchanged = 0, missing = 0;
  const out: Markup[] = [];
  const seen = new Set<string>();
  for (const ex of existing) {
    const im = byId.get(key(ex));
    if (im) {
      seen.add(key(ex));
      const replies = [...im.replies];
      for (const r of ex.replies) if (!replies.some((x) => x.id === r.id)) replies.push(r);
      const merged: Markup = {
        ...ex,
        ...im,
        id: ex.id,
        replies,
        issue: im.issue ? { ...im.issue, raised: im.issue.raised || ex.issue?.raised || '' } : ex.issue,
        ext: ex.ext || im.ext ? { ...(ex.ext ?? {}), ...(im.ext ?? {}) } : undefined,
        exported: ex.exported,
        origin: ex.origin,
      };
      if (!merged.issue) delete merged.issue;
      if (!merged.ext) delete merged.ext;
      if (!merged.exported) delete merged.exported;
      if (!merged.origin) delete merged.origin;
      delete merged.missing;
      if (sig(merged) === sig(ex)) {
        unchanged++;
        out.push(ex.missing ? merged : ex);
      } else {
        updated++;
        out.push(merged);
      }
    } else if (ex.exported?.some((s) => sheetIds.includes(s)) && (!ex.sheet || sheetIds.includes(ex.sheet))) {
      missing++;
      out.push(ex.missing ? ex : { ...ex, missing: { since: now, file } });
    } else out.push(ex);
  }
  for (const im of imported) {
    if (seen.has(key(im))) continue;
    seen.add(key(im));
    const entry = used.has(im.id) ? { ...im, id: newName(), pdfName: im.pdfName ?? im.id } : im;
    used.add(entry.id);
    added++;
    out.push({ ...entry, origin: { file, date: now }, ...(im.sheet ? { exported: [im.sheet] } : {}) });
  }
  return { markups: out, added, updated, unchanged, missing };
}

export { CLOSED_TYPES };
