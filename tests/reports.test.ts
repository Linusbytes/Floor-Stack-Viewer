// Issue register exports: XLSX (thumbnails, hyperlinks, summary) and PDF (cover,
// comment summary, one sheet per issue). Writes samples to $FSV_OUT (or the OS temp dir).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { strFromU8, unzipSync, zlibSync } from 'fflate';
import { decodePng, textWidth, wrap, writeIssuesPdf, type CommentRow } from '../src/issues/pdfReport.ts';
import { excelDate, levelOrder, writeIssuesXlsx, type IssueRow } from '../src/issues/xlsxReport.ts';

const OUT = process.env.FSV_OUT || path.join(os.tmpdir(), 'fsv-reports');
fs.mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------- synthetic PNG
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
/** RGBA PNG; rows use filters 0..4 in turn so the decoder's unfiltering is exercised. */
function encodePng(rgba: Uint8Array, w: number, h: number): Uint8Array {
  const stride = w * 4;
  const raw = new Uint8Array((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const f = y % 5;
    raw[y * (stride + 1)] = f;
    for (let x = 0; x < stride; x++) {
      const cur = rgba[y * stride + x];
      const a = x >= 4 ? rgba[y * stride + x - 4] : 0;
      const b = y > 0 ? rgba[(y - 1) * stride + x] : 0;
      const c = x >= 4 && y > 0 ? rgba[(y - 1) * stride + x - 4] : 0;
      let pred = 0;
      if (f === 1) pred = a;
      else if (f === 2) pred = b;
      else if (f === 3) pred = (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      raw[y * (stride + 1) + 1 + x] = (cur - pred) & 255;
    }
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlibSync(raw)), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
/** A plan-like crop: white paper, grey grid, blue duct, a red markup box. */
function planImage(w: number, h: number, seed: number): Uint8Array {
  const px = new Uint8Array(w * h * 4).fill(255);
  const set = (x: number, y: number, r: number, g: number, b: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 4;
    px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255;
  };
  for (let x = 0; x < w; x += 40) for (let y = 0; y < h; y++) set(x + (seed % 7), y, 170, 170, 170);
  for (let y = 0; y < h; y += 40) for (let x = 0; x < w; x++) set(x, y + (seed % 5), 170, 170, 170);
  for (let x = 20; x < w - 20; x++) for (let t = 0; t < 6; t++) set(x, Math.round(h / 2 + Math.sin(x / 30 + seed) * 20) + t, 25, 60, 200);
  const bx = w / 2 - 50, by = h / 2 - 35;
  for (let t = 0; t < 3; t++) {
    for (let x = bx; x < bx + 100; x++) { set(x, by + t, 224, 49, 49); set(x, by + 70 - t, 224, 49, 49); }
    for (let y = by; y < by + 70; y++) { set(bx + t, y, 224, 49, 49); set(bx + 100 - t, y, 224, 49, 49); }
  }
  // half-transparent pixels to exercise alpha flattening
  for (let x = 0; x < 30; x++) for (let y = 0; y < 30; y++) { const i = (y * w + x) * 4; px[i] = 0; px[i + 1] = 0; px[i + 2] = 0; px[i + 3] = 128; }
  return px;
}

// ---------------------------------------------------------------- sample issues
function sampleRows(): IssueRow[] {
  const base = { set: 'AC', discipline: 'ACMV', author: 'J. Tan', markupType: 'Cloud', state: 'None' };
  const mk = (i: number, level: string, extra: Partial<IssueRow>): IssueRow => {
    const w = 480 + i * 40, h = 300;
    return {
      ...base,
      id: `${level}-ACMV-${String(i).padStart(3, '0')}`,
      level,
      sheet: `ACMV0${level.slice(1)}_01`,
      title: `Issue ${i} on ${level}`,
      status: 'Open',
      priority: 'Medium',
      category: 'Riser',
      owner: 'EWC',
      due: '2026-12-20',
      overdue: false,
      raised: `2026-12-0${i}T09:3${i}:00.000Z`,
      text: '',
      replies: [],
      link: `http://127.0.0.1:4173/#issue=${level}-ACMV-${String(i).padStart(3, '0')}`,
      x: 1000 + i * 111.4,
      y: 2000 - i * 37.2,
      thumb: { png: encodePng(planImage(w, h, i), w, h), width: w, height: h },
      ...extra,
    };
  };
  return [
    mk(1, 'L3', {
      title: 'F/A riser shaft size does not match the level above – 600x400 shown, 800x400 on L4',
      text: 'Riser R-FA-03 is drawn 600 x 400 on L3 but 800 x 400 on L4 and L5. Confirm the shaft size with the architect before the builder’s works drawings are issued.\nRef: ACMV03_01 grid C/5.',
      replies: [
        { author: 'K. Lim', date: '2026-12-02T10:00:00Z', text: 'Checked on site: the opening is 800 x 400. Drawing to be revised.' },
        { author: 'J. Tan', date: '2026-12-03T08:15:00Z', text: 'Noted, revise & resubmit.' },
      ],
      status: 'In progress',
      priority: 'High',
      category: 'Discrepancy',
    }),
    mk(2, 'L3', { title: 'Duct clash with sprinkler main at corridor', category: 'Clash', owner: 'ABC Fire', due: '2026-11-30', overdue: true, priority: 'Critical', text: 'Clash at 2700 AFF.' }),
    mk(3, 'L5', { title: 'Missing FCU tag 5/FCU/5-3 & <check> "schedule"', category: 'Missing info', status: 'Closed', thumb: undefined }),
    mk(4, 'L5', { title: 'AHU room access door swing', category: 'Access', status: 'Rejected', owner: '' }),
    mk(5, 'L7', { title: 'Exhaust riser continues to roof?', category: 'Riser', due: '', text: 'Long text '.repeat(220) }),
  ];
}

function comments(rows: IssueRow[]): CommentRow[] {
  const c: CommentRow[] = rows.map((r) => ({ level: r.level, sheet: r.sheet, type: r.markupType, author: r.author, date: r.raised, state: r.state, text: r.title, issueId: r.id, replies: r.replies }));
  c.push({ level: 'B1', sheet: 'ACMVB1_01', type: 'Sticky Note', author: 'K. Lim', date: '2026-12-05T11:00:00Z', state: 'Accepted', text: 'Check MV fan size.', replies: [] });
  c.push({ level: 'L3', sheet: 'ACMV03_02', type: 'Text Box', author: 'K. Lim', date: '2026-12-06T11:00:00Z', state: 'None', text: 'VERIFY ON SITE', replies: [{ author: 'J. Tan', date: '2026-12-06T12:00:00Z', text: 'ok' }] });
  return c;
}

// ---------------------------------------------------------------- strict XML well-formedness
function wellFormed(xml: string, name: string): void {
  let s = xml.replace(/^﻿/, '');
  s = s.replace(/^<\?xml[^?]*\?>\s*/, '');
  const stack: string[] = [];
  const re = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*"[^"<]*")*)\s*(\/?)>|<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|([^<]+)|(<)/g;
  let m: RegExpExecArray | null;
  let roots = 0;
  while ((m = re.exec(s))) {
    if (m[6]) assert.fail(`${name}: malformed tag near ${JSON.stringify(s.slice(m.index, m.index + 80))}`);
    const text = m[5] ?? (m[2] ? m[3] : '');
    if (text) {
      const bad = /&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.exec(text);
      assert.ok(!bad, `${name}: bad entity near ${JSON.stringify(text.slice(Math.max(0, (bad?.index ?? 0) - 20), (bad?.index ?? 0) + 20))}`);
    }
    if (m[5] !== undefined) {
      assert.ok(stack.length || !m[5].trim(), `${name}: text outside the root`);
      continue;
    }
    if (!m[2]) continue;
    if (m[3]) {
      const names = [...m[3].matchAll(/([\w:.-]+)\s*=/g)].map((a) => a[1]);
      assert.equal(new Set(names).size, names.length, `${name}: duplicate attribute in <${m[2]}>`);
    }
    if (m[1]) {
      assert.equal(stack.pop(), m[2], `${name}: </${m[2]}> closes the wrong element`);
    } else if (!m[4]) {
      if (!stack.length) roots++;
      stack.push(m[2]);
    } else if (!stack.length) roots++;
  }
  assert.equal(stack.length, 0, `${name}: unclosed ${stack.join(' > ')}`);
  assert.equal(roots, 1, `${name}: ${roots} root elements`);
}

// ---------------------------------------------------------------- tests
test('report helpers: PNG decode round trip, wrapping, dates, level order', () => {
  const w = 37, h = 23;
  const rgba = planImage(w, h, 3);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255; // opaque for an exact compare
  const d = decodePng(encodePng(rgba, w, h));
  assert.equal(d.width, w);
  assert.equal(d.height, h);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) assert.equal(d.rgb[i * 3 + c], rgba[i * 4 + c]);
  const lines = wrap('The quick brown fox jumps over the lazy dog '.repeat(5), 10, 120);
  assert.ok(lines.length > 3);
  for (const l of lines) assert.ok(textWidth(l, 10) <= 120 + 1e-9, l);
  assert.equal(excelDate('1900-03-01'), 61);
  assert.equal(excelDate('2026-12-20'), 46376);
  assert.equal(excelDate('bad'), null);
  assert.deepEqual(['L10', 'L2', 'B1', 'L1', 'B2', 'RF'].sort(levelOrder), ['B2', 'B1', 'L1', 'L2', 'L10', 'RF']);
});

test('issue register XLSX: one row per issue, hyperlinks, thumbnails, summary, well-formed parts', () => {
  const rows = sampleRows();
  const xlsx = writeIssuesXlsx(rows, { project: 'P26079 Block 5', generated: new Date('2026-12-10T09:00:00Z') });
  fs.writeFileSync(path.join(OUT, 'issues.xlsx'), xlsx);
  const files = unzipSync(xlsx);
  const names = Object.keys(files);
  for (const n of names) if (n.endsWith('.xml') || n.endsWith('.rels')) wellFormed(strFromU8(files[n]), n);
  const ct = strFromU8(files['[Content_Types].xml']);
  assert.ok(ct.includes('Extension="png"'));
  for (const part of ['/xl/workbook.xml', '/xl/worksheets/sheet1.xml', '/xl/worksheets/sheet2.xml', '/xl/styles.xml', '/xl/drawings/drawing1.xml']) assert.ok(ct.includes(`PartName="${part}"`), part);

  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
  // element order required by the schema
  const order = ['<sheetPr', '<dimension', '<sheetViews', '<sheetFormatPr', '<cols', '<sheetData', '<autoFilter', '<hyperlinks', '<pageMargins', '<pageSetup', '<drawing'];
  const pos = order.map((t) => sheet.indexOf(t));
  pos.forEach((p, i) => assert.ok(p >= 0, `${order[i]} missing`));
  for (let i = 1; i < pos.length; i++) assert.ok(pos[i] > pos[i - 1], `${order[i]} out of order`);
  assert.equal((sheet.match(/<row /g) ?? []).length, rows.length + 1);
  for (const r of rows) {
    assert.ok(sheet.includes(`>${r.id}<`), r.id);
    assert.ok(sheet.includes(`>${r.level}<`));
  }
  assert.ok(sheet.includes('&lt;check&gt; &quot;schedule&quot;'), 'escaped title');
  assert.ok(sheet.includes('state="frozen"'));
  assert.ok(sheet.includes('<v>46376</v>'), 'due date is an Excel serial');
  assert.equal((sheet.match(/<hyperlink /g) ?? []).length, rows.length);
  const rels = strFromU8(files['xl/worksheets/_rels/sheet1.xml.rels']);
  assert.equal((rels.match(/TargetMode="External"/g) ?? []).length, rows.length);
  assert.ok(rels.includes('#issue=L3-ACMV-001'));

  const media = names.filter((n) => n.startsWith('xl/media/'));
  assert.equal(media.length, rows.filter((r) => r.thumb).length);
  const drawing = strFromU8(files['xl/drawings/drawing1.xml']);
  assert.equal((drawing.match(/<xdr:oneCellAnchor>/g) ?? []).length, media.length);
  // the image anchored on the right row: issue 4 (index 3) is on sheet row 5 = 0-based row 4
  assert.ok(drawing.includes('<xdr:row>4</xdr:row>'));
  assert.ok(!drawing.includes('<xdr:row>3</xdr:row>'), 'issue 3 has no thumbnail');
  for (const m of media) assert.deepEqual([...files[m].subarray(0, 4)], [137, 80, 78, 71]);

  const summary = strFromU8(files['xl/worksheets/sheet2.xml']);
  assert.ok(summary.includes('>L3<') && summary.includes('>L5<') && summary.includes('>L7<'));
  assert.ok(summary.includes('(unassigned)'));
  const wb = strFromU8(files['xl/workbook.xml']);
  assert.ok(wb.includes('name="Issues"') && wb.includes('name="Summary"') && wb.includes('_xlnm._FilterDatabase'));
});

test('issue register PDF: cover table, comment summary, one sheet per issue with snapshot', async () => {
  const rows = sampleRows();
  const pdf = writeIssuesPdf(rows, { project: 'P26079 Block 5', generated: new Date('2026-12-10T09:00:00Z'), user: 'J. Tan', comments: comments(rows) });
  fs.writeFileSync(path.join(OUT, 'issues.pdf'), pdf);
  const head = new TextDecoder('latin1').decode(pdf.subarray(0, 20));
  assert.ok(head.startsWith('%PDF-1.4'));

  const root = process.cwd();
  const { getDocument } = await import(pathToFileURL(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href);
  const doc = await getDocument({ data: new Uint8Array(pdf), verbosity: 0, standardFontDataUrl: path.join(root, 'node_modules/pdfjs-dist/standard_fonts') + path.sep }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    pages.push(tc.items.map((it: any) => it.str).join(' '));
  }
  // cover (+ maybe overflow) + 5 issue sheets (issue 5's long text may continue onto another page)
  assert.ok(doc.numPages >= 1 + rows.length, `pages ${doc.numPages}`);
  const all = pages.join('\n');
  assert.ok(pages[0].includes('Issue register') && pages[0].includes('P26079 Block 5'));
  assert.ok(all.includes('Comment summary'));
  assert.ok(all.includes('Check MV fan size.'), 'comment text in the summary');
  for (const r of rows) {
    // its own sheet: the page that starts with the header bar
    const k = pages.findIndex((p, i) => i > 0 && p.trimStart().startsWith(r.id));
    assert.ok(k > 0, `issue sheet for ${r.id}`);
    assert.ok(pages[k].includes(r.level), `${r.id} level`);
    assert.ok(pages[k].replace(/\s+/g, ' ').includes(r.title.split(' ').slice(0, 4).join(' ')), `${r.id} title`);
    assert.ok(pages[0].includes(r.id), `${r.id} in the cover table`);
  }
  assert.ok(all.includes('Checked on site: the opening is 800 x 400.'), 'reply text');
  assert.ok(/page 1\/\d+/.test(pages[0]));
  const outline = await doc.getOutline();
  assert.ok(outline && outline.length >= rows.length);

  // render the first issue sheet for a visual check
  const { createCanvas } = await import('@napi-rs/canvas');
  for (const [pageNo, file] of [[1, 'issues-p1.png'], [pages.findIndex((p, i) => i > 0 && p.trimStart().startsWith(rows[0].id)) + 1, 'issues-p2.png']] as [number, string][]) {
    const page = await doc.getPage(pageNo);
    const vp = page.getViewport({ scale: 1.6 });
    const canvas = createCanvas(Math.round(vp.width), Math.round(vp.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx as any, viewport: vp }).promise;
    fs.writeFileSync(path.join(OUT, file), canvas.toBuffer('image/png'));
  }
  await doc.destroy();
});

test('issue register PDF: JPEG thumbnails embed as DCTDecode; no issues still writes a valid file', () => {
  const rows = sampleRows().slice(0, 1);
  // a minimal (not decodable) JPEG marker is enough to check the embedding path
  rows[0].thumb = { ...rows[0].thumb!, jpeg: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) };
  const pdf = new TextDecoder('latin1').decode(writeIssuesPdf(rows, { project: 'P', generated: new Date(), user: '', images: 'jpeg' }));
  assert.ok(pdf.includes('/DCTDecode'));
  const png = new TextDecoder('latin1').decode(writeIssuesPdf(rows, { project: 'P', generated: new Date(), user: '', images: 'png' }));
  assert.ok(png.includes('/Predictor 15') && !png.includes('/DCTDecode'));
  const empty = new TextDecoder('latin1').decode(writeIssuesPdf([], { project: 'P', generated: new Date(), user: '' }));
  assert.ok(empty.includes('/Count 1') && empty.trimEnd().endsWith('%%EOF'));
});
