// Zero-dependency static server for the built viewer.
// Serves dist/ and maps /project/* to public/project/ so tiles are not copied.
// Usage: node tools/serve.mjs [--port 4173] [--open]
import { exec } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const project = path.join(root, 'public', 'project');
const args = process.argv.slice(2);
const port = Number(args[args.indexOf('--port') + 1]) || 4173;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.dzi': 'application/xml',
};

if (!fs.existsSync(path.join(dist, 'index.html'))) {
  console.error('dist/index.html not found. Run "npm run build" first.');
  process.exit(1);
}

const server = http.createServer((req, res) => {
  let rel;
  try {
    rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (rel.endsWith('/')) rel += 'index.html';
  const inProject = rel.startsWith('/project/');
  const base = inProject ? project : dist;
  const file = path.join(base, inProject ? rel.slice('/project'.length) : rel);
  if (!file.startsWith(base + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  fs.stat(file, (err, st) => {
    if (res.destroyed || res.writableEnded) return;
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    const isTile = file.includes(`${path.sep}tiles${path.sep}`);
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': st.size,
      // tiles never change for a given build; project files and the app must always be fresh
      'Cache-Control': isTile ? 'public, max-age=86400' : 'no-store',
    });
    if (req.method === 'HEAD') res.end();
    // pipeline closes the file when the browser disconnects or the read fails,
    // so no handle is left open (an open handle blocks rebuilding on a network share)
    else pipeline(fs.createReadStream(file), res, () => {});
  });
});

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${port} is already in use (is the viewer already running?).` : err.message);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${port}/`;
  console.log(`Floor Stack Viewer running at ${url}\nPress Ctrl+C to stop.`);
  if (args.includes('--open')) exec(`start "" "${url}"`);
});
