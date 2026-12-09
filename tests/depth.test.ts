import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEPTH_PRESETS, clampWindow, clickTrack, dragHandle, matchPreset, normalisePicked, presetWindow, shownRange, togglePickedLevel, windowLabel } from '../src/depth.ts';

const N = 9; // B1, L1 .. L8
const L = (name: string) => ['B1', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8'].indexOf(name);
const names = (focus: number, w: { above: number; below: number }) => {
  const r = shownRange(focus, w, N);
  return `${['B1', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8'][r.lo]}-${['B1', 'L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8'][r.hi]}`;
};

test('the two sides are independent', () => {
  assert.deepEqual(shownRange(L('L4'), { above: 1, below: 0 }, N), { lo: L('L4'), hi: L('L5') });
  assert.deepEqual(shownRange(L('L4'), { above: 0, below: 2 }, N), { lo: L('L2'), hi: L('L4') });
  assert.deepEqual(shownRange(L('L4'), { above: 3, below: 2 }, N), { lo: L('L2'), hi: L('L7') });
});

test('the window is an offset: it follows the focus and is cut off at the ends of the building', () => {
  const w = { above: 3, below: 2 };
  assert.equal(names(L('L5'), w), 'L3-L8');
  assert.equal(names(L('L7'), w), 'L5-L8'); // only one floor exists above L7
  assert.equal(names(L('L8'), w), 'L6-L8');
  assert.equal(names(L('B1'), w), 'B1-L3');
  assert.equal(names(L('L7'), w), 'L5-L8');
  assert.equal(names(L('L4'), w), 'L2-L7'); // and it is whole again away from the ends
});

test('presets', () => {
  assert.deepEqual(presetWindow('above', N), { above: 1, below: 0 });
  assert.deepEqual(presetWindow('below', N), { above: 0, below: 1 });
  assert.deepEqual(presetWindow('both', N), { above: 1, below: 1 });
  assert.deepEqual(presetWindow('all', N), { above: 8, below: 8 });
  assert.deepEqual(presetWindow('focus', N), { above: 0, below: 0 });
  for (const p of DEPTH_PRESETS) assert.equal(matchPreset(presetWindow(p, N), N), p);
  assert.equal(matchPreset({ above: 2, below: 1 }, N), null);
  // a window that covers the whole building from this floor counts as "all"
  assert.equal(matchPreset({ above: 4, below: 4 }, N, L('L4')), 'all');
  assert.equal(matchPreset({ above: 4, below: 4 }, N, L('L6')), null);
});

test('acceptance: from L4 each target window is at most two interactions away', () => {
  const f = L('L4');
  const start = presetWindow('both', N); // the default
  // L4 + L5 only: one click on the "one above" preset
  assert.equal(names(f, presetWindow('above', N)), 'L4-L5');
  // L4 + L3 + L2 only: drag the bottom handle to L2, drag the top handle onto L4
  let w = dragHandle(start, 'below', L('L2'), f, N);
  w = dragHandle(w, 'above', L('L4'), f, N);
  assert.deepEqual(w, { above: 0, below: 2 });
  assert.equal(names(f, w), 'L2-L4');
  // L2 - L7: one click on the track beside L7, one beside L2
  w = clickTrack(start, L('L7'), f, N);
  w = clickTrack(w, L('L2'), f, N);
  assert.deepEqual(w, { above: 3, below: 2 });
  assert.equal(names(f, w), 'L2-L7');
});

test('a handle cannot cross the focus floor', () => {
  const f = L('L4');
  assert.deepEqual(dragHandle({ above: 2, below: 2 }, 'above', L('L1'), f, N), { above: 0, below: 2 });
  assert.deepEqual(dragHandle({ above: 2, below: 2 }, 'below', L('L8'), f, N), { above: 2, below: 0 });
  assert.deepEqual(dragHandle({ above: 0, below: 0 }, 'above', 99, f, N), { above: 4, below: 0 });
  assert.deepEqual(clickTrack({ above: 2, below: 2 }, f, f, N), { above: 0, below: 0 });
});

test('clamping and labels', () => {
  assert.deepEqual(clampWindow({ above: 99, below: -3 }, N), { above: 8, below: 0 });
  assert.deepEqual(clampWindow({ above: NaN, below: 1.6 }, N), { above: 0, below: 2 });
  assert.equal(windowLabel({ above: 1, below: 1 }, N), '±1');
  assert.equal(windowLabel({ above: 1, below: 0 }, N), '+1');
  assert.equal(windowLabel({ above: 0, below: 2 }, N), '−2');
  assert.equal(windowLabel({ above: 3, below: 2 }, N), '+3 −2');
  assert.equal(windowLabel({ above: 8, below: 8 }, N), 'all');
  assert.equal(windowLabel({ above: 0, below: 0 }, N), 'focus');
});

test('non-adjacent floor picking: e.g. L1 and L6 selected without intermediate floors', () => {
  // On L1 in range mode (picked === null), Ctrl+clicking L6 picks [L1, L6] only
  let st = togglePickedLevel(null, L('L6'), L('L1'), N);
  assert.deepEqual(st, { picked: [L('L1'), L('L6')], focus: L('L1') });
  // Adding L8 keeps [L1, L6, L8]
  st = togglePickedLevel(st.picked, L('L8'), st.focus, N);
  assert.deepEqual(st, { picked: [L('L1'), L('L6'), L('L8')], focus: L('L1') });
  // Removing L8 leaves [L1, L6]
  st = togglePickedLevel(st.picked, L('L8'), st.focus, N);
  assert.deepEqual(st, { picked: [L('L1'), L('L6')], focus: L('L1') });
  // Unpicking the focus floor L1 itself moves focus to L6 and leaves [L6]
  st = togglePickedLevel(st.picked, L('L1'), st.focus, N);
  assert.deepEqual(st, { picked: [L('L6')], focus: L('L6') });
  // Cannot drop below 1 floor
  st = togglePickedLevel(st.picked, L('L6'), st.focus, N);
  assert.deepEqual(st, { picked: [L('L6')], focus: L('L6') });
  // normalisePicked cleans invalid values and returns null for non-arrays
  assert.equal(normalisePicked(null, N), null);
  assert.deepEqual(normalisePicked([6, 1, 6, -1, 99, 'bad'], N), [1, 6]);
});
