import assert from 'node:assert/strict';
import { test } from 'node:test';
import { A3_LANDSCAPE, buildPdf, fitInBox, flateImage } from '../src/pdf.ts';

test('PDF writer produces valid PDF-1.4 structure with FlateDecode RGB image and xref', () => {
  const rgba = new Uint8Array(16 * 12 * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 20;
    rgba[i + 1] = 140;
    rgba[i + 2] = 220;
    rgba[i + 3] = 255;
  }
  const image = flateImage(rgba, 16, 12);
  assert.equal(image.filter, 'FlateDecode');
  assert.ok(image.data.length > 0);

  const pdf = buildPdf({
    image,
    footer: 'P26079 Block 5 · Focus: L3 · Sets: ACMV Sheet 1 · Scale ~1:150',
    title: 'P26079 Block 5 — L3',
    date: new Date('2026-12-09T12:00:00Z'),
  });
  const text = new TextDecoder('latin1').decode(pdf);
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.ok(text.includes('/Subtype /Image'));
  assert.ok(text.includes('/Predictor 15'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));

  const [x, y, w, h] = fitInBox(1600, 800, 24, 40, A3_LANDSCAPE[0] - 48, A3_LANDSCAPE[1] - 64);
  assert.ok(x >= 24 && y >= 40 && w > 0 && h > 0);
  assert.ok(Math.abs(w / h - 2) < 1e-6);
});
