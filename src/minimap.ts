// Locator: a small overview of the focus level's whole sheet with the current
// viewport marked on it (the overview+detail pattern of map minimaps and of
// the scout image in medical slice viewers). Click or drag in it to move the
// view, scroll on it to zoom. The panel can be moved to any corner or edge,
// resized by its inner corner, collapsed to an icon and made see-through.
// It has its own small canvas and never touches the sheet renderer.
// Rationale: docs/design-note-spatial-comprehension.md
import { fitView, zoomAt } from './actions.ts';
import { X } from './crosshair.ts';
import {
  GRIPS, LOCATOR_SIZES, centreOn, locatorWidth, nearestAnchor, normaliseLocator, resizeWidth, sheetsBox, viewportRect,
  type Box, type LocatorSettings,
} from './orientmath.ts';
import { luminance } from './palette.ts';
import { localThumb } from './local/localsheets.ts';
import { S, alignMat, emit, isGhost, levelColour, on, riserByKey, saveSettings, sheetsAt } from './state.ts';
import type { Pt, SheetInfo } from './types.ts';
import { V } from './view3d.ts';

/** panel frame around the overview, CSS px: must match the "locator" rules in style.css */
const CHROME_W = 10; // 2 x (4 padding + 1 border)
const CHROME_H = 33; // 2 x (4 padding + 1 border) + 20 header + 3 gap
const ICON = 28; // the collapsed panel
const FADE_AFTER = 1500; // ms without the cursor before auto-fade
const GHOST_ALPHA = 0.35;
/** viewport rectangle: line width by weight, and the choices offered (the last two are the high-contrast ones) */
const WEIGHTS = { 1: 1.25, 2: 2, 3: 3.5 } as const;
const RECT_COLOURS: [string, string][] = [['#e8590c', 'Orange'], ['#1c7ed6', 'Blue'], ['#e6007e', 'Magenta'], ['#111111', 'Black'], ['#ffd43b', 'High contrast']];

// ---------------------------------------------------------------- state
let root: HTMLElement | null = null;
let stage: HTMLElement;
let cv: HTMLCanvasElement;
let chip: HTMLElement;
let menu: HTMLElement;
let view: HTMLCanvasElement;
/** main canvas and stage size, CSS px (kept by a ResizeObserver so drawing never forces layout) */
let vw = 0;
let vh = 0;
let sw = 0;
let sh = 0;
/** the focus level's previews (and the ghost levels', if asked for), drawn once per level / sheet-set / alignment / size change */
let base = document.createElement('canvas');
/**
 * The overview picture of each floor, kept once painted (a few hundred px each), and those of the floors
 * next to the focus painted while the browser is idle. Painting one (previews multiplied over each other) and
 * then copying it made the GPU finish that work on the spot: about 34 ms per floor change with three stacks.
 */
const bases = new Map<string, HTMLCanvasElement>();
const BASES_MAX = 24;
let idleQueued = 0;
const scratch = document.createElement('canvas');
let baseSig = '';
let topSig = '';
let boxSig = '';
let laySig = '';
let chipSig = '';
let box: Box | null = null;
let fit: { w: number; h: number; k: number } = { w: LOCATOR_SIZES.M, h: 200, k: 1 };
/** the viewport rectangle as last drawn, overview px (null: the plan is off screen) */
let shown: { x: number; y: number; w: number; h: number } | null = null;
let queued = false;
let busy = 0; // drags in progress: the panel stays opaque
let fadeTimer = 0;

const L = (): LocatorSettings => S.settings.locator;

/**
 * Widest copy of a sheet's picture the overview keeps, px. The previews are 1600 px wide; painting three of
 * them full size, with high-quality smoothing, cost about 60 ms on every floor change (measured, three stacks).
 */
const PREVIEW_MAX = 960;
type Preview = { img: HTMLImageElement; ok: boolean; small: ImageBitmap | null };
const previews = new Map<string, Preview>();
/** A sheet's file was replaced or removed: its overview picture is read again. */
export function forgetMinimapPreview(id: string): void {
  previews.get(id)?.small?.close();
  previews.delete(id);
  bases.clear();
  baseSig = topSig = '';
  schedule();
}
function preview(sheet: SheetInfo): HTMLImageElement | null {
  return previewEntry(sheet)?.img ?? null;
}
/** The picture to paint a sheet with, `need` px wide on the overview: the small copy when it is wide enough. */
function previewSource(sheet: SheetInfo, need: number): { src: CanvasImageSource; w: number } | null {
  const p = previewEntry(sheet);
  if (!p) return null;
  if (p.small && p.small.width >= Math.min(need, p.img.naturalWidth) * 0.98) return { src: p.small, w: p.small.width };
  return { src: p.img, w: p.img.naturalWidth };
}
function previewEntry(sheet: SheetInfo): Preview | null {
  let p = previews.get(sheet.id);
  if (!p) {
    const img = new Image();
    const made: Preview = { img, ok: false, small: null };
    p = made;
    previews.set(sheet.id, made);
    img.decoding = 'async';
    img.onload = () => {
      // the small copy is made off the main thread, once; until it is ready (or if it fails) the picture itself is used
      const w = Math.min(PREVIEW_MAX, img.naturalWidth);
      const h = Math.max(1, Math.round((img.naturalHeight * w) / img.naturalWidth));
      createImageBitmap(img, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' })
        .then((bmp) => {
          if (previews.get(sheet.id) !== made) return bmp.close();
          made.small = bmp;
        })
        .catch(() => {})
        .finally(() => {
          made.ok = true;
          baseSig = '';
          schedule();
        });
    };
    // tiles/<id>/tiles_files -> tiles/<id>/preview.jpg (an uploaded drawing: made from its file)
    // (a small picture made off the main thread, the size of a project sheet's preview.jpg: localsheets.ts localThumb)
    if (sheet.local) void localThumb(sheet).then((u) => (img.src = u)).catch(() => {});
    else img.src = S.base + sheet.tiles.replace(/[^/]+\/?$/, 'preview.jpg');
  }
  return p.ok ? p : null;
}

/** M: collapse the locator to its icon, or restore it where and as it was. */
export function toggleMinimap(): void {
  S.settings.minimap = !S.settings.minimap;
  saveSettings();
  closeMenu();
  topSig = '';
  schedule();
}

function schedule(): void {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    draw();
  });
}

/** An option changed: store it and redraw. */
function changed(): void {
  saveSettings();
  topSig = '';
  syncMenu();
  schedule();
}

// ---------------------------------------------------------------- drawing
/** Places the panel: anchor classes do the corners; the centred anchors get whole-pixel offsets from here. */
function layout(open: boolean): void {
  const l = L();
  const pw = open ? fit.w + CHROME_W : ICON;
  const ph = open ? fit.h + CHROME_H : ICON;
  const sig = [open, l.anchor, pw, ph, sw, sh, l.opacity].join('|');
  if (sig === laySig || !root) return;
  laySig = sig;
  root.classList.toggle('collapsed', !open);
  if (root.dataset.anchor !== 'free') root.dataset.anchor = l.anchor;
  root.dataset.grip = GRIPS[l.anchor].corner;
  root.style.setProperty('--cx', `${Math.max(0, Math.round((sw - pw) / 2))}px`);
  root.style.setProperty('--cy', `${Math.max(0, Math.round((sh - ph) / 2))}px`);
  root.style.setProperty('--op', String(l.opacity));
}

/** The painted overview picture for a signature: kept from before, or painted now. */
function baseFor(sig: string, W: number, H: number, k: number, here: SheetInfo[], ghosts: number[]): HTMLCanvasElement {
  let cnv = bases.get(sig);
  if (cnv) {
    bases.delete(sig); // most recently used last
    bases.set(sig, cnv);
    return cnv;
  }
  cnv = document.createElement('canvas');
  cnv.width = W;
  cnv.height = H;
  const b = cnv.getContext('2d')!;
  b.fillStyle = '#ffffff';
  b.fillRect(0, 0, W, H);
  b.imageSmoothingQuality = 'high';
  if (ghosts.length) {
    b.globalCompositeOperation = 'multiply';
    b.globalAlpha = GHOST_ALPHA;
    for (const i of ghosts) paintSheets(b, sheetsAt(i), k);
    b.globalAlpha = 1;
  }
  b.globalCompositeOperation = 'multiply';
  paintSheets(b, here, k);
  b.globalCompositeOperation = 'source-over';
  bases.set(sig, cnv);
  while (bases.size > BASES_MAX) bases.delete(bases.keys().next().value!);
  return cnv;
}

function paintSheets(c: CanvasRenderingContext2D, sheets: SheetInfo[], k: number): void {
  for (const s of sheets) {
    const m = alignMat(s.id);
    const pic = previewSource(s, s.width * k * Math.hypot(m[0], m[1]));
    if (!pic) continue;
    const f = s.width / pic.w; // preview px -> sheet px
    c.setTransform(k * m[0] * f, k * m[1] * f, k * m[2] * f, k * m[3] * f, k * (m[4] - box!.x0), k * (m[5] - box!.y0));
    c.drawImage(pic.src, 0, 0);
  }
  c.setTransform(1, 0, 0, 1, 0, 0);
}

const sheetsSig = (sheets: SheetInfo[]): string => sheets.map((s) => `${s.id}:${preview(s) ? 1 : 0}:${alignMat(s.id).join(',')}`).join(';');

function draw(): void {
  if (!root) return;
  const open = S.settings.minimap;
  const hide = V.on; // the 3D view has its own camera; the flat viewport means nothing there
  root.hidden = hide;
  if (hide) {
    topSig = '';
    return;
  }
  const l = L();
  // which floor this is: the focus level, marked as its cell on the level rail is
  const name = S.levels[S.focus];
  const tint = levelColour(S.focus);
  if (chipSig !== name + tint) {
    chipSig = name + tint;
    chip.textContent = name;
    chip.style.setProperty('--tint', tint);
  }
  if (!open || !vw || !vh) {
    layout(open);
    return;
  }

  // the frame covers every sheet of the active sets on every level, so it does not shift from floor to floor
  const active = S.project.sheets.filter((s) => S.settings.activeSets.includes(s.set));
  const used = active.length ? active : S.project.sheets;
  const bs = used.map((s) => `${s.id}:${alignMat(s.id).join(',')}`).join(';');
  if (bs !== boxSig) {
    boxSig = bs;
    box = sheetsBox(used.map((s) => ({ width: s.width, height: s.height, m: alignMat(s.id) })));
  }
  if (!box) return;
  const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
  const w = locatorWidth(l.width, bw / bh, sw || vw, sh || vh, CHROME_W, CHROME_H);
  fit = { w, h: Math.max(1, Math.round((w * bh) / bw)), k: w / bw };
  layout(true);
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(1, Math.round(fit.w * dpr));
  const H = Math.max(1, Math.round(fit.h * dpr));
  const k = fit.k * dpr;

  const here = sheetsAt(S.focus);
  // fetch the neighbours' previews now, so the overview is there the moment the level changes
  for (const d of [-1, 1]) if (S.levels[S.focus + d]) sheetsAt(S.focus + d).forEach(preview);
  // the ghost levels of the depth window, only if asked for (their previews are not even fetched otherwise)
  const ghosts = l.ghosts ? S.levels.map((_, i) => i).filter((i) => isGhost(i)) : [];
  const sigOf = (level: number, gh: number[]) => [W, H, box!.x0, box!.y0, k, sheetsSig(sheetsAt(level)), ...gh.map((i) => `g${i}:${sheetsSig(sheetsAt(i))}`)].join('|');
  const sig = sigOf(S.focus, ghosts);
  if (sig !== baseSig) {
    baseSig = sig;
    topSig = '';
    base = baseFor(sig, W, H, k, here, ghosts);
  }
  // the floors next to this one, painted ahead while nothing else is going on (without ghost levels: those
  // depend on the focus, and are painted when the floor is shown)
  if (!ghosts.length && !idleQueued) {
    const todo = [-1, 1].map((d) => S.focus + d).filter((i) => S.levels[i] !== undefined && sheetsAt(i).every((s) => preview(s)));
    const want = todo.map((i) => ({ i, sig: sigOf(i, []) })).filter((x) => !bases.has(x.sig));
    if (want.length) {
      const ric = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 200));
      idleQueued = ric(
        () => {
          idleQueued = 0;
          for (const x of want) if (!bases.has(x.sig)) baseFor(x.sig, W, H, k, sheetsAt(x.i), []);
        },
        { timeout: 2000 },
      );
    }
  }

  const sel = riserByKey(S.selected);
  const pin = S.settings.crosshair ? X.pin : null;
  const now = [baseSig, S.view.zoom, S.view.x, S.view.y, vw, vh, pin?.join(), sel ? `${sel.x},${sel.y}` : '', l.rectColour, l.rectWeight].join('|');
  if (now === topSig) return;
  topSig = now;
  if (cv.width !== W || cv.height !== H) {
    cv.width = W;
    cv.height = H;
    cv.style.width = `${fit.w}px`;
    cv.style.height = `${fit.h}px`;
  }
  const c = cv.getContext('2d')!;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.drawImage(base, 0, 0);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);

  // viewport: shade what is off screen, outline what is on it
  const r = viewportRect(S.view, vw, vh, box, fit.k);
  const x0 = Math.max(0, r.x), y0 = Math.max(0, r.y);
  const x1 = Math.min(fit.w, r.x + r.w), y1 = Math.min(fit.h, r.y + r.h);
  c.fillStyle = 'rgba(29, 33, 39, 0.3)';
  shown = null;
  if (x1 <= x0 || y1 <= y0) c.fillRect(0, 0, fit.w, fit.h); // looking at nothing: the plan is off screen
  else {
    c.fillRect(0, 0, fit.w, y0);
    c.fillRect(0, y1, fit.w, fit.h - y1);
    c.fillRect(0, y0, x0, y1 - y0);
    c.fillRect(x1, y0, fit.w - x1, y1 - y0);
    // never smaller than 6 px, so a deep zoom is still findable
    const rw = Math.max(6, x1 - x0), rh = Math.max(6, y1 - y0);
    const rx = Math.min(fit.w - rw, Math.max(0, (x0 + x1) / 2 - rw / 2));
    const ry = Math.min(fit.h - rh, Math.max(0, (y0 + y1) / 2 - rh / 2));
    shown = { x: rx, y: ry, w: rw, h: rh };
    // the line in the chosen colour and weight, on a casing that contrasts with it
    const lw = WEIGHTS[l.rectWeight];
    const casing = lw + 1.75;
    const d = casing / 2;
    for (const [width, col] of [[casing, luminance(l.rectColour) > 0.4 ? '#111111' : '#ffffff'], [lw, l.rectColour]] as const) {
      c.lineWidth = width;
      c.strokeStyle = col;
      c.strokeRect(rx + d, ry + d, Math.max(1, rw - 2 * d), Math.max(1, rh - 2 * d));
    }
  }

  const at = (p: Pt): Pt => [(p[0] - box!.x0) * fit.k, (p[1] - box!.y0) * fit.k];
  if (sel && Number.isFinite(sel.x) && Number.isFinite(sel.y)) {
    // the selected riser (and so its stack: the members share this position)
    const [x, y] = at([sel.x, sel.y]);
    c.beginPath();
    c.arc(x, y, 4, 0, Math.PI * 2);
    c.fillStyle = '#ffd43b';
    c.fill();
    c.lineWidth = 1.5;
    c.strokeStyle = '#111111';
    c.stroke();
  }
  if (pin) {
    // the pinned crosshair
    const [x, y] = at(pin);
    for (const [width, col] of [[3, '#ffffff'], [1.2, '#e03131']] as const) {
      c.beginPath();
      c.moveTo(x - 7, y); c.lineTo(x + 7, y);
      c.moveTo(x, y - 7); c.lineTo(x, y + 7);
      c.lineWidth = width;
      c.strokeStyle = col;
      c.stroke();
    }
  }
}

// ---------------------------------------------------------------- input: the overview
/** Puts the building point under overview position (ox, oy) at the centre of the main view. */
function centreAt(ox: number, oy: number): void {
  if (!box) return;
  const v = centreOn([box.x0 + ox / fit.k, box.y0 + oy / fit.k], S.view.zoom, vw, vh);
  S.view.x = v.x;
  S.view.y = v.y;
  saveSettings();
  emit('render', 'status');
}

const inShown = (x: number, y: number): boolean => !!shown && x >= shown.x - 3 && x <= shown.x + shown.w + 3 && y >= shown.y - 3 && y <= shown.y + shown.h + 3;

function bindOverview(): void {
  /** a drag in progress: grab offset from the viewport's centre (overview px), where it started, whether it has moved */
  let drag: null | { dx: number; dy: number; x: number; y: number; moved: boolean; inside: boolean } = null;
  const pos = (e: PointerEvent): Pt => {
    const r = cv.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  cv.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !box) return;
    const [x, y] = pos(e);
    cv.setPointerCapture(e.pointerId);
    busy++;
    root!.classList.add('busy');
    if (inShown(x, y)) {
      // take hold of the rectangle where it is: it follows the pointer, it does not jump to it
      const r = viewportRect(S.view, vw, vh, box, fit.k);
      drag = { dx: x - (r.x + r.w / 2), dy: y - (r.y + r.h / 2), x, y, moved: false, inside: true };
      cv.style.cursor = 'grabbing';
    } else {
      drag = { dx: 0, dy: 0, x, y, moved: false, inside: false };
      centreAt(x, y);
    }
  });
  cv.addEventListener('pointermove', (e) => {
    const [x, y] = pos(e);
    if (!drag) {
      const cur = inShown(x, y) ? 'grab' : 'crosshair';
      if (cv.style.cursor !== cur) cv.style.cursor = cur;
      return;
    }
    if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < 3) return;
    drag.moved = true;
    centreAt(x - drag.dx, y - drag.dy);
  });
  const end = (e: PointerEvent) => {
    if (!drag) return;
    // a plain click inside the rectangle also centres the view there: one click pans anywhere
    if (e.type === 'pointerup' && drag.inside && !drag.moved) centreAt(drag.x, drag.y);
    drag = null;
    cv.style.cursor = '';
    release();
  };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  cv.addEventListener('dblclick', () => fitView());
  // the wheel zooms the main view about its centre (and never steps the level or scrolls the page)
  root!.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (!S.settings.minimap || menu.contains(e.target as Node)) return;
      const dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
      if (dy) zoomAt(vw / 2, vh / 2, Math.exp(-dy * (Math.abs(dy) < 50 ? 0.01 : 0.002)));
    },
    { passive: false },
  );
}

function release(): void {
  busy = Math.max(0, busy - 1);
  if (!busy) root!.classList.remove('busy');
}

// ---------------------------------------------------------------- input: move and resize the panel
function bindPanel(head: HTMLElement, grip: HTMLElement): void {
  // drag by the header: follows the pointer, snaps to the nearest corner or edge on release
  let move: null | { gx: number; gy: number; x: number; y: number; pw: number; ph: number; on: boolean } = null;
  head.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    const r = root!.getBoundingClientRect();
    move = { gx: e.clientX - r.left, gy: e.clientY - r.top, x: e.clientX, y: e.clientY, pw: r.width, ph: r.height, on: false };
    head.setPointerCapture(e.pointerId);
    closeMenu();
  });
  head.addEventListener('pointermove', (e) => {
    if (!move) return;
    if (!move.on) {
      if (Math.hypot(e.clientX - move.x, e.clientY - move.y) < 4) return;
      move.on = true;
      busy++;
      root!.classList.add('busy', 'moving');
      root!.dataset.anchor = 'free';
    }
    const s = stage.getBoundingClientRect();
    const x = Math.min(s.width - move.pw, Math.max(0, e.clientX - s.left - move.gx));
    const y = Math.min(s.height - move.ph, Math.max(0, e.clientY - s.top - move.gy));
    root!.style.left = `${x}px`;
    root!.style.top = `${y}px`;
  });
  const drop = (e: PointerEvent) => {
    const m = move;
    move = null;
    if (!m || !m.on) return;
    const s = stage.getBoundingClientRect();
    const r = root!.getBoundingClientRect();
    if (e.type === 'pointerup') L().anchor = nearestAnchor(r.left - s.left + r.width / 2, r.top - s.top + r.height / 2, r.width, r.height, s.width, s.height);
    root!.style.left = root!.style.top = '';
    root!.dataset.anchor = L().anchor;
    root!.classList.remove('moving');
    release();
    laySig = '';
    changed();
  };
  head.addEventListener('pointerup', drop);
  head.addEventListener('pointercancel', drop);

  // drag the inner corner: resize, keeping the overview's shape
  let size: null | { x: number; y: number; w: number } = null;
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    size = { x: e.clientX, y: e.clientY, w: fit.w };
    grip.setPointerCapture(e.pointerId);
    busy++;
    root!.classList.add('busy');
    closeMenu();
  });
  grip.addEventListener('pointermove', (e) => {
    if (!size || !box) return;
    const aspect = (box.x1 - box.x0) / (box.y1 - box.y0);
    const want = resizeWidth(size.w, aspect, e.clientX - size.x, e.clientY - size.y, GRIPS[L().anchor]);
    // store what is drawn, so the next drag starts from what is seen
    const w = locatorWidth(want, aspect, sw || vw, sh || vh, CHROME_W, CHROME_H);
    if (w === L().width) return;
    L().width = w;
    topSig = '';
    schedule();
  });
  const done = () => {
    if (!size) return;
    size = null;
    release();
    changed();
  };
  grip.addEventListener('pointerup', done);
  grip.addEventListener('pointercancel', done);
}

// ---------------------------------------------------------------- options popover
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v as EventListener);
    else if (k in e && k !== 'style') (e as any)[k] = v;
    else e.setAttribute(k, String(v));
  }
  e.append(...kids);
  return e;
}

const ICONS = {
  // the overview with its viewport rectangle
  locator: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1" fill="none" stroke="currentColor"/><rect x="7" y="7" width="5.5" height="4.5" fill="currentColor"/></svg>',
  more: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="3" cy="8" r="1.4" fill="currentColor"/><circle cx="8" cy="8" r="1.4" fill="currentColor"/><circle cx="13" cy="8" r="1.4" fill="currentColor"/></svg>',
  hide: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 12.5h10" stroke="currentColor" stroke-width="1.6" fill="none"/></svg>',
  opacity: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor"/><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor"/></svg>',
};
function icon(tag: 'button' | 'span', svg: string, props: Record<string, unknown> = {}): HTMLElement {
  const e = h(tag, props);
  e.innerHTML = svg;
  return e;
}

let syncMenu: () => void = () => {};
let menuOpen = false;
function closeMenu(): void {
  if (!menuOpen || !root) return;
  menuOpen = false;
  menu.hidden = true;
  root.classList.remove('menu-open');
  document.removeEventListener('pointerdown', outside, true);
}
function outside(e: PointerEvent): void {
  if (!menu.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('#minimap .more')) closeMenu();
}
function openMenu(): void {
  menuOpen = true;
  syncMenu();
  menu.hidden = false;
  root!.classList.add('menu-open');
  document.addEventListener('pointerdown', outside, true);
}

function buildMenu(): HTMLElement {
  const sizes = (Object.keys(LOCATOR_SIZES) as (keyof typeof LOCATOR_SIZES)[]).map((k) =>
    h('button', { className: 'btn mini', title: { S: 'Small', M: 'Medium', L: 'Large' }[k], onclick: () => { L().width = LOCATOR_SIZES[k]; changed(); } }, k),
  );
  const opacity = h('input', {
    type: 'range', min: '20', max: '100', step: '5', title: 'Opacity', 'aria-label': 'Opacity',
    oninput: () => { L().opacity = Number(opacity.value) / 100; laySig = ''; changed(); },
  });
  const fade = h('input', { type: 'checkbox', onchange: () => { L().autoFade = fade.checked; changed(); armFade(); } });
  const ghosts = h('input', { type: 'checkbox', onchange: () => { L().ghosts = ghosts.checked; changed(); } });
  const swatches = RECT_COLOURS.map(([c, name]) =>
    h('button', { className: 'sw', title: name, 'aria-label': name, style: `--c:${c}`, 'data-c': c, onclick: () => { L().rectColour = c; changed(); } }),
  );
  const weights = ([1, 2, 3] as const).map((wt) =>
    h('button', { className: 'wt', title: ['Thin', 'Medium', 'Thick'][wt - 1], 'aria-label': ['Thin', 'Medium', 'Thick'][wt - 1], style: `--w:${[1, 2, 4][wt - 1]}px`, onclick: () => { L().rectWeight = wt; changed(); } }),
  );
  syncMenu = () => {
    if (!menuOpen) return;
    const l = L();
    sizes.forEach((b, i) => b.classList.toggle('active', Object.values(LOCATOR_SIZES)[i] === l.width));
    opacity.value = String(Math.round(l.opacity * 100));
    fade.checked = l.autoFade;
    ghosts.checked = l.ghosts;
    swatches.forEach((b) => b.classList.toggle('active', b.dataset.c === l.rectColour));
    weights.forEach((b, i) => b.classList.toggle('active', i + 1 === l.rectWeight));
  };
  return h('div', { className: 'menu', hidden: true },
    h('div', { className: 'line' }, ...sizes),
    h('div', { className: 'line' }, icon('span', ICONS.opacity, { className: 'ico', title: 'Opacity' }), opacity),
    h('label', { className: 'line' }, fade, 'Auto-fade'),
    h('label', { className: 'line' }, ghosts, 'Ghost floors'),
    h('div', { className: 'line' }, ...swatches),
    h('div', { className: 'line' }, ...weights),
  );
}

// ---------------------------------------------------------------- opacity: auto-fade
/** (Re)starts the countdown to the faded state; the cursor coming back cancels it. */
function armFade(): void {
  clearTimeout(fadeTimer);
  root!.classList.remove('faded');
  if (!L().autoFade || root!.matches(':hover')) return;
  fadeTimer = window.setTimeout(() => root!.classList.add('faded'), FADE_AFTER);
}

// ---------------------------------------------------------------- init
export function initMinimap(canvas: HTMLCanvasElement): void {
  view = canvas;
  stage = canvas.parentElement!;
  S.settings.locator = normaliseLocator(S.settings.locator); // settings saved before the locator had options, or damaged ones
  cv = document.createElement('canvas');
  chip = h('span', { className: 'chip', title: 'Floor shown' });
  menu = buildMenu();
  const head = h('div', { className: 'head', title: 'Move' },
    chip,
    h('span', { className: 'gap' }),
    icon('button', ICONS.more, { className: 'btn mini more', title: 'Options', 'aria-label': 'Options', onclick: () => (menuOpen ? closeMenu() : openMenu()) }),
    icon('button', ICONS.hide, { className: 'btn mini', title: 'Hide (M)', 'aria-label': 'Hide', onclick: toggleMinimap }),
  );
  const grip = h('div', { className: 'grip', title: 'Resize' });
  const restore = icon('button', ICONS.locator, { className: 'btn restore', title: 'Locator (M)', 'aria-label': 'Locator', onclick: toggleMinimap });
  root = h('div', { id: 'minimap' }, head, cv, grip, menu, restore);
  stage.append(root);

  bindOverview();
  bindPanel(head, grip);
  root.addEventListener('pointerenter', () => {
    clearTimeout(fadeTimer);
    root!.classList.remove('faded');
  });
  root.addEventListener('pointerleave', armFade);
  armFade();

  const ro = new ResizeObserver(() => {
    vw = view.clientWidth;
    vh = view.clientHeight;
    sw = stage.clientWidth;
    sh = stage.clientHeight;
    schedule();
  });
  ro.observe(canvas);
  ro.observe(stage);
  vw = canvas.clientWidth;
  vh = canvas.clientHeight;
  sw = stage.clientWidth;
  sh = stage.clientHeight;
  // 'render' fires on every pan, zoom, level and selection change; one signature check per frame decides if anything is redrawn
  on('render', schedule);
  // A GPU reset wipes canvases (2D canvases live on the GPU too): repaint from scratch when one is back,
  // and when the tab is shown again (the browser may have dropped its GPU memory while hidden).
  const repaint = () => {
    bases.clear(); // their GPU memory may be gone
    baseSig = '';
    topSig = '';
    schedule();
  };
  cv.addEventListener('contextrestored', repaint);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && repaint());
  on('rail', schedule);
  on('panels', schedule);
  on('status', schedule);
  schedule();
}
