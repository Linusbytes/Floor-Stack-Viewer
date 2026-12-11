// One real browser session after another, timing what a user sees, while k6 holds the load.
//   node perf/browser-probe.mjs <baseUrl> <outFile.jsonl> [--every 120] [--stop <file>] [--cycles N]
// Each cycle starts a new Chrome with an empty cache (a first visit) and measures:
//   open       ms from navigation until the plan is drawn in full
//   level      a level step: ms until the plan is drawn in full again, and the worst gap between two frames
//              (the second is the measure the project's own check log uses)
//   sharp      ms until the sheets on screen are re-rendered from their PDFs: first time (download and parse),
//              after a pan, after a level step
//   net        what the browser itself measured for each tile and PDF request
// One line of JSON per cycle is appended to the out file.
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { launch, sleep, waitApp } from './lib/cdp.mjs';

const args = process.argv.slice(2);
const opt = (name, d) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : d; };
const base = (args[0] ?? 'http://127.0.0.1:4273/').replace(/\/?$/, '/');
const outFile = args[1] ?? 'probe.jsonl';
const every = Number(opt('every', 120)) * 1000;
const stopFile = opt('stop', null);
const maxCycles = Number(opt('cycles', 0));
mkdirSync(dirname(outFile), { recursive: true });

const MEASURE = `(async () => {
  const p = window.__p, { A, S, renderer } = window.fsv;
  const out = {};
  const t0 = performance.now();
  while (!p.drawn() && performance.now() - t0 < 30000) await p.raf();
  out.openMs = Math.round(performance.now()); // since navigation start
  out.openTimedOut = !p.drawn();
  await p.sleep(2500); // let the start-up look-ahead finish, as a user reading the plan would
  // level steps: up and down around the start level
  const step = async (d) => {
    const t = performance.now();
    let worst = 0, last = t;
    A.stepLevel(d);
    for (let n = 0; ; n++) {
      await p.raf();
      const now = performance.now();
      worst = Math.max(worst, now - last);
      last = now;
      if ((n >= 2 && p.drawn() && now - t >= 180) || now - t > 20000) break;
    }
    return { ms: Math.round(performance.now() - t), worstFrame: Math.round(worst) };
  };
  out.level = [];
  for (const d of [1, 1, 1, -1, -1, -1]) { out.level.push(await step(S.focus + d < 0 || S.focus + d >= S.levels.length ? -d : d)); await p.sleep(700); }
  // sharp pass
  const cx = renderer.width / 2, cy = renderer.height / 2;
  out.sharpFirst = await p.timeSharp(() => A.zoomAt(cx, cy, 8));
  await p.sleep(500);
  out.sharpPan = await p.timeSharp(() => A.panBy(-renderer.width * 0.4, -renderer.height * 0.3));
  await p.sleep(500);
  out.sharpLevel = await p.timeSharp(() => A.stepLevel(S.focus + 1 < S.levels.length ? 1 : -1));
  out.sharpLog = renderer.info().sharpLog.slice(-12);
  // what the browser measured for its own requests
  const q = (a, f) => (a.length ? Math.round(a[Math.min(a.length - 1, Math.floor(a.length * f))]) : null);
  const kinds = { tile: /\\/project\\/tiles\\//, pdf: /\\/project\\/pdf\\//, app: /\\/assets\\// };
  out.net = {};
  for (const [k, re] of Object.entries(kinds)) {
    const d = performance.getEntriesByType('resource').filter((e) => re.test(e.name) && e.transferSize > 0).map((e) => e.duration).sort((a, b) => a - b);
    out.net[k] = { n: d.length, p50: q(d, 0.5), p95: q(d, 0.95), max: q(d, 1) };
  }
  out.heapMB = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null;
  out.ctxLost = window.__ctxLost.length;
  out.gl = renderer.info().gl;
  return out;
})()`;

let n = 0;
for (;;) {
  const started = Date.now();
  const rec = { t: new Date().toISOString(), cycle: ++n };
  let b;
  try {
    b = await launch();
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: 'performance.setResourceTimingBufferSize(5000);' });
    await b.send('Page.navigate', { url: base });
    rec.appMs = await waitApp(b.js, 60000);
    Object.assign(rec, await b.js(MEASURE, { timeout: 240000 }));
    rec.errors = b.errors.slice(0, 5);
  } catch (err) {
    rec.failed = String(err.message ?? err);
  } finally {
    await b?.close();
  }
  rec.cycleS = Math.round((Date.now() - started) / 1000);
  appendFileSync(outFile, JSON.stringify(rec) + '\n');
  console.log(JSON.stringify(rec));
  if (maxCycles && n >= maxCycles) break;
  for (;;) {
    if (stopFile && existsSync(stopFile)) process.exit(0);
    if (Date.now() - started >= every) break;
    await sleep(1000);
  }
}
process.exit(0);
