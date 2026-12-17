// Generates the test data. Everything goes to perf/data/ (not in git, not served by the app); run again any time.
//   node --max-old-space-size=4096 perf/gen-data.mjs [lists] [uploads] [big]      (no argument = all three)
//
//   lists     data/files.json: every tile, PDF and text file of the project (for k6/volume.js)
//   uploads   data/uploads/: files a user might add in the browser, from realistic to the largest the app takes
//               one vector sheet PDF (as issued), the 16 sheet PDFs of the project (a whole set at once),
//               a 10-page and an 80-page binder (80 = the app's page limit),
//               scans of a sheet: PNG at 200 dpi, PNG 8192 px (the app's image limit), JPEG 13244 px
//               (A1 at 400 dpi, above the limit), and that JPEG wrapped in a PDF as scanners do
//   big       data/bigproject/: a copy of the built app, serve.mjs and the project with every sheet set
//             repeated five times (80 sheets, 15 000 tiles), plus the binder and scan PDFs in its pdf folder
import { cpSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, '..');
const proj = join(app, 'public', 'project');
const data = join(here, 'data');
const up = join(data, 'uploads');
const what = process.argv.slice(2).length ? process.argv.slice(2) : ['lists', 'uploads', 'big'];
const project = JSON.parse(readFileSync(join(proj, 'project.json'), 'utf8'));
const mb = (f) => (statSync(f).size / 1048576).toFixed(1) + ' MB';
mkdirSync(up, { recursive: true });

function walk(dir, rel = '') {
  return readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(dir, `${rel}${e.name}/`) : [`${rel}${e.name}`]));
}

if (what.includes('lists')) {
  const tiles = walk(join(proj, 'tiles')).filter((f) => /\.(webp|png|jpg)$/.test(f) && f.includes('_files/')).map((f) => `/project/tiles/${f}`);
  const pdfs = readdirSync(join(proj, 'pdf')).filter((f) => f.endsWith('.pdf')).map((f) => `/project/pdf/${f}`);
  const text = existsSync(join(proj, 'text')) ? readdirSync(join(proj, 'text')).map((f) => `/project/text/${f}`) : [];
  writeFileSync(join(data, 'files.json'), JSON.stringify({ tiles, pdfs, text }));
  console.log(`lists: ${tiles.length} tiles, ${pdfs.length} PDFs, ${text.length} text files`);
}

if (what.includes('uploads')) {
  const { PDFDocument } = await import('pdf-lib');
  const sharp = (await import('sharp')).default;
  const pdfOf = (id) => join(proj, project.sheets.find((s) => s.id === id).pdf);

  // 1. one sheet as issued, and the whole set
  copyFileSync(pdfOf('ACMV03_01'), join(up, 'PERF_single_ACMV03_01.pdf'));
  const setDir = join(up, 'set16');
  mkdirSync(setDir, { recursive: true });
  for (const s of project.sheets) copyFileSync(join(proj, s.pdf), join(setDir, `PERF_${s.id}.pdf`));
  console.log('uploads: single sheet', mb(join(up, 'PERF_single_ACMV03_01.pdf')), '+ set of', project.sheets.length);

  // 2. binders
  const binder = async (name, ids) => {
    const out = await PDFDocument.create();
    const cache = new Map();
    for (const id of ids) {
      if (!cache.has(id)) cache.set(id, await PDFDocument.load(readFileSync(pdfOf(id))));
      const [page] = await out.copyPages(cache.get(id), [0]);
      out.addPage(page);
    }
    writeFileSync(join(up, name), await out.save({ useObjectStreams: false }));
    console.log(`uploads: ${name} ${ids.length} pages`, mb(join(up, name)));
  };
  const ac = project.sheets.filter((s) => s.set === 'AC').map((s) => s.id);
  await binder('PERF_binder10.pdf', [...ac, project.sheets.find((s) => s.set !== 'AC').id]);
  const all = project.sheets.map((s) => s.id);
  await binder('PERF_binder80.pdf', Array.from({ length: 80 }, (_, i) => all[i % all.length]));

  // 3. scans: the full-resolution picture of one sheet, put together from its top-level tiles
  const sh = project.sheets.find((s) => s.id === 'ACMV04_01');
  const dir = join(proj, sh.tiles, String(sh.maxLevel));
  const parts = readdirSync(dir).map((f) => {
    const [c, r] = f.split('.')[0].split('_').map(Number);
    return { input: join(dir, f), left: Math.max(0, c * sh.tileSize - sh.overlap), top: Math.max(0, r * sh.tileSize - sh.overlap) };
  });
  const full = await sharp({ create: { width: sh.width, height: sh.height, channels: 3, background: '#ffffff' } }).composite(parts).png().toBuffer();
  await sharp(full).png({ compressionLevel: 6 }).toFile(join(up, 'PERF_L4_scan_200dpi.png'));
  console.log('uploads: scan PNG', `${sh.width} px`, mb(join(up, 'PERF_L4_scan_200dpi.png')));
  await sharp(full).resize({ width: 8192 }).png({ compressionLevel: 6 }).toFile(join(up, 'PERF_L5_scan_8192.png'));
  console.log('uploads: scan PNG 8192 px', mb(join(up, 'PERF_L5_scan_8192.png')));
  // A1 at 400 dpi with paper grain, a degree askew, as a flatbed gives it
  const W = sh.width * 2, H = sh.height * 2;
  const grain = await sharp({ create: { width: W, height: H, channels: 3, background: '#f2f0ea', noise: { type: 'gaussian', mean: 236, sigma: 9 } } }).png({ compressionLevel: 1 }).toBuffer();
  const big = await sharp(full, { limitInputPixels: false }).resize({ width: W, height: H, kernel: 'cubic' }).rotate(0.8, { background: '#ffffff' }).resize({ width: W, height: H, fit: 'cover' }).toBuffer();
  await sharp(big, { limitInputPixels: false }).composite([{ input: grain, blend: 'multiply' }]).jpeg({ quality: 92 }).toFile(join(up, 'PERF_L6_scan_13244.jpg'));
  console.log(`uploads: scan JPEG ${W} x ${H} px`, mb(join(up, 'PERF_L6_scan_13244.jpg')));
  const scan = await PDFDocument.create();
  const jpg = await scan.embedJpg(readFileSync(join(up, 'PERF_L6_scan_13244.jpg')));
  const page = scan.addPage([2384, 1684]); // A1 landscape in points
  page.drawImage(jpg, { x: 0, y: 0, width: 2384, height: 1684 });
  writeFileSync(join(up, 'PERF_L7_scan.pdf'), await scan.save());
  console.log('uploads: scan PDF', mb(join(up, 'PERF_L7_scan.pdf')));
}

if (what.includes('big')) {
  const big = join(data, 'bigproject');
  rmSync(big, { recursive: true, force: true });
  mkdirSync(join(big, 'tools'), { recursive: true });
  copyFileSync(join(app, 'tools', 'serve.mjs'), join(big, 'tools', 'serve.mjs')); // the same server, byte for byte
  copyFileSync(join(app, 'tools', 'local-files.mjs'), join(big, 'tools', 'local-files.mjs')); // which it imports
  cpSync(join(app, 'dist'), join(big, 'dist'), { recursive: true });
  const bp = join(big, 'public', 'project');
  cpSync(proj, bp, { recursive: true });
  const p = structuredClone(project);
  const align = JSON.parse(readFileSync(join(proj, 'alignment.json'), 'utf8'));
  for (let k = 2; k <= 5; k++) {
    for (const set of project.sets) p.sets.push({ ...set, id: `${set.id}${k}`, name: `${set.name} copy ${k}` });
    for (const s of project.sheets) {
      const id = `${s.id}_C${k}`;
      cpSync(join(proj, 'tiles', s.id), join(bp, 'tiles', id), { recursive: true });
      const pdf = s.pdf.replace(/\.pdf$/, `_C${k}.pdf`);
      copyFileSync(join(proj, s.pdf), join(bp, pdf));
      if (existsSync(join(proj, 'text', `${s.id}.json`))) copyFileSync(join(proj, 'text', `${s.id}.json`), join(bp, 'text', `${id}.json`));
      p.sheets.push({ ...s, id, set: `${s.set}${k}`, tiles: `tiles/${id}/tiles_files`, pdf, source: s.source.replace(/\.pdf$/, `_C${k}.pdf`) });
      if (align.sheets[s.id]) align.sheets[id] = align.sheets[s.id];
    }
  }
  writeFileSync(join(bp, 'project.json'), JSON.stringify(p, null, 1));
  writeFileSync(join(bp, 'alignment.json'), JSON.stringify(align, null, 1));
  const bigFiles = [];
  for (const f of ['PERF_binder80.pdf', 'PERF_L7_scan.pdf']) {
    if (!existsSync(join(up, f))) { console.log(`big: ${f} is missing (run "uploads" first)`); continue; }
    copyFileSync(join(up, f), join(bp, 'pdf', f));
    bigFiles.push(`/project/pdf/${f}`);
  }
  writeFileSync(join(data, 'bigfiles.json'), JSON.stringify({ files: bigFiles }));
  console.log(`big: ${p.sheets.length} sheets in ${p.sets.length} sets, ${walk(join(bp, 'tiles')).length} tile files, large files: ${bigFiles.join(', ')}`);
}
