// Draws markups on the plan (canvas in CSS px, called by the renderer) and
// finds the markup under a point. Sizes in PDF points scale with the drawing,
// like PDF-XChange: a 1 pt line is 1 pt on the printed sheet.
import { S, emit, levelOpacity, levelSettings, levelTint, sheetShown } from '../state.ts';
import type { Pt } from '../types.ts';
import { BOX_TYPES, CLOSED_TYPES, bbox, dashOf, polyArea, stampColour, type LineEnd, type Markup } from './model.ts';
import { MK, byId, measureLabel } from './store.ts';
import { cloudRadius, fillAlphaOf } from './appearance.ts';

export interface View {
  readonly width: number;
  readonly height: number;
  toScreen(p: Pt): Pt;
}

/** Screen px per PDF point at the current zoom. */
export function ptScale(): number {
  return S.view.zoom * (S.project.dpi / 72);
}

const ISSUE_COLOURS: Record<string, string> = { Open: '#e03131', 'In progress': '#f08c00', Closed: '#2b8a3e', Rejected: '#868e96' };
export function issueColour(status: string): string {
  return ISSUE_COLOURS[status] ?? '#e03131';
}

const hatchCache = new Map<string, CanvasPattern | null>();
function hatch(ctx: CanvasRenderingContext2D, colour: string): CanvasPattern | string {
  let p = hatchCache.get(colour);
  if (p === undefined) {
    const c = document.createElement('canvas');
    c.width = c.height = 10;
    const g = c.getContext('2d')!;
    g.strokeStyle = colour;
    g.lineWidth = 1.4;
    g.beginPath();
    for (const o of [-10, 0, 10]) {
      g.moveTo(o, 10);
      g.lineTo(o + 10, 0);
    }
    g.stroke();
    p = ctx.createPattern(c, 'repeat');
    hatchCache.set(colour, p);
  }
  return p ?? colour;
}

/** Path of a cloudy border along a closed polygon: one semicircle bulging outwards per step. */
export function cloudPath(ctx: CanvasRenderingContext2D | Path2D, pts: Pt[], step: number): void {
  if (pts.length < 2) return;
  let area = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) area += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  const ccw = area < 0;
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-6) continue;
    const n = Math.max(1, Math.round(len / step));
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    for (let k = 0; k < n; k++) {
      const t0 = k / n, t1 = (k + 1) / n;
      const mx = a[0] + (b[0] - a[0]) * (t0 + t1) / 2;
      const my = a[1] + (b[1] - a[1]) * (t0 + t1) / 2;
      ctx.arc(mx, my, len / n / 2, ang + Math.PI, ang, ccw);
    }
  }
}

function lineEnd(ctx: CanvasRenderingContext2D, kind: LineEnd, tip: Pt, from: Pt, size: number, fillColour: string): void {
  if (kind === 'None') return;
  const a = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
  const ca = Math.cos(a), sa = Math.sin(a);
  const P = (along: number, side: number): Pt => [tip[0] - ca * along - sa * side, tip[1] - sa * along + ca * side];
  ctx.beginPath();
  if (kind === 'OpenArrow' || kind === 'ClosedArrow') {
    const l = P(size * 2.2, -size), r = P(size * 2.2, size);
    ctx.moveTo(l[0], l[1]);
    ctx.lineTo(tip[0], tip[1]);
    ctx.lineTo(r[0], r[1]);
    if (kind === 'ClosedArrow') {
      ctx.closePath();
      ctx.fillStyle = fillColour;
      ctx.fill();
    }
    ctx.stroke();
  } else if (kind === 'Circle') {
    ctx.arc(tip[0], tip[1], size * 0.9, 0, Math.PI * 2);
    ctx.stroke();
  } else if (kind === 'Square' || kind === 'Diamond') {
    const s = size * 0.9;
    const pts = kind === 'Square' ? [P(-s, -s), P(-s, s), P(s, s), P(s, -s)] : [P(-s, 0), P(0, s), P(s, 0), P(0, -s)];
    pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.closePath();
    ctx.stroke();
  } else if (kind === 'Butt' || kind === 'Slash') {
    const s = size * 1.5;
    const p = kind === 'Butt' ? [P(0, -s), P(0, s)] : [P(-s * 0.7, -s), P(s * 0.7, s)];
    ctx.moveTo(p[0][0], p[0][1]);
    ctx.lineTo(p[1][0], p[1][1]);
    ctx.stroke();
  }
}

function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r\n|\r|\n/)) {
    if (width <= 0) {
      out.push(para);
      continue;
    }
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      const t = line + word;
      if (line && ctx.measureText(t).width > width && word.trim()) {
        out.push(line.trimEnd());
        line = word.trimStart();
      } else line = t;
    }
    out.push(line);
  }
  return out;
}

function textBlock(ctx: CanvasRenderingContext2D, m: Markup, x: number, y: number, w: number, h: number, k: number, wrapIt: boolean): void {
  const fs = m.style.fontSize * k;
  if (fs < 2.2) return; // unreadably small: skip the work
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, Math.max(w, 1), Math.max(h, 1));
  if (wrapIt) ctx.clip();
  ctx.font = `${fs}px Helvetica, Arial, sans-serif`;
  ctx.fillStyle = m.style.textColor;
  ctx.textBaseline = 'top';
  const pad = 2 * k;
  const lines = wrap(ctx, m.text, wrapIt ? w - 2 * pad : 0);
  lines.forEach((l, i) => ctx.fillText(l, x + pad, y + pad + i * fs * 1.18));
  ctx.restore();
}

function noteIcon(ctx: CanvasRenderingContext2D, x: number, y: number, fill: string, stroke: string): void {
  // the PDF "Comment" icon: a speech bubble, 20 x 18 px, top-left at the anchor
  ctx.beginPath();
  ctx.moveTo(x + 3, y + 1);
  ctx.lineTo(x + 18, y + 1);
  ctx.quadraticCurveTo(x + 20, y + 1, x + 20, y + 3);
  ctx.lineTo(x + 20, y + 11);
  ctx.quadraticCurveTo(x + 20, y + 13, x + 18, y + 13);
  ctx.lineTo(x + 9, y + 13);
  ctx.lineTo(x + 5, y + 18);
  ctx.lineTo(x + 5.5, y + 13);
  ctx.lineTo(x + 3, y + 13);
  ctx.quadraticCurveTo(x + 1, y + 13, x + 1, y + 11);
  ctx.lineTo(x + 1, y + 3);
  ctx.quadraticCurveTo(x + 1, y + 1, x + 3, y + 1);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = stroke;
  ctx.stroke();
  ctx.beginPath();
  for (const ly of [5, 8.5]) {
    ctx.moveTo(x + 5, y + ly);
    ctx.lineTo(x + 16, y + ly);
  }
  ctx.stroke();
}

function labelAt(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, colour: string, k: number, angle = 0): void {
  const fs = Math.max(10, Math.min(15, 9 * k));
  ctx.save();
  ctx.translate(x, y);
  if (angle > Math.PI / 2) angle -= Math.PI;
  if (angle < -Math.PI / 2) angle += Math.PI;
  ctx.rotate(angle);
  ctx.font = `600 ${fs}px system-ui, sans-serif`;
  const w = ctx.measureText(text).width;
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.fillRect(-w / 2 - 3, -fs - 4, w + 6, fs + 4);
  ctx.fillStyle = colour;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText(text, 0, -3);
  ctx.restore();
}

/** Point on the edge of box [x0,y0,x1,y1] nearest to p (where a callout leader meets the box). */
export function boxEdgePoint(b: [number, number, number, number], p: Pt): Pt {
  const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  const cand: Pt[] = [[cx, b[1]], [cx, b[3]], [b[0], cy], [b[2], cy]];
  return cand.reduce((best, c) => (Math.hypot(c[0] - p[0], c[1] - p[1]) < Math.hypot(best[0] - p[0], best[1] - p[1]) ? c : best));
}

export function drawOne(ctx: CanvasRenderingContext2D, m: Markup, sp: Pt[], sinks: Pt[][] | undefined, k: number, focus: boolean): void {
  if (m.style.blend !== 'multiply') return drawBody(ctx, m, sp, sinks, k, focus);
  // Multiply (as PDF-XChange's Blend Mode): the shade darkens the drawing below it, so linework and text stay readable.
  const op = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = 'multiply';
  try {
    drawBody(ctx, m, sp, sinks, k, focus);
  } finally {
    ctx.globalCompositeOperation = op;
  }
}

function drawBody(ctx: CanvasRenderingContext2D, m: Markup, sp: Pt[], sinks: Pt[][] | undefined, k: number, focus: boolean): void {
  const st = m.style;
  const lw = Math.max(st.width > 0 ? 0.8 : 0, st.width * k);
  ctx.lineWidth = lw;
  ctx.strokeStyle = st.stroke;
  ctx.setLineDash(dashOf(st, lw) ?? []);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const fillShape = () => {
    if (!st.fill) return;
    ctx.save();
    if (st.fillMode === 'hatch') ctx.fillStyle = hatch(ctx, st.fill);
    else {
      ctx.fillStyle = st.fill;
      ctx.globalAlpha *= fillAlphaOf(m); // the same translucency as the PDF appearance
    }
    ctx.fill();
    ctx.restore();
  };
  const strokeShape = () => {
    if (st.width > 0) ctx.stroke();
  };
  const rectOf = (a: Pt, b: Pt): [number, number, number, number] => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])];

  switch (m.type) {
    case 'note': {
      const [x, y] = sp[0];
      noteIcon(ctx, x, y, st.fill ?? '#ffd43b', '#1d2127');
      break;
    }
    case 'rect':
    case 'highlight':
    case 'textbox':
    case 'ellipse': {
      const [x, y, w, h] = rectOf(sp[0], sp[1]);
      ctx.beginPath();
      if (m.type === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      else if (st.line === 'cloud') {
        ctx.setLineDash([]);
        cloudPath(ctx, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], Math.max(6, 9 * k) * (st.cloud === 2 ? 1.8 : 1));
      } else ctx.rect(x, y, w, h);
      if (m.type === 'highlight') ctx.globalCompositeOperation = 'multiply';
      fillShape();
      ctx.globalCompositeOperation = 'source-over';
      if (m.type !== 'highlight') strokeShape();
      if (m.type === 'textbox') textBlock(ctx, m, x, y, w, h, k, true);
      break;
    }
    case 'typewriter': {
      const [x, y, w, h] = rectOf(sp[0], sp[1]);
      textBlock(ctx, m, x, y, w, h, k, false);
      if (!m.text && focus) {
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = '#868e96';
        ctx.strokeRect(x, y, w, h);
      }
      break;
    }
    case 'callout': {
      const [tip, knee, b0, b1] = sp;
      const [x, y, w, h] = rectOf(b0, b1);
      const edge = boxEdgePoint([x, y, x + w, y + h], knee);
      ctx.beginPath();
      ctx.moveTo(tip[0], tip[1]);
      ctx.lineTo(knee[0], knee[1]);
      ctx.lineTo(edge[0], edge[1]);
      strokeShape();
      ctx.setLineDash([]);
      lineEnd(ctx, st.arrowStart, tip, knee, Math.max(3, 3 * k + lw), st.stroke);
      ctx.setLineDash(dashOf(st, lw) ?? []);
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      fillShape();
      strokeShape();
      textBlock(ctx, m, x, y, w, h, k, true);
      break;
    }
    case 'line':
    case 'arrow':
    case 'distance': {
      const [a, b] = sp;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      strokeShape();
      ctx.setLineDash([]);
      const size = Math.max(3, 3 * k + lw);
      lineEnd(ctx, st.arrowStart, a, b, size, st.stroke);
      lineEnd(ctx, st.arrowEnd, b, a, size, st.stroke);
      if (m.type === 'distance') {
        const lab = measureLabel(m);
        if (lab) labelAt(ctx, lab, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, st.textColor, k, Math.atan2(b[1] - a[1], b[0] - a[0]));
      }
      break;
    }
    case 'polygon':
    case 'cloud':
    case 'area':
    case 'polyline':
    case 'perimeter': {
      const closed = CLOSED_TYPES.includes(m.type);
      ctx.beginPath();
      if (st.line === 'cloud' && closed && sp.length > 2) {
        ctx.setLineDash([]);
        cloudPath(ctx, sp, Math.max(6, 2 * cloudRadius(st.width) * k * (st.cloud === 2 ? 1.8 : 1)));
      } else {
        sp.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
        if (closed) ctx.closePath();
      }
      if (closed) fillShape();
      strokeShape();
      if (!closed && sp.length > 1) {
        ctx.setLineDash([]);
        const size = Math.max(3, 3 * k + lw);
        lineEnd(ctx, st.arrowStart, sp[0], sp[1], size, st.stroke);
        lineEnd(ctx, st.arrowEnd, sp[sp.length - 1], sp[sp.length - 2], size, st.stroke);
      }
      if (m.type === 'area' || m.type === 'perimeter') {
        const lab = measureLabel(m);
        if (lab) {
          let c: Pt;
          if (m.type === 'area' && sp.length > 2 && polyArea(sp) > 0) {
            c = [sp.reduce((s, p) => s + p[0], 0) / sp.length, sp.reduce((s, p) => s + p[1], 0) / sp.length];
          } else c = sp[sp.length - 1];
          labelAt(ctx, lab, c[0], c[1], st.textColor, k);
        }
      }
      break;
    }
    case 'ink': {
      for (const s of sinks ?? []) {
        ctx.beginPath();
        s.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
        ctx.stroke();
      }
      break;
    }
    case 'stamp': {
      const [x, y, w, h] = rectOf(sp[0], sp[1]);
      const col = st.stroke || stampColour(m.stamp ?? '');
      const r = Math.min(w, h) * 0.18;
      ctx.setLineDash([]);
      ctx.lineWidth = Math.max(1, st.width * k);
      ctx.strokeStyle = col;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.stroke();
      const inset = Math.max(1.5, st.width * k * 1.6);
      ctx.lineWidth = Math.max(0.6, st.width * k * 0.45);
      ctx.beginPath();
      ctx.roundRect(x + inset, y + inset, Math.max(1, w - 2 * inset), Math.max(1, h - 2 * inset), Math.max(0, r - inset));
      ctx.stroke();
      const label = m.stamp ?? 'STAMP';
      let fs = h * 0.5;
      ctx.font = `bold ${fs}px Helvetica, Arial, sans-serif`;
      const tw = ctx.measureText(label).width;
      if (tw > w * 0.86) fs *= (w * 0.86) / tw;
      if (fs > 2) {
        ctx.font = `bold ${fs}px Helvetica, Arial, sans-serif`;
        ctx.fillStyle = col;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, x + w / 2, y + h / 2 + fs * 0.05);
        ctx.textAlign = 'start';
      }
      break;
    }
  }
  ctx.setLineDash([]);
}

// ---------------------------------------------------------------- what shows
type Box = [number, number, number, number];

/** A markup that shows for a focus level. */
interface Item {
  m: Markup;
  /** strength: 1 on the focus level, faded on a ghost level */
  a: number;
  onFocus: boolean;
  /** outline colour of a markup of another level */
  tint: string;
}

/** Everything about the stack (not the markups) that decides which markups show and how strongly. */
interface Frame {
  focus: number;
  alphas: number[];
  tints: string[];
  key: string;
}

function frameOf(focus: number): Frame {
  // as the levels show once a level step has settled (the step's cross-fade lasts 150 ms; markups switch with its middle)
  const pos = S.focusPos, anim = S.anim;
  S.focusPos = focus;
  S.anim = null;
  let alphas: number[], tints: string[];
  try {
    const depth = MK.prefs.scope === 'depth';
    alphas = S.levels.map((_, i) => {
      if (i === focus) return levelSettings(i).visible ? 1 : 0;
      if (!depth) return 0;
      const a = levelOpacity(i);
      return a < 0.02 ? 0 : Math.max(0.18, Math.min(0.4, a));
    });
    tints = S.levels.map((_, i) => (i === focus ? '' : levelTint(i)));
  } finally {
    S.focusPos = pos;
    S.anim = anim;
  }
  // a selected markup shows even when it is hidden: the hidden ones among the selection are part of the key
  let shownAnyway = '';
  if (MK.selected.length) for (const id of MK.selected) {
    const m = byId(id);
    if (m && filtered(m)) shownAnyway += id + ',';
  }
  const key = [focus, MK.prefs.scope, MK.prefs.showAll, MK.prefs.hiddenAuthors.join(','), alphas.map((a) => a.toFixed(3)).join(','), shownAnyway, S.project.dpi, S.settings.activeSets.join(',')].join('|');
  return { focus, alphas, tints, key };
}

// (a markup belongs to one drawing: it is not shown while that drawing's stack is switched off)
const filtered = (m: Markup) => !!m.hidden || !MK.prefs.showAll || MK.prefs.hiddenAuthors.includes(m.author) || !sheetShown(m.sheet);

function itemsOf(fr: Frame): Item[] {
  const li = new Map(S.levels.map((l, i) => [l, i]));
  const sel = MK.selected.length ? new Set(MK.selected) : null;
  const ghosts: Item[] = [], own: Item[] = [];
  for (const m of MK.list) {
    const i = li.get(m.level);
    if (i === undefined) continue;
    const a = fr.alphas[i];
    if (a <= 0 || (filtered(m) && !sel?.has(m.id))) continue;
    (i === fr.focus ? own : ghosts).push({ m, a, onFocus: i === fr.focus, tint: fr.tints[i] });
  }
  return ghosts.concat(own); // the focus level's markups lie on top
}

const boxes = new WeakMap<Markup, { pts: Pt[]; inks: Pt[][] | undefined; box: Box }>();
/** Bounding box in stack px, kept until the markup's points are replaced (they are never changed in place). */
function boxOf(m: Markup): Box {
  const c = boxes.get(m);
  if (c && c.pts === m.pts && c.inks === m.inks) return c.box;
  const box = bbox(m);
  boxes.set(m, { pts: m.pts, inks: m.inks, box });
  return box;
}

// the markups showing now (drawn, hit-tested), found again only when something that decides them changes
let lastView: View | null = null;
let vis: Item[] = [];
let visKey = '';
let visOwn: Item[] = [];
let visById = new Map<string, Item>();

function refreshVis(fr: Frame): void {
  const key = `${fr.key}#${MK.rev}#${MK.editRev}#${MK.hotRev}#${MK.list.length}`;
  if (key === visKey) return;
  visKey = key;
  vis = itemsOf(fr);
  visOwn = vis.filter((it) => it.onFocus);
  visById = new Map(vis.map((it) => [it.m.id, it]));
}

// ---------------------------------------------------------------- painting one markup
type ToScreen = (p: Pt) => Pt;

/** A markup with what belongs to it (another level's outline, issue tag, "missing" flag). Returns its box on screen. */
function paint(ctx: CanvasRenderingContext2D, it: Item, toScreen: ToScreen, k: number): Box {
  const m = it.m;
  const sp = m.pts.map(toScreen);
  const sinks = m.inks?.map((s) => s.map(toScreen));
  const b = bbox({ pts: sp, inks: sinks });
  if (m.type === 'note') {
    b[2] = b[0] + 20;
    b[3] = b[1] + 18;
  }
  ctx.globalAlpha = it.a * m.style.opacity;
  drawOne(ctx, m, sp, sinks, k, it.onFocus);
  ctx.globalAlpha = 1;
  if (!it.onFocus) {
    // a markup of another level: a thin outline in that level's colour says where it is from
    ctx.globalAlpha = it.a;
    ctx.setLineDash([2, 3]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = it.tint;
    ctx.strokeRect(b[0] - 3, b[1] - 3, b[2] - b[0] + 6, b[3] - b[1] + 6);
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    return b;
  }
  if (m.issue) {
    ctx.font = '600 10px system-ui, sans-serif';
    const t = m.issue.id;
    const w = ctx.measureText(t).width + 8;
    const x = b[2] + 4, y = b[1] - 14;
    ctx.fillStyle = issueColour(m.issue.status);
    ctx.beginPath();
    ctx.roundRect(x, y, w, 13, 3);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillText(t, x + 4, y + 10);
  }
  if (m.missing) {
    ctx.strokeStyle = '#e03131';
    ctx.setLineDash([5, 3]);
    ctx.lineWidth = 1.5;
    ctx.strokeRect(b[0] - 5, b[1] - 5, b[2] - b[0] + 10, b[3] - b[1] + 10);
    ctx.setLineDash([]);
    ctx.fillStyle = '#e03131';
    ctx.font = 'bold 12px system-ui, sans-serif';
    ctx.fillText('!', b[0] - 10, b[1] - 6);
  }
  return b;
}

function screenBox(m: Markup, toScreen: ToScreen): Box {
  const b = boxOf(m);
  const a = toScreen([b[0], b[1]]), c = toScreen([b[2], b[3]]);
  return m.type === 'note' ? [a[0], a[1], a[0] + 20, a[1] + 18] : [a[0], a[1], c[0], c[1]];
}

// ---------------------------------------------------------------- the ready-made picture
// Drawing every markup every frame is what made a stack with many shades slow: each shade that darkens the
// drawing under it (Multiply) makes the graphics card copy what is already there before it can blend. So the
// markups that are not being edited are drawn once, into a picture the size of the plan plus a margin, and a
// frame only lays that picture over the plan. Panning moves the picture; zooming stretches it until a new one
// is ready (it is drawn a few milliseconds at a time, between frames, so the plan never waits for it). The
// markups being edited (MK.hot) are left out of the picture and drawn afresh, on top.
//
// Shades multiply and other markups cover, in any order, so one see-through picture cannot hold both. Each
// operation, though, turns the plan's colour P into a*P + b: Multiply by f gives (a*f)*P + b*f, covering with
// colour c at strength s gives a*(1-s)*P + b*(1-s) + c*s. Two pictures carry a and b: the plan is multiplied
// by the first and the second is added. The result is the same as drawing every markup in turn.
// A stack with no Multiply at all needs only one ordinary see-through picture.

/** Settings and counters, on window.fsv for the benchmark (tools/bench-markups.mjs). */
export const markupDraw = {
  /** 'direct': every markup every frame, as before the picture cache */
  mode: 'layer' as 'layer' | 'direct',
  /**
   * pictures kept in main memory instead of on the graphics card. Measured (tools/bench-markups.mjs, 5,000
   * markups): made 4x faster in main memory, where Multiply costs nothing extra, and laid over the plan as fast.
   */
  cpu: true,
  /** fewer markups than this are simply drawn every frame */
  small: 48,
  builds: 0,
  buildMs: 0,
};
const MARGIN = 160; // CSS px of picture beyond each edge of the plan

interface Cv {
  c: HTMLCanvasElement;
  g: CanvasRenderingContext2D;
  /** g, but anything that covers is drawn in black (picture "a") */
  black: CanvasRenderingContext2D;
  cpu: boolean;
}
interface Layer {
  /** multiply picture (a); null when no markup multiplies */
  A: Cv | null;
  /** add picture (b), or the one see-through picture */
  B: Cv;
  frame: Frame;
  rev: number;
  /** markups left out (they were being edited when it was made) */
  ex: Set<string>;
  ids: Set<string>;
  items: Item[];
  next: number;
  done: boolean;
  zoom: number;
  x: number;
  y: number;
  dpr: number;
  /** margin, device px */
  m: number;
  t0: number;
}
let front: Layer | null = null;
let job: Layer | null = null;
const pool: Cv[] = [];

function blackOf(g: CanvasRenderingContext2D): CanvasRenderingContext2D {
  const fns = new Map<string | symbol, unknown>();
  return new Proxy(g, {
    get(t, p) {
      const v = (t as unknown as Record<string | symbol, unknown>)[p];
      if (typeof v !== 'function') return v;
      let f = fns.get(p);
      if (!f) fns.set(p, (f = v.bind(t)));
      return f;
    },
    set(t, p, v) {
      if ((p === 'fillStyle' || p === 'strokeStyle') && t.globalCompositeOperation === 'source-over') {
        if (typeof v !== 'string') v = hatch(t, '#000000');
        else {
          const m = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)$/.exec(v);
          v = m ? `rgba(0,0,0,${m[1]})` : '#000000';
        }
      }
      (t as unknown as Record<string | symbol, unknown>)[p] = v;
      return true;
    },
  });
}

function canvasFor(w: number, h: number): Cv {
  let cv = pool.pop();
  if (cv && cv.cpu !== markupDraw.cpu) {
    cv.c.width = cv.c.height = 0;
    cv = undefined;
  }
  if (!cv) {
    const c = document.createElement('canvas');
    const g = c.getContext('2d', markupDraw.cpu ? { willReadFrequently: true } : undefined)!;
    cv = { c, g, black: blackOf(g), cpu: markupDraw.cpu };
  }
  if (cv.c.width !== w || cv.c.height !== h) {
    cv.c.width = w;
    cv.c.height = h;
  }
  return cv;
}
function release(L: Layer | null): void {
  if (!L) return;
  for (const cv of [L.A, L.B]) {
    if (!cv) continue;
    if (pool.length < 4) pool.push(cv);
    else cv.c.width = cv.c.height = 0;
  }
}
function dropLayers(): void {
  release(front);
  release(job);
  front = job = null;
  for (const cv of pool.splice(0)) cv.c.width = cv.c.height = 0;
}

const multiplies = (m: Markup) => m.style.blend === 'multiply' || m.type === 'highlight';

function begin(fr: Frame, items: Item[], view: View, dpr: number): Layer {
  const m = Math.round(MARGIN * dpr);
  const w = Math.round(view.width * dpr) + 2 * m, h = Math.round(view.height * dpr) + 2 * m;
  const ex = new Set(MK.hot);
  const ab = items.some((it) => multiplies(it.m) && !ex.has(it.m.id));
  const B = canvasFor(w, h);
  const A = ab ? canvasFor(w, h) : null;
  for (const cv of [A, B]) {
    if (!cv) continue;
    const g = cv.g;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    g.setLineDash([]);
    if (!ab) g.clearRect(0, 0, w, h);
    else {
      g.fillStyle = cv === A ? '#ffffff' : '#000000';
      g.fillRect(0, 0, w, h);
    }
    g.setTransform(dpr, 0, 0, dpr, m, m);
  }
  markupDraw.builds++;
  return { A, B, frame: fr, rev: MK.rev, ex, ids: new Set(items.map((it) => it.m.id)), items, next: 0, done: false, zoom: S.view.zoom, x: S.view.x, y: S.view.y, dpr, m, t0: performance.now() };
}

/** Draws more of a picture, for at most `budget` ms. */
function advance(L: Layer, budget: number): void {
  const t0 = performance.now();
  const z = L.zoom, k = z * (S.project.dpi / 72);
  const toScreen: ToScreen = (p) => [p[0] * z + L.x, p[1] * z + L.y];
  // the part of the stack the picture covers, with room for what is drawn outside a markup's own box
  const pad = 40 / z, mm = L.m / L.dpr;
  const x0 = (-mm - L.x) / z - pad, y0 = (-mm - L.y) / z - pad;
  const x1 = (L.B.c.width / L.dpr - mm - L.x) / z + pad, y1 = (L.B.c.height / L.dpr - mm - L.y) / z + pad;
  let n = 0;
  while (L.next < L.items.length) {
    const it = L.items[L.next++];
    if (L.ex.has(it.m.id)) continue;
    const b = boxOf(it.m);
    if (b[2] < x0 || b[3] < y0 || b[0] > x1 || b[1] > y1) continue;
    paint(L.B.g, it, toScreen, k);
    if (L.A) paint(L.A.black, it, toScreen, k);
    if ((++n & 7) === 0 && performance.now() - t0 > budget) break;
  }
  if (L.next >= L.items.length) {
    L.done = true;
    markupDraw.buildMs = +(performance.now() - L.t0).toFixed(1);
  }
}

/** Lays a picture over the plan as the view is now (moved, or stretched if the zoom has changed since it was made). */
function lay(ctx: CanvasRenderingContext2D, L: Layer, dpr: number): void {
  const s = S.view.zoom / L.zoom;
  let dx = dpr * S.view.x - s * (L.m + dpr * L.x), dy = dpr * S.view.y - s * (L.m + dpr * L.y);
  if (s === 1) {
    dx = Math.round(dx);
    dy = Math.round(dy);
  }
  const w = L.B.c.width * s, h = L.B.c.height * s;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  if (L.A) {
    ctx.globalCompositeOperation = 'multiply';
    ctx.drawImage(L.A.c, dx, dy, w, h);
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(L.B.c, dx, dy, w, h);
  } else {
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(L.B.c, dx, dy, w, h);
  }
  ctx.restore();
}

/** True when a picture holds the markups as they are now (apart from those being edited, which are drawn on top). */
function current(L: Layer, fr: Frame): boolean {
  if (L.frame.key !== fr.key || L.rev !== MK.rev) return false;
  if (!MK.hot.size) return L.ex.size === 0; // editing has paused: the edited markups go back into the picture
  for (const id of MK.hot) if (!L.ex.has(id) && L.ids.has(id)) return false;
  return true;
}
/** True when a picture, laid over the plan, is sharp and reaches every edge. */
function covers(L: Layer, dpr: number, slack: number): boolean {
  if (L.dpr !== dpr || L.zoom !== S.view.zoom) return false;
  return Math.abs(S.view.x - L.x) * dpr <= L.m * slack && Math.abs(S.view.y - L.y) * dpr <= L.m * slack;
}

/**
 * Draws the markups. `exact`: every markup is drawn now, straight onto the plan (a snapshot or an
 * export must not show a picture that is still being made).
 */
export function drawMarkups(ctx: CanvasRenderingContext2D, view: View, exact = false): void {
  lastView = view;
  if (!MK.list.length) {
    vis = visOwn = [];
    visById.clear();
    visKey = '';
    if (front || job) dropLayers();
    return;
  }
  const dpr = ctx.getTransform().a || 1;
  const fr = frameOf(Math.round(S.focusPos));
  refreshVis(fr);
  const toScreen: ToScreen = (p) => view.toScreen(p);
  const k = ptScale();
  ctx.save();
  if (exact || markupDraw.mode === 'direct' || vis.length <= markupDraw.small) {
    if (!exact && (front || job)) dropLayers();
    const W = view.width, H = view.height, pad = 30;
    for (const it of vis) {
      const b = screenBox(it.m, toScreen);
      if (b[2] < -pad || b[3] < -pad || b[0] > W + pad || b[1] > H + pad) continue;
      paint(ctx, it, toScreen, k);
    }
  } else {
    // the level being stepped to is made ready while the step's cross-fade runs
    const next = S.anim && Math.round(S.anim.to) !== fr.focus ? frameOf(Math.round(S.anim.to)) : fr;
    if (job?.done && job.frame.key === fr.key && current(job, fr)) {
      release(front);
      front = job;
      job = null;
    }
    const shown = front && front.frame.key === fr.key && front.dpr === dpr ? front : null;
    const have = shown && next === fr && current(shown, fr) && covers(shown, dpr, job ? 1 : 0.5);
    if (!have) {
      const stale = job && (job.frame.key !== next.key || !current(job, next) || job.dpr !== dpr);
      if (!job || stale || (job.done && !covers(job, dpr, 0.5))) {
        release(job);
        job = begin(next, next === fr ? vis : itemsOf(next), view, dpr);
      }
      if (!job.done) {
        // a change to the markups themselves is finished within this frame when it is small; a picture for a
        // new view, or for the level being stepped to, takes a few ms of each frame until it is done
        const content = !shown || !current(shown, fr);
        advance(job, content && job.next === 0 ? 28 : 6);
      }
      if (job.done && job.frame.key === fr.key) {
        release(front);
        front = job;
        job = null;
        // made for a view that has moved on since: the next frame starts another
        if (!covers(front, dpr, 0.5)) emit('render');
      } else if (!job.done) emit('render');
    } else if (job) {
      release(job);
      job = null;
    }
    const L = front && front.frame.key === fr.key && front.dpr === dpr ? front : job && job.frame.key === fr.key ? job : null;
    if (L) lay(ctx, L, dpr);
    // the markups being edited, and those the picture shown was made without
    const live = L === front && L ? L.ex : null;
    if (MK.hot.size || live?.size) {
      for (const it of vis) if (MK.hot.has(it.m.id) || live?.has(it.m.id)) paint(ctx, it, toScreen, k);
    }
  }
  chrome(ctx, toScreen);
  ctx.restore();
}

/** Selection and hover outlines, handles, the flash after a jump: always drawn afresh, on top. */
function chrome(ctx: CanvasRenderingContext2D, toScreen: ToScreen): void {
  const outline = (m: Markup, sel: boolean) => {
    const b = screenBox(m, toScreen);
    ctx.strokeStyle = sel ? '#1c7ed6' : 'rgba(28,126,214,0.6)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(b[0] - 4, b[1] - 4, b[2] - b[0] + 8, b[3] - b[1] + 8);
    ctx.setLineDash([]);
  };
  ctx.globalAlpha = 1;
  for (const id of MK.selected) {
    const it = visById.get(id);
    if (it) outline(it.m, true);
  }
  if (MK.hover && !MK.selected.includes(MK.hover)) {
    const it = visById.get(MK.hover);
    if (it) outline(it.m, false);
  }
  if (MK.selected.length === 1) {
    const it = visById.get(MK.selected[0]);
    if (it) for (const p of handlesOf(it.m, toScreen)) {
      if (!p) continue;
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = '#1c7ed6';
      ctx.lineWidth = 1.2;
      ctx.fillRect(p[0] - 3.5, p[1] - 3.5, 7, 7);
      ctx.strokeRect(p[0] - 3.5, p[1] - 3.5, 7, 7);
    }
  }
  const fl = MK.flash;
  const it = fl && performance.now() < fl.until ? visById.get(fl.id) : undefined;
  if (fl && it) {
    const b = screenBox(it.m, toScreen);
    const ph = (fl.until - performance.now()) / 1600;
    const r = 10 + 28 * (1 - ph);
    ctx.globalAlpha = Math.max(0, ph);
    ctx.strokeStyle = '#ff922b';
    ctx.lineWidth = 4;
    ctx.strokeRect(b[0] - r, b[1] - r, b[2] - b[0] + 2 * r, b[3] - b[1] + 2 * r);
    ctx.globalAlpha = 1;
  }
}

// ---------------------------------------------------------------- handles
/**
 * Handles of a selected markup, in screen px. Lines and polygons: one per vertex. Boxes (rectangle,
 * oval, highlight, text box, stamp): 0 and 1 are the two stored corners, 2 and 3 the other two corners,
 * 4 to 7 the middles of the top, bottom, left and right edges (see resizeBox). An edge handle is left
 * out (null) while the box is too small on screen to tell it from the corners.
 */
function handlesOf(m: Markup, toScreen: ToScreen): (Pt | null)[] {
  if (m.type === 'note' || m.type === 'ink') return [];
  const sp = m.pts.map(toScreen);
  if (!BOX_TYPES.includes(m.type) || sp.length !== 2) return sp;
  const [a, b] = sp;
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
  const wide = Math.abs(b[0] - a[0]) >= 22, tall = Math.abs(b[1] - a[1]) >= 22;
  return [a, b, [b[0], a[1]], [a[0], b[1]], wide ? [mx, a[1]] : null, wide ? [mx, b[1]] : null, tall ? [a[0], my] : null, tall ? [b[0], my] : null];
}

/** The corners of a box after handle i (as numbered in handlesOf) is dragged to p. `keep` holds the box's proportions on a corner handle. */
export function resizeBox(pts: Pt[], i: number, p: Pt, keep = false): Pt[] {
  const a: Pt = [pts[0][0], pts[0][1]], b: Pt = [pts[1][0], pts[1][1]];
  if (i < 4) {
    // the corner being dragged takes x from one stored corner and y from the other; the opposite corner stays
    const xOfA = i === 0 || i === 3, yOfA = i === 0 || i === 2;
    const fx = xOfA ? b[0] : a[0], fy = yOfA ? b[1] : a[1];
    let [x, y] = p;
    const w = Math.abs(b[0] - a[0]), h = Math.abs(b[1] - a[1]);
    if (keep && w > 0 && h > 0) {
      const s = Math.max(Math.abs(x - fx) / w, Math.abs(y - fy) / h);
      x = fx + (x >= fx ? 1 : -1) * s * w;
      y = fy + (y >= fy ? 1 : -1) * s * h;
    }
    (xOfA ? a : b)[0] = x;
    (yOfA ? a : b)[1] = y;
  } else if (i === 4) a[1] = p[1];
  else if (i === 5) b[1] = p[1];
  else if (i === 6) a[0] = p[0];
  else if (i === 7) b[0] = p[0];
  return [a, b];
}

/** The one selected markup, if it shows on the focus level. */
function selectedOne(): Markup | null {
  if (MK.selected.length !== 1 || !lastView) return null;
  const it = visById.get(MK.selected[0]);
  return it?.onFocus ? it.m : null;
}

/** Mouse cursor over handle i of the selected markup. */
export function handleCursor(i: number): string {
  const m = selectedOne();
  if (!m || !BOX_TYPES.includes(m.type) || m.pts.length !== 2) return 'crosshair';
  if (i === 4 || i === 5) return 'ns-resize';
  if (i === 6 || i === 7) return 'ew-resize';
  const [a, b] = m.pts;
  const main = a[0] <= b[0] === a[1] <= b[1]; // the stored corners lie on the top-left to bottom-right diagonal
  return main === i < 2 ? 'nwse-resize' : 'nesw-resize';
}

// ---------------------------------------------------------------- hit testing (in stack px, so nothing is kept per frame)
function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = dx * dx + dy * dy;
  let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

function inPoly(p: Pt, pts: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Distance from a stack point to a markup's shape, in stack px (0 inside a filled one); `px`: stack px per screen px. */
function hitDist(m: Markup, p: Pt, px: number, reach: number): number {
  let [x0, y0, x1, y1] = boxOf(m);
  if (m.type === 'note') {
    x1 = x0 + 20 * px;
    y1 = y0 + 18 * px;
  }
  if (p[0] < x0 - reach || p[0] > x1 + reach || p[1] < y0 - reach || p[1] > y1 + reach) return Infinity;
  const inBox = p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
  switch (m.type) {
    case 'note': case 'stamp': case 'textbox': case 'typewriter': case 'highlight':
      return inBox ? 0 : Infinity;
    case 'callout': {
      const s = m.pts;
      const b: Box = [Math.min(s[2][0], s[3][0]), Math.min(s[2][1], s[3][1]), Math.max(s[2][0], s[3][0]), Math.max(s[2][1], s[3][1])];
      if (p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3]) return 0;
      return Math.min(segDist(p, s[0], s[1]), segDist(p, s[1], boxEdgePoint(b, s[1])));
    }
    case 'rect': case 'ellipse': {
      if (m.style.fill && inBox) return 0;
      const c: Pt[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      return Math.min(...c.map((a, i) => segDist(p, a, c[(i + 1) % 4])));
    }
    case 'ink': {
      let best = Infinity;
      for (const s of m.inks ?? []) for (let i = 1; i < s.length; i++) best = Math.min(best, segDist(p, s[i - 1], s[i]));
      return best;
    }
    default: {
      const s = m.pts;
      const closed = CLOSED_TYPES.includes(m.type);
      if (closed && s.length > 2 && inPoly(p, s) && (m.style.fill || m.type === 'area')) return 0;
      let best = Infinity;
      const n = s.length;
      for (let i = 0; i < n - 1 + (closed ? 1 : 0); i++) best = Math.min(best, segDist(p, s[i], s[(i + 1) % n]));
      return best;
    }
  }
}

function stackPoint(sx: number, sy: number): { p: Pt; px: number } | null {
  if (!lastView) return null;
  const z = S.view.zoom;
  return { p: [(sx - S.view.x) / z, (sy - S.view.y) / z], px: 1 / z };
}

/** Markup of the focus level under a screen point (CSS px), topmost first. */
export function hitMarkup(sx: number, sy: number, tol = 6): string | null {
  const q = stackPoint(sx, sy);
  if (!q) return null;
  const reach = tol * q.px;
  // a markup being edited is drawn on top of the others
  if (MK.hot.size) for (let i = visOwn.length - 1; i >= 0; i--) {
    const m = visOwn[i].m;
    if (MK.hot.has(m.id) && hitDist(m, q.p, q.px, reach) <= reach) return m.id;
  }
  for (let i = visOwn.length - 1; i >= 0; i--) {
    if (hitDist(visOwn[i].m, q.p, q.px, reach) <= reach) return visOwn[i].m.id;
  }
  return null;
}

/** All focus-level markups whose shape passes within tol of the point (eraser). */
export function hitAll(sx: number, sy: number, tol = 6): string[] {
  const q = stackPoint(sx, sy);
  if (!q) return [];
  const reach = tol * q.px;
  return visOwn.filter((it) => hitDist(it.m, q.p, q.px, reach) <= reach).map((it) => it.m.id);
}

/** Index of the handle of the selected markup under the point, or -1. */
export function hitHandle(sx: number, sy: number): number {
  const m = selectedOne();
  if (!m) return -1;
  const hs = handlesOf(m, (p) => lastView!.toScreen(p));
  const box = BOX_TYPES.includes(m.type);
  // a box's corners come first in the list and win over an edge handle; a polygon's last vertex wins, as before
  for (let k = 0; k < hs.length; k++) {
    const i = box ? k : hs.length - 1 - k;
    const h = hs[i];
    if (h && Math.abs(h[0] - sx) <= 6 && Math.abs(h[1] - sy) <= 6) return i;
  }
  return -1;
}
