// Zero-dependency static server for the built viewer.
// Serves dist/ and maps /project/* to public/project/ so tiles are not copied.
// Usage: node tools/serve.mjs [--port 4173] [--host 127.0.0.1] [--open]
//   --dist <path>  use a separate viewer build, e.g. a local preview
//   --sample-only  do not expose the private /mine/ project
//   --host 0.0.0.0 lets other machines on the network open the viewer (default: this machine only).
//   --no-project   the viewer starts empty (bring your own drawings); public/project is then only the
//                  tutorial's sample, at /sample/*. Without it the project opens at start, as before.
//
// Caching (docs/performance-report.md, fixes 2 and 3). Nothing here lets a browser show a stale file:
//   /assets/*   Vite puts a hash of the content in each name, so a name never changes meaning: kept for a year.
//   tiles       kept for a day, as before.
//   the rest    (index.html, project files, sheet PDFs, text index) "no-cache": the browser may keep its copy
//               but must ask each time; an unchanged file is answered with 304 and no body.
// Text files (JS, CSS, JSON, HTML, CSV, SVG) are sent gzip-compressed to browsers that accept it.
import { exec } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { handleLocalFiles } from './local-files.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const project = path.join(root, 'public', 'project');
const mine = path.join(root, 'public', 'mine'); // a private project on this computer only (git-ignored)
const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const dist = arg('--dist') ? path.resolve(arg('--dist')) : path.join(root, 'dist');
const port = Number(arg('--port')) || 4173;
const host = arg('--host') || '127.0.0.1';
const noProject = args.includes('--no-project');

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
// worth compressing: text. Tiles, pictures and PDFs are compressed already.
const TEXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.csv', '.svg', '.dzi']);
const MIN_GZIP = 1024;

// compressed copies, by file and version, so a file is compressed once and not on every request
const GZ_BUDGET = 64 * 1024 * 1024;
const gz = new Map(); // file -> { tag, buf }
let gzBytes = 0;
const compressing = new Map();
function gzipped(file, tag, done) {
  const hit = gz.get(file);
  if (hit && hit.tag === tag) {
    gz.delete(file); // most recently used last
    gz.set(file, hit);
    done(null, hit.buf);
    return;
  }
  const key = JSON.stringify([file, tag]);
  const waiting = compressing.get(key);
  if (waiting) return waiting.push(done);
  compressing.set(key, [done]);
  const finish = (err, buf) => {
    const clients = compressing.get(key);
    compressing.delete(key);
    for (const client of clients) client(err, buf);
  };
  fs.readFile(file, (err, data) => {
    if (err) return finish(err);
    zlib.gzip(data, { level: 6 }, (e, buf) => {
      if (e) return finish(e);
      gzBytes -= gz.get(file)?.buf.length ?? 0;
      gz.set(file, { tag, buf });
      gzBytes += buf.length;
      for (const [k, v] of gz) {
        if (gzBytes <= GZ_BUDGET || k === file) break;
        gz.delete(k);
        gzBytes -= v.buf.length;
      }
      finish(null, buf);
    });
  });
}

if (!fs.existsSync(path.join(dist, 'index.html'))) {
  console.error('dist/index.html not found. Run "npm run build" first.');
  process.exit(1);
}

const server = http.createServer((req, res) => {
  if (handleLocalFiles(req, res)) return; // where added drawings are on this computer
  let rel;
  try {
    rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (rel.endsWith('/')) rel += 'index.html';
  // the project folder is also the tutorial's sample (/sample/*); with --no-project it is only that, and the
  // viewer starts empty, as it does for someone who brings their own drawings
  const prefix = rel.startsWith('/project/') ? '/project' : rel.startsWith('/sample/') ? '/sample' : rel.startsWith('/mine/') ? '/mine' : '';
  if ((prefix === '/project' && noProject) || (prefix === '/mine' && args.includes('--sample-only'))) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    return;
  }
  const inProject = prefix !== '';
  const base = prefix === '/mine' ? mine : inProject ? project : dist;
  const file = path.join(base, inProject ? rel.slice(prefix.length) : rel);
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
    const ext = path.extname(file).toLowerCase();
    const isTile = file.includes(`${path.sep}tiles${path.sep}`);
    const isAsset = !inProject && rel.startsWith('/assets/');
    // the version of the file: changes whenever the file is written again
    const tag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
    const headers = {
      'Content-Type': TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control': isAsset ? 'public, max-age=31536000, immutable' : isTile ? 'public, max-age=86400' : 'no-cache',
      ETag: tag,
      'Last-Modified': st.mtime.toUTCString(),
    };
    // --no-project: the page carries the mark that the viewer has no project of its own (as build-pages --sample writes it)
    if (noProject && !inProject && rel === '/index.html') {
      fs.readFile(file, 'utf8', (e, html) => {
        if (res.destroyed || res.writableEnded) return;
        if (e) return void res.writeHead(500).end();
        const body = Buffer.from(html.replace(/<head>/i, '<head>\n    <meta name="fsv-mode" content="app" />'));
        res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-cache', 'Content-Length': body.length });
        res.end(req.method === 'HEAD' ? undefined : body);
      });
      return;
    }
    const compress = TEXT.has(ext) && st.size >= MIN_GZIP;
    if (compress) headers.Vary = 'Accept-Encoding';
    // the browser has this very version: no body
    const given = req.headers['if-none-match'];
    if (given && given.split(',').some((t) => t.trim().replace(/^W\//, '') === tag)) {
      res.writeHead(304, headers).end();
      return;
    }
    if (compress && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      gzipped(file, tag, (e, buf) => {
        if (res.destroyed || res.writableEnded) return;
        if (e) {
          res.writeHead(500).end();
          return;
        }
        res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': buf.length });
        res.end(req.method === 'HEAD' ? undefined : buf);
      });
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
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

server.listen(port, host, () => {
  const url = `http://127.0.0.1:${port}/`;
  console.log(`Linus - Floor Stack Viewer running at ${url}` + (host === '127.0.0.1' ? '' : ` (listening on ${host}: other machines can open it at this machine's address)`) + '\nPress Ctrl+C to stop.');
  if (args.includes('--open')) exec(`start "" "${url}"`);
});
