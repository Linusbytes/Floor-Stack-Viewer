import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}
function get(port: number, url: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('serve: caching, 304 answers, gzip, and nothing stale', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fsv-serve-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  fs.mkdirSync(path.join(tmp, 'tools'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'tools', 'serve.mjs'), path.join(tmp, 'tools', 'serve.mjs'));
  fs.copyFileSync(path.join(repoRoot, 'tools', 'local-files.mjs'), path.join(tmp, 'tools', 'local-files.mjs'));
  const html = '<!doctype html><title>t</title>' + '<p>plan</p>'.repeat(200);
  const js = 'export const answer = 42;\n'.repeat(400);
  const pdf = Buffer.from('%PDF-1.7\n' + 'x'.repeat(5000));
  const tile = Buffer.from('RIFFxxxxWEBP' + 'y'.repeat(3000));
  fs.mkdirSync(path.join(tmp, 'dist', 'assets'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'dist', 'index.html'), html);
  fs.writeFileSync(path.join(tmp, 'dist', 'assets', 'index-Ab12Cd34.js'), js);
  const proj = path.join(tmp, 'public', 'project');
  fs.mkdirSync(path.join(proj, 'tiles', 'S1', 'tiles_files', '10'), { recursive: true });
  fs.mkdirSync(path.join(proj, 'pdf'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'project.json'), JSON.stringify({ name: 'Test', pad: 'z'.repeat(2000) }));
  fs.writeFileSync(path.join(proj, 'register.csv'), 'ID,Level,X,Y\n');
  fs.writeFileSync(path.join(proj, 'pdf', 'S1.pdf'), pdf);
  fs.writeFileSync(path.join(proj, 'tiles', 'S1', 'tiles_files', '10', '0_0.webp'), tile);

  const child = spawn(process.execPath, [path.join(tmp, 'tools', 'serve.mjs'), '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise<void>((resolve, reject) => {
      child.stdout.on('data', (d) => { if (String(d).includes('running at')) resolve(); });
      child.on('exit', (code) => reject(new Error(`server exited with ${code}`)));
      setTimeout(() => reject(new Error('server did not start')), 10000);
    });

    // the page: never stale (asked for each time), compressed for browsers that take gzip
    let r = await get(port, '/', { 'Accept-Encoding': 'gzip, deflate, br' });
    assert.equal(r.status, 200);
    assert.equal(r.headers['cache-control'], 'no-cache');
    assert.equal(r.headers['content-encoding'], 'gzip');
    assert.equal(r.headers.vary, 'Accept-Encoding');
    assert.equal(zlib.gunzipSync(r.body).toString(), html);
    assert.equal(Number(r.headers['content-length']), r.body.length);
    assert.ok(r.body.length < html.length / 2);

    // without gzip: the bytes as they are on disk
    r = await get(port, '/index.html');
    assert.equal(r.headers['content-encoding'], undefined);
    assert.equal(r.body.toString(), html);
    assert.equal(Number(r.headers['content-length']), html.length);

    // a hashed asset is kept by the browser
    r = await get(port, '/assets/index-Ab12Cd34.js', { 'Accept-Encoding': 'gzip' });
    assert.equal(r.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(r.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.equal(zlib.gunzipSync(r.body).toString(), js);
    // the compressed copy is reused, and is the same
    const again = await get(port, '/assets/index-Ab12Cd34.js', { 'Accept-Encoding': 'gzip' });
    assert.deepEqual(again.body, r.body);

    // a sheet PDF: asked for each time, 304 while it has not changed, not compressed
    r = await get(port, '/project/pdf/S1.pdf', { 'Accept-Encoding': 'gzip' });
    assert.equal(r.status, 200);
    assert.equal(r.headers['cache-control'], 'no-cache');
    assert.equal(r.headers['content-encoding'], undefined);
    assert.deepEqual(r.body, pdf);
    const tag = String(r.headers.etag);
    assert.match(tag, /^".+"$/);
    r = await get(port, '/project/pdf/S1.pdf', { 'If-None-Match': tag });
    assert.equal(r.status, 304);
    assert.equal(r.body.length, 0);
    r = await get(port, '/project/pdf/S1.pdf', { 'If-None-Match': `W/${tag}, "other"` });
    assert.equal(r.status, 304);
    // the file is replaced: the old tag no longer matches, the new content is sent
    const pdf2 = Buffer.from('%PDF-1.7\nrevised ' + 'x'.repeat(6000));
    fs.writeFileSync(path.join(proj, 'pdf', 'S1.pdf'), pdf2);
    r = await get(port, '/project/pdf/S1.pdf', { 'If-None-Match': tag });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, pdf2);
    assert.notEqual(r.headers.etag, tag);

    // a project file that changes is never served from an old compressed copy
    r = await get(port, '/project/project.json', { 'Accept-Encoding': 'gzip' });
    assert.equal(r.headers['cache-control'], 'no-cache');
    assert.equal(JSON.parse(zlib.gunzipSync(r.body).toString()).name, 'Test');
    fs.writeFileSync(path.join(proj, 'project.json'), JSON.stringify({ name: 'Changed', pad: 'q'.repeat(2500) }));
    r = await get(port, '/project/project.json', { 'Accept-Encoding': 'gzip' });
    assert.equal(JSON.parse(zlib.gunzipSync(r.body).toString()).name, 'Changed');

    // small files are not worth compressing
    r = await get(port, '/project/register.csv', { 'Accept-Encoding': 'gzip' });
    assert.equal(r.headers['content-encoding'], undefined);
    assert.equal(r.body.toString(), 'ID,Level,X,Y\n');

    // tiles: a day, as before, and not compressed
    r = await get(port, '/project/tiles/S1/tiles_files/10/0_0.webp', { 'Accept-Encoding': 'gzip' });
    assert.equal(r.headers['cache-control'], 'public, max-age=86400');
    assert.equal(r.headers['content-type'], 'image/webp');
    assert.equal(r.headers['content-encoding'], undefined);
    assert.deepEqual(r.body, tile);

    // HEAD, missing files, and paths that try to leave the folder
    r = await get(port, '/assets/index-Ab12Cd34.js', { 'Accept-Encoding': 'gzip' }, 'HEAD');
    assert.equal(r.status, 200);
    assert.equal(r.body.length, 0);
    assert.equal((await get(port, '/project/notes.json')).status, 404);
    assert.equal((await get(port, '/assets/missing.js')).status, 404);
    assert.notEqual((await get(port, '/project/%2e%2e/%2e%2e/tools/serve.mjs')).status, 200);
    assert.notEqual((await get(port, '/..%5c..%5ctools%5cserve.mjs')).status, 200);
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
