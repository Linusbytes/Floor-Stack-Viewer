// 3D exploded view (V): axonometric stack of the visible floors with their
// original CAD colours, riser stack connectors, break markers, and pinned
// crosshair line.
import * as A from './actions.ts';
import { apply, invert, mul, type Mat } from './affine.ts';
import { clamp, fitZoom, planeMat, stackSegments, wrapDeg, type Camera3d } from './aidmath.ts';
import { X } from './crosshair.ts';
import { localPreview } from './local/localsheets.ts';
import { shapePath } from './renderer.ts';
import {
  S,
  alignMat,
  emit,
  highlightedStack,
  levelColour,
  levelSettings,
  riserVisible,
  saveSettings,
  serviceStyle,
  sheetsAt,
} from './state.ts';
import type { Pt, SheetInfo } from './types.ts';

type View = { zoom: number; x: number; y: number };

export const GAP_MIN = 0.02;
export const GAP_MAX = 0.8;
export const TILT_MIN = 12;
export const TILT_MAX = 88;
const BREAK_COL = '#e03131';

export const V: {
  on: boolean;
  zoom: number;
  pan: Pt;
  hover: number;
  saved: View | null;
  W: number;
  H: number;
} = {
  on: false,
  zoom: 0,
  pan: [0, 0],
  hover: -1,
  saved: null,
  W: 1,
  H: 1,
};

let hits3d: { key: number; x: number; y: number }[] = [];
let cameraCb = () => {};

export function onCamera(fn: () => void): void {
  cameraCb = fn;
}

export function view3dOn(): boolean {
  return V.on;
}

export function enter3d(): void {
  if (V.on) return;
  if (S.mode !== 'view') A.setMode('view');
  V.on = true;
  V.saved = { ...S.view };
  V.zoom = 0;
  V.pan = [0, 0];
  V.hover = -1;
  S.cursor = null;
  S.hover = null;
  emit('render', 'status', 'rail');
}

export function exit3d(gotoLevel?: number): void {
  if (!V.on) return;
  V.on = false;
  if (V.saved) {
    S.view.zoom = V.saved.zoom;
    S.view.x = V.saved.x;
    S.view.y = V.saved.y;
  }
  V.saved = null;
  V.hover = -1;
  S.cursor = null;
  S.hover = null;
  if (gotoLevel != null) A.setFocus(gotoLevel, false);
  saveSettings();
  emit('render', 'status', 'rail');
}

export function toggle3d(): void {
  if (V.on) exit3d();
  else enter3d();
}

export function reset3d(): void {
  S.settings.view3d = { yaw: -30, tilt: 35, gap: 0.16 };
  V.zoom = 0;
  V.pan = [0, 0];
  saveSettings();
  emit('render');
  cameraCb();
}

export function rotate3d(dyaw: number, dtilt: number): void {
  const v = S.settings.view3d;
  v.yaw = wrapDeg(v.yaw + dyaw);
  v.tilt = clamp(v.tilt + dtilt, TILT_MIN, TILT_MAX);
  saveSettings();
  emit('render');
  cameraCb();
}

export function zoom3dAt(sx: number, sy: number, factor: number): void {
  if (!V.zoom) return;
  const nz = clamp(V.zoom * factor, 0.01, 4);
  const k = nz / V.zoom;
  const ox = V.W / 2 + V.pan[0];
  const oy = V.H / 2 + V.pan[1];
  V.pan = [sx - (sx - ox) * k - V.W / 2, sy - (sy - oy) * k - V.H / 2];
  V.zoom = nz;
  emit('render');
}

function buildingExtent(): [number, number, number, number] {
  let sheets = S.project.sheets.filter((s) => S.settings.activeSets.includes(s.set));
  if (!sheets.length) sheets = S.project.sheets;
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const s of sheets) {
    const m = alignMat(s.id);
    for (const c of [
      [0, 0],
      [s.width, 0],
      [0, s.height],
      [s.width, s.height],
    ] as Pt[]) {
      const p = apply(m, c);
      x0 = Math.min(x0, p[0]);
      y0 = Math.min(y0, p[1]);
      x1 = Math.max(x1, p[0]);
      y1 = Math.max(y1, p[1]);
    }
  }
  return [x0, y0, x1, y1];
}

function camera(ext = buildingExtent()): Camera3d {
  const v = S.settings.view3d;
  const w = ext[2] - ext[0];
  const h = ext[3] - ext[1];
  if (!V.zoom) V.zoom = fitZoom(v.yaw, v.tilt, v.gap * w, w, h, V.W, V.H, Math.min(4, S.levels.length - 1));
  return {
    yaw: v.yaw,
    tilt: v.tilt,
    gap: v.gap * w,
    zoom: V.zoom,
    pivot: [(ext[0] + ext[2]) / 2, (ext[1] + ext[3]) / 2],
    origin: [V.W / 2 + V.pan[0], V.H / 2 + V.pan[1]],
  };
}

function visibleLevels(): number[] {
  return S.levels.map((_, i) => i).filter((i) => levelSettings(i).visible);
}

function hitLevel(sx: number, sy: number): number {
  const ext = buildingExtent();
  const cam = camera(ext);
  for (const i of visibleLevels().reverse()) {
    const p = apply(invert(planeMat(cam, i - S.focusPos)), [sx, sy]);
    if (p[0] >= ext[0] && p[0] <= ext[2] && p[1] >= ext[1] && p[1] <= ext[3]) return i;
  }
  return -1;
}

function hitRiser(sx: number, sy: number): number | null {
  let best: number | null = null;
  let bestD = 12;
  for (const h of hits3d) {
    const d = Math.hypot(h.x - sx, h.y - sy);
    if (d < bestD) {
      best = h.key;
      bestD = d;
    }
  }
  return best;
}

interface Preview {
  img: HTMLImageElement;
  ready: boolean;
}
const previews = new Map<string, Preview>();
/** A sheet's file was replaced or removed: its picture is read again. */
export function forgetView3dPreview(id: string): void {
  previews.delete(id);
}

function preview(sheet: SheetInfo): Preview {
  let p = previews.get(sheet.id);
  if (!p) {
    const img = new Image();
    const entry: Preview = (p = { img, ready: false });
    previews.set(sheet.id, p);
    img.decoding = 'async';
    img.onload = () => {
      entry.ready = true;
      if (V.on) emit('render');
    };
    if (sheet.local) void localPreview(sheet).then((u) => (img.src = u)).catch(() => {});
    else img.src = S.base + sheet.tiles.replace(/[^/]+\/?$/, 'preview.jpg');
  }
  return p;
}

export function drawView3d(ctx: CanvasRenderingContext2D, W: number, H: number, dpr: number): void {
  V.W = W;
  V.H = H;
  const ext = buildingExtent();
  const cam = camera(ext);
  const css = () => ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const use = (m: Mat) => ctx.setTransform(dpr * m[0], dpr * m[1], dpr * m[2], dpr * m[3], dpr * m[4], dpr * m[5]);

  ctx.save();
  css();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#e9edf1';
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingEnabled = true;

  const levels = visibleLevels();
  const mats = new Map<number, Mat>();
  for (const i of S.levels.keys()) mats.set(i, planeMat(cam, i - S.focusPos));
  const focus = Math.round(S.focusPos);
  const labels: { i: number; at: Pt; e: number }[] = [];

  for (const i of levels) {
    const lift = i - S.focusPos;
    const d = Math.abs(lift);
    const e = Math.max(0, 1 - d);
    const ls = levelSettings(i);
    const M = mats.get(i)!;
    const corners = (
      [
        [ext[0], ext[1]],
        [ext[2], ext[1]],
        [ext[2], ext[3]],
        [ext[0], ext[3]],
      ] as Pt[]
    ).map((c) => apply(M, c));
    const ys = corners.map((c) => c[1]);
    if (Math.max(...ys) < -20 || Math.min(...ys) > H + 20) continue;
    const outline = () => {
      ctx.beginPath();
      corners.forEach((c, k) => (k ? ctx.lineTo(c[0], c[1]) : ctx.moveTo(c[0], c[1])));
      ctx.closePath();
    };

    const wash = lift > 0 ? 0.3 : 0.72;
    css();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = wash + (0.94 - wash) * e;
    ctx.fillStyle = '#ffffff';
    outline();
    ctx.fill();

    const fade = (e + (1 - e) * Math.max(0.25, 0.62 * Math.pow(0.8, Math.max(0, d - 1)))) * ls.opacity;
    ctx.globalCompositeOperation = 'multiply';
    for (const sheet of sheetsAt(i)) {
      const p = preview(sheet);
      if (p.ready) {
        use(mul(M, alignMat(sheet.id)));
        if (fade > 0.004) {
          ctx.globalAlpha = fade;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(p.img, 0, 0, sheet.width, sheet.height);
        }
      }
    }

    css();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = i === V.hover ? 1 : 0.55 + 0.45 * e;
    ctx.lineJoin = 'round';
    ctx.lineWidth = i === V.hover ? 3 : 1 + 1.5 * e;
    ctx.strokeStyle = levelColour(i);
    outline();
    ctx.stroke();
    labels.push({ i, at: corners.reduce((a, c) => (c[0] < a[0] ? c : a)), e });
  }

  css();
  ctx.globalCompositeOperation = 'source-over';
  const project = (level: number, x: number, y: number): Pt => apply(mats.get(level)!, [x, y]);

  if (S.settings.crosshair && X.pin && levels.length) {
    const pts = levels.map((i) => project(i, X.pin![0], X.pin![1]));
    for (const [w, col] of [
      [3.5, 'rgba(255,255,255,0.8)'],
      [1.2, '#c2255c'],
    ] as const) {
      ctx.globalAlpha = 1;
      ctx.beginPath();
      pts.forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
      ctx.lineWidth = w;
      ctx.strokeStyle = col;
      ctx.stroke();
      for (const p of pts) {
        ctx.beginPath();
        ctx.arc(p[0], p[1], 3.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  const hl = highlightedStack();
  const okRiser = (r: (typeof S.risers)[number]) => riserVisible(r) && r.level >= 0;
  ctx.lineCap = 'round';
  for (const st of S.stacks.values()) {
    const segs = stackSegments(st.members.filter((m) => m.include && okRiser(m)));
    const isHl = st === hl;
    for (const seg of segs) {
      const p0 = project(seg.a.level, seg.a.x, seg.a.y);
      const p1 = project(seg.b.level, seg.b.x, seg.b.y);
      const strokes: [number, string, number[]][] = seg.broken
        ? [
            [isHl ? 6.5 : 5, '#ffffff', []],
            [isHl ? 3.2 : 2.2, BREAK_COL, [6, 5]],
          ]
        : [
            [isHl ? 6.5 : 4.5, '#ffffff', []],
            [isHl ? 3.2 : 1.8, serviceStyle(seg.a.service).color, []],
          ];
      ctx.globalAlpha = isHl || !hl ? 1 : 0.55;
      for (const [w, col, dash] of strokes) {
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(p0[0], p0[1]);
        ctx.lineTo(p1[0], p1[1]);
        ctx.lineWidth = w;
        ctx.strokeStyle = col;
        ctx.stroke();
      }
      ctx.setLineDash([]);
      for (const m of seg.missing) {
        const [mx, my] = project(m.level, m.x, m.y);
        for (const [w, col] of [
          [5, '#ffffff'],
          [2.4, BREAK_COL],
        ] as const) {
          ctx.beginPath();
          ctx.moveTo(mx - 6, my - 6);
          ctx.lineTo(mx + 6, my + 6);
          ctx.moveTo(mx + 6, my - 6);
          ctx.lineTo(mx - 6, my + 6);
          ctx.lineWidth = w;
          ctx.strokeStyle = col;
          ctx.stroke();
        }
      }
    }
  }
  ctx.lineCap = 'butt';

  hits3d = [];
  const visSet = new Set(levels);
  for (const r of S.risers) {
    if (!okRiser(r) || !visSet.has(r.level)) continue;
    const [x, y] = project(r.level, r.x, r.y);
    if (x < -20 || y < -20 || x > W + 20 || y > H + 20) continue;
    const onFocus = r.level === focus;
    const R = onFocus ? 6.5 : 4.5;
    const { color, shape } = serviceStyle(r.service);
    const stroke = r.include ? color : '#868e96';
    ctx.globalAlpha = (onFocus || (hl && r.stack === hl.id) ? 1 : 0.8) * (r.include ? 1 : 0.75);
    if (r.key === S.selected) {
      ctx.beginPath();
      ctx.arc(x, y, R + 6, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 212, 59, 0.55)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#111111';
      ctx.stroke();
    }
    shapePath(ctx, shape, x, y, R);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    if (!r.include) ctx.setLineDash([3, 3]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = stroke;
    ctx.stroke();
    ctx.setLineDash([]);
    hits3d.push({ key: r.key, x, y });
  }

  ctx.font = '600 12px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  for (const { i, at, e } of labels) {
    const name = S.levels[i];
    const hi = i === focus || i === V.hover;
    const tw = ctx.measureText(name).width + 12;
    const lx = Math.max(4, at[0] - tw - 6);
    const ly = clamp(at[1], 12, H - 30);
    ctx.globalAlpha = hi ? 1 : 0.6 + 0.4 * e;
    ctx.fillStyle = i === focus ? '#1d2127' : levelColour(i);
    ctx.beginPath();
    ctx.roundRect(lx, ly - 10, tw, 20, 4);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(name, lx + 6, ly + 0.5);
  }
  ctx.restore();
}

export function bindView3d(stage: HTMLElement, canvas: HTMLCanvasElement): void {
  let drag: { id: number; x: number; y: number; x0: number; y0: number; moved: boolean; pan: boolean } | null = null;
  const mine = (e: Event) => V.on && e.target === canvas;
  const pos = (e: MouseEvent): Pt => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const setHover = (i: number) => {
    if (i !== V.hover) {
      V.hover = i;
      emit('render', 'status');
    }
  };

  stage.addEventListener(
    'pointerdown',
    (e) => {
      if (!mine(e)) return;
      e.stopPropagation();
      (document.activeElement as HTMLElement | null)?.blur?.();
      canvas.setPointerCapture(e.pointerId);
      const [x, y] = pos(e);
      drag = { id: e.pointerId, x, y, x0: x, y0: y, moved: false, pan: e.shiftKey || e.button !== 0 };
    },
    true,
  );

  stage.addEventListener(
    'pointermove',
    (e) => {
      if (!mine(e)) return;
      e.stopPropagation();
      const [x, y] = pos(e);
      if (drag && drag.id === e.pointerId) {
        if (!drag.moved && Math.hypot(x - drag.x0, y - drag.y0) < 4) return;
        drag.moved = true;
        const dx = x - drag.x;
        const dy = y - drag.y;
        drag.x = x;
        drag.y = y;
        canvas.style.cursor = 'grabbing';
        if (drag.pan) {
          V.pan = [V.pan[0] + dx, V.pan[1] + dy];
          emit('render');
        } else {
          rotate3d(dx * 0.3, dy * 0.25);
        }
        return;
      }
      const rk = hitRiser(x, y);
      if (rk !== S.hover) {
        S.hover = rk;
        emit('render', 'riser');
      }
      const lv = rk == null ? hitLevel(x, y) : -1;
      setHover(lv);
      canvas.style.cursor = rk != null || lv >= 0 ? 'pointer' : 'grab';
    },
    true,
  );

  const up = (e: PointerEvent) => {
    if (!mine(e)) {
      drag = null;
      return;
    }
    e.stopPropagation();
    const d = drag;
    drag = null;
    canvas.style.cursor = '';
    if (!d || d.id !== e.pointerId || d.moved || d.pan || e.type === 'pointercancel') return;
    const [x, y] = pos(e);
    const rk = hitRiser(x, y);
    if (rk != null) {
      A.selectRiser(rk === S.selected ? null : rk);
      return;
    }
    const lv = hitLevel(x, y);
    if (lv >= 0) exit3d(lv);
  };
  stage.addEventListener('pointerup', up, true);
  stage.addEventListener('pointercancel', up, true);
  canvas.addEventListener('pointerleave', () => {
    if (V.on) setHover(-1);
  });
  stage.addEventListener(
    'wheel',
    (e) => {
      if (!mine(e) || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      e.stopPropagation();
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      const dy = e.deltaY * unit;
      const [x, y] = pos(e);
      zoom3dAt(x, y, Math.exp(-dy * (Math.abs(dy) < 50 ? 0.01 : 0.002)));
    },
    { capture: true, passive: false },
  );
}

export function key3d(key: string, shift: boolean): boolean {
  if (!V.on) return false;
  const step = shift ? 15 : 5;
  if (key === 'ArrowLeft') rotate3d(-step, 0);
  else if (key === 'ArrowRight') rotate3d(step, 0);
  else if (key === 'ArrowUp') rotate3d(0, step);
  else if (key === 'ArrowDown') rotate3d(0, -step);
  else if (key === 'f') {
    V.zoom = 0;
    V.pan = [0, 0];
    emit('render');
  } else if (key === '=' || key === '+') zoom3dAt(V.W / 2, V.H / 2, 1.25);
  else if (key === '-') zoom3dAt(V.W / 2, V.H / 2, 0.8);
  else return false;
  return true;
}

export function status3d(): string | null {
  if (!V.on) return null;
  const click = V.hover >= 0 ? `click opens ${S.levels[V.hover]} flat` : 'click a level to open it flat';
  return `3D: drag rotates / tilts · Shift+drag pans · Ctrl+wheel zooms · ${click} · V or Esc returns`;
}
