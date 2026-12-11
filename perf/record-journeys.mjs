// Records what a real browser asks the server for during each user journey, step by step.
//   node perf/record-journeys.mjs [baseUrl] [outFile]
// The k6 scripts replay these recordings (perf/k6/journeys.js), so the load has the request mix, order and
// sizes of real sessions: nothing is guessed. Requests answered from the browser's cache are left out,
// exactly as the server would not see them. Re-record after the app or the project changes.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, waitApp } from './lib/cdp.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const base = (process.argv[2] ?? 'http://127.0.0.1:4273/').replace(/\/?$/, '/');
const outFile = process.argv[3] ?? join(here, 'data', 'journeys.json');
const VARIANTS = { browse: 3, review: 2, search: 1, returning: 1 };
const WEIGHTS = { browse: 60, review: 25, search: 10, returning: 5 };

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One browser session with request capture. */
async function session(profile) {
  const b = await launch({ profile });
  const reqs = new Map(); // requestId -> record
  let inflight = 0, lastNet = Date.now(), current = null;
  await b.send('Network.enable');
  b.on('Network.requestWillBeSent', (p) => {
    if (!p.request.url.startsWith(base)) return;
    const r = { p: p.request.url.slice(base.length - 1), s: 0, b: 0, cached: false, step: current };
    reqs.set(p.requestId, r);
    current?.all.push(r);
    inflight++;
    lastNet = Date.now();
  });
  b.on('Network.requestServedFromCache', (p) => { const r = reqs.get(p.requestId); if (r) r.cached = true; });
  b.on('Network.responseReceived', (p) => {
    const r = reqs.get(p.requestId);
    if (!r) return;
    r.s = p.response.status;
    if (p.response.fromDiskCache || p.response.fromPrefetchCache) r.cached = true;
  });
  const done = (p, bytes) => {
    const r = reqs.get(p.requestId);
    if (!r || r.done) return;
    r.done = true;
    if (bytes != null) r.b = Math.round(bytes);
    inflight--;
    lastNet = Date.now();
  };
  b.on('Network.loadingFinished', (p) => done(p, p.encodedDataLength));
  b.on('Network.loadingFailed', (p) => done(p, null));
  const steps = [];
  /** Runs one user action and waits until the browser has stopped asking for things because of it. */
  // Waits for: no request in flight for `quiet` ms, the plan drawn, and the sheets on screen re-rendered from
  // their PDFs (that is what makes the app fetch a PDF). Capped at `limit`: a user moves on after a while, and
  // work for floors not on screen (look-ahead) is not waited for; what it fetches later counts in the next step.
  const step = async (kind, action, { limit = 12000, quiet = 1000 } = {}) => {
    current = { kind, all: [] };
    steps.push(current);
    const t0 = Date.now();
    lastNet = Date.now();
    await action();
    for (;;) {
      await sleep(150);
      const idle = inflight <= 0 && Date.now() - lastNet > quiet;
      const busy = await b.js(`window.__p ? window.__p.busy() + (window.__p.drawn() ? 0 : 1) : 0`).catch(() => 0);
      if ((idle && !busy) || Date.now() - t0 > limit) break;
    }
    current.ms = Date.now() - t0;
  };
  const open = () => step('open', async () => {
    await b.send('Page.navigate', { url: base });
    await waitApp(b.js);
  }, { quiet: 2500, limit: 30000 }); // the text index and look-ahead tiles are fetched in idle time after start-up
  const finish = () => steps.map((s) => ({ kind: s.kind, ms: s.ms, ...(s.synthetic ? { synthetic: true } : {}), reqs: s.all.filter((r) => !r.cached).map(({ p, s: st, b: by }) => ({ p, s: st || 200, b: by })) }));
  return { b, step, open, steps, finish };
}

// ---- the user's actions, through the app's own action layer (what the mouse and keys call)
const act = (b) => ({
  level: (d) => b.js(`fsv.A.stepLevel(${d})`),
  goto: (i) => b.js(`fsv.A.setFocus(${i})`),
  fit: () => b.js(`fsv.A.fitView()`),
  pan: (fx, fy) => b.js(`fsv.A.panBy(${fx} * fsv.renderer.width, ${fy} * fsv.renderer.height)`),
  zoom: (fx, fy, k) => b.js(`fsv.A.zoomAt(${fx} * fsv.renderer.width, ${fy} * fsv.renderer.height, ${k})`),
  toggleSet: (text) => b.js(`[...document.querySelectorAll('#doctabs .dtab')].find((e) => e.textContent.includes(${JSON.stringify(text)}))?.click()`),
  levels: () => b.js(`fsv.S.levels.length`),
  focus: () => b.js(`fsv.S.focus`),
});

async function stepsAround(S, a, r, n) {
  const levels = await a.levels();
  for (let i = 0; i < n; i++) {
    const f = await a.focus();
    const d = f <= 0 ? 1 : f >= levels - 1 ? -1 : r() < 0.5 ? 1 : -1;
    await S.step('level', () => a.level(d));
  }
}

async function browse(seed) {
  const r = rng(seed);
  const S = await session();
  const a = act(S.b);
  try {
    await S.open();
    for (let ep = 0; ep < 4; ep++) {
      if (ep === 1 && seed % 3 === 0) await S.step('set', () => a.toggleSet('(MV)')); // a second sheet set, some sessions
      await stepsAround(S, a, r, 3 + Math.floor(r() * 4));
      const deep = r() < 0.5; // deep: past the tiles' resolution, so the sheets are re-rendered from their PDFs
      const fx = 0.2 + r() * 0.6, fy = 0.2 + r() * 0.6;
      await S.step(deep ? 'deepzoom' : 'zoom', () => a.zoom(fx, fy, deep ? 7 + r() * 5 : 2.5 + r() * 1.5));
      for (let i = 0, n = 2 + Math.floor(r() * 2); i < n; i++) await S.step('pan', () => a.pan((r() - 0.5) * 0.8, (r() - 0.5) * 0.8));
      await stepsAround(S, a, r, 1 + Math.floor(r() * 3));
      await S.step('fit', () => a.fit());
    }
    return S.finish();
  } finally {
    await S.b.close();
  }
}

async function review(seed) {
  const r = rng(seed);
  const S = await session();
  const a = act(S.b);
  try {
    await S.open();
    const levels = await a.levels();
    for (let k = 0; k < 2; k++) {
      await S.step('level', () => a.goto(Math.floor(r() * levels)));
      await S.step('deepzoom', () => a.zoom(0.25 + r() * 0.5, 0.25 + r() * 0.5, 8 + r() * 3));
      for (let i = 0; i < 4; i++) await S.step('pan', () => a.pan((r() - 0.5) * 0.5, (r() - 0.5) * 0.5)); // drawing markups: no requests of their own
      await S.step('fit', () => a.fit());
    }
    // Export of the annotated sheet PDF. Written from the code, not recorded: markup/io.ts sheetBytes() fetches the
    // sheet's PDF with cache: 'no-store', and lib() loads the pdfio and xfdf chunks on first use.
    const sheet = await S.b.js(`(() => { const S = fsv.S; const sh = S.project.sheets.find((s) => s.level === S.levels[S.focus]); return sh.pdf; })()`);
    const assets = readdirSync(join(here, '..', 'dist', 'assets'));
    const chunk = (n) => { const f = assets.find((x) => x.startsWith(n + '-') && x.endsWith('.js')); return f ? [{ p: `/assets/${f}`, s: 200, b: 0 }] : []; };
    const out = S.finish();
    out.push({ kind: 'export', ms: 0, synthetic: true, reqs: [{ p: `/project/${sheet}`, s: 200, b: 0 }, ...chunk('pdfio'), ...chunk('xfdf')] });
    return out;
  } finally {
    await S.b.close();
  }
}

async function search(seed) {
  const r = rng(seed);
  const S = await session();
  const a = act(S.b);
  try {
    await S.open();
    await S.step('search', async () => {
      await S.b.js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }))`);
      await sleep(400);
      await S.b.js(`(() => { const i = document.querySelector('#side input[type=search], #side-search input, #side input[type=text]'); if (!i) return false; i.focus(); i.value = ${JSON.stringify(seed % 2 ? 'AHU' : 'FCU')}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    });
    const levels = await a.levels();
    for (let k = 0; k < 5; k++) { // going to hits on other floors
      await S.step('level', () => a.goto(Math.floor(r() * levels)));
      await S.step('deepzoom', () => a.zoom(0.2 + r() * 0.6, 0.2 + r() * 0.6, 7 + r() * 4));
      await S.step('fit', () => a.fit());
    }
    return S.finish();
  } finally {
    await S.b.close();
  }
}

async function returning(seed) {
  const r = rng(seed);
  const profile = mkdtempSync(join(tmpdir(), 'fsv-perf-ret-'));
  try {
    // an earlier visit, not recorded: it fills the browser's cache
    let S = await session(profile);
    let a = act(S.b);
    await S.open();
    await stepsAround(S, a, r, 8);
    await S.step('deepzoom', () => a.zoom(0.5, 0.5, 8));
    await S.step('fit', () => a.fit());
    await sleep(1500);
    await S.b.close();
    await sleep(1500);
    // the visit that is recorded
    S = await session(profile);
    a = act(S.b);
    try {
      await S.open();
      await stepsAround(S, a, r, 6);
      await S.step('deepzoom', () => a.zoom(0.4 + r() * 0.2, 0.4 + r() * 0.2, 8));
      await S.step('fit', () => a.fit());
      return S.finish();
    } finally {
      await S.b.close();
    }
  } finally {
    await sleep(500);
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* left in temp */ }
  }
}

const makers = { browse, review, search, returning };
// --only browse:2  records that one session again and replaces it in the existing file
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const journeys = only ? JSON.parse(readFileSync(outFile, 'utf8')).journeys.filter((j) => `${j.name}:${j.variant}` !== only) : [];
for (const [name, n] of Object.entries(VARIANTS)) {
  for (let v = 0; v < n; v++) {
    if (only && only !== `${name}:${v}`) continue;
    const t0 = Date.now();
    const steps = await makers[name](1000 + v * 7 + name.length);
    const reqs = steps.flatMap((s) => s.reqs);
    journeys.push({ name, variant: v, steps });
    console.log(`${name}#${v}: ${steps.length} steps, ${reqs.length} requests, ${(reqs.reduce((n, q) => n + q.b, 0) / 1e6).toFixed(1)} MB, recorded in ${Math.round((Date.now() - t0) / 1000)} s`);
  }
}
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, JSON.stringify({ recordedAt: new Date().toISOString(), base, weights: WEIGHTS, journeys }));
console.log('written', outFile);
process.exit(0);
