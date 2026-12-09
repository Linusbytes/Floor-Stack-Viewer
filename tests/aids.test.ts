import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply } from '../src/affine.ts';
import { clamp, diffWeights, fitZoom, planeMat, stackSegments, wrapDeg } from '../src/aidmath.ts';

test('diffWeights smoothly cross-fades focus and neighbour during transition', () => {
  const at3 = diffWeights(3, -1, 9);
  assert.deepEqual(at3, [
    { level: 2, a: 0, b: 1 },
    { level: 3, a: 1, b: 0 },
  ]);
  const mid = diffWeights(3.5, 1, 9);
  assert.equal(mid.length, 3);
  assert.ok(Math.abs(mid.find((w) => w.level === 4)!.a - 0.5) < 1e-9);
  assert.ok(Math.abs(mid.find((w) => w.level === 4)!.b - 0.5) < 1e-9);
});

test('3D plane projection maps pivot to origin on focus plane and lifts upper planes', () => {
  const cam = { yaw: -30, tilt: 35, gap: 400, zoom: 0.2, pivot: [3000, 2000] as [number, number], origin: [600, 400] as [number, number] };
  const p0 = apply(planeMat(cam, 0), [3000, 2000]);
  assert.ok(Math.hypot(p0[0] - 600, p0[1] - 400) < 1e-9);
  const above = apply(planeMat(cam, 1), [3000, 2000]);
  assert.ok(Math.abs(above[0] - 600) < 1e-9);
  assert.ok(above[1] < 400);
  assert.ok(fitZoom(-30, 35, 400, 6600, 4600, 1200, 800, 4) > 0);
});

test('stackSegments detects missing intermediate floors and interpolates gap positions', () => {
  const segs = stackSegments([
    { level: 1, x: 100, y: 200 },
    { level: 2, x: 100, y: 200 },
    { level: 5, x: 130, y: 260 },
  ]);
  assert.equal(segs.length, 2);
  assert.equal(segs[0].broken, false);
  assert.equal(segs[1].broken, true);
  assert.deepEqual(segs[1].missing, [
    { level: 3, x: 110, y: 220 },
    { level: 4, x: 120, y: 240 },
  ]);
  assert.equal(wrapDeg(195), -165);
  assert.equal(clamp(120, 12, 88), 88);
});
