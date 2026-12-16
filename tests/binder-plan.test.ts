import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  groupPdfs, orderByFloor, pageTitle, parsePageSelection, planPdfs, resolvePageMap, suggestedStem,
} from '../src/markup/binderPlan.ts';
import type { SheetInfo } from '../src/types.ts';

function sheet(id: string, pdf: string, page?: number, source = 'Plans.pdf'): SheetInfo {
  return {
    id, pdf, page, source, level: 'L1', set: 'A', width: 100, height: 150,
    tileSize: 256, overlap: 1, format: 'png', maxLevel: 1, tiles: '',
  };
}

const a1 = sheet('A1', 'blob:a');
const a3 = sheet('A3', 'blob:a', 3, 'Plans.pdf#3');
const a10 = sheet('A10', 'blob:a', 10, 'Plans.pdf#10');
const b1 = sheet('B1', 'blob:b', 1, 'plans.pdf');
const b4 = sheet('B4', 'blob:b', 4, 'plans.pdf');
const image: SheetInfo = { ...a1, id: 'I', source: 'Photo.png', pdf: undefined, local: 'image' };
const scope = [a1, a3, a10, b1, b4];
const selected = new Set([b4.id, a3.id]); // Pick in the reverse of the desired output order.

test('group by file URL in first-seen order, sort pages numerically, and distinguish same-name uploads', () => {
  const input = [a10, image, b4, a3, b1, a1];
  assert.deepEqual(groupPdfs(input), [
    { name: 'Plans.pdf', sheets: [a1, a3, a10] },
    { name: 'plans.pdf (2)', sheets: [b1, b4] },
  ]);
  assert.deepEqual(input, [a10, image, b4, a3, b1, a1]);
  assert.deepEqual(groupPdfs([image]), []);
  assert.equal(suggestedStem([a3, a10], 'Tower'), 'Plans');
  assert.equal(suggestedStem(scope, 'Tower'), 'Tower');
});

test('ranges refer to original page numbers and overlapping selections count only once', () => {
  const pages = [a1, a3, sheet('A4', 'blob:a', 4), sheet('A5', 'blob:a', 5), a10];
  assert.deepEqual(parsePageSelection('10, 1, 3', pages), new Set(['A1', 'A3', 'A10']));
  assert.deepEqual(parsePageSelection(' 3 – 4, 4 - 5, 3, 5 ', pages), new Set(['A3', 'A4', 'A5']));
});

test('missing pages, malformed numbers, reversed ranges and extremely large requests fail as a whole', () => {
  const pages = [a1, a3, a10];
  for (const input of ['', '0', '-1', '3-1', '1,,3', '1,', '1.0', '3-', '1e1', '1-9007199254740992']) {
    assert.throws(() => parsePageSelection(input, pages), Error, input);
  }
  for (const input of ['1, 2', '1-3']) assert.throws(() => parsePageSelection(input, pages), /2.*missing/i);
  assert.throws(() => parsePageSelection('1', []));
});

test('separate combined PDFs preserve file and page order for both selected pages and leftovers', () => {
  assert.deepEqual(planPdfs(scope, selected, 'combine', 'combine', 'Tower.PDF', false), [
    { name: 'Tower_comments.pdf', sheets: [a3, b4] },
    { name: 'Tower_remaining_comments.pdf', sheets: [a1, a10, b1] },
  ]);
});

test('a combined selection and individual remainder give each original page exactly one destination', () => {
  assert.deepEqual(planPdfs(scope, selected, 'combine', 'individual', 'Tower', true), [
    { name: 'Tower_flattened.pdf', sheets: [a3, b4] },
    { name: 'Plans__p1__A1_flattened.pdf', sheets: [a1] },
    { name: 'Plans__p10__A10_flattened.pdf', sheets: [a10] },
    { name: 'plans__p1__B1_flattened.pdf', sheets: [b1] },
  ]);
});

test('individual selected pages can be paired with one remaining PDF or omit those pages', () => {
  const primary = [
    { name: 'Plans__p3__A3_comments.pdf', sheets: [a3] },
    { name: 'plans__p4__B4_comments.pdf', sheets: [b4] },
  ];
  assert.deepEqual(planPdfs(scope, selected, 'individual', 'combine', 'Review', false), [
    ...primary, { name: 'Review_remaining_comments.pdf', sheets: [a1, a10, b1] },
  ]);
  assert.deepEqual(planPdfs(scope, selected, 'individual', 'omit', 'Review', false), primary);
  assert.deepEqual(planPdfs([a3, b4], selected, 'individual', 'combine', 'Review', false), primary);
});

test('empty or stale selections cannot silently produce a partial export', () => {
  for (const ids of [new Set<string>(), new Set([a1.id, 'deleted'])]) {
    assert.throws(() => planPdfs(scope, ids, 'combine', 'individual', 'Review', false), /select/i);
  }
});

test('combined filenames remove path separators, controls, trailing punctuation and extra extensions', () => {
  const name = (value: string) => planPdfs(scope, selected, 'combine', 'omit', value, false)[0].name;
  assert.equal(name('A/B\\C:*.pdf'), 'A_B_C___comments.pdf');
  assert.equal(name(' ... '), 'Drawing_comments.pdf');
  assert.equal(name('  Tower\u0000Level...   '), 'Tower_Level_comments.pdf');
  assert.equal(name('🏢'.repeat(90)), '🏢'.repeat(60) + '_comments.pdf');
});

test('individual names remain unique after sanitising, truncating, case folding and normalising Unicode', () => {
  const prefix = 'L'.repeat(22);
  const sheets = [
    sheet('a/b', 'a'), sheet('A:B', 'b'), sheet('a*b', 'c'),
    sheet(prefix + '1', 'd'), sheet(prefix + '2', 'e'),
    sheet('É', 'f'), sheet('E\u0301', 'g'),
  ];
  const jobs = planPdfs(sheets, new Set(['a/b', prefix + '1', 'É']), 'individual', 'individual', '', false);
  const names = jobs.map(job => job.name.normalize().toLowerCase());
  assert.equal(names.length, sheets.length);
  assert.equal(new Set(names).size, sheets.length);
  for (const name of names) assert.doesNotMatch(name, /[\\/:*?"<>|]/);
});

test('repeated original page numbers require manual selection', () => {
  assert.throws(() => parsePageSelection('1', [a1, { ...a1, id: 'a2' }]), /checkboxes/);
});

test('generated sheet IDs stay concise and multibyte filenames stay portable', () => {
  const auto = sheet('Floor_plan_p7', 'blob:1', 7, 'Floor plan.pdf');
  const long = sheet('🏢'.repeat(40), 'blob:2', 9, '🏢'.repeat(60) + '.pdf');
  const jobs = planPdfs([auto, long], new Set([auto.id]), 'individual', 'combine', '🏢'.repeat(60), true);
  assert.equal(jobs[0].name, 'Floor plan__p7_flattened.pdf');
  assert.ok(jobs[1].name.endsWith('_remaining_flattened.pdf'));
  const others = planPdfs([long], new Set([long.id]), 'individual', 'omit', '', true);
  for (const job of [...jobs, ...others]) assert.ok(Buffer.byteLength(job.name) <= 255);
});

const entry = (s: SheetInfo) => ({ id: s.id, source: s.source, page: s.page ?? 1 });

test('mapped imports match original page identities in exported order, even across same-name binders', () => {
  const mapped = resolvePageMap([entry(b1), entry(a10), entry(a1)], scope);
  assert.deepEqual(mapped, [b1, a10, a1]);
  assert.equal(mapped![1], a10);
  assert.equal(resolvePageMap([null, null], scope), null);
  assert.equal(resolvePageMap([], scope), null);
});

test('a partial, repeated, stale or non-PDF identity rejects the complete map', () => {
  for (const bad of [
    null, entry(a1), entry(image), { ...entry(a3), page: 1 },
    { ...entry(a3), source: 'Other.pdf' }, { ...entry(a3), id: 'unknown' },
  ]) {
    assert.throws(() => resolvePageMap([entry(a1), bad], [...scope, image]), /page 2/i);
  }
  assert.throws(() => resolvePageMap([null, entry(a3)], scope), /page 1/i);
});

test('two possible originals for one stored identity are ambiguous', () => {
  const alternative = { ...a3, pdf: 'blob:another-revision' };
  assert.throws(() => resolvePageMap([entry(a3)], [...scope, alternative]), /page 1/i);
});

test('floor order follows the building, keeps file order within a floor and puts unknown floors last', () => {
  const at = (id: string, level: string, pdf: string) => ({ ...sheet(id, pdf), level });
  const input = [at('ac10', 'L10', 'a'), at('acB', 'B1', 'a'), at('ac2', 'L2', 'a'), at('x', 'ROOF?', 'a'), at('mv2', 'L2', 'b'), at('mvB', 'B1', 'b')];
  assert.deepEqual(orderByFloor(input, ['B1', 'L2', 'L10']).map(s => s.id), ['acB', 'mvB', 'ac2', 'mv2', 'ac10', 'x']);
  assert.equal(input[0].id, 'ac10');
  assert.equal(pageTitle(a1, 'ACMV'), 'L1 · ACMV · Plans');
  assert.equal(pageTitle(a10), 'L1 · Plans p10');
});
