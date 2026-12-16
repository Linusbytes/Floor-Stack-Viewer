// Round trip of markups through a real Blk 5 sheet PDF and XFDF.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from 'pdf-lib';
import { exportAnnotatedPdf, mergeImport, pageGeomOf, readPdfAnnotations, type SheetCtx } from '../src/markup/pdfio.ts';
import { readXfdf, writeXfdf, xfdfSource } from '../src/markup/xfdf.ts';
import { flip, reorder, rotate } from '../src/markup/arrange.ts';
import { MARKUP_TYPES, measureValue, newName, toolDefaults, type Markup, type MarkupType } from '../src/markup/model.ts';
import type { Pt } from '../src/types.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pdfPath = path.join(root, 'public/project/pdf/EWC_P26079_BLK5_ACMV03_01.pdf');
const src = new Uint8Array(fs.readFileSync(pdfPath));
const align = JSON.parse(fs.readFileSync(path.join(root, 'public/project/alignment.json'), 'utf8')).sheets.ACMV03_01;
const MM = (25.4 / 200) * 150; // mm per stack px (alignment scale 1)
const sheet: SheetCtx = { id: 'ACMV03_01', level: 'L3', dpi: 200, align: [align.scale, 0, 0, align.scale, align.tx, align.ty], fileName: 'EWC_P26079_BLK5_ACMV03_01.pdf', mmPerStackPx: MM };
const label = (m: Markup) => measureValue(m, MM)?.label;
const outDir = process.env.FSV_SCRATCH ?? path.join(os.tmpdir(), 'fsv-markup-test');
fs.mkdirSync(outDir, { recursive: true });

function mk(type: MarkupType, pts: Pt[], extra: Partial<Markup> = {}): Markup {
  return {
    id: newName(), type, level: 'L3', sheet: 'ACMV03_01', pts, text: '', style: toolDefaults(type),
    author: 'Tester', subject: type, created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z',
    state: 'None', replies: [], exported: ['ACMV03_01'], ...extra,
  };
}

test('XFDF uses the binder page, and ignores annotations on other pages', async () => {
  const page = { ...sheet, page: 2 };
  const geom = await pageGeomOf(src);
  const xml = writeXfdf(page, geom, [mk('note', [[12, 34]])], 'binder.pdf');
  assert.deepEqual(xfdfSource(xml), { href: 'binder.pdf', pages: [2] });
  assert.equal(readXfdf(xml, sheet, geom).length, 0);
  assert.equal(readXfdf(xml, page, geom).length, 1);
});

test('a repeated PDF name on another sheet has a stable independent identity', () => {
  const a = mk('note', [[0, 0]]);
  const b = { ...a, sheet: 'other', text: 'different page' };
  const first = mergeImport([a], [b], ['other'], 'other.pdf');
  assert.equal(first.added, 1);
  assert.equal(first.markups[0], a);
  assert.notEqual(first.markups[1].id, a.id);
  assert.equal(first.markups[1].pdfName, b.id);
  const again = mergeImport(first.markups, [{ ...b, text: 'updated' }], ['other'], 'other.pdf');
  assert.equal(again.updated, 1);
  assert.equal(again.markups[1].id, first.markups[1].id);
  assert.equal(again.markups[0], a);
  assert.equal(mergeImport(again.markups, [], [], 'partial.pdf').missing, 0);
});

// one of every type, laid out in a grid on the sheet (stack px)
function allMarkups(): Markup[] {
  const at = (i: number): Pt => [1400 + (i % 6) * 520, 900 + Math.floor(i / 6) * 520];
  const box = (i: number, w = 380, h = 240): Pt[] => { const [x, y] = at(i); return [[x, y], [x + w, y + h]]; };
  const list: Markup[] = [];
  MARKUP_TYPES.forEach((t, i) => {
    const [x, y] = at(i);
    let m: Markup;
    switch (t) {
      case 'note': m = mk(t, [[x, y]], { text: 'Check riser size here' }); break;
      case 'textbox': m = mk(t, box(i), { text: 'Duct 600x400 to be confirmed by contractor' }); break;
      case 'typewriter': m = mk(t, box(i, 380, 60), { text: 'FCU-3-01 relocated' }); break;
      case 'callout': m = mk(t, [[x, y + 300], [x + 60, y + 200], [x + 100, y], [x + 450, y + 150]], { text: 'Clash with CHW' }); break;
      case 'line': case 'arrow': m = mk(t, [[x, y], [x + 400, y + 200]]); break;
      case 'distance': m = mk(t, [[x, y + 100], [x + 441, y + 100]]); break;
      case 'rect': m = mk(t, box(i), { style: { ...toolDefaults('rect'), fill: '#e03131', fillMode: 'hatch' } }); break;
      case 'ellipse': m = mk(t, box(i), { style: { ...toolDefaults('ellipse'), line: 'dashed' } }); break;
      case 'highlight': case 'stamp': m = mk(t, box(i, 420, 110), t === 'stamp' ? { stamp: 'APPROVED' } : {}); break;
      case 'polygon': case 'cloud': case 'area': m = mk(t, [[x, y], [x + 400, y + 30], [x + 360, y + 300], [x + 20, y + 260]]); break;
      case 'polyline': case 'perimeter': m = mk(t, [[x, y], [x + 200, y + 250], [x + 400, y + 40]]); break;
      case 'ink': m = mk(t, [], { inks: [[[x, y], [x + 50, y + 80], [x + 120, y + 60], [x + 200, y + 200]], [[x + 250, y], [x + 300, y + 100]]] }); break;
      default: throw new Error(t);
    }
    list.push(m);
  });
  const cloud = list.find((m) => m.type === 'cloud')!;
  cloud.text = 'Riser shaft dimension differs from arch';
  cloud.issue = { id: 'L3-ACMV-001', title: 'Shaft size mismatch', status: 'Open', owner: 'J. Tan', due: '2026-12-20', priority: 'High', category: 'Discrepancy', discipline: 'ACMV', raised: '2026-12-01T08:00:00.000Z' };
  cloud.replies = [{ id: newName('r'), author: 'Reviewer', date: '2026-12-02T09:00:00.000Z', text: 'Agreed, raise RFI' }];
  cloud.state = 'Accepted';
  return list;
}

function annotsOf(doc: PDFDocument): PDFDict[] {
  const arr = doc.getPage(0).node.Annots();
  const out: PDFDict[] = [];
  if (!arr) return out;
  for (let i = 0; i < arr.size(); i++) {
    const d = doc.context.lookup(arr.get(i));
    if (d instanceof PDFDict) out.push(d);
  }
  return out;
}
const textKey = (d: PDFDict, k: string) => {
  const v = d.lookup(PDFName.of(k));
  return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined;
};
const isShx = (d: PDFDict) => /autocad shx text/i.test(textKey(d, 'T') ?? '');

function close(a: Pt[], b: Pt[], tol = 0.01, msg = ''): void {
  assert.equal(a.length, b.length, `${msg}: point count`);
  a.forEach((p, i) => assert.ok(Math.hypot(p[0] - b[i][0], p[1] - b[i][1]) <= tol, `${msg}: point ${i} ${p} vs ${b[i]}`));
}

function sameMarkup(got: Markup, want: Markup): void {
  assert.equal(got.type, want.type, want.type);
  assert.equal(got.level, 'L3');
  assert.equal(got.sheet, 'ACMV03_01');
  assert.equal(got.text, want.text, `${want.type} text`);
  if (want.type === 'ink') want.inks!.forEach((s, i) => close(got.inks![i], s, 0.01, 'ink'));
  else close(got.pts, want.pts, 0.01, want.type);
  assert.equal(got.style.stroke, want.style.stroke, `${want.type} stroke`);
  assert.equal(got.style.width, want.style.width, `${want.type} width`);
  assert.equal(got.style.opacity, want.style.opacity, `${want.type} opacity`);
  assert.equal(got.state, want.state, `${want.type} state`);
  assert.deepEqual(got.replies.map((r) => [r.id, r.author, r.text]), want.replies.map((r) => [r.id, r.author, r.text]));
  assert.deepEqual(got.issue, want.issue);
  assert.equal(got.stamp, want.stamp);
}

async function renderPng(bytes: Uint8Array, file: string): Promise<{ red: number; blue: number; yellow: number }> {
  const { createCanvas } = await import('@napi-rs/canvas');
  const pdfjs = await import(pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href);
  // pdf.js in Node reads the standard fonts with fs: a plain path, not a file URL
  const dir = (p: string) => path.join(root, 'node_modules/pdfjs-dist', p).replace(/\\/g, '/') + '/';
  const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0, standardFontDataUrl: dir('standard_fonts'), cMapUrl: dir('cmaps'), cMapPacked: true }).promise;
  const page = await doc.getPage(1);
  // the area of the test markups: stack x 1350..4600, y 850..2500 -> pt
  const k = 72 / 200, s = 1.2;
  const x0 = 1350 * k, y0 = (850 - align.ty) * k, x1 = 4600 * k, y1 = (2500 - align.ty) * k;
  const vp = page.getViewport({ scale: s, offsetX: -x0 * s, offsetY: -y0 * s });
  const W = Math.round((x1 - x0) * s), H = Math.round((y1 - y0) * s);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  await page.render({ canvasContext: ctx as never, viewport: vp, intent: 'print' }).promise;
  fs.writeFileSync(file, await canvas.encode('png'));
  const px = ctx.getImageData(0, 0, W, H).data;
  let red = 0, blue = 0, yellow = 0;
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
    if (r > 190 && g < 90 && b < 90) red++;
    if (b > 150 && r < 80 && g > 80 && g < 150) blue++;
    if (r > 230 && g > 190 && b < 110) yellow++;
  }
  await doc.destroy();
  return { red, blue, yellow };
}

const original = allMarkups();
let exported: Uint8Array;

test('export: one annotation per markup, with NM, AP and the right subtype; SHX text kept', async () => {
  exported = await exportAnnotatedPdf(src, sheet, original, { label });
  fs.writeFileSync(path.join(outDir, 'annotated-ACMV03_01.pdf'), exported);
  const doc = await PDFDocument.load(exported);
  const all = annotsOf(doc);
  assert.equal(all.filter(isShx).length, 2221);
  const ours = all.filter((d) => !isShx(d));
  const want: Record<string, [string, string?]> = {
    note: ['Text'], textbox: ['FreeText'], callout: ['FreeText', 'FreeTextCallout'], typewriter: ['FreeText', 'FreeTextTypewriter'],
    line: ['Line'], arrow: ['Line'], rect: ['Square'], ellipse: ['Circle'], polygon: ['Polygon'], polyline: ['PolyLine'], cloud: ['Polygon'],
    ink: ['Ink'], highlight: ['Square'], stamp: ['Stamp'], distance: ['Line', 'LineDimension'], perimeter: ['PolyLine', 'PolyLineDimension'], area: ['Polygon', 'PolygonDimension'],
  };
  for (const m of original) {
    const d = ours.find((x) => textKey(x, 'NM') === m.id);
    assert.ok(d, `${m.type} written`);
    const sub = (d.lookup(PDFName.of('Subtype')) as PDFName).decodeText();
    assert.equal(sub, want[m.type][0], m.type);
    const it = d.lookup(PDFName.of('IT'));
    assert.equal(it instanceof PDFName ? it.decodeText() : undefined, want[m.type][1], `${m.type} IT`);
    const ap = d.lookup(PDFName.of('AP'));
    assert.ok(ap instanceof PDFDict && ap.get(PDFName.of('N')), `${m.type} has /AP /N`);
    if (['distance', 'perimeter', 'area'].includes(m.type)) assert.ok(d.lookup(PDFName.of('Measure')) instanceof PDFDict, `${m.type} Measure`);
    if (m.type === 'cloud') {
      const be = d.lookup(PDFName.of('BE')) as PDFDict;
      assert.equal((be.lookup(PDFName.of('S')) as PDFName).decodeText(), 'C');
      assert.ok(textKey(d, 'EWC_Issue'));
      assert.match(textKey(d, 'Contents')!, /^\[L3-ACMV-001\] Shaft size mismatch \| Status: Open/);
    }
  }
  // the reply and the review state of the cloud
  const cloud = original.find((m) => m.type === 'cloud')!;
  const reply = ours.find((d) => textKey(d, 'NM') === cloud.replies[0].id)!;
  assert.ok(reply.get(PDFName.of('IRT')) instanceof PDFRef);
  const state = ours.find((d) => textKey(d, 'NM') === `${cloud.id}-state`)!;
  assert.equal(textKey(state, 'State'), 'Accepted');
  assert.equal(textKey(state, 'StateModel'), 'Review');
  assert.equal(ours.length, original.length + 2);
  // re-export into the exported file: replaced, not duplicated
  const again = await exportAnnotatedPdf(exported, sheet, original, { label });
  const doc2 = await PDFDocument.load(again);
  assert.equal(annotsOf(doc2).length, all.length);
});

test('render: appearance streams draw (red shapes, yellow note, blue dimensions)', async () => {
  const file = path.join(outDir, 'annotated-ACMV03_01.png');
  const c = await renderPng(exported, file);
  assert.ok(c.red > 2000, `red pixels ${c.red}`);
  assert.ok(c.blue > 300, `blue pixels ${c.blue}`);
  assert.ok(c.yellow > 200, `yellow pixels ${c.yellow}`);
});

test('import: the exported file gives back the same markups', async () => {
  const { annots } = await readPdfAnnotations(exported, sheet);
  assert.equal(annots.filter((a) => a.isShx).length, 2221);
  const got = annots.map((a) => a.markup).filter((m): m is Markup => !!m);
  assert.equal(got.length, original.length);
  for (const m of original) sameMarkup(got.find((g) => g.id === m.id)!, m);
  const merged = mergeImport(original, got, ['ACMV03_01'], 'x.pdf');
  assert.equal(merged.added, 0);
  assert.equal(merged.missing, 0);
  assert.equal(merged.markups.length, original.length);
});

test('round trip through another editor: move, edit, reply, status, delete, dropped custom key', async () => {
  const doc = await PDFDocument.load(exported);
  const ctx = doc.context;
  const page = doc.getPage(0);
  const arr = page.node.Annots()!;
  const byNm = (nm: string) => {
    for (let i = 0; i < arr.size(); i++) {
      const raw = arr.get(i);
      const d = ctx.lookup(raw) as PDFDict;
      if (textKey(d, 'NM') === nm) return { d, ref: raw as PDFRef, i };
    }
    throw new Error(nm);
  };
  const rect = original.find((m) => m.type === 'rect')!;
  const poly = original.find((m) => m.type === 'polygon')!;
  const tb = original.find((m) => m.type === 'textbox')!;
  const ell = original.find((m) => m.type === 'ellipse')!;
  const cloud = original.find((m) => m.type === 'cloud')!;
  // move the rectangle 50 pt right
  const r = byNm(rect.id).d;
  const R = (r.lookup(PDFName.of('Rect')) as PDFArray).asArray().map((v) => (v as PDFNumber).asNumber());
  r.set(PDFName.of('Rect'), ctx.obj([R[0] + 50, R[1], R[2] + 50, R[3]]));
  // move a polygon vertex 20 pt up
  const p = byNm(poly.id).d;
  const V = (p.lookup(PDFName.of('Vertices')) as PDFArray).asArray().map((v) => (v as PDFNumber).asNumber());
  V[1] += 20;
  p.set(PDFName.of('Vertices'), ctx.obj(V));
  // edit the text box
  byNm(tb.id).d.set(PDFName.of('Contents'), PDFHexString.fromText('Duct 700x400 confirmed'));
  // reply and status on the cloud, as PDF-XChange writes them
  const cref = byNm(cloud.id).ref;
  const reply = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [0, 0, 20, 20], IRT: cref, NM: PDFHexString.fromText('pxce-reply-1'), T: PDFHexString.fromText('PXCE user'), Contents: PDFHexString.fromText('Checked on site'), M: PDFString.of("D:20261205100000+08'00'"), F: 28 }));
  const state = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [0, 0, 20, 20], IRT: cref, NM: PDFHexString.fromText('pxce-state-1'), T: PDFHexString.fromText('PXCE user'), StateModel: PDFHexString.fromText('Review'), State: PDFHexString.fromText('Completed'), M: PDFString.of("D:20261206100000+08'00'"), F: 30 }));
  arr.push(reply);
  arr.push(state);
  // drop our custom keys from the cloud (issue must survive in Contents)
  const cd = byNm(cloud.id).d;
  cd.delete(PDFName.of('EWC_Markup'));
  cd.delete(PDFName.of('EWC_Issue'));
  // delete the ellipse
  arr.remove(byNm(ell.id).i);
  const edited = await doc.save();
  fs.writeFileSync(path.join(outDir, 'edited-ACMV03_01.pdf'), edited);

  const { annots } = await readPdfAnnotations(edited, sheet);
  const got = annots.map((a) => a.markup).filter((m): m is Markup => !!m);
  const res = mergeImport(original, got, ['ACMV03_01'], 'edited.pdf');
  assert.equal(res.added, 0, 'nothing new');
  assert.equal(res.missing, 1, 'the deleted ellipse is flagged');
  assert.equal(res.markups.length, original.length, 'nothing duplicated or lost');
  assert.equal(new Set(res.markups.map((m) => m.id)).size, original.length);
  const find = (id: string) => res.markups.find((m) => m.id === id)!;
  assert.ok(find(ell.id).missing, 'ellipse kept, flagged missing');
  const k = 200 / 72;
  close(find(rect.id).pts, rect.pts.map((q) => [q[0] + 50 * k, q[1]] as Pt), 0.02, 'moved rect');
  assert.ok(Math.abs(find(poly.id).pts[0][1] - (poly.pts[0][1] - 20 * k)) < 0.02, 'moved vertex');
  assert.equal(find(tb.id).text, 'Duct 700x400 confirmed');
  const c = find(cloud.id);
  assert.equal(c.type, 'cloud');
  assert.equal(c.state, 'Completed');
  assert.ok(c.replies.some((x) => x.id === 'pxce-reply-1' && x.text === 'Checked on site' && x.author === 'PXCE user'));
  assert.ok(c.replies.some((x) => x.id === cloud.replies[0].id), 'own reply kept');
  assert.deepEqual({ ...c.issue, raised: '' }, { ...cloud.issue, raised: '' });
  assert.equal(c.text, cloud.text);
  close(c.pts, cloud.pts, 0.01, 'cloud');
  // importing the same edited file again changes nothing
  const res2 = mergeImport(res.markups, got, ['ACMV03_01'], 'edited.pdf');
  assert.equal(res2.updated, 0);
  assert.equal(res2.added, 0);
  assert.equal(res2.markups.length, original.length);
});

test('XFDF: write and read back', async () => {
  const geom = await pageGeomOf(src);
  assert.deepEqual(geom, { view: [0, 0, 2384, 1684], rotate: 0 });
  const x = writeXfdf(sheet, geom, original, sheet.fileName, label);
  fs.writeFileSync(path.join(outDir, 'ACMV03_01.xfdf'), x);
  assert.match(x, /<xfdf xmlns="http:\/\/ns.adobe.com\/xfdf\/"/);
  const got = readXfdf(x, sheet, geom).map((a) => a.markup).filter((m): m is Markup => !!m);
  assert.equal(got.length, original.length);
  for (const m of original) sameMarkup(got.find((g) => g.id === m.id)!, m);
});

test('XFDF: the stacking order set on the Arrange tab and the arranged geometry survive the round trip', async () => {
  const geom = await pageGeomOf(src);
  const boxes = structuredClone(original.filter((m) => m.type === 'rect' || m.type === 'ellipse' || m.type === 'cloud')).slice(0, 2);
  assert.ok(boxes.length >= 1);
  let list = structuredClone(original);
  list = reorder(list, [list[0].id], 'front');
  list = reorder(list, [list[2].id], 'back');
  for (const b of boxes) {
    const m = list.find((x) => x.id === b.id)!;
    rotate(m, 1);
    flip(m, 'h');
  }
  const got = readXfdf(writeXfdf(sheet, geom, list, sheet.fileName, label), sheet, geom).map((a) => a.markup).filter((m): m is Markup => !!m);
  assert.deepEqual(got.map((m) => m.id), list.map((m) => m.id));
  for (const m of list) sameMarkup(got.find((g) => g.id === m.id)!, m);
});

test('flatten: marks drawn into the page, no annotations added, SHX kept, source untouched', async () => {
  const before = new Uint8Array(src);
  const flat = await exportAnnotatedPdf(src, sheet, original, { flatten: true, label });
  assert.deepEqual(src, before);
  fs.writeFileSync(path.join(outDir, 'flattened-ACMV03_01.pdf'), flat);
  const doc = await PDFDocument.load(flat);
  const all = annotsOf(doc);
  assert.equal(all.length, 2221);
  assert.ok(all.every(isShx));
  const c = await renderPng(flat, path.join(outDir, 'flattened-ACMV03_01.png'));
  assert.ok(c.red > 2000 && c.blue > 300 && c.yellow > 200, JSON.stringify(c));
});

test('shade: a solid multiply polygon exports with /BM Multiply and a solid fill, and comes back with its style', async () => {
  const shade = mk('polygon', [[1500, 1000], [1900, 1030], [1860, 1300], [1520, 1260]], {
    subject: 'Shade', style: { ...toolDefaults('polygon'), stroke: '#2f9e44', fill: '#2f9e44', fillOpacity: 1, opacity: 0.45, blend: 'multiply', width: 1 },
  });
  const bytes = await exportAnnotatedPdf(src, sheet, [shade], { label });
  const doc = await PDFDocument.load(bytes);
  const d = annotsOf(doc).find((x) => textKey(x, 'NM') === shade.id)!;
  assert.ok(d, 'written');
  assert.equal((d.lookup(PDFName.of('Subtype')) as PDFName).decodeText(), 'Polygon');
  assert.equal(d.lookup(PDFName.of('IT')), undefined, 'no measurement');
  const n = (d.lookup(PDFName.of('AP')) as PDFDict).lookup(PDFName.of('N')) as unknown as { dict: PDFDict };
  const gs = (n.dict.lookup(PDFName.of('Resources')) as PDFDict).lookup(PDFName.of('ExtGState')) as PDFDict;
  for (const k of ['GS0', 'GSf']) {
    const g = gs.lookup(PDFName.of(k)) as PDFDict;
    assert.equal((g.lookup(PDFName.of('BM')) as PDFName).decodeText(), 'Multiply', `${k} BM`);
  }
  assert.equal(((gs.lookup(PDFName.of('GSf')) as PDFDict).lookup(PDFName.of('ca')) as PDFNumber).asNumber(), 0.45, 'solid fill at the opacity');
  const { annots } = await readPdfAnnotations(bytes, sheet);
  const got = annots.map((a) => a.markup).find((m) => m?.id === shade.id)!;
  assert.equal(got.type, 'polygon');
  assert.equal(got.style.fillOpacity, 1);
  assert.equal(got.style.blend, 'multiply');
  assert.equal(got.style.fill, '#2f9e44');
});
test('line styles: a dash pattern and the large cloud are written to /BS /D and /BE /I, and come back', async () => {
  const dashed = mk('rect', [[1500, 1000], [1900, 1300]], { style: { ...toolDefaults('rect'), width: 2, line: 'dashed', dash: [4, 3, 16, 3] } });
  const cloudy = mk('polygon', [[2100, 1000], [2500, 1030], [2460, 1300], [2120, 1260]], { style: { ...toolDefaults('polygon'), line: 'cloud', cloud: 2 } });
  const bytes = await exportAnnotatedPdf(src, sheet, [dashed, cloudy], { label });
  const doc = await PDFDocument.load(bytes);
  const all = annotsOf(doc);
  const bs = all.find((x) => textKey(x, 'NM') === dashed.id)!.lookup(PDFName.of('BS')) as PDFDict;
  assert.equal((bs.lookup(PDFName.of('S')) as PDFName).decodeText(), 'D');
  assert.deepEqual((bs.lookup(PDFName.of('D')) as PDFArray).asArray().map((n) => (n as PDFNumber).asNumber()), [8, 6, 32, 6], 'pattern in points: line widths times the 2 pt width');
  const be = all.find((x) => textKey(x, 'NM') === cloudy.id)!.lookup(PDFName.of('BE')) as PDFDict;
  assert.equal((be.lookup(PDFName.of('S')) as PDFName).decodeText(), 'C');
  assert.equal((be.lookup(PDFName.of('I')) as PDFNumber).asNumber(), 2);
  const { annots } = await readPdfAnnotations(bytes, sheet);
  const back = (id: string) => annots.map((a) => a.markup).find((m) => m?.id === id)!;
  assert.equal(back(dashed.id).style.line, 'dashed');
  assert.deepEqual(back(dashed.id).style.dash, [4, 3, 16, 3]);
  assert.equal(back(cloudy.id).style.line, 'cloud');
  assert.equal(back(cloudy.id).style.cloud, 2);
});
test('a commented PDF added as a drawing: the copy without comments keeps the drawing and its SHX text, the comments are read as markups', async () => {
  const { withoutComments } = await import('../src/markup/pdfio.ts');
  // as another editor leaves it: standard annotations only, none of this viewer's own keys
  const doc = await PDFDocument.load(await exportAnnotatedPdf(src, sheet, allMarkups(), { label }));
  for (const d of annotsOf(doc)) for (const k of ['EWC_Markup', 'EWC_Issue']) d.delete(PDFName.of(k));
  const foreign = await doc.save({ useObjectStreams: false });
  const before = annotsOf(await PDFDocument.load(foreign));
  const comments = before.filter((d) => !isShx(d)).length;
  assert.ok(comments >= MARKUP_TYPES.length, `${comments} comments written`);

  const clean = await withoutComments(foreign);
  assert.ok(clean, 'comments found');
  assert.equal(clean.removed, comments, 'every comment, reply and state taken out');
  const left = annotsOf(await PDFDocument.load(clean.bytes));
  assert.equal(left.length, 2221);
  assert.ok(left.every(isShx), 'only the drawing text is left');
  // drawn: no red shapes, no yellow note any more (they were there before)
  const was = await renderPng(foreign, path.join(outDir, 'commented.png'));
  const now = await renderPng(clean.bytes, path.join(outDir, 'commented-clean.png'));
  assert.ok(was.red > 2000 && was.yellow > 200, JSON.stringify(was));
  const bare = await renderPng(src, path.join(outDir, 'uncommented.png'));
  assert.deepEqual(now, bare, 'drawn exactly as the drawing without comments');

  // the comments themselves, from the file as it was given
  const { annots } = await readPdfAnnotations(foreign, sheet);
  const got = annots.filter((a) => a.markup && !a.isShx && !a.isReplyOrState).map((a) => a.markup!);
  assert.equal(got.length, MARKUP_TYPES.length);
  assert.ok(got.every((m) => m.sheet === 'ACMV03_01' && m.level === 'L3'));
  // a drawing without comments is left alone
  assert.equal(await withoutComments(src), null);
  assert.equal(await withoutComments(clean.bytes), null);
});