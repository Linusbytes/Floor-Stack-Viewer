// Offline step: renders each sheet in project.config.json to a Deep Zoom (DZI)
// tile pyramid under public/project/tiles/<sheetId>/ and writes
// public/project/project.json for the viewer.
//
// Usage:
//   node tools/build-tiles.mjs                 build sheets that are missing or stale
//   node tools/build-tiles.mjs --force         rebuild everything
//   node tools/build-tiles.mjs --only ID,ID    build just these sheets
//   node tools/build-tiles.mjs --config path   use another config file
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import sharp from 'sharp';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const configPath = path.resolve(root, opt('--config') ?? 'project.config.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const configDir = path.dirname(configPath);
const outDir = path.resolve(root, config.out ?? 'public/project'); // "out" in the config: another project folder (a private one, say)
const tilesDir = path.join(outDir, 'tiles');
const only = opt('--only')?.split(',').map((s) => s.trim());
const force = flag('--force');
const dpi = config.dpi ?? 200;
const tileSize = config.tileSize ?? 512;
const overlap = 1;

const pdfjsDir = path.join(root, 'node_modules', 'pdfjs-dist');
const asDirUrl = (p) => pathToFileURL(p).href + '/';

fs.mkdirSync(tilesDir, { recursive: true });

const docCache = new Map();
async function openPdf(file) {
  if (!docCache.has(file)) {
    const data = new Uint8Array(fs.readFileSync(file));
    const doc = await getDocument({
      data,
      verbosity: 0,
      standardFontDataUrl: asDirUrl(path.join(pdfjsDir, 'standard_fonts')),
      cMapUrl: asDirUrl(path.join(pdfjsDir, 'cmaps')),
      cMapPacked: true,
    }).promise;
    docCache.set(file, doc);
  }
  return docCache.get(file);
}

function stamp(pdfFile, sheet) {
  const st = fs.statSync(pdfFile);
  return { pdf: sheet.pdf, page: sheet.page ?? 1, dpi, tileSize, overlap, size: st.size, mtime: st.mtimeMs };
}

function resolveSheetPdf(relPdf) {
  const primary = path.resolve(configDir, relPdf);
  if (fs.existsSync(primary)) return primary;
  const copied = path.join(outDir, 'pdf', path.basename(relPdf));
  return fs.existsSync(copied) ? copied : primary;
}

const built = [];
const errors = [];

for (const sheet of config.sheets) {
  if (only && !only.includes(sheet.id)) {
    // keep metadata of sheets that were built earlier
    const metaFile = path.join(tilesDir, sheet.id, 'meta.json');
    if (fs.existsSync(metaFile)) built.push(JSON.parse(fs.readFileSync(metaFile, 'utf8')).sheet);
    continue;
  }
  const pdfFile = resolveSheetPdf(sheet.pdf);
  const sheetDir = path.join(tilesDir, sheet.id);
  const metaFile = path.join(sheetDir, 'meta.json');
  try {
    if (!fs.existsSync(pdfFile)) throw new Error(`PDF not found: ${pdfFile}`);
    const want = stamp(pdfFile, sheet);
    if (!force && fs.existsSync(metaFile)) {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      if (JSON.stringify(meta.stamp) === JSON.stringify(want)) {
        // level/set may be re-mapped without re-rendering
        built.push({ ...meta.sheet, level: sheet.level, set: sheet.set });
        console.log(`= ${sheet.id} up to date`);
        continue;
      }
    }

    const t0 = Date.now();
    const doc = await openPdf(pdfFile);
    const page = await doc.getPage(sheet.page ?? 1);
    const viewport = page.getViewport({ scale: dpi / 72 });
    const width = Math.round(viewport.width);
    const height = Math.round(viewport.height);
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    await page.render({ canvasContext: ctx, viewport, intent: 'print' }).promise;
    page.cleanup();
    const tRender = Date.now() - t0;

    const raw = canvas.data(); // RGBA
    fs.rmSync(sheetDir, { recursive: true, force: true });
    fs.mkdirSync(sheetDir, { recursive: true });
    const image = () =>
      sharp(raw, { raw: { width, height, channels: 4 }, limitInputPixels: false }).flatten({ background: '#ffffff' });

    await image()
      .webp({ lossless: true, effort: 4 })
      .tile({ size: tileSize, overlap, layout: 'dz' })
      .toFile(path.join(sheetDir, 'tiles'));
    await image().resize({ width: 1600 }).jpeg({ quality: 80 }).toFile(path.join(sheetDir, 'preview.jpg'));

    const info = {
      id: sheet.id,
      level: sheet.level,
      set: sheet.set,
      source: path.basename(pdfFile) + ((sheet.page ?? 1) > 1 ? `#${sheet.page}` : ''),
      width,
      height,
      tileSize,
      overlap,
      format: 'webp',
      maxLevel: Math.ceil(Math.log2(Math.max(width, height))),
      tiles: `tiles/${sheet.id}/tiles_files`,
    };
    fs.writeFileSync(metaFile, JSON.stringify({ stamp: want, sheet: info }, null, 2));
    built.push(info);
    console.log(`+ ${sheet.id}  ${width}x${height}px  render ${tRender} ms, total ${Date.now() - t0} ms`);
  } catch (err) {
    errors.push(`${sheet.id}: ${err.message}`);
    console.error(`! ${sheet.id}: ${err.message}`);
  }
}

for (const doc of docCache.values()) await doc.destroy();

// The viewer re-renders sheets from the PDF itself when zoomed in past the tile
// resolution, so the project folder carries a copy of each PDF.
const pdfDir = path.join(outDir, 'pdf');
fs.mkdirSync(pdfDir, { recursive: true });
const copied = new Map(); // source path -> file name in pdf/
for (const info of built) {
  const sheet = config.sheets.find((s) => s.id === info.id);
  const src = resolveSheetPdf(sheet.pdf);
  if (!fs.existsSync(src)) continue;
  if (!copied.has(src)) {
    let name = path.basename(src);
    if ([...copied.values()].includes(name)) name = `${info.id}_${name}`; // same file name in two folders
    const dst = path.join(pdfDir, name);
    if (path.resolve(src) !== path.resolve(dst)) {
      const st = fs.statSync(src);
      const have = fs.existsSync(dst) ? fs.statSync(dst) : null;
      if (!have || have.size !== st.size || have.mtimeMs < st.mtimeMs) {
        fs.copyFileSync(src, dst);
        console.log(`  pdf/${name} copied`);
      }
    }
    copied.set(src, name);
  }
  info.pdf = `pdf/${copied.get(src)}`;
  info.page = sheet.page ?? 1;
  if (sheet.rev) info.rev = String(sheet.rev);
  else delete info.rev;
}

const order = new Map(config.sheets.map((s, i) => [s.id, i]));
built.sort((a, b) => order.get(a.id) - order.get(b.id));

const project = {
  name: config.name,
  dpi,
  levels: config.levels,
  sets: config.sets,
  defaultSets: config.defaultSets ?? [config.sets[0].id],
  sheets: built,
};
fs.writeFileSync(path.join(outDir, 'project.json'), JSON.stringify(project, null, 2));
console.log(`\nproject.json written: ${built.length}/${config.sheets.length} sheets`);
if (errors.length) {
  console.error(`${errors.length} sheet(s) failed:\n  ${errors.join('\n  ')}`);
  process.exitCode = 1;
}
