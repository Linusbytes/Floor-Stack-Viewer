// Coordinate mapping between the stack (building px), a sheet (px of its tile
// pyramid) and its PDF page (user space, points, y up).
//
// Sheet px are what build-tiles.mjs rendered: pdf.js getViewport({ scale: dpi/72 }),
// which applies the page's view box (CropBox ∩ MediaBox) and /Rotate. The matrix
// below is the same one pdf.js computes (PageViewport), so PDF <-> sheet is exact
// for any CropBox offset and any rotation.
import { apply, invert, mul, type Mat } from '../affine.ts';
import type { Pt } from '../types.ts';

export interface PageGeom {
  /** [x0, y0, x1, y1] of the page's view box (CropBox clipped to MediaBox) */
  view: [number, number, number, number];
  /** /Rotate in degrees (0, 90, 180, 270) */
  rotate: number;
  /** /UserUnit in multiples of 1/72 inch, as used by the PDF.js viewport. */
  userUnit?: number;
}

/** PDF user space -> sheet px (pdf.js PageViewport transform at scale dpi/72). */
export function pdfToSheet(g: PageGeom, dpi: number): Mat {
  const scale = dpi / 72 * (g.userUnit ?? 1);
  const vb = g.view;
  const cx = (vb[2] + vb[0]) / 2;
  const cy = (vb[3] + vb[1]) / 2;
  let r = g.rotate % 360;
  if (r < 0) r += 360;
  let a: number, b: number, c: number, d: number;
  switch (r) {
    case 180: a = -1; b = 0; c = 0; d = 1; break;
    case 90: a = 0; b = 1; c = 1; d = 0; break;
    case 270: a = 0; b = -1; c = -1; d = 0; break;
    default: a = 1; b = 0; c = 0; d = -1;
  }
  let ox: number, oy: number;
  if (a === 0) {
    ox = Math.abs(cy - vb[1]) * scale;
    oy = Math.abs(cx - vb[0]) * scale;
  } else {
    ox = Math.abs(cx - vb[0]) * scale;
    oy = Math.abs(cy - vb[1]) * scale;
  }
  return [a * scale, b * scale, c * scale, d * scale, ox - a * scale * cx - c * scale * cy, oy - b * scale * cx - d * scale * cy];
}

/** Stack px -> PDF user space, given the sheet's alignment matrix (sheet px -> stack px). */
export function stackToPdf(g: PageGeom, dpi: number, align: Mat): Mat {
  // stack -> sheet -> pdf
  return mul(invert(pdfToSheet(g, dpi)), invert(align));
}

/** PDF user space -> stack px. */
export function pdfToStack(g: PageGeom, dpi: number, align: Mat): Mat {
  return mul(align, pdfToSheet(g, dpi));
}

/** Uniform scale of a similarity matrix (length multiplier). */
export function matScale(m: Mat): number {
  return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
}

export function mapPts(m: Mat, pts: Pt[]): Pt[] {
  return pts.map((p) => apply(m, p));
}

/** Rotation (degrees, counter-clockwise in PDF space) that turns "up on screen" into "up on the page". */
export function pageUpAngle(m: Mat): number {
  // the stack's -y direction (up on screen) mapped into PDF space
  const vx = -m[2];
  const vy = -m[3];
  return (Math.atan2(vy, vx) * 180) / Math.PI - 90;
}
