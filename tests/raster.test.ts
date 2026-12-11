import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, invert, mul, type Mat } from '../src/affine.ts';
import { inkOf, matchPictures, prepare, prof, refine, similarity, skewOf, trusted } from '../src/align/raster.ts';

// ---------------------------------------------------------------- a drawing to scan
let seed = 3;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

type Seg = [number, number, number, number];

/** A floor plan of sorts in a 1000 x 700 field: outer walls, partitions, a column grid, a few slanted lines. */
function plan(extra: number): Seg[] {
  seed = 3;
  const s: Seg[] = [[100, 80, 900, 80], [900, 80, 900, 620], [900, 620, 100, 620], [100, 620, 100, 80], [100, 300, 520, 300], [520, 80, 520, 620]];
  for (let i = 0; i < 70; i++) {
    const x = 100 + rnd() * 780;
    const y = 80 + rnd() * 520;
    const l = 30 + rnd() * 160;
    if (rnd() < 0.5) s.push([x, y, Math.min(900, x + l), y]);
    else s.push([x, y, x, Math.min(620, y + l)]);
  }
  for (let i = 0; i < 6; i++) s.push([150 + rnd() * 600, 100 + rnd() * 400, 250 + rnd() * 600, 200 + rnd() * 400]);
  // what differs from floor to floor
  seed = 100 + extra;
  for (let i = 0; i < extra; i++) {
    const x = 120 + rnd() * 740;
    const y = 100 + rnd() * 480;
    s.push(rnd() < 0.5 ? [x, y, x + 20 + rnd() * 60, y] : [x, y, x, y + 20 + rnd() * 60]);
  }
  return s;
}

/** The paper's own frame and title block: at the same place on every sheet, wherever the plan is. */
const frame = (w: number, h: number): Seg[] => [[12, 12, w - 12, 12], [w - 12, 12, w - 12, h - 12], [w - 12, h - 12, 12, h - 12], [12, h - 12, 12, 12], [w - 150, 12, w - 150, h - 12], [w - 150, h - 120, w - 12, h - 120]];

function draw(segs: Seg[], m: Mat, w: number, h: number, o: { paper?: number; noise?: number; width?: number; invert?: boolean } = {}): Uint8ClampedArray {
  const cov = new Float32Array(w * h);
  const hw = (o.width ?? 1.6) / 2;
  for (const sg of segs) {
    const [ax, ay] = apply(m, [sg[0], sg[1]]);
    const [bx, by] = apply(m, [sg[2], sg[3]]);
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - hw - 1));
    const x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + hw + 1));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - hw - 1));
    const y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by) + hw + 1));
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy || 1;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const t = Math.max(0, Math.min(1, ((x + 0.5 - ax) * dx + (y + 0.5 - ay) * dy) / len2));
        const d = Math.hypot(x + 0.5 - ax - t * dx, y + 0.5 - ay - t * dy);
        const c = Math.max(0, Math.min(1, hw + 0.5 - d));
        if (c > cov[y * w + x]) cov[y * w + x] = c;
      }
  }
  const px = new Uint8ClampedArray(w * h * 4);
  const paper = o.paper ?? 255;
  let ns = 99;
  const nr = () => ((ns = (ns * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let i = 0; i < w * h; i++) {
    let v = paper * (1 - 0.9 * cov[i]) + (nr() - 0.5) * 2 * (o.noise ?? 0);
    if (o.invert) v = 255 - v;
    px[4 * i] = px[4 * i + 1] = px[4 * i + 2] = v;
    px[4 * i + 3] = 255;
  }
  return px;
}

const B_W = 1000;
const B_H = 700;
const target = () => prepare(inkOf(draw([...plan(0), ...frame(B_W, B_H)], [1, 0, 0, 1, 0, 0], B_W, B_H), B_W, B_H));

/** worst error at the corners of the scan, in target px */
function worst(found: Mat, truth: Mat, w: number, h: number): number {
  return Math.max(...([[0, 0], [w, 0], [0, h], [w, h]] as [number, number][]).map((p) => {
    const a = apply(found, p);
    const b = apply(truth, p);
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  }));
}

function scanOf(deg: number, k: number, w: number, h: number, o: Parameters<typeof draw>[4] & { extra?: number; dx?: number; dy?: number } = {}) {
  // plan px -> scan px: the plan sits elsewhere on this paper than on the target's
  const m = mul([1, 0, 0, 1, w / 2 + (o.dx ?? 0), h / 2 + (o.dy ?? 0)], mul(similarity(k, deg, 0, 0), [1, 0, 0, 1, -500, -350]));
  // the paper (frame, title block) lies askew with the plan, but the plan is not where it is on the target's paper
  const paper = frame(B_W, B_H).map((s): Seg => [s[0] + 18, s[1] - 11, s[2] + 18, s[3] - 11]);
  const px = draw([...plan(o.extra ?? 0), ...paper], m, w, h, o);
  return { A: prepare(inkOf(px, w, h)), truth: invert(m) };
}

test('skew: the direction the lines run in, to a few hundredths of a degree', () => {
  for (const deg of [0, 1.7, -3.25, 12.4]) {
    const { A } = scanOf(deg, 1, 1200, 1000, { noise: 8, paper: 228 });
    assert.ok(Math.abs(A.skews[0] - deg) < 0.06, `${deg}: read ${A.skews[0]}`);
  }
  // nothing to go by
  assert.deepEqual(skewOf(prepare({ data: new Float32Array(400 * 300), w: 400, h: 300 }).pyr), [0]);
});

test('a scan of unknown scale, askew and turned, is placed within a pixel or two', () => {
  const B = target();
  const cases: [string, number, number, number, number, Parameters<typeof scanOf>[4]][] = [
    ['askew, smaller', 2.1, 0.72, 900, 700, { noise: 10, paper: 225, extra: 12, dx: 14, dy: -22 }],
    ['on its side, larger, grey', 91.3, 1.31, 1100, 1500, { noise: 14, paper: 205, extra: 20 }],
    ['upside down, white on black', 179.2, 0.9, 1000, 760, { noise: 6, invert: true, extra: 8, dx: -30 }],
  ];
  for (const [name, deg, k, w, h, o] of cases) {
    const t0 = performance.now();
    const { A, truth } = scanOf(deg, k, w, h, o);
    const t1 = performance.now();
    const f = matchPictures(A, B);
    const ms = Math.round(performance.now() - t1);
    console.log('  ' + Object.entries(prof).map(([k, v]) => k + ' ' + Math.round(v)).join(' · '));
    for (const k of Object.keys(prof)) delete prof[k];
    assert.ok(f, `${name}: nothing found`);
    const err = worst(similarity(f.k, f.deg, f.tx, f.ty), truth, w, h);
    console.log(`  ${name}: ${ms} ms (drawn in ${Math.round(t1 - t0)} ms), ${f.agree}/${f.blocks} blocks agree, worst corner ${err.toFixed(2)} px`);
    assert.ok(trusted(f), `${name}: not trusted (${f.agree}/${f.blocks})`);
    assert.ok(err < 2, `${name}: ${err.toFixed(2)} px off`);
  }
});

test('a picture of something else is not taken for a match', () => {
  const B = target();
  seed = 77;
  const other: Seg[] = [];
  for (let i = 0; i < 160; i++) {
    const x = rnd() * 900;
    const y = rnd() * 650;
    other.push(rnd() < 0.5 ? [x, y, x + rnd() * 200, y] : [x, y, x, y + rnd() * 200]);
  }
  const px = draw(other, [1, 0, 0, 1, 0, 0], 1000, 700, { noise: 8 });
  const f = matchPictures(prepare(inkOf(px, 1000, 700)), B);
  assert.ok(!trusted(f), `taken for a match: ${f?.agree}/${f?.blocks}`);
});

test('refine: a placement a little off is pulled into place', () => {
  const B = target();
  const { A, truth } = scanOf(0.4, 1.02, 1040, 740, { noise: 6, extra: 10 });
  const rough = mul([1, 0, 0, 1, 9, -6], truth);
  const r = refine(A, B, rough, false);
  assert.ok(r && trusted(r));
  assert.ok(worst(r.T, truth, 1040, 740) < 1.2);
});
