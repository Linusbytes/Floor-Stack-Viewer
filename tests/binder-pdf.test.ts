// All fixtures are created in memory. No local project or viewer state required.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString, degrees,
} from 'pdf-lib';
import {
  exportAnnotatedPdf, exportBinder, openBinder, withoutComments, type Binder, type BinderPage, type SheetCtx,
} from '../src/markup/pdfio.ts';
import { toolDefaults, type Markup } from '../src/markup/model.ts';

const key = PDFName.of;
const save = (doc: PDFDocument) => doc.save({ useObjectStreams: false, updateFieldAppearances: false });
const sheet = (page: number, fileName = 'Plans – 你好.pdf'): SheetCtx =>
  ({ id: fileName + '/' + page, level: 'L' + page, dpi: 72, align: [1, 0, 0, 1, 0, 0], page, fileName });
function job(source: Binder, page: number, markups: Markup[] = [], fileName?: string): BinderPage {
  return { source, page, sheet: sheet(page, fileName), markups };
}
function note(page: number, text: string): Markup {
  return {
    id: 'review', sheet: sheet(page).id, level: 'L' + page, type: 'note', text, pts: [[30, 45]],
    style: toolDefaults('note'), author: 'Taylor', subject: 'Review', state: 'Accepted',
    created: '2026-12-01T00:00:00Z', modified: '2026-12-01T01:00:00Z',
    replies: [{ id: 'reply', text: 'Updated', author: 'Sky', date: '2026-12-01T01:00:00Z' }],
  };
}
function annotations(doc: PDFDocument, index: number): PDFDict[] {
  const page = doc.getPage(index);
  return (page.node.Annots()?.asArray() ?? []).map(ref => {
    const dict = doc.context.lookup(ref, PDFDict);
    assert.equal(dict.get(key('P')), page.ref, 'annotation must reference its actual output page');
    return dict;
  });
}

async function fixture(count = 10, prefix = 'Fixture') {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  for (let i = 1; i <= count; i++) {
    const p = doc.addPage([300 + i, 420]);
    p.setCropBox(3, 8, 288, 380);
    p.setRotation(degrees((i % 4) * 90));
    p.node.set(key('Contents'), ctx.register(ctx.stream('% ' + prefix + 'PAGE-' + i + '!\n0 0 0 rg 50 60 12 24 re f\n')));
  }
  return doc;
}

test('a ten-page source yields only selected pages, in request order across binders', async () => {
  const a = await fixture(), b = await fixture(2, 'Other');
  const bytes = await save(a), original = bytes.slice();
  const source = await openBinder(bytes), other = await openBinder(await save(b));
  assert.equal(source.pageCount, 10);
  assert.equal(source.fingerprint, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(source.sourceMap(), Array(10).fill(null));
  const pages = [job(source, 10), job(other, 2, [], 'other.pdf'), job(source, 2), job(source, 5)];
  const subset = await exportBinder(pages);
  assert.deepEqual(bytes, original);
  const out = await openBinder(subset), pdf = await PDFDocument.load(subset);
  assert.equal(out.pageCount, 4);
  assert.deepEqual(out.sourceMap(), pages.map(({ page, sheet, source }) =>
    ({ id: sheet.id, source: sheet.fileName, page, fingerprint: source.fingerprint })));
  for (const [i, entry] of pages.entries()) {
    assert.deepEqual(out.pageGeom(i + 1), entry.source.pageGeom(entry.page));
    assert.equal(pdf.getPage(i).getWidth(), 300 + entry.page);
    assert.ok(pdf.getPage(i).node.get(key('FSVSource')) instanceof PDFHexString);
  }
  const raw = Buffer.from(subset).toString('latin1');
  assert.deepEqual(raw.match(/\/Type \/Page\b/g)?.length, 4);
  assert.ok(raw.includes('OtherPAGE-2!'));
  for (let i = 1; i <= 10; i++) assert.equal(raw.includes('FixturePAGE-' + i + '!'), [2, 5, 10].includes(i));
});

test('a cropped, rotated page with non-default PDF user units keeps its displayed annotation position', async () => {
  const doc = await fixture(2);
  doc.getPage(0).node.set(key('UserUnit'), PDFNumber.of(2));
  const source = await openBinder(await save(doc));
  const bytes = await exportBinder([job(source, 1, [note(1, 'Check scale')])]);
  const pdf = await PDFDocument.load(bytes);
  const rect = annotations(pdf, 0)[0].lookup(key('Rect'), PDFArray);
  // PDF.js at 72 dpi, 90 degrees, CropBox origin (3,8). The viewport swaps x and y.
  assert.equal(rect.lookup(0, PDFNumber).asNumber(), 3 + 45 / 2);
  assert.equal(rect.lookup(1, PDFNumber).asNumber(), 8 + 30 / 2);
  const reopened = await openBinder(bytes);
  assert.equal(reopened.pageGeom(1).userUnit, 2);
  assert.deepEqual(reopened.readAnnotations(sheet(1), 1).annots.find(a => a.markup)?.markup?.pts, [[30, 45]]);
});

test('no selected pages, duplicates and invalid original page numbers fail before writing', async () => {
  const source = await openBinder(await save(await fixture(3)));
  await assert.rejects(exportBinder([]), /at least one/i);
  await assert.rejects(exportBinder([job(source, 2), job(source, 2)]), /duplicate/i);
  for (const i of [0, -1, 1.1, NaN, Infinity, 4]) {
    assert.throws(() => source.pageGeom(i), /invalid/i);
    assert.throws(() => source.readAnnotations(sheet(1), i), /invalid/i);
    await assert.rejects(exportBinder([job(source, i)]), /invalid/i);
  }
});

test('retained GoTo, named and direct destinations refer to the new page, excluded links cannot pull in other pages', async () => {
  const doc = await fixture();
  const ctx = doc.context, p = doc.getPage(6), excluded = doc.getPage(1), retained = doc.getPage(3);
  const add = (link: PDFDict) => p.node.addAnnot(ctx.register(link));
  const common = { Type: 'Annot', Subtype: 'Link', P: excluded.ref, Rect: [0, 0, 100, 100] };
  add(ctx.obj({ ...common, Dest: [retained.ref, 'Fit'] }));
  add(ctx.obj({ ...common, A: { S: 'GoTo', D: [retained.ref, 'XYZ', null, 300, null] } }));
  add(ctx.obj({ ...common, Dest: [excluded.ref, 'Fit'] }));
  add(ctx.obj({ ...common, A: { S: 'GoTo', D: [excluded.ref, 'Fit'] } }));
  add(ctx.obj({ ...common, Dest: PDFString.of('drawing') }));
  add(ctx.obj({ ...common, A: { S: 'URI', URI: PDFString.of('https://example.com') } }));
  doc.catalog.set(key('Names'), ctx.obj({ Dests: { Kids: [{ Names: [PDFString.of('drawing'), { D: [retained.ref, 'FitH', 55] }] }] } }));
  p.node.set(key('UnexpectedReference'), excluded.ref);
  const source = await openBinder(await save(doc));
  const bytes = await exportBinder([job(source, 4), job(source, 7)]);
  const out = await PDFDocument.load(bytes);
  const links = annotations(out, 1);
  assert.equal(links.length, 4);
  for (const d of links.slice(0, 3)) assert.equal(d.lookup(key('Dest'), PDFArray).get(0), out.getPage(0).ref);
  const action = links[3].lookup(key('A'), PDFDict);
  assert.equal(action.lookup(key('URI'), PDFString).decodeText(), 'https://example.com');
  const raw = Buffer.from(bytes).toString('latin1');
  assert.equal(raw.match(/\/Type \/Page\b/g)?.length, 2);
  assert.ok(!raw.includes('FixturePAGE-2!'));
  const alone = await exportBinder([job(source, 7)]);
  assert.equal(annotations(await PDFDocument.load(alone), 0).length, 1);
  assert.equal(Buffer.from(alone).toString('latin1').match(/\/Type \/Page\b/g)?.length, 1);
});

test('source SHX, popups, reply chains, viewer appearances and page-local names survive independent exports', async () => {
  const doc = await fixture(3);
  const ctx = doc.context, p = doc.getPage(2);
  const common = { Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 80, 40], P: p.ref };
  const parent = ctx.register(ctx.obj({ ...common, NM: PDFString.of('parent'), Contents: PDFString.of('Original') }));
  const popup = ctx.register(ctx.obj({ ...common, Subtype: 'Popup', Parent: parent }));
  ctx.lookup(parent, PDFDict).set(key('Popup'), popup);
  const reply = ctx.register(ctx.obj({ ...common, IRT: parent, Contents: PDFString.of('Reply') }));
  const shx = ctx.register(ctx.obj({ ...common, T: PDFString.of('AutoCAD SHX Text'), Contents: PDFString.of('Drawing label') }));
  p.node.set(key('Annots'), ctx.obj([parent, popup, reply, shx]));
  const source = await openBinder(await save(doc));
  const [both, alone] = await Promise.all([
    exportBinder([job(source, 3, [note(3, 'Three')]), job(source, 1, [note(1, 'One')])]),
    exportBinder([job(source, 3)]),
  ]);
  const out = await PDFDocument.load(both), imported = await openBinder(both);
  const list = annotations(out, 0);
  assert.equal(list.length, 7);
  assert.equal(out.context.lookup(list[0].get(key('Popup'))), list[1]);
  assert.equal(out.context.lookup(list[1].get(key('Parent'))), list[0]);
  assert.equal(out.context.lookup(list[2].get(key('IRT'))), list[0]);
  assert.ok(list[4].lookup(key('AP'), PDFDict).get(key('N')) instanceof PDFRef);
  for (const d of list.slice(5)) assert.equal(out.context.lookup(d.get(key('IRT'))), list[4]);
  for (const [index, page] of [3, 1].entries()) {
    const read = imported.readAnnotations(sheet(page), index + 1).annots;
    const m = read.find(a => a.markup?.id === 'review')!.markup!;
    assert.equal(m.text, index === 0 ? 'Three' : 'One');
    assert.equal(m.replies[0].text, 'Updated');
    assert.equal(m.state, 'Accepted');
    assert.deepEqual(m.pts, [[30, 45]]);
    assert.equal(read.some(a => a.isShx), index === 0);
  }
  assert.equal(annotations(await PDFDocument.load(alone), 0).length, 4);
  assert.equal(source.readAnnotations(sheet(3), 3).annots.length, 3);
});

test('flattened appearances are page-local with inherited resources and shared content streams', async () => {
  const doc = await fixture(2), ctx = doc.context;
  const layer = ctx.register(ctx.obj({ Type: 'OCG', Name: PDFString.of('Hidden') }));
  doc.catalog.set(key('OCProperties'), ctx.obj({ OCGs: [layer], D: { OFF: [layer] } }));
  const tree = doc.catalog.Pages();
  tree.set(key('Resources'), ctx.register(ctx.obj({ XObject: {}, Properties: { Hidden: layer } })));
  tree.set(key('Rotate'), PDFNumber.of(90));
  tree.set(key('CropBox'), ctx.obj([10, 20, 290, 380]));
  const shared = ctx.register(ctx.obj([doc.getPage(0).node.get(key('Contents'))!]));
  for (const p of doc.getPages()) {
    for (const k of ['Resources', 'Rotate', 'CropBox']) p.node.delete(key(k));
    p.node.set(key('Contents'), shared);
  }
  const source = await openBinder(await save(doc));
  const flat = await exportBinder([job(source, 2, [note(2, 'Flat')]), job(source, 1)], { flatten: true });
  const out = await PDFDocument.load(flat);
  const [first, other] = out.getPages();
  assert.equal(first.getRotation().angle, 90);
  assert.deepEqual(first.getCropBox(), { x: 10, y: 20, width: 280, height: 360 });
  assert.deepEqual(annotations(out, 0), []);
  assert.equal(first.node.Resources()!.lookup(key('XObject'), PDFDict).keys().length, 1);
  assert.equal(other.node.Resources()!.lookup(key('XObject'), PDFDict).keys().length, 0);
  assert.equal(first.node.lookup(key('Contents'), PDFArray).size(), 4);
  assert.equal(other.node.lookup(key('Contents'), PDFArray).size(), 1);
  const oc = out.catalog.lookup(key('OCProperties'), PDFDict);
  assert.equal(oc.lookup(key('D'), PDFDict).lookup(key('OFF'), PDFArray).get(0), oc.lookup(key('OCGs'), PDFArray).get(0));
});

test('re-export removes all stale review objects, preserving legacy full-binder writes', async () => {
  const full = await exportAnnotatedPdf(await save(await fixture(4)), sheet(3), [note(3, 'Obsolete')], { page: 3 });
  const source = await openBinder(full);
  assert.equal(source.pageCount, 4);
  assert.equal(source.readAnnotations(sheet(3), 3).annots.length, 3);
  const edited = await exportBinder([job(source, 3, [note(3, 'Final')])]);
  const out = await openBinder(edited);
  assert.equal(out.pageCount, 1);
  assert.equal(out.readAnnotations(sheet(3), 1).annots[0].markup?.text, 'Final');
  assert.equal(annotations(await PDFDocument.load(edited), 0).length, 3);
  const oldText = PDFHexString.fromText('Obsolete').toString();
  assert.ok(!Buffer.from(edited).toString('latin1').includes(oldText));
});

test('invalid source maps cannot be interpreted as missing or valid routing information', async () => {
  const doc = await fixture(1);
  for (const item of ['bad', '{}', '{"id":"x","source":"p","page":0}', '{"id":"x","source":"p","page":1.5}',
    '{"id":"x","source":"p","page":1,"fingerprint":"broken"}']) {
    doc.getPage(0).node.set(key('FSVSource'), PDFHexString.fromText(item));
    const source = await openBinder(await save(doc));
    assert.throws(() => source.sourceMap(), /FSVSource.*page 1/);
  }
});

test('signed, encrypted and unsupported interactive PDFs are protected', async () => {
  const signed = await fixture(1);
  signed.getPage(0).node.addAnnot(signed.context.register(signed.context.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 50, 40], Contents: PDFString.of('Keep signed comment'),
  })));
  assert.equal((await withoutComments(await save(signed)))?.removed, 1);
  signed.catalog.set(key('AcroForm'), signed.context.obj({ Fields: [{ Kids: [{ FT: 'Sig' }] }] }));
  assert.equal(await withoutComments(await save(signed)), null);
  signed.catalog.delete(key('AcroForm'));
  signed.context.register(signed.context.obj({ Type: 'Sig', ByteRange: [0, 20, 40, 70], Contents: PDFString.of('x') }));
  const signedBytes = await save(signed);
  assert.equal(await withoutComments(signedBytes), null);
  const s = await openBinder(signedBytes);
  await assert.rejects(exportBinder([job(s, 1)]), /signed/i);
  const encrypted = await fixture(1);
  encrypted.context.trailerInfo.Encrypt = encrypted.context.register(encrypted.context.obj({ Filter: 'Standard' }));
  await assert.rejects(openBinder(await save(encrypted)), /encrypted/i);
  const interactive = await fixture(1);
  interactive.catalog.set(key('AcroForm'), interactive.context.obj({ Fields: [{ FT: 'Tx' }] }));
  const f = await openBinder(await save(interactive));
  await assert.rejects(exportBinder([job(f, 1)]), /interactive/i);
  const link = await fixture(1);
  link.getPage(0).node.addAnnot(link.context.register(link.context.obj({
    Subtype: 'Link', A: { S: 'Launch', F: PDFString.of('file') }, Rect: [1, 2, 3, 4],
  })));
  const active = await openBinder(await save(link));
  await assert.rejects(exportBinder([job(active, 1)]), /interactive/i);
});

test('a combined PDF has one bookmark per page that opens that page; a single page has none', async () => {
  const source = await openBinder(await save(await fixture(5)));
  const titles = ['L4 · 层 · Plans p4', 'L1 · ACMV', undefined];
  const bytes = await exportBinder([4, 1, 3].map((page, i) => ({ ...job(source, page), title: titles[i] })));
  const pdf = await PDFDocument.load(bytes);
  const root = pdf.catalog.lookup(key('Outlines'), PDFDict);
  assert.equal(root.lookup(key('Count'), PDFNumber).asNumber(), 3);
  const found: string[] = [];
  let item: PDFDict | undefined = root.lookup(key('First'), PDFDict), last: PDFDict | undefined;
  for (; item; item = item.lookupMaybe(key('Next'), PDFDict)) {
    assert.equal(item.lookup(key('Parent')), root);
    assert.equal(item.lookupMaybe(key('Prev'), PDFDict), last);
    assert.equal(item.lookup(key('Dest'), PDFArray).get(0), pdf.getPage(found.length).ref);
    found.push(item.lookup(key('Title'), PDFHexString).decodeText());
    last = item;
  }
  assert.deepEqual(found, ['L4 · 层 · Plans p4', 'L1 · ACMV', 'L3']);
  assert.equal(root.lookup(key('Last')), last);
  const one = await PDFDocument.load(await exportBinder([job(source, 2)]));
  assert.equal(one.catalog.has(key('Outlines')), false);
});
