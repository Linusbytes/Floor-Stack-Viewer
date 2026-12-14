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

// ---- service worker (dist/sw.js), registered by src/main.ts in a production build.
// GitHub Pages sends every file with max-age=600 and replaces the whole site on a deploy, so a page left open across
// a deploy asks for hashed files that are gone, and a flaky connection fails the start. The worker:
//   page (index.html)      network first; after 3 s, or when the network fails or answers an error, the last good copy
//   assets/* (hashed)      from its cache (a name never changes meaning); those of this and the previous build are
//                          kept, so a tab still open on the previous build finds its files
//   *.json, *.csv          network first (project files give up after 4 s), the last good copy when the network fails;
//                          a 404 is passed on as it is (a file removed from the server is not brought back)
//   tiles, PDFs            not touched: tiles go through the browser's own cache (through this worker they loaded
//                          2 to 3 s slower), PDFs are read by pdf.js in ranges
// It takes over at once (skipWaiting): the page and its assets of one build always come together from the network or
// from the cache, and assets of the previous build stay available.
const assetsDir = path.join(dist, 'assets');
const builtHtml = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const entry = /src="\.\/(assets\/index-[^"]+\.js)"/.exec(builtHtml)?.[1];
fs.rmSync(path.join(dist, 'sw.js'), { force: true });
if (!entry || !fs.existsSync(assetsDir)) console.warn('No Vite entry script in dist/index.html: no service worker written.');
else {
  const assets = fs.readdirSync(assetsDir).filter((f) => !f.endsWith('.map')).sort().map((f) => `assets/${f}`);
  const html = builtHtml;
  const { createHash } = await import('node:crypto');
  const version = createHash('sha256').update(html).update(assets.join('\n')).digest('hex').slice(0, 12);
  const sw = `// Generated by tools/build-pages.mjs: do not edit.
const VERSION = ${JSON.stringify(version)};
const ENTRY = ${JSON.stringify(entry)};
const PRECACHE = ${JSON.stringify(assets)};
const SHELL = 'fsv-shell', ASSETS = 'fsv-assets', DATA = 'fsv-data', META = 'fsv-meta';
const MAX_DATA = 2500; // tiles and project files kept for offline use (about 100 to 150 MB)
const scope = self.registration.scope;
const scopePath = new URL(scope).pathname;
const abs = (p) => new URL(p, scope).href;

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const res = await fetch(new Request(scope, { cache: 'no-cache' }));
    // a deploy between this file and the page: this worker is not the page's version; tried again on a later visit
    if (!res.ok || !(await res.clone().text()).includes(ENTRY)) throw new Error('index.html is not version ' + VERSION);
    const assets = await caches.open(ASSETS);
    for (const p of PRECACHE) {
      if (await assets.match(abs(p))) continue;
      const r = await fetch(abs(p));
      if (!r.ok) throw new Error(p + ': ' + r.status);
      await assets.put(abs(p), r);
    }
    await (await caches.open(SHELL)).put(scope, res);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const meta = await caches.open(META);
    const old = await meta.match('manifest').then((r) => (r ? r.json() : null)).catch(() => null);
    const prev = old && old.version !== VERSION ? old.assets : (old && old.prev) || [];
    const keep = new Set([...PRECACHE, ...prev].map(abs));
    const assets = await caches.open(ASSETS);
    for (const req of await assets.keys()) if (!keep.has(req.url)) await assets.delete(req);
    await meta.put('manifest', new Response(JSON.stringify({ version: VERSION, assets: PRECACHE, prev })));
    for (const k of await caches.keys()) if (k.startsWith('fsv-') && ![SHELL, ASSETS, DATA, META].includes(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

const timeout = (ms) => new Promise((r) => setTimeout(() => r(null), ms));

async function page(e) {
  const shell = await caches.open(SHELL);
  const net = fetch(e.request).then(async (r) => {
    if (r.ok && (r.headers.get('content-type') || '').includes('text/html')) await shell.put(scope, r.clone());
    return r;
  });
  e.waitUntil(net.catch(() => {}));
  const cached = await shell.match(scope);
  if (!cached) return net;
  const r = await Promise.race([net, timeout(3000)]).catch(() => null);
  return r && r.ok ? r : cached;
}

async function asset(e) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(e.request, { ignoreSearch: true });
  if (hit) return hit;
  const r = await fetch(e.request);
  if (r.ok) e.waitUntil(cache.put(e.request.url, r.clone()));
  return r;
}

let puts = 0;
async function trim(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_DATA; i++) await cache.delete(keys[i]);
}

async function data(e, ms) {
  const cache = await caches.open(DATA);
  const key = e.request.url;
  try {
    const net = fetch(e.request);
    const r = ms ? await Promise.race([net, timeout(ms)]) : await net;
    if (r && r.status < 500) {
      if (r.ok) {
        const copy = r.clone(); // now: once the page has read the body it can no longer be copied
        e.waitUntil(cache.put(key, copy).then(() => ++puts % 200 === 0 && trim(cache)).catch(() => {}));
      }
      return r;
    }
    const hit = await cache.match(key);
    if (!r) {
      // slower than ms: the last good copy now, and the network's answer kept for next time
      if (hit) {
        e.waitUntil(net.then((x) => x.ok && cache.put(key, x)).catch(() => {}));
        return hit;
      }
      const x = await net;
      if (x.ok) {
        const copy = x.clone();
        e.waitUntil(cache.put(key, copy).catch(() => {}));
      }
      return x;
    }
    return hit || r; // a server error: the last good copy if there is one
  } catch (err) {
    const hit = await cache.match(key);
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(scope) || req.headers.has('range')) return;
  const p = new URL(req.url).pathname.slice(scopePath.length);
  if (req.mode === 'navigate') {
    if (p === '' || p === 'index.html') e.respondWith(page(e));
  } else if (p.startsWith('assets/')) e.respondWith(asset(e));
  else if (/\\.(json|csv)$/i.test(p)) e.respondWith(data(e, 4000));
});
`;
  fs.writeFileSync(path.join(dist, 'sw.js'), sw);
  console.log(`Service worker written (dist/sw.js, version ${version}, ${assets.length} assets precached).`);
}

console.log(`Static Pages bundle ready in dist/ (${proj.sheets.length} sheets verified in dist/${folder}, .nojekyll written).` + (asSample ? ' The viewer starts empty; the sheets are the tutorial sample.' : ''));
