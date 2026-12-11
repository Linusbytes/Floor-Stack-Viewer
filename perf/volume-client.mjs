// Volume in the browser: "Add drawings" with realistic and the largest files.
//   node perf/volume-client.mjs <baseUrl> <out.json> [--cases single,scanpdf,...] [--parallel N]
// Adding drawings never reaches a server: the files are read, drawn and aligned in the user's own browser.
// So this measures one machine, not the server. --parallel N starts N browsers that add the same files at the
// same moment, to show whether users affect each other (they share nothing but, here, one laptop).
//
// Each case: a new Chrome, the project opened, the files given through the real file dialog of Add drawings,
// the dialog confirmed with automatic placing. Measured: time to the dialog (files read), to "Added" (sheets in
// the stack), to the plan drawn, to placing finished; the longest freeze of the page; the browser's memory.
// Files: perf/data/uploads/ (node perf/gen-data.mjs uploads).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, waitApp } from './lib/cdp.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const up = join(here, 'data', 'uploads');
const args = process.argv.slice(2);
const opt = (name, d) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : d; };
const base = (args[0] ?? 'http://127.0.0.1:4273/').replace(/\/?$/, '/');
const outFile = args[1] ?? join(here, 'results', 'volume-client', 'uploads.json');
const parallel = Number(opt('parallel', 1));
mkdirSync(dirname(outFile), { recursive: true });

const set16 = existsSync(join(up, 'set16')) ? readdirSync(join(up, 'set16')).map((f) => join(up, 'set16', f)) : [];
const CASES = {
  single: { what: 'one vector sheet PDF as issued', files: [join(up, 'PERF_single_ACMV03_01.pdf')] },
  scan200: { what: 'scan of a sheet, PNG 6622 px (A1 at 200 dpi)', files: [join(up, 'PERF_L4_scan_200dpi.png')] },
  scan8192: { what: 'scan, PNG 8192 px (the image limit)', files: [join(up, 'PERF_L5_scan_8192.png')] },
  jpeg13244: { what: 'scan, JPEG 13244 px (A1 at 400 dpi, above the image limit)', files: [join(up, 'PERF_L6_scan_13244.jpg')] },
  scanpdf: { what: 'scanned sheet as a PDF (one 13244 px JPEG inside)', files: [join(up, 'PERF_L7_scan.pdf')] },
  binder10: { what: 'binder PDF, 10 vector sheets', files: [join(up, 'PERF_binder10.pdf')], limit: 600000 },
  set16: { what: 'the 16 sheet PDFs of a set, added together', files: set16, limit: 600000 },
  binder80: { what: 'binder PDF, 80 vector sheets (the page limit)', files: [join(up, 'PERF_binder80.pdf')], limit: 900000 },
};
const names = (opt('cases', Object.keys(CASES).join(','))).split(',');

function memSampler(match) {
  const ps = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'lib', 'procmem.ps1'), '-Match', match], { stdio: ['ignore', 'pipe', 'ignore'] });
  const s = { first: null, peak: 0, last: 0, procs: 0, n: 0 };
  ps.stdout.on('data', (d) => {
    for (const line of String(d).trim().split(/\r?\n/)) {
      const [ws, , n] = line.split(',').map(Number);
      if (!Number.isFinite(ws) || !n) continue;
      s.first ??= ws;
      s.peak = Math.max(s.peak, ws);
      s.last = ws;
      s.procs = n;
      s.n++;
    }
  });
  return { s, stop: () => ps.kill() };
}

const WATCH = `(() => {
  // toasts with their times, and the longest gap between two frames (the page not answering)
  window.__toasts = [];
  const el = document.getElementById('toast');
  new MutationObserver(() => { const t = el.textContent; if (t && window.__toasts.at(-1)?.[1] !== t) window.__toasts.push([Math.round(performance.now()), t]); }).observe(el, { childList: true, characterData: true, subtree: true });
  // which scripts ran in the long frames (Chrome's long-animation-frame entries): where a freeze comes from
  window.__long = [];
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.duration > 150) window.__long.push({ ms: Math.round(e.duration), blocking: Math.round(e.blockingDuration), scripts: (e.scripts ?? []).filter((s) => s.duration > 30).map((s) => ({ ms: Math.round(s.duration), fn: s.sourceFunctionName || s.invoker, at: (s.sourceURL || '').split('/').pop() + ':' + s.sourceCharPosition, layout: Math.round(s.forcedStyleAndLayoutDuration) })) }); }).observe({ type: 'long-animation-frame', buffered: false });
  } catch { /* not in this browser */ }
  window.__gap = { max: 0, over200: 0, over1000: 0 };
  let last = performance.now();
  (function loop() { requestAnimationFrame(() => { const now = performance.now(), g = now - last; last = now; if (g > window.__gap.max) window.__gap.max = g; if (g > 200) window.__gap.over200++; if (g > 1000) window.__gap.over1000++; loop(); }); })();
  return true;
})()`;
const FIND_ADD = `[...document.querySelectorAll('#stage button.pb.on')].find((b) => /^Add( \\d+)?$/.test(b.textContent.trim()))`;

async function runCase(name, tag = '') {
  const c = CASES[name];
  const limit = c.limit ?? 420000;
  const rec = { case: name, what: c.what, files: c.files.length, sizeMB: +(c.files.reduce((n, f) => n + statSync(f).size, 0) / 1048576).toFixed(1) };
  const b = await launch();
  const mem = memSampler(basename(b.profile));
  try {
    await b.send('DOM.enable');
    await b.send('Page.setInterceptFileChooserDialog', { enabled: true });
    await b.send('Page.navigate', { url: base });
    await waitApp(b.js);
    await b.js(`(async () => { const t0 = performance.now(); while (!window.__p.drawn() && performance.now() - t0 < 30000) await window.__p.raf(); await window.__p.sleep(3000); })()`);
    await b.js(WATCH);
    await sleep(2500);
    rec.memBeforeMB = mem.s.last;
    const sheets0 = await b.js(`fsv.S.project.sheets.length`);
    let chosen = null;
    b.on('Page.fileChooserOpened', (p) => { chosen = b.send('DOM.setFileInputFiles', { files: c.files, backendNodeId: p.backendNodeId }).then(() => Date.now()); });
    const t0 = Date.now();
    const page0 = await b.js(`performance.now()`);
    void b.js(`void fsv.addDrawings()`, { gesture: true }).catch(() => {});
    for (let i = 0; i < 100 && !chosen; i++) await sleep(100);
    if (!chosen) throw new Error('the file dialog did not open');
    const tFiles = await chosen;
    const waitFor = async (expr, ms) => {
      const t = Date.now();
      while (Date.now() - t < ms) {
        const v = await b.js(expr, { timeout: 120000 }).catch(() => null); // a frozen page answers late: that is part of what is measured
        if (v) return v;
        await sleep(100);
      }
      return null;
    };
    // the dialog is up: the files have been opened and their pages counted
    if (!(await waitFor(`!!(${FIND_ADD})`, limit))) throw new Error('the Add drawings dialog did not appear');
    rec.dialogS = +((Date.now() - tFiles) / 1000).toFixed(1);
    await sleep(1200); // levels are guessed from the text a moment later
    rec.rows = await b.js(`(() => {
      const fire = (e, t) => e.dispatchEvent(new Event(t, { bubbles: true }));
      for (const i of document.querySelectorAll('#stage input.up-in.bad')) { i.value = 'L3'; fire(i, 'input'); }
      const place = [...document.querySelectorAll('#stage select')].find((s) => [...s.options].some((o) => o.value === 'auto') && [...s.options].some((o) => o.value === 'none'));
      if (place) { place.value = 'auto'; fire(place, 'change'); }
      return document.querySelectorAll('#stage .up-row:not(.up-head)').length;
    })()`);
    const tAdd = Date.now();
    rec.addButton = await b.js(`(() => { const b = ${FIND_ADD}; const t = b?.textContent; b?.click(); return t; })()`);
    const added = await waitFor(`window.__toasts.find((t) => /^Added \\d+ drawing/.test(t[1]))?.[1]`, limit);
    rec.addedS = added ? +((Date.now() - tAdd) / 1000).toFixed(1) : null;
    rec.addedToast = added;
    rec.sheetsAdded = (await b.js(`fsv.S.project.sheets.length`)) - sheets0;
    const drawn = await waitFor(`window.__p.drawn()`, limit);
    rec.drawnS = drawn ? +((Date.now() - tAdd) / 1000).toFixed(1) : null;
    // placing: the toast after "Added … placing…", or alignment mode opened on a sheet that needs a look
    if (added && /placing/.test(added)) {
      const placed = await waitFor(`(() => { const i = window.__toasts.findIndex((t) => /^Added \\d+ drawing/.test(t[1])); const next = window.__toasts.slice(i + 1).find((t) => !/placing…$/.test(t[1])); return next ? next[1] : fsv.S.mode === 'align' ? 'alignment window opened' : null; })()`, limit);
      rec.placedS = placed ? +((Date.now() - tAdd) / 1000).toFixed(1) : null;
      rec.placedToast = placed ?? 'not finished within the limit';
    }
    rec.totalS = +((Date.now() - t0) / 1000).toFixed(1);
    await sleep(3000);
    rec.after = await b.js(`(async () => {
      const p = window.__p, { A, S, renderer } = fsv;
      if (S.mode !== 'view') A.setMode(S.mode);
      const steps = [];
      for (const d of [1, -1]) { steps.push(await p.timeDrawn(() => A.stepLevel(S.focus + d < 0 || S.focus + d >= S.levels.length ? -d : d))); await p.sleep(500); }
      return { levelStepMs: steps, longestFreezeMs: Math.round(window.__gap.max), freezesOver200ms: window.__gap.over200, freezesOver1s: window.__gap.over1000, heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null, ctxLost: window.__ctxLost.length, gl: renderer.info().gl, longFrames: window.__long.sort((a, b) => b.ms - a.ms).slice(0, 6), toasts: window.__toasts.map((t) => [Math.round(t[0] - ${page0}), t[1]]) };
    })()`, { timeout: 120000 });
  } catch (err) {
    rec.failed = String(err.message ?? err);
  } finally {
    rec.memPeakMB = mem.s.peak;
    rec.memEndMB = mem.s.last;
    rec.chromeProcesses = mem.s.procs;
    rec.errors = b.errors.slice(0, 5);
    mem.stop();
    await b.close();
  }
  console.log(tag + JSON.stringify(rec));
  return rec;
}

const results = [];
for (const name of names) {
  if (!CASES[name]) { console.log('unknown case', name); continue; }
  if (CASES[name].files.some((f) => !existsSync(f)) || !CASES[name].files.length) { console.log(`${name}: files missing (node perf/gen-data.mjs uploads)`); continue; }
  if (parallel > 1) {
    const runs = await Promise.all(Array.from({ length: parallel }, (_, i) => runCase(name, `[${i + 1}/${parallel}] `)));
    results.push({ case: name, parallel, runs });
  } else results.push(await runCase(name));
  writeFileSync(outFile, JSON.stringify({ base, parallel, at: new Date().toISOString(), results }, null, 1));
  await sleep(3000);
}
console.log('written', outFile);
process.exit(0);
