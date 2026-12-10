import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confident, matchOffset, phaseCorrelate, rotPt, search, signatures, type Linework, type Rot } from '../src/align/match.ts';
import { canonLevel, guessLevel, guessScale, guessSet, insertAt, setNameFor, sheetIdFor } from '../src/local/guess.ts';

const KNOWN = ['B1', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8'];

test('level is read from CAD sheet numbers, explicit names and the drawing text', () => {
  assert.equal(guessLevel('EWC_P26079_BLK5_ACMV03_01.pdf', [], KNOWN)?.level, 'L3');
  assert.equal(guessLevel('EWC_P26079_BLK5_ACMVB1_01.pdf', [], KNOWN)?.level, 'B1');
  assert.equal(guessLevel('Block 5 Level 07 lighting.pdf', [], KNOWN)?.level, 'L7');
  assert.equal(guessLevel('ELEC-L02-power.pdf', [], KNOWN)?.level, 'L2');
  assert.equal(guessLevel('Basement 1 plan.pdf', [], KNOWN)?.level, 'B1');
  assert.equal(guessLevel('3rd storey plan.pdf', [], KNOWN)?.level, 'L3');
  assert.equal(guessLevel('roof plan.pdf', [], KNOWN)?.level, 'RF');
  assert.equal(guessLevel('scan0001.pdf', [], KNOWN), null);
  // the text decides when the name says nothing; titles outvote passing mentions
  const g = guessLevel('scan0001.pdf', ['GENERAL NOTES', 'LEVEL 5 ACMV LAYOUT PLAN', 'REFER TO LEVEL 4', 'SCALE 1:150'], KNOWN);
  assert.equal(g?.level, 'L5');
  assert.equal(g?.from, 'text');
  // an existing level keeps its own spelling
  assert.equal(guessLevel('M-03-01.pdf', [], ['L01', 'L02', 'L03'])?.level, 'L03');
  assert.equal(canonLevel('Level 03'), 'L3');
});

test('sheet set is recognised from the file name pattern, new levels go in order', () => {
  const sets = [
    { id: 'AC', stems: ['EWC_P26079_BLK5_ACMV#_01'] },
    { id: 'MV', stems: ['EWC_P26079_BLK5_ACMV#_02'] },
  ];
  const stem = (n: string) => guessLevel(n, [], KNOWN)!.stem;
  assert.equal(guessSet(stem('EWC_P26079_BLK5_ACMV05_01.pdf'), sets), 'AC');
  assert.equal(guessSet(stem('EWC_P26079_BLK5_ACMV05_02.pdf'), sets), 'MV');
  assert.equal(guessSet(stem('EWC_P26079_BLK5_ELEC05_01.pdf'), sets), null);
  assert.equal(setNameFor(stem('EWC_P26079_BLK5_ELEC05_01.pdf')), 'ELEC _01');
  assert.equal(insertAt(KNOWN, 'L9'), 9);
  assert.equal(insertAt(KNOWN, 'B2'), 0);
  assert.equal(insertAt(KNOWN, 'RF'), 9);
  assert.equal(insertAt(['B1', 'L1', 'L3'], 'L2'), 2);
  assert.equal(sheetIdFor('EWC_P26079_BLK5_ACMV03_01.pdf', 1, 1, () => false), 'ACMV03_01');
  assert.equal(sheetIdFor('EWC_P26079_BLK5_ACMV03_01.pdf', 1, 1, (id) => id === 'ACMV03_01'), 'ACMV03_01_2');
  assert.equal(sheetIdFor('all floors.pdf', 3, 9, () => false), 'all_floors_p3');
  assert.equal(guessScale(['SCALE 1:150', 'DETAIL 1:20', 'SCALE 1 : 150']), 150);
  assert.equal(guessScale(['no scale here']), null);
});

// ---- synthetic drawings: a shared base plan (grey), per-sheet services (colour) and a title block (black)
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

function plan(n: number, seed: number): number[] {
  const r = rng(seed);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = 400 + r() * 5000, y = 400 + r() * 3200;
    const len = 30 + r() * 400;
    const a = r() < 0.7 ? (r() < 0.5 ? 0 : Math.PI / 2) : r() * Math.PI;
    out.push(x, y, x + Math.cos(a) * len, y + Math.sin(a) * len);
  }
  return out;
}

const UNIT = 200 / 72;
function sheet(base: number[], move: (x: number, y: number) => [number, number], extraSeed: number): Linework {
  const segs: number[] = [];
  const idx: number[] = [];
  const put = (s: number[], colour: number, f: (x: number, y: number) => [number, number]) => {
    for (let i = 0; i < s.length; i += 4) {
      segs.push(...f(s[i], s[i + 1]), ...f(s[i + 2], s[i + 3]));
      idx.push(colour);
    }
  };
  put(base, 0, move); // the building: moves with the sheet's placement
  put(plan(400, extraSeed), 1, move); // this floor's services
  put([100, 100, 6500, 100, 6500, 100, 6500, 4500, 6500, 4500, 100, 4500, 100, 4500, 100, 100, 5500, 3800, 6500, 3800], 2, (x, y) => [x, y]); // border + title block: same place on every paper
  return { segs: new Float64Array(segs), colorIdx: new Uint16Array(idx), colors: ['#dcdcdc', '#00a000', '#000000'], unit: UNIT };
}

test('linework match finds the offset of the building, not of the title block', () => {
  const base = plan(600, 1);
  const ref = sheet(base, (x, y) => [x, y], 11);
  const other = sheet(base, (x, y) => [x + 137.25, y - 54.5], 12);
  const f = search(other, ref, { ks: [1], rots: [0], filters: ['grey', 'colour'], unit: UNIT, first: true });
  assert.ok(f && confident(f));
  assert.ok(Math.abs(f!.tx + 137.25) < 0.05 && Math.abs(f!.ty - 54.5) < 0.05, `${f!.tx}, ${f!.ty}`);
  assert.equal(f!.filter, 'grey');
});

test('linework match finds another drawing scale and a quarter turn', () => {
  const base = plan(600, 2);
  const ref = sheet(base, (x, y) => [x, y], 21);
  // drawn at 1:100 against 1:150 (1.5 x larger on paper), turned a quarter turn, then shifted
  for (const rot of [90, 270] as Rot[]) {
    const back = ((360 - rot) % 360) as Rot;
    const other = sheet(base, (x, y) => {
      const [rx, ry] = rotPt(back, x * 1.5, y * 1.5);
      return [rx + 9000, ry + 9000];
    }, 22);
    const f = search(other, ref, { ks: [1, 2 / 3, 1.5], rots: [0, 90, 270, 180], filters: ['grey'], unit: UNIT, first: true });
    assert.ok(f && confident(f), `rot ${rot}`);
    assert.ok(Math.abs(f!.k - 2 / 3) < 1e-9);
    assert.equal(f!.rot, rot);
    // a point of the sheet lands where it is on the reference
    const [px, py] = rotPt(back, 1000 * 1.5, 2000 * 1.5);
    const [qx, qy] = rotPt(rot, (px + 9000) * f!.k, (py + 9000) * f!.k);
    assert.ok(Math.abs(qx + f!.tx - 1000) < 0.1 && Math.abs(qy + f!.ty - 2000) < 0.1);
  }
});

test('snap takes the match nearest to the rough position; unrelated sheets are not confident', () => {
  // a regular grid matches itself at every grid step: only the prior picks the right one
  const grid: number[] = [];
  for (let i = 0; i < 12; i++) grid.push(500 + i * 400, 500, 500 + i * 400, 4000, 500, 500 + i * 300, 5000, 500 + i * 300);
  const L = (dx: number, dy: number): Linework => ({ segs: new Float64Array(grid.map((v, i) => v + (i % 2 ? dy : dx))), colorIdx: new Uint16Array(grid.length / 4), colors: ['#808080'], unit: UNIT });
  const a = signatures(L(40.3, -21.7), 1, 0, 'grey');
  const b = signatures(L(0, 0), 1, 0, 'grey');
  const near = matchOffset(a, b, { unit: UNIT, near: [-35, 25], radius: 60 });
  assert.ok(near && Math.abs(near.tx + 40.3) < 0.05 && Math.abs(near.ty - 21.7) < 0.05);
  const far = matchOffset(a, b, { unit: UNIT, near: [-35 + 400, 25], radius: 60 });
  assert.ok(far && Math.abs(far.tx - (400 - 40.3)) < 0.05);
  const x = search(sheet(plan(600, 5), (p, q) => [p, q], 51), sheet(plan(600, 6), (p, q) => [p, q], 61), { ks: [1], rots: [0], filters: ['grey', 'colour'], unit: UNIT, first: true });
  assert.ok(!confident(x));
});

test('phase correlation finds the shift between two pictures', () => {
  const n = 128;
  const r = rng(9);
  const a = new Float32Array(n * n);
  for (let i = 0; i < 60; i++) {
    const x = 20 + Math.floor(r() * 50), y = 20 + Math.floor(r() * 50), len = 5 + Math.floor(r() * 25), hor = r() < 0.5;
    for (let k = 0; k < len; k++) a[(y + (hor ? 0 : k)) * n + x + (hor ? k : 0)] = 1;
  }
  const b = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (a[y * n + x]) b[((y + 17) % n) * n + ((x - 9 + n) % n)] = 1;
  const s = phaseCorrelate(a, b, n);
  assert.ok(Math.abs(s.dx + 9) < 0.5 && Math.abs(s.dy - 17) < 0.5, `${s.dx}, ${s.dy}`);
  assert.ok(s.ratio > 3);
});
