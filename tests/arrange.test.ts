// Arrange tab geometry: align, distribute, same size, quarter turns, reflect, typed box, z-order.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignTo, distribute, flip, reorder, rotate, sameSize, setBox, unionBox } from '../src/markup/arrange.ts';
import { bbox, polyArea, toolDefaults, type Markup } from '../src/markup/model.ts';
import type { Pt } from '../src/types.ts';

function mk(id: string, type: Markup['type'], pts: Pt[], level = 'L5'): Markup {
  return { id, type, level, pts, text: '', style: toolDefaults(type), author: 't', subject: '', created: '', modified: '', state: 'None', replies: [] };
}
const rect = (id: string, x: number, y: number, w: number, h: number, level?: string) => mk(id, 'rect', [[x, y], [x + w, y + h]], level);

test('align: edges and centre lines meet those of the selection', () => {
  const ms = [rect('a', 0, 0, 10, 10), rect('b', 30, 5, 20, 40), mk('c', 'polygon', [[60, 20], [80, 20], [70, 50]])];
  alignTo(ms, 'left');
  assert.deepEqual(ms.map((m) => bbox(m)[0]), [0, 0, 0]);
  alignTo(ms, 'bottom');
  assert.deepEqual(ms.map((m) => bbox(m)[3]), [50, 50, 50]);
  alignTo(ms, 'center');
  assert.deepEqual(ms.map((m) => (bbox(m)[0] + bbox(m)[2]) / 2), [10, 10, 10]);
  // sizes are untouched
  assert.deepEqual(bbox(ms[1]).slice(2).map((v, i) => v - bbox(ms[1])[i]), [20, 40]);
});

test('distribute: equal gaps, outermost stay', () => {
  const ms = [rect('a', 0, 0, 10, 10), rect('b', 12, 0, 10, 10), rect('c', 90, 0, 10, 10)];
  distribute(ms, 'h');
  assert.deepEqual(ms.map((m) => bbox(m)[0]), [0, 45, 90]);
  const two = [rect('a', 0, 0, 10, 10), rect('b', 50, 0, 10, 10)];
  distribute(two, 'h');
  assert.deepEqual(two.map((m) => bbox(m)[0]), [0, 50]);
});

test('same size: about each centre, to the first markup', () => {
  const ms = [rect('a', 0, 0, 20, 10), rect('b', 100, 100, 40, 40)];
  sameSize(ms, 'w');
  assert.deepEqual(bbox(ms[1]), [110, 100, 130, 140]);
  sameSize(ms, 'both');
  assert.deepEqual(bbox(ms[1]), [110, 115, 130, 125]);
});

test('rotate: quarter turns keep the centre and the area, and four make a full turn', () => {
  const p = mk('p', 'polygon', [[0, 0], [40, 0], [40, 10]]);
  const before = JSON.stringify(p.pts);
  const area = polyArea(p.pts);
  rotate(p, 1);
  assert.deepEqual(p.pts, [[25, -15], [25, 25], [15, 25]]); // clockwise on a y-down screen
  assert.ok(Math.abs(polyArea(p.pts) - area) < 1e-9);
  rotate(p, 1); rotate(p, 1); rotate(p, 1);
  assert.equal(JSON.stringify(p.pts), before);
  const r = rect('r', 0, 0, 40, 10);
  rotate(r, 3);
  assert.deepEqual(r.pts, [[15, -15], [25, 25]]); // a box stays two [min, max] corners
  rotate(r, 2);
  assert.deepEqual(bbox(r), [15, -15, 25, 25]);
});

test('reflect: mirror about the markup centre', () => {
  const a = mk('a', 'arrow', [[0, 0], [10, 4]]);
  flip(a, 'h');
  assert.deepEqual(a.pts, [[10, 0], [0, 4]]);
  flip(a, 'v');
  assert.deepEqual(a.pts, [[10, 4], [0, 0]]);
  const ink = mk('i', 'ink', []);
  ink.inks = [[[0, 0], [4, 2]], [[4, 2], [8, 0]]];
  flip(ink, 'v');
  assert.deepEqual(ink.inks, [[[0, 2], [4, 0]], [[4, 0], [8, 2]]]);
});

test('typed position and size: the common box becomes the target', () => {
  const ms = [rect('a', 10, 10, 10, 10), rect('b', 30, 20, 10, 20)];
  setBox(ms, [100, 200, 160, 230]);
  assert.deepEqual(unionBox(ms), [100, 200, 160, 230]);
  assert.deepEqual(bbox(ms[0]), [100, 200, 120, 210]);
  const line = [mk('l', 'line', [[0, 5], [10, 5]])]; // zero height: moved, never divided by zero
  setBox(line, [20, 20, 40, 50]);
  assert.deepEqual(line[0].pts, [[20, 20], [40, 20]]);
});

test('z-order: front / back, and one step over the same level only', () => {
  const list = [rect('a', 0, 0, 1, 1), rect('x', 0, 0, 1, 1, 'L3'), rect('b', 0, 0, 1, 1), rect('c', 0, 0, 1, 1)];
  const ids = (l: Markup[]) => l.map((m) => m.id).join('');
  assert.equal(ids(reorder(list, ['a'], 'front')), 'xbca');
  assert.equal(ids(reorder(list, ['c'], 'back')), 'caxb');
  assert.equal(ids(reorder(list, ['a'], 'forward')), 'xbac'); // steps over b (its own level), not over x
  assert.equal(ids(reorder(list, ['c'], 'backward')), 'axcb');
  assert.equal(ids(reorder(list, ['c'], 'forward')), 'axbc'); // already in front
  assert.equal(ids(reorder(list, ['a', 'b'], 'forward')), 'xcab');
  assert.equal(list.length, 4);
});
