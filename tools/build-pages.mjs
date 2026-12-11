// Assembles a complete static-host / GitHub Pages bundle in dist/:
//   1. Verifies dist/index.html (from `npm run build`) and public/project/project.json exist
//   2. Copies public/project/ -> dist/project/
//   3. Writes dist/.nojekyll so GitHub Pages skips Jekyll processing
//   4. Validates exact-case existence of every sheet's tiles, preview.jpg and PDF
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const srcProject = path.join(root, 'public', 'project');
// --sample: the project is published as the tutorial's sample (dist/sample/) and not as the project that opens
// at start, so the hosted viewer starts empty and anyone can bring their own drawings.
const asSample = process.argv.includes('--sample');
const folder = asSample ? 'sample' : 'project';
const dstProject = path.join(dist, folder);
fs.rmSync(path.join(dist, asSample ? 'project' : 'sample'), { recursive: true, force: true }); // not both

if (!fs.existsSync(path.join(dist, 'index.html'))) {
  console.error('Error: dist/index.html is missing. Run "npm run build" first.');
  process.exit(1);
}
if (!fs.existsSync(path.join(srcProject, 'project.json'))) {
  console.error('Error: public/project/project.json is missing. Run "npm run tiles" first.');
  process.exit(1);
}

console.log(`Copying public/project -> dist/${folder} ...`);
fs.rmSync(dstProject, { recursive: true, force: true });
fs.cpSync(srcProject, dstProject, { recursive: true });
fs.writeFileSync(path.join(dist, '.nojekyll'), '');
// the page says that the viewer has no project of its own, so it asks the server for none (src/tutorial/entry.ts appMode)
{
  const page = path.join(dist, 'index.html');
  const html = fs.readFileSync(page, 'utf8').replace(/\s*<meta name="fsv-mode"[^>]*>/, '');
  fs.writeFileSync(page, asSample ? html.replace(/<head>/i, '<head>\n    <meta name="fsv-mode" content="app" />') : html);
}

// Exact-case path verifier (GitHub Pages serves from case-sensitive Linux)
const dirCache = new Map();
function existsExactCase(baseDir, relPath) {
  const parts = relPath.split('/').filter(Boolean);
  let cur = baseDir;
  for (const part of parts) {
    let entries = dirCache.get(cur);
    if (!entries) {
      if (!fs.existsSync(cur) || !fs.statSync(cur).isDirectory()) return false;
      entries = new Set(fs.readdirSync(cur));
      dirCache.set(cur, entries);
    }
    if (!entries.has(part)) return false;
    cur = path.join(cur, part);
  }
  return true;
}

const proj = JSON.parse(fs.readFileSync(path.join(dstProject, 'project.json'), 'utf8'));
const missing = [];
for (const f of ['project.json', 'alignment.json', 'register.csv']) {
  if (!existsExactCase(dstProject, f)) missing.push(f);
}
for (const s of proj.sheets ?? []) {
  if (!existsExactCase(dstProject, s.tiles)) missing.push(`${s.id}: ${s.tiles}`);
  const preview = s.tiles.replace(/[^/]+\/?$/, 'preview.jpg');
  if (!existsExactCase(dstProject, preview)) missing.push(`${s.id}: ${preview}`);
  const topTile = `${s.tiles}/${s.maxLevel}/0_0.${s.format}`;
  if (!existsExactCase(dstProject, topTile)) missing.push(`${s.id}: ${topTile}`);
  if (s.pdf && !existsExactCase(dstProject, s.pdf)) missing.push(`${s.id}: ${s.pdf}`);
}

if (missing.length) {
  console.error(`Static bundle check failed (${missing.length} missing or wrong-case path(s)):\n  ${missing.join('\n  ')}`);
  process.exit(1);
}

console.log(`Static Pages bundle ready in dist/ (${proj.sheets.length} sheets verified in dist/${folder}, .nojekyll written).` + (asSample ? ' The viewer starts empty; the sheets are the tutorial sample.' : ''));
