// Inspects PDFs listed in project.config.json: page count, dimensions, scale text, and top stroke colours.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPdf, readPage } from './lib/vector.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = path.resolve(root, 'project.config.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const configDir = path.dirname(configPath);

for (const sheet of config.sheets) {
  const doc = await openPdf(path.resolve(configDir, sheet.pdf));
  const p = await readPage(doc, sheet.page ?? 1, { withText: true });
  const counts = new Map();
  for (let i = 0; i < p.colorIdx.length; i++) {
    const c = p.colors[p.colorIdx[i]];
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([c, n]) => `${c}:${n}`)
    .join(' ');
  const scaleTxt = p.texts.find((t) => /SCALE\s*1\s*:\s*\d+/i.test(t.str))?.str ?? 'n/a';
  console.log(`${sheet.id.padEnd(12)}  ${doc.numPages}p  ${p.width.toFixed(1)}x${p.height.toFixed(1)}pt  ${scaleTxt.padEnd(12)}  segs=${p.colorIdx.length}  ${top}`);
  await doc.destroy();
}
