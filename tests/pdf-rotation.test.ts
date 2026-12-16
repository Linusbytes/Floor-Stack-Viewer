// Render the same on-screen review over four cropped pages with different native orientations.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFDict, PDFName, PDFNumber, degrees } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';
import type { Pt } from '../src/types.ts';
import { plainOfRich } from '../src/markup/annotspec.ts';
import { toolDefaults, type Markup } from '../src/markup/model.ts';
import { exportBinder, openBinder, type SheetCtx } from '../src/markup/pdfio.ts';

async function pages() {
  const doc = await PDFDocument.create();
  for (const angle of [0, 90, 180, 270]) {
    const [w, h] = angle % 180 === 0 ? [400, 540] : [540, 400];
    const p = doc.addPage([w + 50, h + 40]);
    p.setCropBox(15, 20, w, h);
    p.setRotation(degrees(angle));
  }
  const source = await openBinder(await doc.save());
  return [1, 2, 3, 4].map(page => {
    const sheet: SheetCtx = { page, id: 'sheet-' + page, level: 'L' + page, align: [1, 0, 0, 1, 0, 0], dpi: 72, fileName: 'rotation.pdf' };
    const mark = (type: Markup['type'], pts: Pt[], text = ''): Markup => ({
      id: type, type, sheet: sheet.id, level: sheet.level, pts, text, author: 'Reviewer', subject: type,
      created: '', modified: '', state: 'None', replies: [],
      style: { ...toolDefaults(type), fontSize: 16, width: 1, stroke: '#ff0000', textColor: '#000000' },
    });
    const markups = [
      mark('textbox', [[62, 32], [296, 82]], 'SAMPLE TEXT 1234'),
      mark('typewriter', [[62, 92], [180, 120]], 'Long typewriter text'),
      mark('callout', [[25, 212], [42, 166], [62, 130], [296, 180]], 'Wrap this callout onto two lines of text'),
      mark('stamp', [[62, 212], [296, 257]], 'Approved'),
      mark('note', [[338, 219]], 'Check me'),
      mark('distance', [[62, 316], [296, 316]]),
      mark('area', [[62, 340], [296, 340], [296, 392], [62, 392]]),
      mark('perimeter', [[62, 445], [296, 445], [296, 460]]),
      mark('rect', [[62, 480], [296, 516]]),
    ];
    return { source, page, sheet, markups };
  });
}

test('PDF.js renders upright free text, callouts, stamps, notes and dimensions on rotated pages', async () => {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const fonts = fileURLToPath(new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url)).split(path.sep).join('/') + '/';
  const plan = await pages();
  let reference: Buffer | undefined;
  for (const flatten of [false, true]) {
    const bytes = await exportBinder(plan, { flatten, label: () => '12 345 mm' });
    const pdf = await getDocument({ data: bytes.slice(), standardFontDataUrl: fonts, verbosity: 0 }).promise;
    try {
      for (const { page } of plan) {
        const p = await pdf.getPage(page);
        const viewport = p.getViewport({ scale: 1 });
        assert.deepEqual([viewport.width, viewport.height], [400, 540]);
        const ctx = createCanvas(400, 540).getContext('2d');
        await p.render({ canvasContext: ctx as never, viewport, intent: 'print' }).promise;
        const pixels = Buffer.from(ctx.getImageData(0, 0, 400, 540).data);
        if (!reference) {
          // The first line is actually rendered and extends across its horizontal box.
          const line = ctx.getImageData(64, 34, 220, 24).data;
          let left = Infinity, right = 0;
          for (let i = 0; i < line.length; i += 4) if (line[i] < 100 && line[i + 1] < 100 && line[i + 2] < 100) {
            const x = (i / 4) % 220;
            left = Math.min(left, x);
            right = Math.max(right, x);
          }
          assert.ok(right - left > 120);
          reference = pixels;
        }
        // Quarter-turns can slightly change antialiasing on curved stamp letters.
        // A missing stroke, clipped edge or shifted glyph would exceed this channel tolerance.
        let maximum = 0;
        for (let i = 0; i < pixels.length; i++) maximum = Math.max(maximum, Math.abs(pixels[i] - reference[i]));
        assert.ok(maximum <= 16, 'Appearance differs at ' + p.rotate + ' degrees, flatten=' + flatten + ', maximum channel difference=' + maximum);
      }
    } finally {
      await pdf.destroy();
    }
  }
});

test('a reviewed page retains rich text in readers which parse the raw XML bytes', async () => {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const plan = (await pages())[1];
  const text = 'A & B 中文 | 3 < 4 | &#65; | 🏢';
  const bytes = await exportBinder([{ ...plan, markups: [{ ...plan.markups[0], text }] }]);
  const pdf = await getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  try {
    const [annotation] = await (await pdf.getPage(1)).getAnnotations();
    assert.equal(annotation.richText.str, text);
    assert.equal(annotation.contentsObj.str, text);
  } finally {
    await pdf.destroy();
  }
  const doc = await PDFDocument.load(bytes);
  const rc = doc.getPage(0).node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of('RC'));
  assert.equal(plainOfRich((rc as { decodeText(): string }).decodeText()), text);
});

test('rotated annotation rectangles, typewriter overflow, note anchors and callout leaders round-trip', async () => {
  const plan = await pages();
  const bytes = await exportBinder(plan, { label: () => '12 345 mm' });
  const reopened = await openBinder(bytes), doc = await PDFDocument.load(bytes);
  for (const { sheet, page, markups } of plan) {
    const pageNode = doc.getPage(page - 1).node;
    for (const raw of pageNode.Annots()!.asArray()) {
      const d = doc.context.lookup(raw, PDFDict);
      if (d.lookup(PDFName.of('Subtype')) === PDFName.of('FreeText'))
        assert.equal(d.lookupMaybe(PDFName.of('Rotate'), PDFNumber)?.asNumber() ?? 0, (page - 1) * 90);
    }
    const read = reopened.readAnnotations(sheet, page).annots;
    assert.equal(read.length, markups.length);
    for (const m of markups) {
      const got = read.find(a => a.markup?.id === m.id)?.markup;
      assert.equal(got?.type, m.type);
      assert.equal(got?.pts.length, m.pts.length);
      for (const [i, [x, y]] of m.pts.entries()) {
        const [a, b] = got!.pts[i];
        assert.ok(Math.hypot(a - x, b - y) < 0.01, m.type + ' anchor ' + i + ' on page ' + page);
      }
    }
  }
});
