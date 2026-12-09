// Pure geometry and weights for the analysis aids (diff view and 3D exploded view).
import type { Mat } from './affine.ts';
import type { Pt } from './types.ts';

export interface DiffWeight {
  level: number;
  a: number;
  b: number;
}

/** Smooth cross-fade weights for the focus level (a) and its neighbour at focusPos + dir (b). */
export function diffWeights(focusPos: number, dir: number, levelCount: number): DiffWeight[] {
  const out: DiffWeight[] = [];
  for (let i = 0; i < levelCount; i++) {
    const a = Math.max(0, 1 - Math.abs(i - focusPos));
    const b = Math.max(0, 1 - Math.abs(i - (focusPos + dir)));
    if (a > 0.004 || b > 0.004) out.push({ level: i, a, b });
  }
  return out;
}

export interface Camera3d {
  yaw: number;
  tilt: number;
  gap: number;
  zoom: number;
  pivot: Pt;
  origin: Pt;
}

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Affine transform mapping building coordinates on plane `lift` (= level - focusPos) to screen CSS px. */
export function planeMat(cam: Camera3d, lift: number): Mat {
  const z = cam.zoom;
  const c = Math.cos(rad(cam.yaw));
  const s = Math.sin(rad(cam.yaw));
  const t = Math.sin(rad(cam.tilt));
  const dz = lift * cam.gap * z * Math.cos(rad(cam.tilt));
  const [px, py] = cam.pivot;
  return [
    z * c,
    z * t * s,
    -z * s,
    z * t * c,
    cam.origin[0] - z * (c * px - s * py),
    cam.origin[1] - z * t * (s * px + c * py) - dz,
  ];
}

/** Screen width and height of a single w x h plane at zoom = 1. */
export function projectedBox(yaw: number, tilt: number, w: number, h: number): [number, number] {
  const c = Math.abs(Math.cos(rad(yaw)));
  const s = Math.abs(Math.sin(rad(yaw)));
  return [c * w + s * h, Math.sin(rad(tilt)) * (s * w + c * h)];
}

/** Zoom that fits `span` stacked w x h planes into viewW x viewH with padding. */
export function fitZoom(yaw: number, tilt: number, gap: number, w: number, h: number, viewW: number, viewH: number, span: number): number {
  const [bw, bh] = projectedBox(yaw, tilt, w, h);
  const totalH = bh + span * gap * Math.cos(rad(tilt));
  return Math.min((viewW * 0.86) / bw, (viewH * 0.86) / totalH);
}

export interface StackMember {
  level: number;
  x: number;
  y: number;
}

export interface StackSegment<M extends StackMember = StackMember> {
  a: M;
  b: M;
  broken: boolean;
  missing: StackMember[];
}

/** Consecutive level-to-level segments of a riser stack, marking any skipped levels in between. */
export function stackSegments<M extends StackMember>(members: M[]): StackSegment<M>[] {
  const byLevel = new Map<number, M>();
  for (const m of members) if (!byLevel.has(m.level)) byLevel.set(m.level, m);
  const sorted = [...byLevel.values()].sort((a, b) => a.level - b.level);
  const out: StackSegment<M>[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1];
    const b = sorted[i];
    const missing: StackMember[] = [];
    for (let lv = a.level + 1; lv < b.level; lv++) {
      const t = (lv - a.level) / (b.level - a.level);
      missing.push({ level: lv, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
    out.push({ a, b, broken: missing.length > 0, missing });
  }
  return out;
}

export function wrapDeg(deg: number): number {
  return ((((deg + 180) % 360) + 360) % 360) - 180;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
