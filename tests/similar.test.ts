import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, invert, mul, type Mat } from '../src/affine.ts';
import type { Linework } from '../src/align/match.ts';
import { fromLabels, refineSimilarity, scaleCandidates, solveSimilarity, turnCandidates, type SimSheet } from '../src/align/similar.ts';

// ---------------------------------------------------------------- a floor plan of sorts
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const COLS = ['#000000', '#dcdcdc', '#ff0000', '#0000ff', '#00ffff'];

interface Plan {
  segs: number[];
  col: number[];
  strs: string[];
  xy: number[];
}

/** Walls (grey), ducts (colours), a column grid and room labels over a 3000 x 2000 px field. */
function plan(s: number, extra = 0, regular = true): Plan {
  seed = s;
  const p: Plan = { segs: [], col: [], strs: [], xy: [] };
  const add = (x1: number, y1: number, x2: number, y2: number, c: number) => {
    p.segs.push(x1, y1, x2, y2);
    p.col.push(c);
  };
  add(200, 200, 3200, 200, 1);
  add(3200, 200, 3200, 2200, 1);
  add(3200, 2200, 200, 2200, 1);
  add(200, 2200, 200, 200, 1);
  for (let i = 0; i < 220; i++) {
    const x = 220 + rnd() * 2900, y = 220 + rnd() * 1900, l = 40 + rnd() * 500;
    if (rnd() < 0.5) add(x, y, Math.min(3180, x + l), y, 1);
    else add(x, y, x, Math.min(2180, y + l), 1);
  }
  for (let gx = 0; gx < 9; gx++)
    for (let gy = 0; gy < 6; gy++) {
      const x = 300 + gx * 350 + (regular ? 0 : rnd() * 120), y = 300 + gy * 340 + (regular ? 0 : rnd() * 120), w = 24;
      add(x, y, x + w, y, 1);
      add(x + w, y, x + w, y + w, 1);
      add(x + w, y + w, x, y + w, 1);
      add(x, y + w, x, y, 1);
    }
  for (let i = 0; i < 160; i++) {
    const x = 260 + rnd() * 2800, y = 260 + rnd() * 1800, l = 30 + rnd() * 300, c = 2 + Math.floor(rnd() * 3);
    const ang = rnd() < 0.85 ? (rnd() < 0.5 ? 0 : Math.PI / 2) : rnd() * Math.PI;
    add(x, y, x + Math.cos(ang) * l, y + Math.sin(ang) * l, c);
    add(x + 8, y + 8, x + 8 + Math.cos(ang) * l, y + 8 + Math.sin(ang) * l, c);
  }
  for (let i = 0; i < 40; i++) {
    p.strs.push(`ROOM ${100 + i}`);
    p.xy.push(260 + rnd() * 2800, 260 + rnd() * 1800);
  }
  // what differs between the two sheets
  seed = 1000 + extra;
  for (let i = 0; i < extra; i++) {
    const x = 260 + rnd() * 2800, y = 260 + rnd() * 1800;
    add(x, y, x + 20 + rnd() * 200, y, 2 + Math.floor(rnd() * 3));
  }
  return p;
}

/** The plan moved by T onto a sheet of its own, with the paper's black frame where every sheet has it. */
function sheet(p: Plan, T: Mat, w = 4000, h = 2800, labels = true): SimSheet {
  const out: number[] = [];
  const ci: number[] = [];
  for (let i = 0; i < p.col.length; i++) {
    const a = apply(T, [p.segs[i * 4], p.segs[i * 4 + 1]]);
    const b = apply(T, [p.segs[i * 4 + 2], p.segs[i * 4 + 3]]);
    out.push(a[0], a[1], b[0], b[1]);
    ci.push(p.col[i]);
  }
  for (const [x1, y1, x2, y2] of [[20, 20, w - 20, 20], [w - 20, 20, w - 20, h - 20], [w - 20, h - 20, 20, h - 20], [20, h - 20, 20, 20], [w - 400, 20, w - 400, h - 20]]) {
    out.push(x1, y1, x2, y2);
    ci.push(0);
  }
  const xy: number[] = [];
  for (let i = 0; i < p.strs.length; i++) xy.push(...apply(T, [p.xy[2 * i], p.xy[2 * i + 1]]));
  return { segs: Float64Array.from(out), colorIdx: Uint16Array.from(ci), colors: COLS, unit: 200 / 72, labels: labels ? { strs: [...p.strs, 'TITLE', 'TITLE'], xy: [...xy, 10, 10, 30, 30] } : undefined };
}

const sim = (k: number, deg: number, tx: number, ty: number): Mat => {
  const c = Math.cos((deg * Math.PI) / 180) * k, s = Math.sin((deg * Math.PI) / 180) * k;
  return [c, s, -s, c, tx, ty];
};

/** Worst distance between where two transforms put the plan's corners. */
function err(T: Mat, truth: Mat): number {
  let m = 0;
  for (const p of [[200, 200], [3200, 200], [200, 2200], [3200, 2200]] as [number, number][]) {
    const a = apply(T, p), b = apply(truth, p);
    m = Math.max(m, Math.hypot(a[0] - b[0], a[1] - b[1]));
  }
  return m;
}

// B: the plan as it is (plus 30 lines A does not have); A: the plan scaled, turned and moved
const P = plan(7);
const PB = plan(7, 30);
const B = sheet(PB, [1, 0, 0, 1, 300, 250]);

function caseOf(k: number, deg: number, tx: number, ty: number, labels = true) {
  const Ta = sim(k, deg, tx, ty); // plan -> A
  const A = sheet(P, Ta, 4000, 2800, labels);
  const truth = mul([1, 0, 0, 1, 300, 250], invert(Ta)); // A -> B
  return { A, truth };
}

test('similarity from labels: odd scale, small turn, any offset', () => {
  for (const [k, deg, tx, ty] of [[0.2173, 1.7, 40, 900], [4.613, -3.2, -2500, -1200], [1.0037, 0.25, 12, -7], [0.71, 92.5, 2200, 100]]) {
    const { A, truth } = caseOf(k, deg, tx, ty);
    const r = solveSimilarity(A, B);
    assert.ok(r, `k ${k}`);
    // errors measured in B px over the plan, A's frame is not part of it
    assert.ok(err(mul(r.T, mul(sim(k, deg, tx, ty), [1, 0, 0, 1, 0, 0])), mul(truth, sim(k, deg, tx, ty))) < 0.5, `k ${k} deg ${deg}: off by ${err(mul(r.T, sim(k, deg, tx, ty)), mul(truth, sim(k, deg, tx, ty)))}`);
    assert.ok(r.confident, `k ${k}: n ${r.n} decoy ${r.decoy} runner ${r.runner} rms ${r.rms}`);
  }
});

test('similarity from the linework alone (no labels), quarter turns included', () => {
  for (const [k, deg, tx, ty] of [[0.5, 2.1, 100, 300], [2.31, -1.4, -1800, -900], [1, 180, 3600, 2600], [1.37, 270.8, 100, 4400]]) {
    const { A, truth } = caseOf(k, deg, tx, ty, false);
    const r = solveSimilarity(A, B);
    assert.ok(r, `k ${k}`);
    const e = err(mul(r.T, sim(k, deg, tx, ty)), mul(truth, sim(k, deg, tx, ty)));
    assert.ok(e < 0.5 && r.confident, `k ${k} deg ${deg}: off by ${e.toFixed(2)} px, cover ${r.cover.toFixed(2)} n ${r.n} decoy ${r.decoy} runner ${r.runner} rms ${r.rms.toFixed(3)} via ${r.via}`);
  }
});

test('labels that lie do not break the fit', () => {
  const { A, truth } = caseOf(3.3, 4.4, -400, -300);
  // a third of the labels swapped around
  const xy = Array.from(A.labels!.xy);
  for (let i = 0; i < 12; i += 2) {
    const j = i + 1;
    [xy[2 * i], xy[2 * j]] = [xy[2 * j], xy[2 * i]];
    [xy[2 * i + 1], xy[2 * j + 1]] = [xy[2 * j + 1], xy[2 * i + 1]];
  }
  const c = fromLabels({ strs: A.labels!.strs, xy }, B.labels!, 4000);
  assert.ok(c.length >= 1 && c[0].via === 'labels');
  const r = solveSimilarity({ ...A, labels: { strs: A.labels!.strs, xy } }, B)!;
  assert.ok(err(mul(r.T, sim(3.3, 4.4, -400, -300)), mul(truth, sim(3.3, 4.4, -400, -300))) < 0.5 && r.confident);
});

test('the turn and the scale are read from the linework', () => {
  const { A } = caseOf(2.5, 3, 0, 0, false);
  const all = (L: typeof A) => L.colors.map(() => true);
  const turns = turnCandidates(A, B, all(A), all(B));
  assert.ok(turns.some((d) => Math.abs(d - 357) < 0.1), `turns ${turns.map((d) => d.toFixed(2))}`);
  const col = (L: typeof A) => L.colors.map((c) => c !== '#000000');
  const ks = scaleCandidates(A, B, col(A), col(B));
  assert.ok(ks.some((k) => Math.abs(k / 0.4 - 1) < 0.006), `scales ${ks.map((k) => k.toFixed(4))}`);
});

test('a mirrored sheet or unrelated linework is never trusted', () => {
  // (a regular column grid mirrored does coincide with itself: those columns are a real partial match; here
  // the columns are set out irregularly so that nothing of the mirrored plan truly fits)
  const I = plan(7, 0, false);
  const M = sheet(I, [-1.3, 0, 0, 1.3, 4200, 100], 4000, 2800, false);
  const r = solveSimilarity(M, sheet(plan(7, 30, false), [1, 0, 0, 1, 300, 250]));
  assert.ok(!r || !r.confident, `mirror trusted: n ${r?.n} decoy ${r?.decoy} runner ${r?.runner} cover ${r?.cover}`);
  // (another building: not even the column grid in common)
  const Q = plan(99, 0, false);
  const U = sheet(Q, sim(0.8, 1, 50, 60), 4000, 2800, false);
  const u = solveSimilarity(U, B);
  assert.ok(!u || !u.confident, `unrelated trusted: n ${u?.n} decoy ${u?.decoy} runner ${u?.runner} cover ${u?.cover}`);
});

test('snapping refines a rough placement and keeps the scale and turn free', () => {
  const { A, truth } = caseOf(1.002, 0.4, 30, -20, false);
  const rough = mul([1, 0, 0, 1, 9, -6], truth);
  const r = refineSimilarity(A, B, rough, 20);
  assert.ok(r && r.confident);
  assert.ok(err(mul(r.T, sim(1.002, 0.4, 30, -20)), mul(truth, sim(1.002, 0.4, 30, -20))) < 0.5);
});

export type { Linework };