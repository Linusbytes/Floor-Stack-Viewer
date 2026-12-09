import type { Pt, SheetAlign } from './types.ts';

/** 2D affine matrix [a, b, c, d, tx, ty] mapping (x, y) -> (a*x + c*y + tx, b*x + d*y + ty). */
export type Mat = [number, number, number, number, number, number];

export const IDENTITY: SheetAlign = { scale: 1, rotation: 0, tx: 0, ty: 0 };

export function matOf(al: SheetAlign): Mat {
  const rad = (al.rotation * Math.PI) / 180;
  const c = Math.cos(rad) * al.scale;
  const s = Math.sin(rad) * al.scale;
  return [c, s, -s, c, al.tx, al.ty];
}

export function mul(a: Mat, b: Mat): Mat {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

export function invert(m: Mat): Mat {
  const det = m[0] * m[3] - m[1] * m[2];
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

export function apply(m: Mat, p: Pt): Pt {
  return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
}

/** Least-squares similarity transform mapping src points onto dst points. */
export function fitSimilarity(src: Pt[], dst: Pt[], fallback: SheetAlign = IDENTITY): SheetAlign | null {
  const n = Math.min(src.length, dst.length);
  if (n === 0) return null;
  if (n === 1) {
    const q = apply(matOf({ ...fallback, tx: 0, ty: 0 }), src[0]);
    return { scale: fallback.scale, rotation: fallback.rotation, tx: dst[0][0] - q[0], ty: dst[0][1] - q[1] };
  }
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    sx += src[i][0];
    sy += src[i][1];
    dx += dst[i][0];
    dy += dst[i][1];
  }
  sx /= n; sy /= n; dx /= n; dy /= n;
  let numC = 0, numS = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const px = src[i][0] - sx;
    const py = src[i][1] - sy;
    const qx = dst[i][0] - dx;
    const qy = dst[i][1] - dy;
    numC += px * qx + py * qy;
    numS += px * qy - py * qx;
    den += px * px + py * py;
  }
  if (den < 1e-9) return null;
  const c = numC / den;
  const s = numS / den;
  const scale = Math.hypot(c, s);
  if (scale < 1e-9) return null;
  return {
    scale,
    rotation: (Math.atan2(s, c) * 180) / Math.PI,
    tx: dx - (c * sx - s * sy),
    ty: dy - (s * sx + c * sy),
  };
}

export function residualsOf(al: SheetAlign, src: Pt[], dst: Pt[]): number[] {
  const m = matOf(al);
  return src.map((p, i) => {
    const q = apply(m, p);
    return Math.hypot(q[0] - dst[i][0], q[1] - dst[i][1]);
  });
}

export function adjustAbout(al: SheetAlign, pivot: Pt, dRot: number, kScale: number): SheetAlign {
  const rad = (dRot * Math.PI) / 180;
  const c = Math.cos(rad) * kScale;
  const s = Math.sin(rad) * kScale;
  const ox = al.tx - pivot[0];
  const oy = al.ty - pivot[1];
  return {
    ...al,
    scale: al.scale * kScale,
    rotation: al.rotation + dRot,
    tx: pivot[0] + c * ox - s * oy,
    ty: pivot[1] + s * ox + c * oy,
  };
}
