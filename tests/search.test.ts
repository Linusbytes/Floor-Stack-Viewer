// Tag search on the real Blk 5 text index (public/project/text, from tools/build-text.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { matOf } from '../src/affine.ts';
import { compileQuery, groupHits, search } from '../src/search/searchCore.ts';
import { decodeShx, parseIndexFile, type TextIndex } from '../src/search/textIndex.ts';
import type { AlignmentFile, Project } from '../src/types.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const proj = JSON.parse(fs.readFileSync(path.join(root, 'public/project/project.json'), 'utf8')) as Project;
const align = JSON.parse(fs.readFileSync(path.join(root, 'public/project/alignment.json'), 'utf8')) as AlignmentFile;
const raw = new Map<string, any>();
const index: TextIndex = new Map();
for (const sh of proj.sheets) {
  const j = JSON.parse(fs.readFileSync(path.join(root, 'public/project/text', `${sh.id}.json`), 'utf8'));
  raw.set(sh.id, j);
  index.set(sh.id, parseIndexFile(j));
}
const opts = {
  levels: proj.levels,
  sheets: proj.sheets,
  alignMat: (id: string) => matOf(align.sheets[id] ?? { scale: 1, rotation: 0, tx: 0, ty: 0 }),
};
const levelOf = new Map(proj.sheets.map((s) => [s.id, s.level]));

test('the search limit includes markup matches', () => {
  const m = { id: 'x', level: 'L1', text: 'tag', box: [1, 2, 3, 4] as [number, number, number, number] };
  assert.equal(search(new Map(), [m, m], 'tag', { ...opts, limit: 1 }).length, 1);
  assert.equal(search(index, [m], 'tag', { ...opts, limit: 0 }).length, 0);
});

test('index covers every sheet', () => {
  // a clean layout (no tags) carries a few dozen labels; a full drawing carries hundreds
  for (const sh of proj.sheets) assert.ok((index.get(sh.id)?.length ?? 0) > 20, sh.id);
});

test('SHX codes decode', () => {
  assert.equal(decodeShx('250%%c'), '250Ø');
  assert.equal(decodeShx('%%ULEGEND'), 'LEGEND');
  assert.equal(decodeShx('90%%d  %%p5'), '90° ±5');
});

test('wildcard FCU-5-* lists every match, on L5 only, as counted independently', () => {
  const hits = search(index, [], 'FCU-5-*', opts);
  // independent count straight from the raw files
  const want = [...raw.values()].flatMap((j) => j.items.filter((it: any) => /FCU-5-\S*/i.test(it[0])).map((it: any) => ({ sheet: j.sheet, s: it[0] })));
  assert.ok(want.length >= 3, 'the data has FCU-5-* tags');
  assert.equal(hits.length, want.length);
  for (const h of hits) {
    assert.equal(h.level, 'L5');
    assert.equal(h.level, levelOf.get(h.sheet!));
    assert.match(h.match, /^FCU-5-\S+$/i);
  }
});

test('5/FCU5* and a typed tag with a space find their level', () => {
  const h5 = search(index, [], '5/FCU5*', opts);
  assert.ok(h5.length >= 3);
  assert.ok(h5.every((h) => h.level === 'L5'));
  const ahu = search(index, [], 'T5/AHU 4-OB', opts);
  const want = [...raw.values()].reduce((n, j) => n + j.items.filter((it: any) => /T5\/AHU\s*4-OB/i.test(it[0])).length, 0);
  assert.ok(ahu.length >= 1 && ahu.length <= want);
  assert.ok(ahu.every((h) => h.level === 'L4'));
  // the stack box sits where the sheet box lands after alignment
  const it = index.get('ACMV04_01')!.find((x) => x.s === 'T5/AHU 4-OB')!;
  const hit = ahu.find((h) => h.sheet === 'ACMV04_01')!;
  const al = align.sheets.ACMV04_01 ?? { tx: 0, ty: 0 };
  assert.ok(Math.abs(hit.box[0] - (it.box[0] + al.tx)) < 0.01 && Math.abs(hit.box[1] - (it.box[1] + al.ty)) < 0.01);
});

test('regex /FCU.?5/', () => {
  const hits = search(index, [], '/FCU.?5/', opts);
  assert.ok(hits.length > 0);
  for (const h of hits) assert.match(h.text, /FCU.?5/i);
  assert.ok(compileQuery('/[/')!.error, 'a bad regex reports an error');
  assert.equal(search(index, [], '/[/', opts).length, 0);
});

test('FCU is found on every level B1..L8', () => {
  const hits = search(index, [], 'FCU', opts);
  for (const l of proj.levels) assert.ok(hits.some((h) => h.level === l), l);
  // ordered by level, groups consistent with the hits
  const order = hits.map((h) => proj.levels.indexOf(h.level));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  const groups = groupHits(hits);
  assert.equal(groups.reduce((n, g) => n + g.count, 0), hits.length);
  for (const g of groups) assert.ok(g.hits.every((h) => h.level === g.level));
});

test('the same string as text layer and as SHX annotation at the same place is listed once', () => {
  const ix: TextIndex = new Map([
    ['S1', [
      { s: 'AHU-1', box: [10, 10, 50, 20], kind: 0 as const },
      { s: 'AHU-1', box: [11, 10, 51, 21], kind: 1 as const },
      { s: 'AHU-1', box: [300, 300, 340, 310], kind: 1 as const },
    ]],
  ]);
  const sheets = [{ ...proj.sheets[0], id: 'S1', level: 'L1' }];
  const hits = search(ix, [], 'AHU-1', { levels: proj.levels, sheets, alignMat: () => [1, 0, 0, 1, 0, 0] });
  assert.equal(hits.length, 2);
  assert.equal(hits[0].source, 'text');
  assert.equal(hits[1].source, 'annot');
});

test('markup text is searched, plain text is case-insensitive and spaces are flexible', () => {
  const hits = search(new Map(), [{ id: 'm1', level: 'L3', text: 'Check riser\nf/a riser size', box: [0, 0, 10, 10] }], 'F/A  riser', opts);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].markupId, 'm1');
  assert.equal(hits[0].text, 'f/a riser size');
  assert.ok(compileQuery('t5/ahu4-ob')!.test('T5/AHU 4-OB'), 'a space in the drawing need not be typed');
  assert.equal(compileQuery('FCU-5-*')!.test('MCC/5/FCU-5-LAN')![0], 'FCU-5-LAN');
  assert.ok(compileQuery('t5/ahu 4-ob')!.test('T5/AHU4-OB'));
});

test('a search over all 16 sheets is fast', () => {
  const t0 = performance.now();
  for (let i = 0; i < 10; i++) search(index, [], 'FCU*', opts);
  assert.ok((performance.now() - t0) / 10 < 100);
});
