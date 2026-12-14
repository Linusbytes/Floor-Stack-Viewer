// Benchmark data for tools/bench-align.mjs: the linework and labels of real sheets, read once with pdf.js and
// cached as plain files in a temp folder (never next to the drawings themselves, which are only read).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { PDFArray, PDFDocument, PDFName } from 'pdf-lib';
import { openPdf, readPage } from './lib/vector.mjs';

export const cacheDir = (dir) => {
  const d = dir ?? path.join(os.tmpdir(), 'fsv-bench-cache');
  fs.mkdirSync(d, { recursive: true });
  return d;
};

/** Linework (sheet px at dpi) and the page's text labels with their positions, cached by file path and mtime. */
export async function sheetData(file, dpi, dir) {
  const st = fs.statSync(file);
  const tag = Buffer.from(`${path.resolve(file)}|${st.size}|${st.mtimeMs}|${dpi}`).toString('base64url').slice(-60);
  const base = path.join(cacheDir(dir), tag);
  if (fs.existsSync(base + '.json')) {
    const meta = JSON.parse(fs.readFileSync(base + '.json', 'utf8'));
    const buf = fs.readFileSync(base + '.bin');
    const segs = new Float64Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + meta.nSeg * 32));
    const ci = new Uint32Array(buf.buffer.slice(buf.byteOffset + meta.nSeg * 32, buf.byteOffset + meta.nSeg * 36));
    return { ...meta, segs, colorIdx: ci, labels: { strs: meta.labelStrs, xy: Float64Array.from(meta.labelXY) } };
  }
  const doc = await openPdf(file);
  const p = await readPage(doc, 1, { withText: true });
  await doc.destroy();
  const unit = dpi / 72;
  const segs = p.segs.map((v) => v * unit);
  const meta = {
    file: path.resolve(file),
    width: Math.round(p.width * unit),
    height: Math.round(p.height * unit),
    unit,
    colors: p.colors,
    nSeg: segs.length / 4,
    texts: p.texts.map((t) => t.str),
    labelStrs: p.texts.map((t) => t.str),
    labelXY: p.texts.flatMap((t) => [t.x * unit, t.y * unit]),
  };
  fs.writeFileSync(base + '.bin', Buffer.concat([Buffer.from(segs.buffer), Buffer.from(Uint32Array.from(p.colorIdx).buffer)]));
  fs.writeFileSync(base + '.json', JSON.stringify(meta));
  return sheetData(file, dpi, dir);
}

/**
 * The placement tools/place-layouts.mjs gave a fit-to-page original inside its re-plotted sheet, from the
 * matrices (cm) in front of the one embedded page: original sheet px -> re-plotted sheet px (top-left origin).
 */
export async function embedPlacement(placedFile, originalFile, dpi) {
  const doc = await PDFDocument.load(fs.readFileSync(placedFile));
  const pg = doc.getPage(0);
  const c = pg.node.Contents();
  const sts = c instanceof PDFArray ? c.asArray().map((r) => doc.context.lookup(r)) : [c];
  let ops = '';
  for (const s of sts) {
    const raw = Buffer.from(s.contents);
    ops += (s.dict.get(PDFName.of('Filter')) ? zlib.inflateSync(raw) : raw).toString('latin1') + '\n';
  }
  const upTo = ops.indexOf(' Do');
  const head = upTo > 0 ? ops.slice(0, upTo) : ops;
  const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
  let M = [1, 0, 0, 1, 0, 0];
  for (const m of head.matchAll(/(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+cm/g)) M = mul(M, m.slice(1, 7).map(Number));
  const orig = await PDFDocument.load(fs.readFileSync(originalFile));
  const op = orig.getPage(0);
  const mb = op.getMediaBox();
  const Ha = op.getSize().height, Hb = pg.getSize().height;
  // original top-left pt -> its PDF space (y up, media box origin) -> placed PDF space -> placed top-left pt
  const pt = mul([1, 0, 0, -1, 0, Hb], mul(M, [1, 0, 0, -1, mb.x, mb.y + Ha]));
  const u = dpi / 72;
  return [pt[0], pt[1], pt[2], pt[3], pt[4] * u, pt[5] * u];
}