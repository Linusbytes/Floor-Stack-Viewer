// Import a real ten-page PDF through the startup UI. Test the browser download path in a fresh profile.
// Usage: node tools/binder-check.mjs http://127.0.0.1:18682/ [output folder]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { unzipSync } from 'fflate';
import { launch, sleep, waitApp } from '../perf/lib/cdp.mjs';
import { makeReviewedBinder } from './binder-example.mjs';
import { openBinder } from '../src/markup/pdfio.ts';

const url = process.argv[2] || 'http://127.0.0.1:18682/';
const demo = new URL(url).pathname.endsWith('/binder.html');
const folder = resolve(process.argv[3] || tmpdir());
mkdirSync(folder, { recursive: true });
const dir = mkdtempSync(join(folder, 'binder-check-'));
console.log('Artifacts', dir);
const b = await launch({ win: '1366,820', scale: 1 });
const js = expr => b.js(expr, { timeout: 60000, gesture: true });
const until = async (test, msg) => {
  for (let i = 0; i < 200; i++) {
    if (await test()) return;
    await sleep(100);
  }
  throw Error('Timed out waiting for ' + msg);
};
const waitFor = expr => until(() => js(expr), expr);
const click = selector => js(`document.querySelector('${selector}').click()`);
const select = (selector, value, type = 'change') => js(`{
  const el = document.querySelector('${selector}'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('${type}'));
}`);
const screenshot = async name => {
  const { result } = await b.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(dir, name + '.png'), Buffer.from(result.data, 'base64'));
};
const drop = async (data, name, target) => js(`{
  const dt = new DataTransfer();
  dt.items.add(new File([Uint8Array.from(atob('${Buffer.from(data).toString('base64')}'), c => c.charCodeAt(0))], '${name}', {type:'application/pdf'}));
  document.querySelector('${target}').dispatchEvent(new DragEvent('drop', {dataTransfer:dt,bubbles:true,cancelable:true}));
}`);
const picker = async (kind = 'annotated') => {
  await click('.rfile');
  await js(`[...document.querySelectorAll('.smenu button')].find(btn => btn.textContent.includes('Export ${kind} PDF')).click()`);
  await waitFor('!!document.querySelector("dialog.bp[open]")');
};
const checked = () => js(`[...document.querySelectorAll('.bp-row')].flatMap((row, i) => row.querySelector('input').checked ? [i + 1] : [])`);
const quick = label => js(`[...document.querySelectorAll('.bp .quick button')].find(btn => btn.textContent === '${label}').click()`);
const download = async ext => {
  // DevTools writes repeated suggested names to the same path. Use a fresh folder for each action.
  const target = mkdtempSync(join(dir, 'download-'));
  await b.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: target });
  await click('.bp button.on');
  const file = () => readdirSync(target).find(name => name.endsWith(ext));
  await until(() => file(), ext + ' file');
  return readFileSync(join(target, file()));
};
const pages = async (data, expected, annotated = false) => {
  const pdf = await openBinder(data);
  assert.equal(pdf.pageCount, expected.length);
  const entries = pdf.sourceMap();
  assert.deepEqual(entries.map(row => row.page), expected);
  for (const [i, row] of entries.entries()) {
    const ctx = { ...row, fileName: row.source, level: 'L' + row.page, dpi: 200, align: [1,0,0,1,0,0] };
    const notes = pdf.readAnnotations(ctx, i + 1).annots.filter(a => a.markup && !a.isReplyOrState);
    assert.equal(notes.length, annotated && row.page % 2 ? 1 : 0);
    if (notes.length) assert.match(notes[0].markup.text, new RegExp('^L' + row.page + ' '));
  }
};

try {
  await b.send('Page.navigate', { url });
  await sleep(800);
  if (!demo) {
    await waitFor('!!document.querySelector(".start-hint")');
    await drop(await makeReviewedBinder(), 'Training review.pdf', '#stage');
  }
  await waitFor('document.querySelectorAll(".up-row input.up-in").length === 10');
  if (!demo) {
    await js(`document.querySelectorAll('.up-row input.up-in').forEach((el,i) => {
      el.value = 'L' + (i+1); el.dispatchEvent(new Event('input'));
    })`);
    await select('.up-dlg select[title^="How"]', 'none');
  }
  assert.equal(await js('document.querySelector(".up-notes input").checked'), true);
  await click('.up-dlg button.on');
  await sleep(1300);
  await waitApp(b.js);
  await waitFor('fsv.MK.list.length === 5');
  assert.equal(await js('new Set(fsv.S.project.sheets.map(s => s.pdf)).size'), 1);
  if (demo) {
    await waitFor('!!document.querySelector("dialog.bp[open]")');
    await click('.bp .buttons button:not(.on)');
  }
  await js(`{
    const m = fsv.MK.list.find(m => m.level === 'L7');
    fsv.MkStore.editMarkups([m.id], note => { note.text = 'L7 review updated'; });
    window.showDirectoryPicker = window.showSaveFilePicker = undefined;
    window.__alerts = []; window.alert = msg => window.__alerts.push(msg);
  }`);
  await picker();
  const odd = [1,3,5,7,9], even = [2,4,6,8,10];
  assert.deepEqual(await checked(), odd);
  await select('.bp-other', 'individual');
  await screenshot('selection');
  const split = unzipSync(await download('.zip'));
  assert.equal(Object.keys(split).length, 6);
  const combined = split['Training review_comments.pdf'];
  await pages(combined, odd, true);
  for (const [i, file] of Object.values(split).slice(1).entries()) await pages(file, [even[i]]);
  console.log('Verified edited PDF and five unedited single-page PDFs');

  await js('fsv.MkStore.deleteMarkups(fsv.MK.list.map(m => m.id))');
  assert.equal(await js('fsv.MK.list.length'), 0);
  await picker();
  assert.deepEqual(await checked(), [1,2,3,4,5,6,7,8,9,10]);
  await quick('With edits');
  assert.equal(await js('document.querySelector(".bp button.on").disabled'), true);
  await quick('This floor');
  assert.equal((await checked()).length, 1);
  await quick('None');
  await click('.bp-row:nth-child(7) input');
  assert.deepEqual(await checked(), [7]);
  await select('.bp-chosen', 'individual');
  assert.equal(await js('document.querySelector(".bp-name").offsetWidth'), 0);
  await click('.bp .buttons button:not(.on)');
  await drop(combined, 'Training review_comments.pdf', '#view');
  await waitFor('!!document.querySelector(".imp-pop .check input:checked")');
  await click('.imp-pop button.on');
  await waitFor('fsv.MK.list.length === 5');
  const restored = await js(`fsv.MK.list.map(m => [fsv.S.project.sheets.find(s => s.id===m.sheet).page, m.text]).sort((a,b) => a[0]-b[0])`);
  assert.deepEqual(restored.map(([p]) => p), odd);
  assert.equal(restored[3][1], 'L7 review updated');
  await js('fsv.MkStore.undoMarkup()');
  assert.equal(await js('fsv.MK.list.length'), 0);
  await js('fsv.MkStore.undoMarkup()');
  assert.equal(await js('fsv.MK.list.length'), 5);
  console.log('Verified edited L7 on output page 4, re-import to original pages and one-step undo');

  await picker('flattened');
  await quick('Unedited');
  assert.deepEqual(await checked(), even);
  await select('.bp-range', '2-222', 'input');
  await select('.bp-name', 'Issue', 'input');
  await select('.bp-other', 'combine');
  assert.equal(await js('document.querySelector(".bp button.on").disabled'), true);
  await select('.bp-range', '7, 9-10, 5, 2', 'input');
  assert.deepEqual(await checked(), [2,5,7,9,10]);
  await screenshot('two-bundles');
  const pair = unzipSync(await download('.zip'));
  assert.equal(Object.keys(pair).length, 2);
  await pages(pair['Issue_flattened.pdf'], [2,5,7,9,10]);
  await pages(pair['Issue_remaining_flattened.pdf'], [1,3,4,6,8]);
  console.log('Verified custom nonconsecutive range and complementary flattened PDF');

  await picker();
  await quick('None');
  assert.equal(await js('document.querySelector(".bp button.on").disabled'), true);
  await quick('All');
  await pages(await download('.pdf'), [1,2,3,4,5,6,7,8,9,10], true);
  assert.deepEqual(await js('window.__alerts'), []);
  assert.deepEqual(b.errors, []);
  console.log('Verified annotated full binder and clean browser console');
} catch (err) {
  console.error(err, b.errors, await js('({ alerts:window.__alerts, text: document.body?.innerText.slice(-480) })').catch(() => null));
  await screenshot('failure').catch(() => {});
  process.exitCode = 1;
} finally {
  await b.close();
}
process.exit(process.exitCode ?? 0);
