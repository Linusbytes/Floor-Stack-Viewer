// Core-feature regression check (docs/core-inventory.md), run in headless Chrome at 125 % scaling.
//   node tools/core-check.mjs [url] [outDir]
// Needs the app running (npm run dev, or start.bat). Writes core-check.json and screenshot.png.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const url = process.argv[2] ?? 'http://127.0.0.1:5173/';
const outDir = process.argv[3] ?? join(tmpdir(), 'fsv-core-check');
mkdirSync(outDir, { recursive: true });
const exe = [
  process.env.CHROME,
  `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
  '/usr/bin/google-chrome',
].find((p) => p && existsSync(p));
if (!exe) throw new Error('No Chrome or Edge found (set CHROME)');
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(exe, [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'fsv-chrome-'))}`,
  '--force-device-scale-factor=1.25', `--window-size=${process.env.FSV_WIN ?? '1534,860'}`, '--no-first-run', '--enable-unsafe-swiftshader', '--hide-scrollbars',
  ...(process.env.FSV_CHROME_LOG ? ['--enable-logging', `--log-file=${process.env.FSV_CHROME_LOG}.all`, `--v=${process.env.FSV_CHROME_V ?? 0}`] : []), 'about:blank',
], { stdio: process.env.FSV_CHROME_LOG ? ['ignore', 'ignore', openSync(process.env.FSV_CHROME_LOG, 'w')] : 'ignore' }); // FSV_CHROME_LOG=file: Chrome's own log (GPU process messages)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs in the page. Every check is { ok, ...evidence }. */
const pageCheck = async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  for (let i = 0; i < 150 && !window.fsv; i++) await sleep(100);
  if (!window.fsv) return { fatal: 'app did not start: ' + document.getElementById('status')?.textContent };
  const { S, A, renderer } = window.fsv;
  const cv = document.getElementById('view');
  const out = {};
  await sleep(3000);
  const dpr = devicePixelRatio;
  const box = () => cv.getBoundingClientRect();
  const key = (k, o = {}) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
  const wheel = (el, dy, ctrl = false) => {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: dy, bubbles: true, cancelable: true, ctrlKey: ctrl, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
  };
  out.env = { dpr, inner: [innerWidth, innerHeight], levels: S.levels.length, sheets: S.project.sheets.length };

  // 7 sharpness: backing store = device pixels
  const size = () => ({ css: [cv.clientWidth, cv.clientHeight], px: [cv.width, cv.height] });
  const s0 = size();
  out.sharp = { ...s0, origin: [box().left * dpr, box().top * dpr], ok: Math.abs(s0.px[0] - s0.css[0] * dpr) <= 1.5 && Math.abs(s0.px[1] - s0.css[1] * dpr) <= 1.5 };

  // 1 stack: pan / zoom shared by all levels
  A.setFocus(3, false);
  A.fitView();
  const v0 = JSON.stringify(S.view);
  A.setFocus(5, false);
  out.stack = { ok: JSON.stringify(S.view) === v0 && Object.keys(S.alignment.sheets).length > 0, aligned: Object.keys(S.alignment.sheets).length };
  A.setFocus(3, false);

  // 2 wheel
  const w = {};
  wheel(cv, 100); w.notchUp = S.focus - 3;
  wheel(cv, -100); w.notchBack = S.focus - 3;
  const z0 = S.view.zoom;
  wheel(cv, -100, true); w.ctrlZooms = S.view.zoom !== z0 && S.focus === 3;
  A.fitView();
  wheel(document.getElementById('rail'), 100); w.rail = S.focus - 3;
  A.setFocus(3, false);
  w.chrome = {};
  for (const sel of ['#topbar', '#ribbon', '#side', '#titlebar', '#tabstrip', '#ribbon-body', '#doctabs', '#statusbar']) {
    const el = document.querySelector(sel);
    if (!el || !el.getBoundingClientRect().height) continue;
    wheel(el, 100);
    w.chrome[sel] = S.focus === 3;
    A.setFocus(3, false);
  }
  key('PageUp'); w.pgUp = S.focus - 3;
  key('['); w.bracket = S.focus - 3;
  key('1'); w.digit = S.focus;
  A.setFocus(3, false);
  w.ok = w.notchUp === 1 && w.notchBack === 0 && w.ctrlZooms && w.rail === 1 && w.pgUp === 1 && w.bracket === 0 && w.digit === 0 && Object.values(w.chrome).every(Boolean);
  out.wheel = w;  (out.times ??= {}).wheel = Math.round(performance.now());

  // 3 depth window
  const d = {};
  A.setDepth({ above: 1, below: 1 });
  key('u'); d.u = [S.settings.depthAbove, S.settings.depthBelow];
  key('J', { shiftKey: true }); d.shiftJ = [S.settings.depthAbove, S.settings.depthBelow];
  await raf(); await raf();
  d.railTop = document.querySelector('.dh.above')?.style.gridRow;
  d.railBottom = document.querySelector('.dh.below')?.style.gridRow;
  A.setFocus(4, false); d.travels = [S.settings.depthAbove, S.settings.depthBelow];
  A.setFocus(3, false);
  key('0'); d.zero = [S.settings.depthAbove, S.settings.depthBelow];
  key('g'); d.ghostsOff = S.settings.ghostsOn === false;
  key('g');
  A.togglePickLevel(0); d.picked = JSON.stringify(S.settings.pickedLevels);
  A.setDepth({ above: 1, below: 1 }); d.rangeAgain = S.settings.pickedLevels === null;
  const n = S.levels.length;
  d.ok = d.u + '' === '2,1' && d.shiftJ + '' === '2,0' && d.railTop === String(n - 5) && d.railBottom === String(n - 3) && d.travels + '' === '2,0' && d.zero + '' === '0,0' && d.ghostsOff && d.rangeAgain;
  out.depth = d;  (out.times ??= {}).depth = Math.round(performance.now());

  // 4 opacity
  const o = {};
  S.settings.ghostOpacity = 0.15;
  key('o'); o.cycle = S.settings.ghostOpacity;
  await raf(); await raf();
  o.ghostCell = document.querySelector('.cell.ghost')?.style.getPropertyValue('--ghost');
  o.levelRows = document.querySelectorAll('.levels tbody tr').length;
  o.ok = o.cycle === 0.35 && !!o.ghostCell && o.levelRows === n;
  out.opacity = o;  (out.times ??= {}).opacity = Math.round(performance.now());

  // 5 minimap
  const mm = document.getElementById('minimap');
  const st = document.getElementById('stage').getBoundingClientRect();
  const m = {};
  if (mm) {
    const r = mm.getBoundingClientRect();
    m.inside = r.left >= st.left && r.right <= st.right && r.top >= st.top && r.bottom <= st.bottom;
    m.size = [Math.round(r.width), Math.round(r.height)];
    key('m'); await raf(); await raf(); m.collapses = mm.classList.contains('collapsed');
    key('m'); await raf(); await raf(); m.restores = !mm.classList.contains('collapsed');
    const cvm = mm.querySelector('canvas');
    const z = S.view.zoom;
    wheel(cvm, -100); m.wheelZooms = S.view.zoom !== z && S.focus === 3;
    A.fitView();
  }
  m.badge = !!document.getElementById('where')?.textContent.includes(S.levels[3]);
  m.ok = !!mm && m.inside && m.collapses && m.restores && m.wheelZooms && m.badge;
  out.minimap = m;  (out.times ??= {}).minimap = Math.round(performance.now());

  // 6 risers and the register
  const r6 = {};
  const n0 = S.risers.length;
  A.setMode('edit');
  const cx = Math.round(cv.clientWidth / 2), cy = Math.round(cv.clientHeight / 2);
  A.addRiser(renderer.toBuilding(cx, cy));
  await raf(); await raf(); await raf();
  r6.added = S.risers.length - n0;
  r6.hit = !!renderer.hit(cx, cy);
  r6.frame = getComputedStyle(document.getElementById('stage')).boxShadow !== 'none';
  r6.panel = !!document.getElementById('p-register');
  A.undo();
  r6.undone = S.risers.length === n0;
  A.setMode('edit');
  r6.ok = r6.added === 1 && r6.hit && r6.undone && r6.panel && S.mode === 'view';
  out.risers = r6;  (out.times ??= {}).risers = Math.round(performance.now());

  // 8 performance
  const p = {};
  // tiles asked for by the checks above may still be arriving: wait until a full second passes with no frame
  for (let i = 0, last = -1; i < 20 && last !== renderer.frames; i++) { last = renderer.frames; await sleep(1000); }
  const f0 = renderer.frames;
  // who asks for a redraw while nothing is happening (reported only when something does)
  const asked = {};
  const request = renderer.request;
  renderer.request = function (...a) {
    const k = (new Error().stack ?? '').split('\n').slice(2, 5).map((l) => l.trim().replace(/https?:\/\/[^/]+/, '').replace(/\?[^:)]*/, '')).join(' < ');
    asked[k] = (asked[k] ?? 0) + 1;
    return request.apply(this, a);
  };
  await sleep(1000);
  renderer.request = request;
  p.idleFrames = renderer.frames - f0;
  if (p.idleFrames) p.idleBy = asked;
  p.t = Math.round(performance.now());
  document.querySelector('#tabstrip .rtab[data-id=stack]')?.click(); // the ghost opacity slider is on the Stack tab
  await raf();
  const slider = document.querySelector('[data-ghost-opacity], #p-display input[type=range]');
  const times = [];
  let t = performance.now();
  for (let i = 0; i < 60; i++) {
    if (slider) {
      slider.value = String(20 + Math.round((60 * i) / 59));
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await raf();
    const now = performance.now();
    times.push(now - t);
    t = now;
  }
  p.slider = !!slider;
  p.sliderDrag = { avg: +(times.reduce((a, b) => a + b, 0) / times.length).toFixed(1), max: +Math.max(...times).toFixed(1) };
  const steps = [];
  for (let i = 0; i < 8; i++) {
    const t0 = performance.now();
    A.stepLevel(i < 4 ? 1 : -1);
    let worst = 0, last = t0;
    while (performance.now() - t0 < 180) {
      await raf();
      worst = Math.max(worst, performance.now() - last);
      last = performance.now();
    }
    steps.push(+worst.toFixed(1));
  }
  p.levelStepWorstFrame = { median: [...steps].sort((a, b) => a - b)[4], max: Math.max(...steps) };
  // the stage must not resize when ribbon tabs change
  const tabs = [...document.querySelectorAll('#tabstrip .rtab')];
  p.tabs = tabs.length;
  p.tabSwitchResizes = 0;
  const before = JSON.stringify(size());
  for (const tab of tabs) {
    tab.click();
    await raf(); await raf();
    if (JSON.stringify(size()) !== before) p.tabSwitchResizes++;
  }
  tabs[0]?.click();
  p.ok = p.idleFrames <= 1 && p.slider && p.tabSwitchResizes === 0;
  p.contextLost = window.__ctxLost ?? [];
  // a lost graphics context is a failure in its own right: the plan falls back to tiles and keeps less on the GPU
  p.ok = p.ok && p.contextLost.length === 0;
  out.perf = p;
  A.setDepth({ above: 1, below: 1 });
  await sleep(600);
  return out;
};

let exit = 1;
try {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(250);
    try {
      page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
    } catch { /* not up yet */ }
  }
  if (!page) throw new Error('Chrome did not start');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const waiting = new Map();
  const errors = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
    if (process.env.FSV_LOG && (msg.method === 'Runtime.consoleAPICalled' || msg.method === 'Log.entryAdded')) console.log('LOG', Math.round(msg.params.timestamp ?? msg.params.entry?.timestamp ?? 0) % 100000, msg.params.type ?? msg.params.entry?.level, (msg.params.args?.map((a) => a.value ?? a.description).join(' ') ?? msg.params.entry?.text ?? '').slice(0, 300));
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
  };
  const send = (method, params = {}) => new Promise((res) => { waiting.set(++id, res); ws.send(JSON.stringify({ id, method, params })); });
  await send('Runtime.enable');
  await send('Page.enable');
  if (process.env.FSV_LOG) await send('Log.enable');
  // count graphics context losses (headless software GL drops contexts now and then; the app recovers, but it skews the timings)
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__ctxLost = []; { const add = HTMLCanvasElement.prototype.addEventListener; HTMLCanvasElement.prototype.addEventListener = function (type, fn, o) { if ((type === 'webglcontextlost' || type === 'contextlost') && !this.__counted) { this.__counted = true; add.call(this, 'webglcontextlost', () => window.__ctxLost.push(['webgl', Math.round(performance.now())])); add.call(this, 'contextlost', () => window.__ctxLost.push(['2d', Math.round(performance.now())])); } return add.call(this, type, fn, o); }; }` });
  await send('Page.navigate', { url });
  await sleep(1500);
  const extra = process.env.FSV_EVAL; // optional: JS run before the screenshot (e.g. open a tab)
  const res = await send('Runtime.evaluate', { expression: process.env.FSV_SKIP_CHECK ? `(async () => { for (let i = 0; i < 150 && !window.fsv; i++) await new Promise((r) => setTimeout(r, 100)); await new Promise((r) => setTimeout(r, 2500)); return { skipped: true }; })()` : process.env.FSV_IDLE ? `(async () => { ${process.env.FSV_PRE ?? ''}; await new Promise((r) => setTimeout(r, ${+process.env.FSV_IDLE})); return { idle: JSON.stringify(window.__ctxLost) }; })()` : `(${pageCheck})()`, awaitPromise: true, returnByValue: true });
  const out = res.result?.result?.value ?? { fatal: JSON.stringify(res.result?.exceptionDetails ?? res) };
  if (extra) { await send('Runtime.evaluate', { expression: extra, awaitPromise: true }); await sleep(800); }
  // optional: a scenario module driven with real mouse and key input (FSV_SCENARIO=path.mjs)
  if (process.env.FSV_SCENARIO) {
    const js = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
    const shot = async (name) => writeFileSync(join(outDir, name), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
    out.scenario = await (await import(pathToFileURL(process.env.FSV_SCENARIO).href)).default({ send, js, sleep, shot });
    console.log('scenario', JSON.stringify(out.scenario, null, 1));
  }
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(outDir, 'screenshot.png'), Buffer.from(shot.result.data, 'base64'));
  out.errors = errors;
  writeFileSync(join(outDir, 'core-check.json'), JSON.stringify(out, null, 1));
  const names = ['stack', 'wheel', 'depth', 'opacity', 'minimap', 'risers', 'sharp', 'perf'];
  if (out.fatal) console.log('FATAL', out.fatal);
  else if (!out.skipped) for (const k of names) console.log(out[k]?.ok ? 'PASS' : 'FAIL', k, JSON.stringify(out[k]));
  console.log('page errors:', errors.length ? errors : 'none');
  console.log('written to', outDir);
  exit = !out.fatal && (out.skipped || names.every((k) => out[k]?.ok)) && !errors.length ? 0 : 1;
  ws.close();
} finally {
  chrome.kill();
}
process.exit(exit);
