// Geometry of the locator (minimap.ts), kept free of DOM and app state so the unit tests can import it.
import { apply, type Mat } from './affine.ts';
import type { Pt } from './types.ts';

export interface Box { x0: number; y0: number; x1: number; y1: number }

/** Building-coordinate bounding box of sheets under their alignment transforms. */
export function sheetsBox(sheets: { width: number; height: number; m: Mat }[]): Box | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const sh of sheets) {
    for (const c of [[0, 0], [sh.width, 0], [0, sh.height], [sh.width, sh.height]] as Pt[]) {
      const p = apply(sh.m, c);
      x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]);
      x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
    }
  }
  return Number.isFinite(x0) && x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
}

/** Fits `box` into at most maxW x maxH: the overview's size and its scale (overview px per building px). */
export function fitBox(box: Box, maxW: number, maxH: number): { w: number; h: number; k: number } {
  const k = Math.min(maxW / (box.x1 - box.x0), maxH / (box.y1 - box.y0));
  return { w: (box.x1 - box.x0) * k, h: (box.y1 - box.y0) * k, k };
}

/** The part of the building the main view shows, as a rectangle in overview px. */
export function viewportRect(view: { zoom: number; x: number; y: number }, vw: number, vh: number, box: Box, k: number): { x: number; y: number; w: number; h: number } {
  return { x: (-view.x / view.zoom - box.x0) * k, y: (-view.y / view.zoom - box.y0) * k, w: (vw / view.zoom) * k, h: (vh / view.zoom) * k };
}

/** The view offset that puts building point `p` at the centre of a vw x vh viewport. */
export function centreOn(p: Pt, zoom: number, vw: number, vh: number): { x: number; y: number } {
  return { x: vw / 2 - p[0] * zoom, y: vh / 2 - p[1] * zoom };
}

// ---------------------------------------------------------------- locator panel: place, size, options
/** Where the locator sits in the stage: a corner or the middle of an edge. */
export type Anchor = 'tl' | 't' | 'tr' | 'r' | 'br' | 'b' | 'bl' | 'l';
export const ANCHORS: Anchor[] = ['tl', 't', 'tr', 'r', 'br', 'b', 'bl', 'l'];

export interface LocatorSettings {
  anchor: Anchor;
  /** wanted width of the overview, CSS px (drawn smaller if the stage is too small for it) */
  width: number;
  /** 0.2..1: opacity of the panel while the cursor is not over it */
  opacity: number;
  /** fade to almost nothing after a moment without the cursor over it */
  autoFade: boolean;
  /** also draw the ghost levels of the depth window, in their colours */
  ghosts: boolean;
  /** viewport rectangle colour, #rrggbb */
  rectColour: string;
  /** viewport rectangle weight: 1 thin, 2 medium, 3 thick */
  rectWeight: 1 | 2 | 3;
}

export const LOCATOR_SIZES = { S: 180, M: 280, L: 420 } as const;
export const LOCATOR_MIN = 140;
export const LOCATOR_MAX = 640;
/** the locator never takes more than this share of the stage, either way */
export const LOCATOR_SHARE = 0.6;
export const LOCATOR_DEFAULTS: LocatorSettings = { anchor: 'br', width: LOCATOR_SIZES.M, opacity: 1, autoFade: false, ghosts: false, rectColour: '#e8590c', rectWeight: 2 };

/** Saved locator options made safe: anything missing or out of range falls back to the default. */
export function normaliseLocator(saved: unknown): LocatorSettings {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Partial<LocatorSettings>;
  const d = LOCATOR_DEFAULTS;
  const num = (v: unknown, lo: number, hi: number, def: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def);
  return {
    anchor: ANCHORS.includes(s.anchor as Anchor) ? (s.anchor as Anchor) : d.anchor,
    width: Math.round(num(s.width, LOCATOR_MIN, LOCATOR_MAX, d.width)),
    opacity: num(s.opacity, 0.2, 1, d.opacity),
    autoFade: typeof s.autoFade === 'boolean' ? s.autoFade : d.autoFade,
    ghosts: typeof s.ghosts === 'boolean' ? s.ghosts : d.ghosts,
    rectColour: typeof s.rectColour === 'string' && /^#[0-9a-f]{6}$/i.test(s.rectColour) ? s.rectColour : d.rectColour,
    rectWeight: s.rectWeight === 1 || s.rectWeight === 2 || s.rectWeight === 3 ? s.rectWeight : d.rectWeight,
  };
}

/**
 * The anchor a panel of pw x ph centred on (cx, cy) snaps to in a stage of sw x sh: the stage is cut in
 * thirds of the panel's free travel each way; the middle of the stage goes to the nearest edge.
 */
export function nearestAnchor(cx: number, cy: number, pw: number, ph: number, sw: number, sh: number): Anchor {
  const unit = (c: number, p: number, s: number) => (s > p ? Math.min(1, Math.max(0, (c - p / 2) / (s - p))) : 0.5);
  const u = unit(cx, pw, sw);
  const v = unit(cy, ph, sh);
  const col = u < 1 / 3 ? 0 : u > 2 / 3 ? 2 : 1;
  const row = v < 1 / 3 ? 0 : v > 2 / 3 ? 2 : 1;
  if (col === 1 && row === 1) {
    const edges: [number, Anchor][] = [[u, 'l'], [1 - u, 'r'], [v, 't'], [1 - v, 'b']];
    return edges.reduce((a, b) => (b[0] < a[0] ? b : a))[1];
  }
  return ([['tl', 't', 'tr'], ['l', 'l', 'r'], ['bl', 'b', 'br']] as Anchor[][])[row][col];
}

/**
 * Width the overview is drawn at: the wanted width within LOCATOR_MIN..LOCATOR_MAX, and the whole panel
 * (overview + chromeW x chromeH of frame and header) within LOCATOR_SHARE of the stage. `aspect` = width / height.
 */
export function locatorWidth(want: number, aspect: number, sw: number, sh: number, chromeW = 0, chromeH = 0): number {
  const cap = Math.max(40, Math.min(LOCATOR_MAX, LOCATOR_SHARE * sw - chromeW, (LOCATOR_SHARE * sh - chromeH) * aspect));
  return Math.round(Math.max(Math.min(LOCATOR_MIN, cap), Math.min(want, cap)));
}

/** The resize grip: on the panel corner that faces the middle of the stage. */
export interface Grip {
  corner: 'tl' | 'tr' | 'bl' | 'br';
  /** which way the corner moves when the panel grows */
  hx: 1 | -1;
  hy: 1 | -1;
  /** 2 where the panel is centred on that axis, so it grows both ways and the corner stays under the pointer */
  fx: 1 | 2;
  fy: 1 | 2;
}
export const GRIPS: Record<Anchor, Grip> = {
  tl: { corner: 'br', hx: 1, hy: 1, fx: 1, fy: 1 },
  t: { corner: 'br', hx: 1, hy: 1, fx: 2, fy: 1 },
  tr: { corner: 'bl', hx: -1, hy: 1, fx: 1, fy: 1 },
  r: { corner: 'bl', hx: -1, hy: 1, fx: 1, fy: 2 },
  br: { corner: 'tl', hx: -1, hy: -1, fx: 1, fy: 1 },
  b: { corner: 'tr', hx: 1, hy: -1, fx: 2, fy: 1 },
  bl: { corner: 'tr', hx: 1, hy: -1, fx: 1, fy: 1 },
  l: { corner: 'br', hx: 1, hy: 1, fx: 1, fy: 2 },
};

/** Overview width after the grip was dragged by (dx, dy) from width w0: the axis dragged further decides, the aspect is kept. */
export function resizeWidth(w0: number, aspect: number, dx: number, dy: number, g: Grip): number {
  const a = w0 + g.hx * dx * g.fx;
  const b = (w0 / aspect + g.hy * dy * g.fy) * aspect;
  return Math.abs(a - w0) >= Math.abs(b - w0) ? a : b;
}
