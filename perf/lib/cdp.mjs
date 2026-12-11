// Headless Chrome over the DevTools protocol, no dependencies (Node 22+: global fetch and WebSocket).
// Same Chrome flags as tools/core-check.mjs, so timings compare with the project's own check log.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function chromePath() {
  const exe = [
    process.env.CHROME,
    `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
    '/usr/bin/google-chrome',
  ].find((p) => p && existsSync(p));
  if (!exe) throw new Error('No Chrome or Edge found (set CHROME)');
  return exe;
}

/**
 * Starts one Chrome with its own profile and connects to its first page.
 * profile: a folder to reuse (warm cache); omitted = a new, empty one that is deleted on close.
 */
export async function launch({ win = '1534,900', scale = 1.25, profile } = {}) {
  const own = !profile;
  const dir = profile ?? mkdtempSync(join(tmpdir(), 'fsv-perf-'));
  const port = 9300 + Math.floor(Math.random() * 600);
  const chrome = spawn(chromePath(), [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`,
    `--force-device-scale-factor=${scale}`, `--window-size=${win}`, '--no-first-run', '--enable-unsafe-swiftshader', '--hide-scrollbars', 'about:blank',
  ], { stdio: 'ignore' });
  let page;
  for (let i = 0; i < 80 && !page; i++) {
    await sleep(250);
    try {
      page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
    } catch { /* not up yet */ }
  }
  if (!page) {
    chrome.kill();
    throw new Error('Chrome did not start');
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const waiting = new Map();
  const handlers = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    else if (msg.method) for (const fn of handlers.get(msg.method) ?? []) fn(msg.params);
  };
  const send = (method, params = {}) => new Promise((res) => { waiting.set(++id, res); ws.send(JSON.stringify({ id, method, params })); });
  const on = (method, fn) => { if (!handlers.has(method)) handlers.set(method, []); handlers.get(method).push(fn); };
  /** Evaluates an expression in the page (promises are awaited); throws what the page threw. */
  const js = async (expression, { gesture = false, timeout = 0 } = {}) => {
    const call = send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: gesture });
    const r = timeout ? await Promise.race([call, sleep(timeout).then(() => ({ timedOut: true }))]) : await call;
    if (r.timedOut) throw new Error(`page did not answer in ${timeout} ms`);
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
    return r.result?.result?.value;
  };
  const errors = [];
  on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text));
  on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' ')); });
  await send('Runtime.enable');
  await send('Page.enable');
  // count lost graphics contexts, as tools/core-check.mjs does
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__ctxLost = []; { const add = HTMLCanvasElement.prototype.addEventListener; HTMLCanvasElement.prototype.addEventListener = function (type, fn, o) { if ((type === 'webglcontextlost' || type === 'contextlost') && !this.__counted) { this.__counted = true; add.call(this, 'webglcontextlost', () => window.__ctxLost.push(['webgl', Math.round(performance.now())])); add.call(this, 'contextlost', () => window.__ctxLost.push(['2d', Math.round(performance.now())])); } return add.call(this, type, fn, o); }; }` });
  const close = async () => {
    try { ws.close(); } catch { /* gone */ }
    chrome.kill();
    if (own) {
      await sleep(400);
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* still locked: left in the temp folder */ }
    }
  };
  return { send, on, js, close, errors, pid: chrome.pid, profile: dir };
}

/** In-page helpers every script uses; evaluate once after the app is up. */
export const PAGE_HELPERS = `(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const R = () => window.fsv.renderer;
  window.__p = {
    sleep, raf,
    /** the plan is drawn in full (every tile it needs is on the graphics card) and no level change is animating */
    drawn: () => !!window.fsv && R().complete === true && !window.fsv.S.anim,
    busy: () => (R().sharp?.busy ?? 0),
    ahead: () => (R().sharp?.aheadBusy ?? 0),
    /** ms until the plan is drawn in full again after fn(); at least two frames are let through first */
    async timeDrawn(fn, limit = 20000) {
      const t0 = performance.now();
      fn();
      await raf(); await raf();
      while (!window.__p.drawn() && performance.now() - t0 < limit) await raf();
      return Math.round(performance.now() - t0);
    },
    /** ms until the sharp pass (re-render from the PDF) has started and finished after fn() */
    async timeSharp(fn, limit = 60000) {
      const log0 = R().info().sharpLog.length;
      const t0 = performance.now();
      fn();
      let started = false;
      while (performance.now() - t0 < limit) {
        await sleep(40);
        const b = window.__p.busy();
        if (b > 0) started = true;
        else if (started) break;
        else if (performance.now() - t0 > 2500 && R().info().sharpLog.length !== log0) break; // came and went between two looks
        else if (performance.now() - t0 > 6000) return { ms: null, note: 'no sharp pass started' };
      }
      await raf();
      return { ms: Math.round(performance.now() - t0), timedOut: performance.now() - t0 >= limit };
    },
  };
  return true;
})()`;

/** Waits for the app to start; returns ms since navigation when window.fsv appeared, or throws. */
export async function waitApp(js, limit = 60000) {
  const t = await js(`(async () => { const t0 = performance.now(); while (!window.fsv && performance.now() - t0 < ${limit}) await new Promise((r) => setTimeout(r, 25)); return window.fsv ? Math.round(performance.now()) : null; })()`);
  if (t == null) throw new Error('app did not start: ' + (await js(`document.getElementById('status')?.textContent`)));
  await js(PAGE_HELPERS);
  return t;
}
