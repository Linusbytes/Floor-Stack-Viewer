// Offline step: extracts the searchable text of every sheet - the PDF text layer
// and the contents of every annotation (including AutoCAD SHX text stored as
// Square annotations) - to public/project/text/<sheetId>.json, in sheet px.
//
// Usage:
//   node tools/build-text.mjs           rebuild sheets whose PDF is newer than the index
//   node tools/build-text.mjs --force   rebuild everything
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfgArg = process.argv.indexOf('--config');
const cfg = JSON.parse(fs.readFileSync(path.resolve(root, cfgArg >= 0 ? process.argv[cfgArg + 1] : 'project.config.json'), 'utf8'));
const outDir = path.resolve(root, cfg.out ?? 'public/project');
const textDir = path.join(outDir, 'text');
const force = process.argv.includes('--force');
const pdfjsDir = path.join(root, 'node_modules', 'pdfjs-dist');
const asDirUrl = (p) => pathToFileURL(p).href + '/';

const project = JSON.parse(fs.readFileSync(path.join(outDir, 'project.json'), 'utf8'));
const dpi = project.dpi ?? 200;
fs.mkdirSync(textDir, { recursive: true });

/** AutoCAD control codes in SHX text: %%c diameter, %%d degree, %%p plus/minus, %%u / %%o underline / overline toggles. */
export function decodeShx(s) {
  return s
    .replace(/%%[cC]/g, 'Ø')
    .replace(/%%[dD]/g, '°')
    .replace(/%%[pP]/g, '±')
    .replace(/%%[uUoO]/g, '')
    .replace(/%%%/g, '%')
    .replace(/\s+/g, ' ')
    .trim();
}

const xf = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const r1 = (v) => Math.round(v * 10) / 10;

function boxOf(vt, corners) {
  const pts = corners.map(([x, y]) => xf(vt, x, y));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [r1(Math.min(...xs)), r1(Math.min(...ys)), r1(Math.max(...xs)), r1(Math.max(...ys))];
}

let total = 0;
for (const sheet of project.sheets) {
  const out = path.join(textDir, `${sheet.id}.json`);
  const pdfFile = path.join(outDir, sheet.pdf ?? '');
  if (!sheet.pdf || !fs.existsSync(pdfFile)) {
    console.error(`! ${sheet.id}: PDF not found`);
    process.exitCode = 1;
    continue;
  }
  if (!force && fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(pdfFile).mtimeMs) {
    console.log(`= ${sheet.id} up to date`);
    continue;
  }
  const doc = await getDocument({
    data: new Uint8Array(fs.readFileSync(pdfFile)),
    verbosity: 0,
    standardFontDataUrl: asDirUrl(path.join(pdfjsDir, 'standard_fonts')),
    cMapUrl: asDirUrl(path.join(pdfjsDir, 'cmaps')),
    cMapPacked: true,
  }).promise;
  const page = await doc.getPage(sheet.page ?? 1);
  const vt = page.getViewport({ scale: dpi / 72 }).transform;
  const items = [];
  const tc = await page.getTextContent();
  for (const it of tc.items) {
    if (typeof it.str !== 'string') continue;
    const s = decodeShx(it.str);
    if (!s) continue;
    const [a, b, c, d, e, f] = it.transform;
    // direction of the baseline and of "up" for this run; CAD text is often rotated
    const sx = Math.hypot(a, b) || 1;
    const sy = Math.hypot(c, d) || 1;
    const w = it.width || 0;
    const h = it.height || sy;
    const ux = [a / sx, b / sx];
    const uy = [c / sy, d / sy];
    const corners = [
      [e, f],
      [e + ux[0] * w, f + ux[1] * w],
      [e + uy[0] * h, f + uy[1] * h],
      [e + ux[0] * w + uy[0] * h, f + ux[1] * w + uy[1] * h],
    ];
    items.push([s, ...boxOf(vt, corners), 0]);
  }
  const annots = await page.getAnnotations();
  let nAnn = 0;
  for (const an of annots) {
    const raw = an.contentsObj?.str ?? an.contents ?? '';
    const s = decodeShx(String(raw));
    if (!s || !an.rect) continue;
    const [x0, y0, x1, y1] = an.rect;
    items.push([s, ...boxOf(vt, [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]), 1]);
    nAnn++;
  }
  page.cleanup();
  await doc.destroy();
  fs.writeFileSync(out, JSON.stringify({ v: 1, sheet: sheet.id, items }));
  total += items.length;
  console.log(`+ ${sheet.id}  text ${items.length - nAnn}  annotations ${nAnn}`);
}
console.log(`text index: ${total} items written`);
