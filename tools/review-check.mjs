// Run against the sample project. All drawing edits use a disposable browser profile.
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { unzipSync, strFromU8 } from 'fflate';
import { launch, sleep, waitApp } from '../perf/lib/cdp.mjs';

const pdf = await PDFDocument.create();
pdf.addPage([300, 240]);
pdf.addPage([310, 240]);
const bytes = Buffer.from(await pdf.save()).toString('base64');
for (const page of pdf.getPages()) {
  const note = pdf.context.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], NM: PDFString.of('shared-id'),
    T: PDFString.of('Audit'), Contents: PDFString.of('Recover after reload'),
  });
  page.node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(note)]));
}
const annotated = Buffer.from(await pdf.save()).toString('base64');
const b = await launch();
async function checkReview(data) {
  const { MK, S, MkStore: ms } = window.fsv;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (test) => {
    for (let i = 0; i < 150; ++i) {
      if (test()) return;
      await wait(100);
    }
    throw new Error('Timed out waiting for ' + test);
  };
  const q = (s) => document.querySelector(s);
  const all = (s) => [...document.querySelectorAll(s)];
  const report = {};
  window.__review = report;
  const alerts = [];
  window.alert = (message) => alerts.push(message);
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }));
  const input = q('.sr-input');
  input.value = 'A';
  input.dispatchEvent(new Event('input'));
  await until(() => q('.sr-count').textContent.includes('5000'));
  report.searchRows = all('.sr-row').length;
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }));
  await wait(200);
  report.lastHit = q('.sr-row.cur')?.dataset.i;
  fsv.A.fitView();
  input.value = '';
  input.dispatchEvent(new Event('input'));
  await wait(400);
  const file = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }));
  const sheets = [1, 2].map((page) => ({ ...S.project.sheets[0], level: S.levels[S.focus],
    id: 'TEST' + page, page, pdf: file, source: 'Audit.pdf', drawingScale: 100 }));
  S.project.sheets.push(...sheets);
  report.scale = ms.mmPerStackPx('TEST1');
  const markups = sheets.map((s, i) => ({ id: 'M' + i, issue: { id: 'I' + i, title: 'case' + i },
    level: s.level, type: 'line', pts: [[1, 1], [30, 40]], text: 'test', sheet: s.id }));
  const reset = () => ms.openMarkupFile(JSON.stringify({ markups }));
  reset();
  fsv.showTab('issues');
  await wait(300);
  fsv.renderIssues();
  q('.is-q').value = 'case1';
  q('.is-q').dispatchEvent(new Event('input'));
  report.issueRows = all('.is-table tbody tr').length;
  report.issueCount = q('.is-bar .dim')?.textContent;
  const view = () => JSON.stringify([S.view, S.focus, S.mode, S.settings.activeSets, S.settings.diff, S.settings.lens]);
  const initial = view();
  window.showSaveFilePicker = async () => ({
    name: 'issues.xlsx',
    createWritable: async () => ({ write: async (blob) => { window.__issues = await blob.arrayBuffer(); }, close: async () => {} }),
  });
  all('.is-bar button').find((el) => el.textContent === 'XLSX').click();
  await until(() => window.__issues);
  report.viewRestored = initial === view();
  const writes = [];
  window.__pdfs = [];
  window.showDirectoryPicker = async () => ({
    name: 'mock',
    getFileHandle: async (name, opts) => {
      if (!opts?.create) throw new DOMException('missing', 'NotFoundError');
      return { name, getFile: async () => ({ size: 0 }),
      createWritable: async () => ({
        write: async (blob) => name.endsWith('.pdf')
          ? window.__pdfs.push({ name, data: Array.from(new Uint8Array(await blob.arrayBuffer())) })
          : writes.push([name, (await blob.text()).match(/page="([0-9]+)"/)?.[1]]),
        close: async () => {},
      }),
      };
    },
  });
  const go = async (label = 'Export XFDF') => {
    q('.rfile').click();
    all('.smenu button').find((e) => e.textContent.includes(label)).click();
    await until(() => q('.imp-pop button.on'));
    if (q('.bp-chosen')) {
      q('.bp-chosen').value = 'individual';
      q('.bp-chosen').dispatchEvent(new Event('change'));
    } else q('.imp-pop .quick button:nth-child(2)').click();
    q('.imp-pop button.on').click();
  };
  await go();
  await until(() => writes.length === 2);
  report.writes = writes;
  await go('Export annotated PDF');
  await until(() => window.__pdfs.length === 2);
  await go('Export flattened PDF');
  await until(() => window.__pdfs.length === 4);
  reset();
  let cancelled = false;
  window.showDirectoryPicker = async () => { cancelled = true; throw new DOMException('cancelled', 'AbortError'); };
  await go();
  await until(() => cancelled);
  await wait(200);
  report.exportedAfterCancel = MK.list.some((m) => m.exported?.length);
  const files = Array.from({ length: 16 }, (_, i) => new File([data], 'Audit_L' + (i + 1) + '.pdf', { type: 'application/pdf' }));
  S.project.sheets.splice(-2);
  const before = S.project.sheets.length;
  const add = fsv.addDrawings(files);
  await until(() => q('.up-dlg'));
  report.pages = all('.up-row:not(.up-head)').length;
  // Abort the drawing transaction before it commits. No in-memory additions should survive.
  const original = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (stores, ...rest) {
    const tx = original.call(this, stores, ...rest);
    if (Array.isArray(stores) && stores.includes('sheets')) queueMicrotask(() => tx.abort());
    return tx;
  };
  all('.up-row input.up-in').forEach((el, i) => {
    el.value = 'Audit' + (i + 1);
    el.dispatchEvent(new Event('input'));
  });
  const addButton = q('.up-dlg button.on');
  if (addButton.disabled) throw new Error('Upload requires a level and sheet set');
  addButton.click();
  await until(() => alerts.length);
  await add;
  IDBDatabase.prototype.transaction = original;
  report.added = S.project.sheets.length - before;
  report.alerts = alerts;
  return report;
}

try {
  const url = process.argv[2] ?? 'http://127.0.0.1:4173/?project=./project/';
  await b.send('Page.navigate', { url });
  await sleep(600);
  await waitApp(b.js);
  await sleep(1800);
  const r = await b.js(`(${checkReview})(Uint8Array.from(atob('${bytes}'), c => c.charCodeAt(0)))`, { timeout: 90000 });
  console.log(r);
  assert.ok(r.searchRows > 0 && r.searchRows < 100);
  assert.equal(r.lastHit, '4999');
  assert.ok(Math.abs(r.scale - 12.7) < 1e-8);
  assert.equal(r.issueRows, 1);
  assert.equal(r.issueCount, '1 / 2');
  assert.deepEqual(r.writes, [['Audit__p1__TEST1.xfdf', '0'], ['Audit__p2__TEST2.xfdf', '1']]);
  assert.equal(r.exportedAfterCancel, false);
  assert.equal(r.viewRestored, true);
  const workbook = unzipSync(Uint8Array.from(await b.js('Array.from(new Uint8Array(__issues))')));
  const xml = strFromU8(workbook['xl/worksheets/sheet1.xml']);
  assert.match(xml, /case1/);
  assert.doesNotMatch(xml, /case0/);
  assert.ok(Object.keys(workbook).some((path) => path.startsWith('xl/media/')));
  const pdfs = await b.js('window.__pdfs');
  assert.equal(new Set(pdfs.map((p) => p.name)).size, 4);
  for (const [i, { name, data }] of pdfs.entries()) {
    const result = await PDFDocument.load(Uint8Array.from(data));
    const counts = result.getPages().map((page) => page.node.Annots()?.size() ?? 0);
    assert.deepEqual(counts, i < 2 ? [1] : [0], name);
    if (i >= 2) assert.ok(result.getPage(0).node.Contents(), name);
  }
  console.log('Verified filtered XLSX and four standalone PDF pages including both flattened copies');
  assert.equal(r.pages, 32);
  assert.equal(r.added, 0);
  assert.equal(r.alerts.length, 1);
  assert.match(r.alerts[0], /could not add drawings/i);
  // Both markup stores are unavailable. The original binder must survive until a successful reload.
  const interrupted = await b.js(`(async () => {
    const wait = () => new Promise(resolve => setTimeout(resolve, 100));
    const data = Uint8Array.from(atob('${annotated}'), c => c.charCodeAt(0));
    const add = fsv.addDrawings([new File([data], 'Recover.pdf', { type: 'application/pdf' })]);
    while (!document.querySelector('.up-dlg')) await wait();
    const place = document.querySelector('.up-dlg select[title^="How"]');
    place.value = 'none';
    place.dispatchEvent(new Event('change'));
    document.querySelectorAll('.up-row input.up-in').forEach((el, i) => {
      el.value = 'Audit' + (i + 1);
      el.dispatchEvent(new Event('input'));
    });
    const tx = IDBDatabase.prototype.transaction;
    const set = Storage.prototype.setItem;
    IDBDatabase.prototype.transaction = function(stores, mode, ...rest) {
      if (stores === 'markups' && mode === 'readwrite') throw new Error('Storage failure');
      return tx.call(this, stores, mode, ...rest);
    };
    let failed = false;
    Storage.prototype.setItem = function(k, v) {
      if (k.endsWith('/markups')) { failed = true; throw new Error('Storage failure'); }
      return set.call(this, k, v);
    };
    document.querySelector('.up-dlg button.on').click();
    await add;
    for (let i = 0; i < 100 && !failed; ++i) await wait();
    return { failed, sheets: fsv.S.project.sheets.filter(s => s.local).length };
  })()`, { timeout: 20000 });
  assert.deepEqual(interrupted, { failed: true, sheets: 2 });
  for (let reload = 1; reload <= 2; reload++) {
    await b.send('Page.reload');
    await sleep(1200);
    await waitApp(b.js);
    const recovered = await b.js(`(async () => {
      const wait = () => new Promise(resolve => setTimeout(resolve, 100));
      const comments = () => fsv.MK.list.filter(m => m.text === 'Recover after reload');
      for (let i = 0; i < 150 && comments().length !== 2; ++i) await wait();
      await wait();
      const db = await new Promise(resolve => {
        const req = indexedDB.open('floor-stack-viewer-local');
        req.onsuccess = () => resolve(req.result);
      });
      const files = await new Promise(resolve => {
        const req = db.transaction('files').objectStore('files').getAllKeys();
        req.onsuccess = () => resolve(req.result);
      });
      db.close();
      return { ids: new Set(comments().map(m => m.id)).size, sheets: new Set(comments().map(m => m.sheet)).size, files: files.length };
    })()`, { timeout: 30000 });
    console.log('Recovery after reload', reload, recovered);
    assert.deepEqual(recovered, { ids: 2, sheets: 2, files: 1 });
  }
  assert.deepEqual(b.errors, []);
} catch (err) {
  console.error(err, b.errors, await b.js('window.__review', { timeout: 3000 }).catch(() => 'page unresponsive'));
  process.exitCode = 1;
} finally {
  await b.close();
}
process.exit(process.exitCode ?? 0);
