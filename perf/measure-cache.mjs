// Bytes a real browser transfers on a first visit and on a second visit (same browser profile).
//   node perf/measure-cache.mjs <baseUrl>
// Each visit: open, three level steps, one deep zoom (sheets re-rendered from their PDFs), fit.
// Shows what the server's cache headers and compression save. Prints one JSON object.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, sleep, waitApp } from './lib/cdp.mjs';

const base = (process.argv[2] ?? 'http://127.0.0.1:4273/').replace(/\/?$/, '/');
const kindOf = (p) => (p.startsWith('/project/tiles/') ? 'tiles' : p.startsWith('/project/pdf/') ? 'pdf' : p.startsWith('/project/text/') ? 'text' : p.startsWith('/project/') ? 'project' : 'app');

async function visit(profile) {
  const b = await launch({ profile });
  const reqs = new Map();
  let inflight = 0, last = Date.now();
  await b.send('Network.enable');
  b.on('Network.requestWillBeSent', (p) => { if (p.request.url.startsWith(base)) { reqs.set(p.requestId, { kind: kindOf(p.request.url.slice(base.length - 1)), bytes: 0, status: 0, cached: false }); inflight++; last = Date.now(); } });
  b.on('Network.requestServedFromCache', (p) => { const r = reqs.get(p.requestId); if (r) r.cached = true; });
  b.on('Network.responseReceived', (p) => { const r = reqs.get(p.requestId); if (r) { r.status = p.response.status; if (p.response.fromDiskCache) r.cached = true; } });
  const done = (p, n) => { const r = reqs.get(p.requestId); if (r && !r.done) { r.done = true; r.bytes = n ?? 0; inflight--; last = Date.now(); } };
  b.on('Network.loadingFinished', (p) => done(p, p.encodedDataLength));
  b.on('Network.loadingFailed', (p) => done(p, 0));
  const quiet = async (limit = 40000) => {
    const t0 = Date.now();
    for (;;) {
      await sleep(200);
      const busy = await b.js(`window.__p ? window.__p.busy() + (window.__p.drawn() ? 0 : 1) : 1`).catch(() => 1);
      if ((inflight <= 0 && Date.now() - last > 1500 && !busy) || Date.now() - t0 > limit) return;
    }
  };
  try {
    await b.send('Page.navigate', { url: base });
    await waitApp(b.js);
    const openMs = await b.js(`(async () => { const t0 = performance.now(); while (!window.__p.drawn() && performance.now() - t0 < 30000) await window.__p.raf(); return Math.round(performance.now()); })()`);
    await quiet();
    await sleep(3500); // the search index is fetched in idle time
    await quiet();
    for (const d of [1, 1, -1]) { await b.js(`fsv.A.stepLevel(${d})`); await quiet(); }
    await b.js(`fsv.A.zoomAt(fsv.renderer.width / 2, fsv.renderer.height / 2, 8)`);
    await quiet();
    await b.js(`fsv.A.fitView()`);
    await quiet();
    const out = { openMs, requests: 0, fromCache: 0, notModified: 0, wireKB: 0, byKindKB: {} };
    for (const r of reqs.values()) {
      out.requests++;
      if (r.cached) { out.fromCache++; continue; }
      if (r.status === 304) out.notModified++;
      out.wireKB += r.bytes / 1024;
      out.byKindKB[r.kind] = (out.byKindKB[r.kind] ?? 0) + r.bytes / 1024;
    }
    out.wireKB = Math.round(out.wireKB);
    for (const k of Object.keys(out.byKindKB)) out.byKindKB[k] = Math.round(out.byKindKB[k]);
    out.errors = b.errors.slice(0, 3);
    return out;
  } finally {
    await sleep(1200); // let the browser write its cache
    await b.close();
  }
}

const profile = mkdtempSync(join(tmpdir(), 'fsv-perf-cache-'));
try {
  const first = await visit(profile);
  await sleep(1500);
  const second = await visit(profile);
  console.log(JSON.stringify({ base, first, second }, null, 1));
} finally {
  await sleep(500);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* left in temp */ }
}
process.exit(0);
