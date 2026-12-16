import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IDENTITY, adjustAbout, apply, fitSimilarity, invert, matOf, mul, residualsOf } from '../src/affine.ts';
import { formatCsv, parseCsv, sniffDelimiter } from '../src/csv.ts';
import { Register, parseDirection, parseInclude } from '../src/register.ts';
import { S, rebuildRisers } from '../src/state.ts';
import { baseLevel, levelFor, tilesInRect } from '../src/tiles.ts';
import { readXlsx, writeXlsx } from '../src/xlsx.ts';

test('invalid coordinates cannot silently fill a stack gap', () => {
  S.levels = ['L1', 'L2', 'L3'];
  S.register = Register.fromCsv('level;x;y;stack\nL1;12.5;4;A\nL2;1,50;4;A\nL2;9mm;2;A\nL3;1;3;A');
  rebuildRisers();
  assert.equal(S.badRows, 2);
  assert.deepEqual(S.stacks.get('A')?.breaks, [1]);
});

test('affine similarity fit and inversion round-trip', () => {
  const trueA = { scale: 1.25, rotation: -12, tx: 140.5, ty: -82.25 };
  const m = matOf(trueA);
  const src: [number, number][] = [
    [100, 200],
    [900, 250],
    [450, 1100],
  ];
  const dst = src.map((p) => apply(m, p));
  const fit = fitSimilarity(src, dst, IDENTITY)!;
  assert.ok(Math.abs(fit.scale - trueA.scale) < 1e-6);
  assert.ok(Math.abs(fit.rotation - trueA.rotation) < 1e-6);
  assert.ok(Math.abs(fit.tx - trueA.tx) < 1e-6);
  assert.ok(Math.abs(fit.ty - trueA.ty) < 1e-6);
  for (const r of residualsOf(fit, src, dst)) assert.ok(r < 1e-6);

  const inv = invert(mul(m, matOf({ scale: 0.8, rotation: 5, tx: 10, ty: 20 })));
  const p = apply(inv, apply(mul(m, matOf({ scale: 0.8, rotation: 5, tx: 10, ty: 20 })), [321, 654]));
  assert.ok(Math.hypot(p[0] - 321, p[1] - 654) < 1e-6);

  const before = apply(m, [500, 500]);
  const pivoted = adjustAbout(trueA, before, 20, 1.2);
  const after = apply(matOf(pivoted), [500, 500]);
  assert.ok(Math.hypot(before[0] - after[0], before[1] - after[1]) < 1e-6);
});

test('CSV delimiter detection and quoting round-trip', () => {
  const rows = [
    ['ID', 'Level', 'Notes'],
    ['R-001', 'L3', 'Supply, "main" shaft'],
    ['R-002', 'B1', 'Line 1\nLine 2'],
  ];
  const csv = formatCsv(rows, ';');
  assert.equal(sniffDelimiter(csv), ';');
  assert.deepEqual(parseCsv('\uFEFF' + csv, ';'), rows);
});

test('XLSX write and parse round-trip preserves extra columns and types', () => {
  const table = [
    ['ID', 'Level', 'X', 'Y', 'Service', 'Direction', 'Stack ID', 'Include', 'Contractor Remark'],
    ['R-001', 'L1', '1234.5', '678.25', 'CHW', 'UP/DN', 'ST-01', 'Y', 'Check valve & access <A>'],
    ['R-002', 'L6', '1235', '679', 'EAD', 'UP', 'ST-02', 'N', ''],
  ];
  const bytes = writeXlsx(table);
  assert.deepEqual(readXlsx(bytes), table);
});

test('Register preserves unknown columns and generates sequential IDs', () => {
  const reg = Register.fromCsv('Riser ID,Floor,X,Y,System,Dir,Stack,Incl,Custom Col\r\nR-001,L2,100,200,SAD,UP,S1,Y,Keep me\r\n');
  assert.equal(reg.rows.length, 1);
  assert.equal(reg.nextId(), 'R-002');
  const added = reg.add({ id: reg.nextId(), level: 'L3', x: '101', y: '202', service: 'SAD', include: 'Y' });
  assert.equal(reg.get(added, 'id'), 'R-002');
  const round = Register.fromXlsx(reg.toXlsx());
  assert.equal(round.columns[8], 'Custom Col');
  assert.equal(round.rows[0].cells[8], 'Keep me');
  assert.equal(parseInclude('yes'), true);
  assert.equal(parseInclude('N'), false);
  assert.deepEqual(parseDirection('UP + OUT'), { up: true, down: false, in: false, out: true });
});

test('Deep Zoom tile selection and rectangle clipping', () => {
  const sheet = {
    id: 'ACMV04_01',
    level: 'L4',
    set: 'AC',
    source: 'ACMV04_01.pdf',
    width: 6622,
    height: 4678,
    tileSize: 512,
    overlap: 1,
    format: 'webp',
    maxLevel: 13,
    tiles: 'tiles/ACMV04_01/tiles_files',
  };
  assert.equal(baseLevel(sheet), 10);
  assert.equal(levelFor(sheet, 1), 13);
  assert.equal(levelFor(sheet, 0.24), 11);
  const full = tilesInRect(sheet, 13, 0, 0, 600, 600);
  assert.equal(full.length, 4);
  assert.equal(full[0].x, 0);
  assert.equal(full[1].x, 511); // 512 - 1px overlap
});
