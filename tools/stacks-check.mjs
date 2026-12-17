// Saved stacks in a real browser: two stacks, back to where each was left, and opening one from its saved file.
// Usage: node tools/stacks-check.mjs [output folder]   (starts its own server; needs a build in dist/)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, sleep, waitApp } from '../perf/lib/cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[2] || mkdtempSync(join(tmpdir(), 'fsv-stacks-')));
mkdirSync(out, { recursive: true });
const port = 5390 + Math.floor(Math.random() * 200);
const url = `http://127.0.0.1:${port}/`;
let server;
const start = async () => {
  server = spawn(process.execPath, [join(root, 'tools/serve.mjs'), '--port', String(port), '--no-project'], { stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) return;
    await sleep(100);
  }
  throw Error('server did not start');
};
const stop = () => new Promise((r) => { server.once('exit', r); server.kill(); });

await start();
const b = await launch({ win: '1366,820', scale: 1 });
const js = (e) => b.js(e, { timeout: 60000, gesture: true });
const until = async (e, what = e) => {
  for (let i = 0; i < 240; i++) {
    if (await js(e).catch(() => false)) return;
    await sleep(250);
  }
  throw Error('Timed out waiting for ' + what);
};
const shot = async (name) => writeFileSync(join(out, name + '.png'), Buffer.from((await b.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
const menu = (text) => js(`document.querySelector('.rfile').click(); [...document.querySelectorAll('.smenu button')].find((x) => x.textContent.includes('${text}')).click()`);
const pdfs = join(root, 'public/project/pdf');
const names = readdirSync(pdfs).filter((f) => /\.pdf$/i.test(f)).slice(0, 4).map((f) => join(pdfs, f));
/** Picks files in the dialog that is waiting for them, and makes a new stack. */
const make = async (files, name, open) => {
  await js(`{ const I = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { if (this.type === 'file') { this.id = 'probe'; document.body.append(this); } else I.call(this); }; }`);
  await open();
  await until(`!!document.getElementById('probe')`);
  const { objectId } = (await b.send('Runtime.evaluate', { expression: `document.getElementById('probe')` })).result.result;
  await b.send('DOM.setFileInputFiles', { files, objectId });
  await until(`document.querySelectorAll('.up-row input.up-in').length === ${files.length}`);
  await js(`{ const q = (s) => document.querySelector(s); document.querySelectorAll('.up-row input.up-in').forEach((e, i) => { e.value = 'L' + (i + 1); e.dispatchEvent(new Event('input')); });
    const n = q('.up-opts input.up-in'); n.value = ${JSON.stringify(name)}; n.dispatchEvent(new Event('input')); const h = q('.up-dlg select[title^="How"]'); h.value = 'none'; h.dispatchEvent(new Event('change')); q('.up-dlg button.on').click(); }`);
  await until(`window.fsv?.S.project.name === ${JSON.stringify(name)}`);
  await waitApp(b.js);
  await sleep(1200);
};
const state = () => js(`(({ S, MK }) => ({ name: S.project.name, level: S.levels[S.focus], zoom: +S.view.zoom.toFixed(4), x: Math.round(S.view.x), y: Math.round(S.view.y), notes: MK.list.map((m) => m.text) }))(window.fsv)`);
const rows = () => js(`[...document.querySelectorAll('.ss-open')].map((a) => a.querySelector('b').textContent + ' | ' + a.querySelector('span').textContent)`);

try {
  await b.send('Page.navigate', { url });
  await until(`!!document.querySelector('.start-hint')`);
  await make(names.slice(0, 2), 'Plumbing A', () => js(`document.getElementById('stage').click()`));
  await js(`{ const { S, A, MkStore } = window.fsv; A.setFocus(1, false); A.zoomAt(500, 300, 3.3); MkStore.addMarkup('note', [[900, 700]], { text: 'left here' }); MkStore.select([]); }`);
  await sleep(1500);
  const left = await state();
  assert.deepEqual([left.level, left.notes], ['L2', ['left here']]);

  await menu('Saved stacks');
  await until(`!!document.querySelector('.ss-open')`);
  await make(names.slice(2, 4), 'ACMV "B" & c', () => js(`[...document.querySelectorAll('.ss .buttons button')].find((x) => x.textContent.startsWith('New stack')).click()`));
  assert.equal((await state()).notes.length, 0);

  await menu('Saved stacks');
  await until(`document.querySelectorAll('.ss-open').length === 2`);
  const list = await rows();
  console.log(list.join('\n'));
  assert.equal(list[0], 'ACMV "B" & c | Open now');
  assert.match(list[1], /^Plumbing A \| 2 drawings · last on L2 · today /);
  await shot('saved-stacks');
  await js(`document.querySelectorAll('.ss-open')[1].click()`);
  await until(`window.fsv?.S.project.name === 'Plumbing A'`);
  await waitApp(b.js);
  await sleep(1000);
  assert.deepEqual(await state(), left);
  await shot('reopened');
  console.log('Verified return to the same floor, view and markup', JSON.stringify(left));

  // the viewer opened without an address: the stack worked on last, not the first by name
  await b.send('Page.navigate', { url });
  await until(`window.fsv?.S.project.name === 'Plumbing A'`);

  await js(`window.showSaveFilePicker = async (o) => ({ name: o.suggestedName, createWritable: async () => ({ write: async (x) => { window.__file = { name: o.suggestedName, text: await new Blob([x]).text() }; }, close: async () => {} }) })`);
  await menu('Saved stacks');
  await until(`document.querySelectorAll('.ss-open').length === 2`);
  await js(`[...document.querySelectorAll('.ss-row')].find((r) => r.textContent.includes('ACMV')).querySelector('button').click()`);
  await until(`!!window.__file`);
  const file = await js(`window.__file`);
  const path = join(out, file.name);
  writeFileSync(path, file.text);
  assert.equal(file.name, 'ACMV _B_ & c - Floor Stack.html');
  await sleep(500);
  await stop();
  await b.send('Page.navigate', { url: pathToFileURL(path).href });
  await until(`document.getElementById('w')?.hidden === false`, 'the note that the viewer is not running');
  await shot('waiting');
  await start();
  await until(`window.fsv?.S.project.name === 'ACMV "B" & c'`, 'the stack from its file');
  console.log('Verified the saved file waits for the viewer and opens its stack');

  await waitApp(b.js);
  await b.send('Page.navigate', { url: url + '?local=Never+made' });
  await until(`document.querySelectorAll('.ss-start .ss-open').length === 2`);
  assert.match(await js(`document.querySelector('.start-hint').textContent`), /“Never made” is not in this browser/);
  await shot('start-screen');
  console.log('Verified an unknown stack offers the saved ones');
  const bad = b.errors.filter((e) => !/Failed to fetch|ERR_CONNECTION_REFUSED|net::/.test(String(e?.text ?? e)));
  assert.deepEqual(bad, []);
  console.log('Screenshots', out);
} catch (err) {
  console.error(err, b.errors);
  await shot('failure').catch(() => {});
  process.exitCode = 1;
} finally {
  await b.close();
  server.kill();
}
process.exit(process.exitCode ?? 0);
