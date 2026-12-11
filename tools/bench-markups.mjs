// Markup load benchmark, a scenario for tools/core-check.mjs:
//   FSV_SKIP_CHECK=1 FSV_SCENARIO=tools/bench-markups.mjs FSV_N=500,2000,5000 node tools/core-check.mjs <url> [outDir]
// Fills the stack with N generated markups (shades, highlights, clouds, text, measurements, pencil) and times
// what a user does with them: pan, zoom, level steps, hover, draw, move, select, undo, the comment list.
// The browser's own markups are put back at the end.
export default async function ({ send, js, sleep }) {
  const sizes = (process.env.FSV_N ?? '500,2000,5000').split(',').map(Number);
  const out = {};
  const mode = process.env.FSV_MODE ?? 'layer'; // layer (pictures on the graphics card), cpu (pictures in memory), direct (every markup every frame)
  await js(`(() => { window.__keep = { list: fsv.MK.list, undo: fsv.MK.undo, redo: fsv.MK.redo, dirty: fsv.MK.dirty }; fsv.A.setFocus(3, false); fsv.A.fitView(); })()`);
  await sleep(1500);
  const r = await js(`(() => { const r = document.getElementById('view').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
  const move = (x, y, buttons = 0) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: buttons ? 'left' : 'none', buttons });
  const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });

  for (const n of sizes) {
    await js(`(() => { const d = fsv.markupDraw; if (d) { d.mode = ${JSON.stringify(mode === 'direct' ? 'direct' : 'layer')}; d.cpu = ${mode === 'cpu'}; } })()`);
    await js(`(${generate})(${n})`);
    await sleep(600);
    const res = await js(`(${measure})()`);
    // a real drag of one shade (press, 12 moves, release): the worst gap between frames while it moves
    const target = await js(`(() => { const S = fsv.S, lv = S.levels[S.focus]; const m = fsv.MK.list.filter((m) => m.level === lv && m.type === 'polygon').at(-1); const b = m.pts.reduce((a, p) => [a[0] + p[0] / m.pts.length, a[1] + p[1] / m.pts.length], [0, 0]); return fsv.renderer.toScreen(b); })()`);
    if (!target) throw new Error('bench: no shade to drag: ' + JSON.stringify(await js(`(() => { try { const S = fsv.S, lv = S.levels[S.focus]; return { focus: S.focus, lv, n: fsv.MK.list.length, here: fsv.MK.list.filter((m) => m.level === lv).length, types: [...new Set(fsv.MK.list.map((m) => m.type))] }; } catch (e) { return String(e); } })()`)));
    const x0 = r.x + target[0], y0 = r.y + target[1];
    await js(`window.__gaps = []; window.__last = performance.now(); window.__run = true; (function loop() { if (!window.__run) return; requestAnimationFrame(() => { const t = performance.now(); window.__gaps.push(t - window.__last); window.__last = t; loop(); }); })()`);
    const t0 = Date.now();
    await move(x0, y0); await mouse('mousePressed', x0, y0);
    for (let i = 1; i <= 12; i++) await move(x0 + i * 6, y0 + i * 3, 1);
    await mouse('mouseReleased', x0 + 72, y0 + 36);
    res.dragWallMs = Date.now() - t0;
    await sleep(400);
    res.dragFrame = await js(`(() => { window.__run = false; const g = window.__gaps.slice(1).sort((a, b) => a - b); return { worst: +g.at(-1).toFixed(1), p50: +g[g.length >> 1].toFixed(1), frames: g.length }; })()`);
    res.build = await js(`fsv.markupDraw && ({ builds: fsv.markupDraw.builds, lastMs: fsv.markupDraw.buildMs })`);
    out[n] = res;
    console.log('bench', n, JSON.stringify(res));
  }
  await js(`(() => { const k = window.__keep; fsv.MK.list = k.list; fsv.MK.undo = k.undo; fsv.MK.redo = k.redo; fsv.MK.selected = []; fsv.MkStore.markupsChanged(); fsv.MK.dirty = k.dirty; })()`);
  await sleep(500);
  return out;
}

// ---- in the page
function generate(n) {
  const { S, MK, renderer } = window.fsv;
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const [x0, y0] = renderer.toBuilding(renderer.width * 0.1, renderer.height * 0.1);
  const [x1, y1] = renderer.toBuilding(renderer.width * 0.9, renderer.height * 0.9);
  const W = x1 - x0, H = y1 - y0;
  const base = { stroke: '#e03131', fill: null, fillMode: 'solid', opacity: 1, width: 1, line: 'solid', arrowStart: 'None', arrowEnd: 'None', fontSize: 10, textColor: '#e03131' };
  const cols = ['#e03131', '#9c36b5', '#3b5bdb', '#1c7ed6', '#2f9e44', '#fcc419'];
  const sheetOf = (lv) => S.project.sheets.find((s) => s.level === lv && S.settings.activeSets.includes(s.set))?.id ?? S.project.sheets.find((s) => s.level === lv)?.id;
  const list = [];
  for (let i = 0; i < n; i++) {
    // 60 % on the focus level, the rest on the others
    const li = rnd() < 0.6 ? S.focus : Math.floor(rnd() * S.levels.length);
    const level = S.levels[li];
    const cx = x0 + rnd() * W, cy = y0 + rnd() * H;
    const s = (0.01 + rnd() * 0.04) * W;
    const c = cols[i % cols.length];
    const t = rnd();
    let type, pts, style = { ...base, stroke: c, textColor: c }, extra = {};
    const poly = (k) => Array.from({ length: k }, (_, j) => { const a = (j / k) * Math.PI * 2, rr = s * (0.6 + 0.4 * rnd()); return [cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]; });
    if (t < 0.35) { type = 'polygon'; pts = poly(5 + Math.floor(rnd() * 8)); style = { ...style, fill: c, fillOpacity: 1, opacity: 0.45, blend: 'multiply' }; extra.subject = 'Shade'; }
    else if (t < 0.5) { type = 'highlight'; pts = [[cx, cy], [cx + s * 2, cy + s]]; style = { ...style, stroke: '#ffd43b', fill: '#ffd43b', opacity: 0.35, width: 0 }; }
    else if (t < 0.6) { type = 'rect'; pts = [[cx, cy], [cx + s * 2, cy + s]]; style = { ...style, fill: c }; }
    else if (t < 0.7) { type = 'cloud'; pts = poly(6); style = { ...style, line: 'cloud' }; }
    else if (t < 0.8) { type = 'textbox'; pts = [[cx, cy], [cx + s * 3, cy + s]]; style = { ...style, fill: '#ffffff' }; extra.text = 'Check duct size against schedule ' + i; }
    else if (t < 0.85) { type = 'arrow'; pts = [[cx, cy], [cx + s * 2, cy + s]]; style = { ...style, arrowEnd: 'OpenArrow' }; }
    else if (t < 0.9) { type = 'distance'; pts = [[cx, cy], [cx + s * 2, cy]]; style = { ...style, arrowStart: 'Butt', arrowEnd: 'Butt' }; }
    else if (t < 0.95) { type = 'area'; pts = poly(6); style = { ...style, fill: c }; }
    else if (t < 0.98) { type = 'ink'; pts = []; extra.inks = [Array.from({ length: 200 }, (_, j) => [cx + j * s * 0.02, cy + Math.sin(j / 6) * s * 0.3])]; style = { ...style, width: 1.5 }; }
    else { type = 'note'; pts = [[cx, cy]]; style = { ...style, fill: '#ffd43b' }; extra.text = 'Note ' + i; }
    list.push({ id: 'bench-' + i, type, level, sheet: sheetOf(level), pts, text: '', style, author: i % 3 ? 'EWC' : 'QS', subject: type, created: '2026-12-11T00:00:00.000Z', modified: '2026-12-11T00:00:00.000Z', state: 'None', replies: [], ...extra });
  }
  MK.list = list;
  MK.selected = [];
  MK.undo = [];
  MK.redo = [];
  window.fsv.MkStore.markupsChanged();
}

async function measure() {
  const { S, A, MK, renderer, MkStore } = window.fsv;
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const cv = document.getElementById('view');
  const stat = (a) => { const s = [...a].sort((x, y) => x - y); return { avg: +(a.reduce((p, q) => p + q, 0) / a.length).toFixed(1), p95: +s[Math.floor(s.length * 0.95)].toFixed(1), max: +s.at(-1).toFixed(1) }; };
  const frames = async (count, step) => { const t = []; let last = performance.now(); for (let i = 0; i < count; i++) { step(i); await raf(); const now = performance.now(); t.push(now - last); last = now; } return stat(t); };
  const time = (fn, reps = 1) => { const t0 = performance.now(); for (let i = 0; i < reps; i++) fn(); return +((performance.now() - t0) / reps).toFixed(2); };
  const o = { n: MK.list.length, onFocus: MK.list.filter((m) => m.level === S.levels[S.focus]).length };
  window.fsv.showTab('stack');
  await raf(); await raf();

  // the plan
  o.drawJs = time(() => renderer.draw(), 10); // script time of one frame (the GPU's share is in the frame gaps below)
  o.pan = await frames(60, (i) => A.panBy(i < 30 ? 4 : -4, i < 30 ? 2 : -2));
  o.zoom = await frames(24, (i) => A.zoomAt(renderer.width / 2, renderer.height / 2, i < 12 ? 1.12 : 1 / 1.12));
  A.fitView();
  const steps = [];
  for (let i = 0; i < 6; i++) {
    const t0 = performance.now(); A.stepLevel(i < 3 ? 1 : -1);
    let worst = 0, last = t0;
    while (performance.now() - t0 < 200) { await raf(); worst = Math.max(worst, performance.now() - last); last = performance.now(); }
    steps.push(worst);
  }
  o.levelStep = stat(steps);
  await sleep(300);

  // the pointer: script time of one mouse move over the plan
  const box = cv.getBoundingClientRect();
  const mv = (i) => cv.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, bubbles: true, clientX: box.left + box.width * (0.15 + 0.7 * ((i * 37) % 100) / 100), clientY: box.top + box.height * (0.15 + 0.7 * ((i * 53) % 100) / 100) }));
  o.hoverMs = time(() => mv(Math.floor(Math.random() * 100)), 200);
  o.hoverFrames = await frames(40, (i) => mv(i));

  // edits
  const lv = S.levels[S.focus];
  const one = MK.list.find((m) => m.level === lv && m.type === 'polygon');
  o.selectMs = time(() => MkStore.select([one.id]));
  await raf(); await raf();
  o.snapshotMs = time(() => MkStore.beginEdit([one.id]), 3);
  o.serializeMs = time(() => MkStore.markupFileText(), 3);
  o.editMs = time(() => MkStore.editMarkups([one.id], (m) => { m.style = { ...m.style, opacity: 0.5 }; }));
  const tA = performance.now(); await raf(); await raf(); o.afterEditFrames = +(performance.now() - tA).toFixed(1);
  o.addMs = time(() => MkStore.addMarkup('rect', [[one.pts[0][0], one.pts[0][1]], [one.pts[0][0] + 50, one.pts[0][1] + 30]]));
  await raf(); await raf();
  o.undoMs = time(() => MkStore.undoMarkup());
  await raf(); await raf();
  await sleep(450); // the debounced save to the browser
  // the comment list
  window.fsv.showTab('comments');
  await raf(); await raf();
  o.commentsMs = time(() => window.fsv.renderComments());
  o.commentRows = document.querySelectorAll('#cm-list .cm-row').length;
  o.selectWithList = time(() => MkStore.select([MK.list.find((m) => m.level === lv && m.type === 'rect').id]));
  const tB = performance.now(); await raf(); await raf(); o.selectWithListFrames = +(performance.now() - tB).toFixed(1);
  o.panWithList = await frames(30, (i) => A.panBy(i < 15 ? 4 : -4, 0));
  MkStore.select([]);
  window.fsv.showTab('stack');
  await raf();
  return o;
}
