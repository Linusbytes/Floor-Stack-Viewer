// Re-plots a layout that was plotted "fit to page" onto a sheet of the project's size and drawing scale,
// placed exactly where the building lies on a sheet that is already in the project.
//
// A sheet in project.config.json that has "from" (the PDF as issued) and "fitTo" (a project sheet of the same
// level) is fitted to that sheet: one scale and one offset, no rotation. The fit starts from the text labels the
// two drawings share and is refined on the ends of the lines they share. The page is then written, as vectors
// and with its pen widths as plotted,
// to the sheet's "pdf" path, where build-tiles.mjs and auto-align.mjs treat it like any other sheet.
//
// Usage:
//   node tools/place-layouts.mjs          fit and write every such sheet
//   node tools/place-layouts.mjs --dry    report the fit only
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { PDFArray, PDFDocument, PDFName } from 'pdf-lib';
import { openPdf, readPage } from './lib/vector.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfgArg = process.argv.indexOf('--config');
const config = JSON.parse(fs.readFileSync(path.resolve(root, cfgArg >= 0 ? process.argv[cfgArg + 1] : 'project.config.json'), 'utf8'));
const dry = process.argv.includes('--dry');
const ignore = (config.align?.ignoreColors ?? ['#ffffff']).map((c) => c.toLowerCase()).filter((c) => c !== '#000000');

const read = async (file) => {
  const doc = await openPdf(file);
  const p = await readPage(doc, 1, { withText: true });
  await doc.destroy();
  return p;
};
const median = (v) => v.sort((a, b) => a - b)[v.length >> 1];

/** Scale and offset (pt, top left origin) that put page a on page b, from the labels found once on each. */
function fromLabels(a, b) {
  const once = (ts) => {
    const m = new Map();
    for (const t of ts) m.set(t.str, m.has(t.str) ? null : t);
    return m;
  };
  const ua = once(a.texts), ub = once(b.texts);
  const pairs = [];
  for (const [k, t] of ua) if (t && ub.get(k)) pairs.push([t, ub.get(k)]);
  if (pairs.length < 6) return null;
  const rs = [];
  for (let i = 0; i < pairs.length; i++)
    for (let j = i + 1; j < pairs.length; j++) {
      const da = Math.hypot(pairs[i][0].x - pairs[j][0].x, pairs[i][0].y - pairs[j][0].y);
      if (da > 30) rs.push(Math.hypot(pairs[i][1].x - pairs[j][1].x, pairs[i][1].y - pairs[j][1].y) / da);
    }
  const r = median(rs);
  return { r, tx: median(pairs.map(([p, q]) => q.x - r * p.x)), ty: median(pairs.map(([p, q]) => q.y - r * p.y)), labels: pairs.length };
}

/** Line ends of a page, per colour. */
function ends(p) {
  const out = new Map();
  for (let i = 0; i < p.colorIdx.length; i++) {
    const c = p.colors[p.colorIdx[i]];
    if (ignore.includes(c)) continue;
    let a = out.get(c);
    if (!a) out.set(c, (a = []));
    a.push(p.segs[i * 4], p.segs[i * 4 + 1], p.segs[i * 4 + 2], p.segs[i * 4 + 3]);
  }
  return out;
}

/** Least squares scale and offset over the line ends of the same colour that lie within tol of each other. */
function refine(ea, eb, f, tol) {
  const cell = 2;
  let n = 0, sa = 0, sb = 0, sax = 0, say = 0, sbx = 0, sby = 0, saa = 0, sab = 0, err = 0;
  for (const [c, A] of ea) {
    const B = eb.get(c);
    if (!B) continue;
    const grid = new Map();
    for (let i = 0; i < B.length; i += 2) {
      const k = Math.floor(B[i] / cell) * 100003 + Math.floor(B[i + 1] / cell);
      let g = grid.get(k);
      if (!g) grid.set(k, (g = []));
      g.push(i);
    }
    for (let i = 0; i < A.length; i += 2) {
      const x = f.r * A[i] + f.tx, y = f.r * A[i + 1] + f.ty;
      const gx = Math.floor(x / cell), gy = Math.floor(y / cell);
      let best = tol, bi = -1, second = Infinity;
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (const j of grid.get((gx + dx) * 100003 + gy + dy) ?? []) {
            const d = Math.hypot(B[j] - x, B[j + 1] - y);
            if (d < best) { second = best; best = d; bi = j; } else if (d > best + 1e-6 && d < second) second = d;
          }
      if (bi < 0 || second < best * 3 + 0.05) continue; // nothing near, or two different ends are about as near
      n++; err += best * best;
      sax += A[i]; say += A[i + 1]; sbx += B[bi]; sby += B[bi + 1];
      saa += A[i] * A[i] + A[i + 1] * A[i + 1];
      sab += A[i] * B[bi] + A[i + 1] * B[bi + 1];
    }
  }
  if (n < 50) return null;
  const r = (sab - (sax * sbx + say * sby) / n) / (saa - (sax * sax + say * say) / n);
  return { r, tx: (sbx - r * sax) / n, ty: (sby - r * say) / n, ends: n, rms: Math.sqrt(err / n) };
}

let failed = 0;
for (const sheet of config.sheets.filter((s) => s.from && s.fitTo)) {
  const src = path.resolve(root, sheet.from);
  const like = config.sheets.find((s) => s.id === sheet.fitTo);
  const a = await read(src), b = await read(path.resolve(root, like.pdf));
  let f = fromLabels(a, b);
  if (!f) { console.error(`! ${sheet.id}: too few shared labels to fit`); failed++; continue; }
  const labels = f.labels, ea = ends(a), eb = ends(b);
  let last = null;
  for (const tol of [0.8, 0.5, 0.3, 0.2, 0.15, 0.15, 0.15]) {
    const g = refine(ea, eb, f, tol);
    if (!g) break;
    f = last = g;
  }
  if (!last) { console.error(`! ${sheet.id}: the linework does not agree with the labels`); failed++; continue; }
  const px = (config.dpi ?? 200) / 72;
  console.log(`${sheet.id.padEnd(12)} onto ${like.id}: enlarged x${f.r.toFixed(5)}, ${labels} labels, ${last.ends} line ends agree to ${(last.rms * px).toFixed(2)} px`);
  if (dry) continue;
  // Enlarging the page would enlarge its pen widths too (a 0.7 pt line becomes 3 to 4 pt, far heavier than the
  // 1:150 sheets it is shown with). The widths are divided by the enlargement, so lines keep the thickness they
  // were plotted with. Only lines that are exactly "<number> w" are touched, which is how AutoCAD writes them.
  const from = await PDFDocument.load(fs.readFileSync(src));
  const srcPage = from.getPage(0);
  const contents = srcPage.node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => from.context.lookup(ref)) : [contents];
  let ops = '', pens = 0;
  for (const st of streams) {
    const raw = Buffer.from(st.contents);
    ops += (st.dict.get(PDFName.of('Filter')) ? zlib.inflateSync(raw) : raw).toString('latin1') + '\n';
  }
  ops = ops.replace(/^(\d*\.?\d+) w$/gm, (m, w) => (Number(w) ? (pens++, `${+(Number(w) / f.r).toFixed(4)} w`) : m));
  srcPage.node.set(PDFName.of('Contents'), from.context.register(from.context.flateStream(Buffer.from(ops, 'latin1'))));
  console.log(`             ${pens} pen widths kept at their plotted thickness`);
  const out = await PDFDocument.create();
  const emb = await out.embedPage(srcPage);
  const page = out.addPage([b.width, b.height]);
  page.drawPage(emb, { x: f.tx, y: b.height - (f.r * a.height + f.ty), xScale: f.r, yScale: f.r });
  out.setTitle(path.basename(src));
  const dst = path.resolve(root, sheet.pdf);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, await out.save());
}
process.exitCode = failed ? 1 : 0;