// Arrange operations on markups (the ribbon's Arrange tab): align, distribute, same size, quarter
// turns, reflect, z-order and typed position / size. Pure geometry in stack coordinates: no DOM,
// no store, so it is tested directly (tests/arrange.test.ts). Callers wrap a call in one undo step.
//
// Markups have no rotation angle: a box (rectangle, text box, stamp ...) is two corners, so a
// quarter turn swaps its width and height and text stays upright. Free rotation is not offered.
import type { Pt } from '../types.ts';
import { BOX_TYPES, bbox, normRect, translate, type Markup } from './model.ts';

export type Box = [number, number, number, number];
export type Edge = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

export function unionBox(ms: Markup[]): Box {
  const bs = ms.map(bbox);
  return [Math.min(...bs.map((b) => b[0])), Math.min(...bs.map((b) => b[1])), Math.max(...bs.map((b) => b[2])), Math.max(...bs.map((b) => b[3]))];
}

/** Applies a point map to all of a markup's geometry; box corners stay [min, max]. */
function mapPts(m: Markup, f: (p: Pt) => Pt): void {
  m.pts = m.pts.map(f);
  if (m.inks) m.inks = m.inks.map((s) => s.map(f));
  if (BOX_TYPES.includes(m.type) && m.pts.length >= 2) [m.pts[0], m.pts[1]] = normRect(m.pts[0], m.pts[1]);
  if (m.type === 'callout' && m.pts.length >= 4) [m.pts[2], m.pts[3]] = normRect(m.pts[2], m.pts[3]);
}

/** Moves every point of a markup through f (boxes stay boxes). */
export const mapMarkup = mapPts;

const centre = (b: Box): Pt => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];

/** Moves each markup so the named edge (or centre line) of its box meets that of `to` (default: the selection's box). */
export function alignTo(ms: Markup[], edge: Edge, to: Box = unionBox(ms)): void {
  for (const m of ms) {
    const b = bbox(m);
    let dx = 0, dy = 0;
    if (edge === 'left') dx = to[0] - b[0];
    else if (edge === 'right') dx = to[2] - b[2];
    else if (edge === 'center') dx = (to[0] + to[2] - b[0] - b[2]) / 2;
    else if (edge === 'top') dy = to[1] - b[1];
    else if (edge === 'bottom') dy = to[3] - b[3];
    else dy = (to[1] + to[3] - b[1] - b[3]) / 2;
    if (dx || dy) translate(m, dx, dy);
  }
}

/** Equal gaps between the boxes along one axis; the two outermost markups stay where they are. */
export function distribute(ms: Markup[], axis: 'h' | 'v'): void {
  if (ms.length < 3) return;
  const k = axis === 'h' ? 0 : 1;
  const items = ms.map((m) => ({ m, b: bbox(m) })).sort((p, q) => p.b[k] - q.b[k] || p.b[k + 2] - q.b[k + 2]);
  const sizes = items.reduce((a, it) => a + (it.b[k + 2] - it.b[k]), 0);
  const end = Math.max(...items.map((it) => it.b[k + 2]));
  const gap = (end - items[0].b[k] - sizes) / (items.length - 1);
  let pos = items[0].b[k];
  for (const it of items) {
    const d = pos - it.b[k];
    if (d) translate(it.m, axis === 'h' ? d : 0, axis === 'h' ? 0 : d);
    pos += it.b[k + 2] - it.b[k] + gap;
  }
}

/** Scales a markup about a point. */
export function scaleAbout(m: Markup, o: Pt, sx: number, sy: number): void {
  mapPts(m, (p) => [o[0] + (p[0] - o[0]) * sx, o[1] + (p[1] - o[1]) * sy]);
}

/** Gives every markup the width and / or height of `ref` (default: the first), each about its own centre. */
export function sameSize(ms: Markup[], what: 'w' | 'h' | 'both', ref: Markup = ms[0]): void {
  const r = bbox(ref);
  const rw = r[2] - r[0], rh = r[3] - r[1];
  for (const m of ms) {
    if (m === ref) continue;
    const b = bbox(m);
    const w = b[2] - b[0], h = b[3] - b[1];
    const sx = what !== 'h' && w > 0 && rw > 0 ? rw / w : 1;
    const sy = what !== 'w' && h > 0 && rh > 0 ? rh / h : 1;
    if (sx !== 1 || sy !== 1) scaleAbout(m, centre(b), sx, sy);
  }
}

/** Quarter turns clockwise as seen on screen (1 = 90° CW, 2 = 180°, 3 = 90° CCW), about the markup's own centre. */
export function rotate(m: Markup, quarters: 1 | 2 | 3): void {
  const [cx, cy] = centre(bbox(m));
  const f: Record<number, (p: Pt) => Pt> = {
    1: (p) => [cx - (p[1] - cy), cy + (p[0] - cx)],
    2: (p) => [2 * cx - p[0], 2 * cy - p[1]],
    3: (p) => [cx + (p[1] - cy), cy - (p[0] - cx)],
  };
  mapPts(m, f[quarters]);
}

/** Mirror about the markup's own centre: 'h' swaps left and right, 'v' top and bottom. */
export function flip(m: Markup, axis: 'h' | 'v'): void {
  const [cx, cy] = centre(bbox(m));
  mapPts(m, axis === 'h' ? (p) => [2 * cx - p[0], p[1]] : (p) => [p[0], 2 * cy - p[1]]);
}

/** Moves and scales the markups together so their common box becomes `to` (a zero-size side is only moved). */
export function setBox(ms: Markup[], to: Box): void {
  const b = unionBox(ms);
  const w = b[2] - b[0], h = b[3] - b[1];
  const sx = w > 0 && to[2] - to[0] > 0 ? (to[2] - to[0]) / w : 1;
  const sy = h > 0 && to[3] - to[1] > 0 ? (to[3] - to[1]) / h : 1;
  for (const m of ms) {
    if (sx !== 1 || sy !== 1) scaleAbout(m, [b[0], b[1]], sx, sy);
    translate(m, to[0] - b[0], to[1] - b[1]);
  }
}

/**
 * Z-order: the list is drawn first to last (and exported in that order), so "front" is the end of the list.
 * Forward / backward step over the nearest markup of the same level. Returns a new list.
 */
export function reorder(list: Markup[], ids: string[], how: 'front' | 'back' | 'forward' | 'backward'): Markup[] {
  const sel = new Set(ids);
  if (how === 'front' || how === 'back') {
    const picked = list.filter((m) => sel.has(m.id));
    const rest = list.filter((m) => !sel.has(m.id));
    return how === 'front' ? [...rest, ...picked] : [...picked, ...rest];
  }
  const out = [...list];
  const up = how === 'forward';
  for (let i = up ? out.length - 1 : 0; up ? i >= 0 : i < out.length; i += up ? -1 : 1) {
    if (!sel.has(out[i].id)) continue;
    let j = i + (up ? 1 : -1);
    while (j >= 0 && j < out.length && out[j].level !== out[i].level) j += up ? 1 : -1;
    if (j < 0 || j >= out.length || sel.has(out[j].id)) continue;
    const [m] = out.splice(i, 1);
    out.splice(j, 0, m);
  }
  return out;
}
