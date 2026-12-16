// Does the tutorial cost anything? Compares the viewer in normal use with the viewer in tutorial mode.
//   node perf/tutorial-check.mjs <baseUrl> [<baseUrl of a server started with --no-project>]
// Checks, in a real Chrome:
//   normal    the tutorial's files are not requested; no frame is drawn while idle; level-step and zoom timings
//   tutorial  the card is up and follows the steps; no frame is drawn while idle with the card open; the plan
//             has the same size as in normal use; the same timings; its storage is apart from the project's
//   empty     (second address) the viewer starts with no project and offers the tutorial; the tutorial opens the sample
// Prints PASS / FAIL lines and one JSON object; exit code 1 if anything failed.
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launch, sleep, waitApp } from './lib/cdp.mjs';

const base = (process.argv[2] ?? 'http://127.0.0.1:4273/').replace(/\/?$/, '/');
const emptyBase = process.argv[3] ? process.argv[3].replace(/\/?$/, '/') : null;
const out = {};
let failed = 0;
const say = (ok, name, detail) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

const MEASURE = `(async () => {
  const p = window.__p, { A, S, renderer } = window.fsv;
  const t0 = performance.now();
  while (!p.drawn() && performance.now() - t0 < 30000) await p.raf();
  const openMs = Math.round(performance.now());
  // settle: tiles and look-ahead of the start view
  for (let i = 0, last = -1; i < 80 && (last !== renderer.frames || p.busy() || p.ahead()); i++) { last = renderer.frames; await p.sleep(500); }
  const f0 = renderer.frames;
  await p.sleep(2000);
  const idleFrames = renderer.frames - f0;
  const cv = document.getElementById('view');
  const size = [cv.width, cv.height, cv.clientWidth, cv.clientHeight];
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
    return { ms: performance.now() - t, worst };
  };
  const steps = [];
  for (let k = 0; k < 3; k++) for (const d of [1, 1, -1, -1]) { steps.push(await step(S.focus + d < 0 || S.focus + d >= S.levels.length ? -d : d)); await p.sleep(350); }
  // 30 zoom steps, one per frame: the longest frame
  let worstZoom = 0, last = performance.now();
  for (let i = 0; i < 30; i++) {
    A.zoomAt(renderer.width / 2, renderer.height / 2, i < 15 ? 1.06 : 1 / 1.06);
    await p.raf();
    const now = performance.now();
    worstZoom = Math.max(worstZoom, now - last);
    last = now;
  }
  return { openMs, idleFrames, size, steps, worstZoomFrame: Math.round(worstZoom), project: S.project.name, sets: S.settings.activeSets, ctxLost: window.__ctxLost.length };
})()`;

async function session(url, extra) {
  const b = await launch();
  const reqs = [];
  await b.send('Network.enable');
  b.on('Network.requestWillBeSent', (p) => reqs.push(p.request.url));
  const missing = [];
  b.on('Network.responseReceived', (p) => { if (p.response.status >= 400) missing.push(`${p.response.status} ${new URL(p.response.url).pathname}`); });
  try {
    await b.send('Page.navigate', { url });
    const started = await b.js(`(async () => { const t0 = performance.now(); while (!window.fsv && !document.body?.dataset.start && performance.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 50)); return window.fsv ? 'app' : document.body?.dataset.start ? 'start' : 'none'; })()`);
    if (started === 'none' || (started !== 'app' && url !== emptyBase)) {
      throw new Error(`Unexpected startup state "${started}" at ${url}. Check the build mode and project files. ${[...missing, ...b.errors].join(' | ')}`);
    }
    let m = null;
    if (started === 'app') {
      await waitApp(b.js);
      m = await b.js(MEASURE, { timeout: 180000 });
    }
    const more = extra ? await extra(b, started) : null;
    return { started, m, more, reqs, missing, errors: b.errors.slice(0, 5) };
  } finally {
    await b.close();
  }
}
const summary = (m) => ({ openMs: m.openMs, idleFrames: m.idleFrames, levelStepMs: Math.round(med(m.steps.map((s) => s.ms))), levelWorstFrameMs: Math.round(med(m.steps.map((s) => s.worst))), levelWorstFrameMax: Math.round(Math.max(...m.steps.map((s) => s.worst))), worstZoomFrame: m.worstZoomFrame, canvas: m.size.join('x') });

// ---- normal use
const normal = await session(base, async (b) => {
  await sleep(4000); // past the point where the search index used to be fetched
  return b.js(`({ card: !!document.querySelector('.tut-card'), button: !!document.querySelector('#tabstrip .ic svg') && !![...document.querySelectorAll('#tabstrip button')].find((x) => /Tutorial/.test(x.title)), keys: Object.keys(localStorage).filter((k) => k.includes('Tutorial sample')).length })`);
});
out.normal = summary(normal.m);
say(!normal.reqs.some((u) => /\/assets\/tutorial-/.test(u)), 'normal: the tutorial files are not downloaded', `${normal.reqs.length} requests`);
say(!normal.reqs.some((u) => /\/text\//.test(u)), 'normal: the search index is not fetched at start (fix 4)');
say(normal.m.idleFrames <= 1, 'normal: nothing is drawn while idle', `${normal.m.idleFrames} frames in 2 s`);
say(!normal.more.card && normal.more.button, 'normal: no tutorial card; the tutorial button is in the ribbon');
say(!normal.errors.length, 'normal: no page errors', normal.errors.join(' | ').slice(0, 900));

// ---- the search index still loads when Find is opened
const find = await session(base, async (b) => {
  await b.js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }))`);
  await sleep(2500);
  return null;
});
say(find.reqs.filter((u) => /\/text\//.test(u)).length > 0, 'normal: Ctrl+F loads the search index', `${find.reqs.filter((u) => /\/text\//.test(u)).length} files`);

// ---- tutorial mode
const tut = await session(base + '?tutorial=1', async (b) => {
  const r = {};
  const state = () => b.js(`(() => { const c = document.querySelector('.tut-card'); const ring = document.querySelector('.tut-ring'); return c ? { title: c.querySelector('.tut-title').textContent, count: c.querySelector('.tut-count').textContent, done: !!c.querySelector('.tut-try.ok'), ring: !!ring && !ring.hidden, box: (({ left, top, width, height }) => [left, top, width, height].map(Math.round))(c.getBoundingClientRect()) } : null; })()`);
  const next = () => b.js(`document.querySelector('.tut-card .tut-next')?.click()`);
  for (let i = 0; i < 40 && !(await state()); i++) await sleep(100);
  r.first = await state();
  await next();
  r.level0 = await state();
  await b.js(`fsv.A.stepLevel(fsv.S.focus > 0 ? -1 : 1)`);
  await sleep(400);
  r.level1 = await state();
  await next(); await next(); await next(); // floors above and below, zoom, then the sheet-set step
  r.set0 = await state();
  await b.js(`[...document.querySelectorAll('#doctabs .dtab')].find((e) => e.textContent.includes('(MV)'))?.click()`);
  await sleep(500);
  r.set1 = await state();
  r.sets = await b.js(`fsv.S.settings.activeSets`);
  // idle with the card open
  await sleep(4000);
  r.idle = await b.js(`(async () => { const f0 = fsv.renderer.frames; await new Promise((r) => setTimeout(r, 2000)); return fsv.renderer.frames - f0; })()`);
  r.keys = await b.js(`({ tutorial: Object.keys(localStorage).filter((k) => k.includes('Tutorial sample')).length, title: document.title })`);
  // to the end, then close
  for (let i = 0; i < 12; i++) await next();
  r.last = await state();
  await b.js(`[...document.querySelectorAll('.tut-card .tut-btn')].find((x) => x.textContent === 'Keep exploring')?.click()`);
  await sleep(200);
  r.closed = !(await state());
  r.doneFlag = await b.js(`localStorage.getItem('floor-stack-viewer/tutorialDone')`);
  // the ribbon button brings it back
  await b.js(`[...document.querySelectorAll('#tabstrip button')].find((x) => /tutorial/i.test(x.title))?.click()`);
  await sleep(300);
  r.reopened = await state();
  return r;
});
out.tutorial = summary(tut.m);
const t = tut.more;
out.tutorialSteps = { first: t.first?.title, count: t.first?.count, last: t.last?.title };
say(tut.reqs.some((u) => /\/assets\/tutorial-.*\.js/.test(u)) && !!t.first, 'tutorial: the card is shown', t.first ? `"${t.first.title}" (${t.first.count})` : '');
say(tut.m.project === 'Tutorial sample building' && t.keys.tutorial > 0, 'tutorial: opened under its own project name, with its own storage', `${t.keys.tutorial} keys`);
say(t.level0 && !t.level0.done && t.level1?.done, 'tutorial: "go to another floor" is noticed', t.level0?.title);
say(t.set0 && !t.set0.done && t.set0.ring && t.set1?.done && t.sets.length === 2, 'tutorial: switching the MV set on is noticed, and its tab is ringed', t.set0?.title);
say(t.idle <= 1 && tut.m.idleFrames <= 1, 'tutorial: nothing is drawn while idle with the card open', `${tut.m.idleFrames} and ${t.idle} frames in 2 s`);
say(out.tutorial.canvas === out.normal.canvas, 'tutorial: the plan has the same size as in normal use', out.tutorial.canvas);
say(/own drawings/i.test(t.last?.title ?? '') && t.closed && t.doneFlag === '1' && !!t.reopened, 'tutorial: runs to the end, closes, and reopens from the ribbon button');
say(!tut.errors.length && tut.m.ctxLost === 0, 'tutorial: no page errors, no lost graphics context', tut.errors.join(' | ').slice(0, 900));
// speed: the tutorial must not make the viewer slower (allowing for run-to-run noise: 25 % or 30 ms)
const slower = (a, b) => b > a * 1.25 && b - a > 30;
say(!slower(out.normal.levelStepMs, out.tutorial.levelStepMs), 'speed: level step, until drawn in full', `normal ${out.normal.levelStepMs} ms, tutorial ${out.tutorial.levelStepMs} ms`);
say(!slower(out.normal.levelWorstFrameMs, out.tutorial.levelWorstFrameMs), 'speed: level step, worst gap between frames (median)', `normal ${out.normal.levelWorstFrameMs} ms, tutorial ${out.tutorial.levelWorstFrameMs} ms`);
say(!slower(out.normal.worstZoomFrame, out.tutorial.worstZoomFrame), 'speed: longest frame in 30 zoom steps', `normal ${out.normal.worstZoomFrame} ms, tutorial ${out.tutorial.worstZoomFrame} ms`);

// ---- the app with no project shipped
if (emptyBase) {
  const empty = await session(emptyBase, async (b) => {
    for (let i = 0; i < 30 && !(await b.js(`!!document.querySelector('.start-tutorial')`)); i++) await sleep(100);
    return b.js(`({ hint: document.querySelector('.start-hint b')?.textContent, link: document.querySelector('.start-tutorial')?.textContent, href: document.querySelector('.start-tutorial')?.getAttribute('href'), note: document.querySelector('.start-hint .dim')?.textContent ?? '' })`);
  });
  out.empty = empty.more;
  say(empty.started === 'start' && !!empty.more.link && !empty.more.note, 'empty app: starts with the drop target and offers the tutorial', empty.more.link ?? '');
  say(!empty.reqs.some((u) => /\/assets\/tutorial-/.test(u)), 'empty app: the tutorial files are not downloaded');
  say(!empty.missing.length && !empty.errors.length, 'empty app: no request fails (nothing is asked for that is not there), no page errors', [...empty.missing, ...empty.errors].join(' | '));
  // adding a drawing from the start screen: file dialog, Add drawings dialog, then the viewer opens on the new stack
  const file = fileURLToPath(new URL('../public/project/pdf/', import.meta.url)) + readdirSync(new URL('../public/project/pdf/', import.meta.url)).find((f) => f.endsWith('.pdf'));
  const up = await session(emptyBase, async (b) => {
    const r = {};
    await b.send('DOM.enable');
    await b.send('Page.setInterceptFileChooserDialog', { enabled: true });
    let chosen = false;
    b.on('Page.fileChooserOpened', (p) => { chosen = true; void b.send('DOM.setFileInputFiles', { files: [file], backendNodeId: p.backendNodeId }); });
    const at = await b.js(`(() => { const r = document.querySelector('.start-hint').getBoundingClientRect(); return [r.left + r.width / 2, r.top + 24]; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 });
    for (let i = 0; i < 50 && !chosen; i++) await sleep(100);
    r.fileDialog = chosen;
    const add = `[...document.querySelectorAll('#stage button.pb.on')].find((x) => /^Add \\d+$/.test(x.textContent.trim()))`;
    for (let i = 0; i < 150 && !(await b.js(`!!(${add})`)); i++) await sleep(100);
    r.addButton = await b.js(`(${add})?.textContent ?? null`);
    await b.js(`(() => { for (const i of document.querySelectorAll('#stage input.up-in.bad')) { i.value = 'L3'; i.dispatchEvent(new Event('input', { bubbles: true })); } })()`);
    await sleep(300);
    await b.js(`(${add})?.click()`);
    // the page reloads on the new stack
    for (let i = 0; i < 300; i++) {
      await sleep(200);
      const s = await b.js(`({ local: new URLSearchParams(location.search).get('local'), app: !!window.fsv, sheets: window.fsv?.S.project.sheets.length ?? 0 })`).catch(() => null);
      if (s?.app && s.sheets) { r.opened = s; break; }
    }
    return r;
  });
  say(up.more.fileDialog && !!up.more.addButton && !!up.more.opened?.local && up.more.opened.sheets === 1, 'empty app: a drawing added from the start screen opens as a new stack', JSON.stringify(up.more));
  say(!up.errors.length, 'empty app: adding a drawing raises no page error', up.errors.join(' | '));
  const sample = await session(emptyBase + '?tutorial=1', async (b) => b.js(`({ card: !!document.querySelector('.tut-card'), base: fsv.S.base })`));
  say(sample.started === 'app' && sample.more.card && sample.more.base === './sample/' && sample.m.project === 'Tutorial sample building', 'empty app: the tutorial opens the sample from ./sample/', sample.more.base);
}

console.log(JSON.stringify(out, null, 1));
process.exit(failed ? 1 : 0);
