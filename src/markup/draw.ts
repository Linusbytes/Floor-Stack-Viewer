// Draws markups on the plan (canvas in CSS px, called by the renderer) and
// finds the markup under a point. Sizes in PDF points scale with the drawing,
// like PDF-XChange: a 1 pt line is 1 pt on the printed sheet.
import { S, levelTint } from '../state.ts';
import type { Pt } from '../types.ts';
import { CLOSED_TYPES, bbox, polyArea, stampColour, type LineEnd, type Markup } from './model.ts';
import { MK, markupAlpha, measureLabel } from './store.ts';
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

interface Drawn {
  m: Markup;
  /** screen points */
  sp: Pt[];
  sinks?: Pt[][];
  box: [number, number, number, number];
  focus: boolean;
}
let drawn: Drawn[] = [];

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
  ctx.setLineDash(st.line === 'dashed' ? [3 * Math.max(lw, 1), 3 * Math.max(lw, 1)] : []);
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
        cloudPath(ctx, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], Math.max(6, 9 * k));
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
      ctx.setLineDash(st.line === 'dashed' ? [3 * Math.max(lw, 1), 3 * Math.max(lw, 1)] : []);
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
        cloudPath(ctx, sp, Math.max(6, 2 * cloudRadius(st.width) * k));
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

function handlesOf(d: Drawn): Pt[] {
  const m = d.m;
  if (m.type === 'note' || m.type === 'ink') return [];
  if (m.type === 'callout') return d.sp;
  return d.sp;
}

export function drawMarkups(ctx: CanvasRenderingContext2D, view: View): void {
  drawn = [];
  if (!MK.list.length) return;
  const focus = Math.round(S.focusPos);
  const k = ptScale();
  const W = view.width, H = view.height;
  const items: { m: Markup; a: number; onFocus: boolean }[] = [];
  for (const m of MK.list) {
    const a = markupAlpha(m, focus);
    if (a > 0) items.push({ m, a, onFocus: S.levels.indexOf(m.level) === focus });
  }
  items.sort((p, q) => Number(p.onFocus) - Number(q.onFocus));
  ctx.save();
  const now = performance.now();
  for (const { m, a, onFocus } of items) {
    const sp = m.pts.map((p) => view.toScreen(p));
    const sinks = m.inks?.map((s) => s.map((p) => view.toScreen(p)));
    const b = bbox({ pts: sp, inks: sinks });
    if (m.type === 'note') {
      b[2] = b[0] + 20;
      b[3] = b[1] + 18;
    }
    const pad = 30;
    if (b[2] < -pad || b[3] < -pad || b[0] > W + pad || b[1] > H + pad) continue;
    ctx.globalAlpha = a * m.style.opacity;
    drawOne(ctx, m, sp, sinks, k, onFocus);
    ctx.globalAlpha = 1;
    if (!onFocus) {
      // a markup of another level: a thin outline in that level's colour says where it is from
      ctx.globalAlpha = a;
      ctx.setLineDash([2, 3]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = levelTint(S.levels.indexOf(m.level));
      ctx.strokeRect(b[0] - 3, b[1] - 3, b[2] - b[0] + 6, b[3] - b[1] + 6);
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
    const d: Drawn = { m, sp, sinks, box: b, focus: onFocus };
    if (onFocus) drawn.push(d);
    // issue tag and missing flag
    if (onFocus && m.issue) {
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
    if (onFocus && m.missing) {
      ctx.strokeStyle = '#e03131';
      ctx.setLineDash([5, 3]);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(b[0] - 5, b[1] - 5, b[2] - b[0] + 10, b[3] - b[1] + 10);
      ctx.setLineDash([]);
      ctx.fillStyle = '#e03131';
      ctx.font = 'bold 12px system-ui, sans-serif';
      ctx.fillText('!', b[0] - 10, b[1] - 6);
    }
    const sel = MK.selected.includes(m.id);
    const hov = MK.hover === m.id;
    if (sel || hov) {
      ctx.strokeStyle = sel ? '#1c7ed6' : 'rgba(28,126,214,0.6)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(b[0] - 4, b[1] - 4, b[2] - b[0] + 8, b[3] - b[1] + 8);
      ctx.setLineDash([]);
      if (sel && MK.selected.length === 1) {
        for (const p of handlesOf(d)) {
          ctx.fillStyle = '#fff';
          ctx.strokeStyle = '#1c7ed6';
          ctx.lineWidth = 1.2;
          ctx.fillRect(p[0] - 3.5, p[1] - 3.5, 7, 7);
          ctx.strokeRect(p[0] - 3.5, p[1] - 3.5, 7, 7);
        }
      }
    }
    if (MK.flash?.id === m.id && now < MK.flash.until) {
      const ph = (MK.flash.until - now) / 1600;
      const r = 10 + 28 * (1 - ph);
      ctx.globalAlpha = Math.max(0, ph);
      ctx.strokeStyle = '#ff922b';
      ctx.lineWidth = 4;
      ctx.strokeRect(b[0] - r, b[1] - r, b[2] - b[0] + 2 * r, b[3] - b[1] + 2 * r);
      ctx.globalAlpha = 1;
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------- hit testing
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

function hitDist(d: Drawn, p: Pt): number {
  const m = d.m;
  const [x0, y0, x1, y1] = d.box;
  const inBox = p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
  switch (m.type) {
    case 'note': case 'stamp': case 'textbox': case 'typewriter': case 'highlight':
      return inBox ? 0 : Infinity;
    case 'callout': {
      const b: [number, number, number, number] = [Math.min(d.sp[2][0], d.sp[3][0]), Math.min(d.sp[2][1], d.sp[3][1]), Math.max(d.sp[2][0], d.sp[3][0]), Math.max(d.sp[2][1], d.sp[3][1])];
      if (p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3]) return 0;
      return Math.min(segDist(p, d.sp[0], d.sp[1]), segDist(p, d.sp[1], boxEdgePoint(b, d.sp[1])));
    }
    case 'rect': case 'ellipse': {
      if (m.style.fill && inBox) return 0;
      const c: Pt[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      return Math.min(...c.map((a, i) => segDist(p, a, c[(i + 1) % 4])));
    }
    case 'ink':
      return Math.min(...(d.sinks ?? []).flatMap((s) => s.slice(1).map((q, i) => segDist(p, s[i], q))), Infinity);
    default: {
      const closed = CLOSED_TYPES.includes(m.type);
      if (closed && d.sp.length > 2 && inPoly(p, d.sp) && (m.style.fill || m.type === 'area')) return 0;
      let best = Infinity;
      const n = d.sp.length;
      for (let i = 0; i < n - 1 + (closed ? 1 : 0); i++) best = Math.min(best, segDist(p, d.sp[i], d.sp[(i + 1) % n]));
      return best;
    }
  }
}

/** Markup of the focus level under a screen point (CSS px), topmost first. */
export function hitMarkup(sx: number, sy: number, tol = 6): string | null {
  for (let i = drawn.length - 1; i >= 0; i--) {
    if (hitDist(drawn[i], [sx, sy]) <= tol) return drawn[i].m.id;
  }
  return null;
}

/** All focus-level markups whose shape passes within tol of the point (eraser). */
export function hitAll(sx: number, sy: number, tol = 6): string[] {
  return drawn.filter((d) => hitDist(d, [sx, sy]) <= tol).map((d) => d.m.id);
}

/** Index of the handle of the selected markup under the point, or -1. */
export function hitHandle(sx: number, sy: number): number {
  if (MK.selected.length !== 1) return -1;
  const d = drawn.find((x) => x.m.id === MK.selected[0]);
  if (!d) return -1;
  const hs = handlesOf(d);
  for (let i = hs.length - 1; i >= 0; i--) if (Math.abs(hs[i][0] - sx) <= 6 && Math.abs(hs[i][1] - sy) <= 6) return i;
  return -1;
}
