import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptSrc = fs.readFileSync(path.join(repoRoot, 'tools', 'build-pages.mjs'), 'utf8');

test('build-pages: copies public/project to dist/project, writes .nojekyll, and enforces exact-case paths', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fsv-pages-'));
  try {
    fs.mkdirSync(path.join(tmp, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'tools', 'build-pages.mjs'), scriptSrc);
    fs.mkdirSync(path.join(tmp, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'dist', 'index.html'), '<!doctype html>');

    const pub = path.join(tmp, 'public', 'project');
    fs.mkdirSync(path.join(pub, 'tiles', 'S1', 'tiles_files', '10'), { recursive: true });
    fs.mkdirSync(path.join(pub, 'pdf'), { recursive: true });
    fs.writeFileSync(path.join(pub, 'tiles', 'S1', 'preview.jpg'), 'jpg');
    fs.writeFileSync(path.join(pub, 'tiles', 'S1', 'tiles_files', '10', '0_0.webp'), 'webp');
    fs.writeFileSync(path.join(pub, 'pdf', 'S1.pdf'), '%PDF');
    fs.writeFileSync(path.join(pub, 'alignment.json'), '{}');
    fs.writeFileSync(path.join(pub, 'register.csv'), 'ID,Level,X,Y\n');
    const makeProj = (pdfName: string) => ({
      name: 'Test',
      dpi: 200,
      levels: ['L1'],
      sets: [{ id: 'A', name: 'A' }],
      defaultSets: ['A'],
      sheets: [
        {
          id: 'S1',
          level: 'L1',
          set: 'A',
          source: 'S1.pdf',
          width: 1000,
          height: 800,
          tileSize: 512,
          overlap: 1,
          format: 'webp',
          maxLevel: 10,
          tiles: 'tiles/S1/tiles_files',
          pdf: `pdf/${pdfName}`,
          page: 1,
        },
      ],
    });
    fs.writeFileSync(path.join(pub, 'project.json'), JSON.stringify(makeProj('S1.pdf')));

    // Happy path
    const ok = spawnSync(process.execPath, [path.join(tmp, 'tools', 'build-pages.mjs')], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.ok(fs.existsSync(path.join(tmp, 'dist', '.nojekyll')));
    assert.ok(fs.existsSync(path.join(tmp, 'dist', 'project', 'tiles', 'S1', 'tiles_files', '10', '0_0.webp')));
    assert.ok(fs.existsSync(path.join(tmp, 'dist', 'project', 'pdf', 'S1.pdf')));

    // Wrong case (s1.pdf vs S1.pdf) must fail even on case-insensitive Windows so Linux GitHub Pages never breaks
    fs.writeFileSync(path.join(pub, 'project.json'), JSON.stringify(makeProj('s1.pdf')));
    const bad = spawnSync(process.execPath, [path.join(tmp, 'tools', 'build-pages.mjs')], { encoding: 'utf8' });
    assert.notEqual(bad.status, 0, 'Expected wrong-case filename to fail validation');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
