// Calibrated measure tool: values, scale per sheet, and the real Blk 5 grid measured by snapping.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { measureValue, polyArea, toolDefaults, type Markup } from '../src/markup/model.ts';
import { buildSnapIndex, snapIn } from '../src/markup/snap.ts';
import { MK, measureLabel, mmPerStackPx, openMarkupFile, undoMarkup, redoMarkup } from '../src/markup/store.ts';
import { S } from '../src/state.ts';
import type { Pt } from '../src/types.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function mk(type: Markup['type'], pts: Pt[], sheet: string): Markup {
  return { id: type + sheet, type, level: 'L5', sheet, pts, text: '', style: toolDefaults(type), author: 't', subject: '', created: '', modified: '', state: 'None', replies: [] };
}

function setupProject(): void {
  S.project = {
    name: 't', dpi: 200, levels: ['L5'], defaultSets: ['AC'],
    sets: [{ id: 'AC', name: 'AC', scale: 150 }, { id: 'MV', name: 'MV', scale: 150 }],
    sheets: [
      { id: 'ACMV05_01', level: 'L5', set: 'AC', source: 'a.pdf', width: 6622, height: 4678, tileSize: 512, overlap: 1, format: 'webp', maxLevel: 13, tiles: '' },
      { id: 'ACMV05_02', level: 'L5', set: 'MV', source: 'b.pdf', width: 6622, height: 4678, tileSize: 512, overlap: 1, format: 'webp', maxLevel: 13, tiles: '' },
    ],
  };
  S.levels = ['L5'];
  S.alignment = { version: 1, units: '', reference: 'ACMV05_01', sheets: { ACMV05_02: { scale: 1, rotation: 0, tx: -2, ty: -54.333 } } };
  MK.calibration = {};
}

test('stated scale: 1 sheet px at 200 dpi and 1:150 is 19.05 mm', () => {
  setupProject();
  assert.ok(Math.abs(mmPerStackPx('ACMV05_01') - 19.05) < 1e-9);
});

test('sheet scale precedes set scale, manual calibration precedes both', () => {
  setupProject();
  const sheet = S.project.sheets[0];
  sheet.drawingScale = 100;
  assert.ok(Math.abs(mmPerStackPx(sheet.id) - 12.7) < 1e-9);
  MK.calibration[sheet.id] = 15;
  assert.equal(mmPerStackPx(sheet.id), 15);
});

test('invalid and empty reviews preserve edits and a combined replacement is undoable', () => {
  setupProject();
  const a = mk('note', [[1, 2]], 'ACMV05_01');
  const b = mk('note', [[3, 4]], 'ACMV05_02');
  MK.list = [a];
  const n = MK.undo.length;
  assert.throws(() => openMarkupFile(JSON.stringify({ markups: [b, null] })));
  assert.throws(() => openMarkupFile(JSON.stringify({ markups: [{ ...b, type: 'line' }] })));
  openMarkupFile('{"markups":[]}');
  assert.equal(MK.undo.length, n);
  assert.equal(MK.list[0], a);
  openMarkupFile('{"calibration":{"ACMV05_01":12}}');
  assert.equal(MK.list[0], a);
  let notes = 'old', next = 'new';
  openMarkupFile(JSON.stringify({ markups: [b] }), () => { [notes, next] = [next, notes]; });
  assert.equal(MK.list[0].id, b.id);
  assert.equal(notes, 'new');
  assert.ok(undoMarkup());
  assert.equal(notes, 'old');
  assert.equal(MK.list[0].id, a.id);
  assert.equal(MK.calibration.ACMV05_01, 12);
  assert.ok(redoMarkup());
  assert.equal(notes, 'new');
  assert.equal(MK.list[0].id, b.id);
});

test('area of a drawn rectangle equals w Ã— h', () => {
  setupProject();
  const w = 441, h = 300; // stack px
  const m = mk('area', [[100, 100], [100 + w, 100], [100 + w, 100 + h], [100, 100 + h]], 'ACMV05_01');
  const v = measureValue(m, mmPerStackPx(m.sheet))!;
  const expect = ((w * 19.05) / 1000) * ((h * 19.05) / 1000);
  assert.ok(Math.abs(v.value - expect) < 1e-9, `${v.value} vs ${expect}`);
  assert.equal(polyArea(m.pts), w * h);
  // also rotated by 30Â°: same area
  const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
  const rot = m.pts.map(([x, y]) => [x * c - y * s, x * s + y * c] as Pt);
  assert.ok(Math.abs(measureValue({ ...m, pts: rot }, 19.05)!.value - expect) < 1e-9);
});

test('changing one sheetâ€™s scale updates only that sheetâ€™s measurements', () => {
  setupProject();
  const a = mk('distance', [[0, 0], [441, 0]], 'ACMV05_01');
  const b = mk('distance', [[0, 0], [441, 0]], 'ACMV05_02');
  const la = measureLabel(a), lb = measureLabel(b);
  assert.equal(la, '8 401 mm');
  MK.calibration.ACMV05_02 = 20; // calibrated: 20 mm per sheet px
  assert.equal(measureLabel(a), la, 'the other sheet is untouched');
  assert.notEqual(measureLabel(b), lb);
  assert.equal(measureLabel(b), '8 820 mm');
  delete MK.calibration.ACMV05_02;
  assert.equal(measureLabel(b), lb);
});

test('real L5 grid: 8000 mm and 10000 mm bays measure within Â±0.5 % by snapping to gridline intersections', async () => {
  setupProject();
  const { openPdf, readPage } = await import(pathToFileURL(path.join(root, 'tools/lib/vector.mjs')).href);
  const doc = await openPdf(path.join(root, 'public/project/pdf/EWC_P26079_BLK5_ACMV05_01.pdf'));
  const p = await readPage(doc, 1);
  await doc.destroy();
  const k = 200 / 72; // pt -> sheet px
  const raw: number[] = Array.from(p.segs as Float64Array, (v: number) => v * k);
  const idx = buildSnapIndex(raw, [1, 0, 0, 1, 0, 0]); // ACMV05_01 alignment: identity
  // the grid lines (grey, long) in the two grid directions
  type L = { a: Pt; b: Pt; off: number };
  const lines = (deg: number): L[] => {
    const th = (deg * Math.PI) / 180, nx = -Math.sin(th), ny = Math.cos(th);
    const out: L[] = [];
    for (let i = 0; i < p.colorIdx.length; i++) {
      if (p.colors[p.colorIdx[i]] !== '#dcdcdc') continue;
      const a: Pt = [raw[4 * i], raw[4 * i + 1]], b: Pt = [raw[4 * i + 2], raw[4 * i + 3]];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 300 * k) continue;
      const ang = (((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI) % 180 + 180) % 180;
      if (Math.abs(ang - deg) < 0.3) out.push({ a, b, off: a[0] * nx + a[1] * ny });
    }
    return out.sort((x, y) => x.off - y.off).filter((l, i, arr) => i === 0 || l.off - arr[i - 1].off > 1);
  };
  const cross = (l1: L, l2: L): Pt => {
    const [x1, y1] = l1.a, [x2, y2] = l1.b, [x3, y3] = l2.a, [x4, y4] = l2.b;
    const d = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
    const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / d;
    return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
  };
  const g62 = lines(62), g152 = lines(152);
  assert.ok(g62.length >= 10 && g152.length >= 3, `grid lines found: ${g62.length} / ${g152.length}`);
  const mmpp = mmPerStackPx('ACMV05_01');
  // measuring zoom: a whole 8 m bay (420 px) is ~1260 px on screen; the tool snaps within 10 screen px
  const Z = 3, TOL = 10 / Z;
  let checked = 0;
  const across = g152[1];
  for (let i = 1; i < g62.length; i++) {
    // a user clicks near each intersection (a few px off); the tool snaps
    const pa = cross(g62[i - 1], across), pb = cross(g62[i], across);
    const sa = snapIn([idx], [pa[0] + 3 / Z, pa[1] - 2 / Z], TOL), sb = snapIn([idx], [pb[0] - 2 / Z, pb[1] + 3 / Z], TOL);
    if (!sa || !sb) continue;
    const m = mk('distance', [sa.p, sb.p], 'ACMV05_01');
    const v = measureValue(m, mmpp)!.value * 1000;
    const nominal = Math.round(v / 1000) * 1000;
    if (nominal !== 8000) continue;
    assert.ok(Math.abs(v - 8000) / 8000 <= 0.005, `bay ${i}: ${v.toFixed(1)} mm; ideal ${JSON.stringify([pa, pb])} snapped ${JSON.stringify([sa, sb])}`);
    checked++;
  }
  assert.ok(checked >= 6, `8000 mm bays measured by snapping: ${checked}`);
  // the other direction: 10000 mm
  const along = g62[3];
  const pa = cross(g152[0], along), pb = cross(g152[1], along);
  const sa = snapIn([idx], [pa[0] + 2 / Z, pa[1] + 2 / Z], TOL), sb = snapIn([idx], [pb[0] - 2 / Z, pb[1] - 2 / Z], TOL);
  assert.ok(sa && sb, 'snapped to the 152Â° grid intersections');
  const v = measureValue(mk('distance', [sa!.p, sb!.p], 'ACMV05_01'), mmpp)!.value * 1000;
  assert.ok(Math.abs(v - 10000) / 10000 <= 0.005, `10000 mm bay: ${v.toFixed(1)} mm`);
});

