import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import { unzipSync } from 'fflate';
import { saveOutputs } from '../src/markup/exportFiles.ts';

const nothing = { saved: 0, requested: 0, cancelled: false };
const names = ['Level 1.pdf', '屋顶.pdf'];
const pdf = async (i: number) => new Uint8Array([37, 80, 68, 70, i]);
const unexpected = () => assert.fail('Unexpected save');
const browser = globalThis as any;

function file(name: string, history: string[], parts: Blob[] = []) {
  const stream = {
    write: async (b: Blob) => { parts.push(b); history.push('write ' + name); },
    close: async () => { history.push('close ' + name); },
    abort: async () => { history.push('abort ' + name); },
  };
  return { name, getFile: async () => ({ size: 0 }), createWritable: async () => stream, stream };
}

function folder(history: string[], existing = new Set<string>()) {
  const created = new Map<string, ReturnType<typeof file>>();
  const dir = {
    getFileHandle: async (name: string, options: { create: boolean }) => {
      history.push((options.create ? 'create ' : 'check ') + name);
      if (options.create) return created.get(name) ?? file(name, history);
      if (existing.has(name)) return file(name, history);
      throw new DOMException('Missing', 'NotFoundError');
    },
  };
  browser.window = { showDirectoryPicker: async () => dir };
  return created;
}

async function checkArchive(blob: Blob) {
  assert.equal(blob.type, 'application/zip');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.equal(new DataView(bytes.buffer).getUint16(8, true), 0); // STORE
  const files = unzipSync(bytes);
  assert.deepEqual(Object.keys(files), names);
  for (const [i, name] of names.entries()) assert.deepEqual(files[name], await pdf(i));
}

describe('export files', () => {
  afterEach(() => {
    delete browser.window;
    delete browser.document;
  });

  test('the single-file picker opens on the click, before PDF production, and confirms after close', async () => {
    const history: string[] = [];
    const parts: Blob[] = [];
    browser.window = {
      showSaveFilePicker: async ({ suggestedName, types }) => {
        history.push('pick ' + suggestedName);
        assert.deepEqual(types[0].accept, { 'application/pdf': ['.pdf'] });
        return file(suggestedName, history, parts);
      },
    };
    const pending = saveOutputs(['A.pdf'], async (i) => {
      history.push('produce');
      return pdf(i);
    }, (i) => history.push('saved ' + i));
    assert.deepEqual(history, ['pick A.pdf']);
    assert.deepEqual(await pending, { ...nothing, saved: 1 });
    assert.deepEqual(history, ['pick A.pdf', 'produce', 'write A.pdf', 'close A.pdf', 'saved 0']);
    assert.equal(parts[0].type, 'application/pdf');
    assert.deepEqual(new Uint8Array(await parts[0].arrayBuffer()), await pdf(0));
  });

  test('PDF, directory and ZIP picker cancellation cause no production or download', async () => {
    const cancel = async () => { throw new DOMException('Cancelled', 'AbortError'); };
    for (const [targets, pickers] of [
      [names.slice(0, 1), { showSaveFilePicker: cancel }],
      [names, { showDirectoryPicker: cancel, showSaveFilePicker: unexpected }],
      [names, { showSaveFilePicker: cancel }],
    ] as const) {
      browser.window = pickers;
      assert.deepEqual(await saveOutputs(targets, unexpected, unexpected), { ...nothing, cancelled: true });
    }
  });

  test('preflight rejects ambiguous names and path components before prompting', async () => {
    browser.window = { showDirectoryPicker: unexpected, showSaveFilePicker: unexpected };
    for (const targets of [['A.pdf', 'a.pdf'], ['É.pdf', 'E\u0301.pdf'], ['a.pdf', '../b.pdf'], ['A\\b.pdf'], ['NUL.pdf']]) {
      const result = await saveOutputs(targets, unexpected, unexpected);
      assert.match(result.error!, /Invalid|Duplicate/);
      assert.equal(result.saved, 0);
    }
  });

  test('an existing second output prevents all creation and generation, even for an empty file', async () => {
    const history: string[] = [];
    folder(history, new Set([names[1]]));
    const result = await saveOutputs(names, unexpected, unexpected);
    assert.match(result.error!, /already exists/);
    assert.deepEqual(history, names.map((name) => 'check ' + name));
  });

  test('a failed permission check cannot be mistaken for an absent file', async () => {
    browser.window = { showDirectoryPicker: async () => ({
      getFileHandle: async () => { throw new DOMException('Denied', 'NotAllowedError'); },
    }) };
    assert.match((await saveOutputs(names, unexpected, unexpected)).error!, /Denied/);
  });

  test('a picker permission error is reported without falling back to a download', async () => {
    browser.window = { showSaveFilePicker: async () => { throw new DOMException('Denied', 'NotAllowedError'); } };
    assert.deepEqual(await saveOutputs(['A.pdf'], unexpected, unexpected), { ...nothing, error: 'Denied' });
  });

  test('conflict during PDF generation or opening the stream prevents overwriting', async () => {
    const existing = new Set<string>();
    const history: string[] = [];
    const created = folder(history, existing);
    const late = await saveOutputs(names, (i) => {
      existing.add(names[i]);
      return pdf(i);
    }, unexpected);
    assert.match(late.error!, /already exists/);
    assert.equal(history.some((s) => s.startsWith('create')), false);
    existing.clear();
    const race = file(names[0], history);
    race.getFile = async () => ({ size: 20 });
    created.set(names[0], race);
    assert.match((await saveOutputs(names, pdf, unexpected)).error!, /already exists/);
    assert.equal(history.at(-1), 'abort ' + names[0]);
    assert.equal(history.some((s) => s.startsWith('write')), false);
  });

  test('serial directory saves report partial progress and abort an interrupted write or close', async () => {
    for (const method of ['write', 'close'] as const) {
      const history: string[] = [];
      const created = folder(history);
      const fail = file(names[1], history);
      fail.stream[method] = async () => { throw new DOMException('Disk full', 'AbortError'); };
      created.set(names[1], fail);
      const result = await saveOutputs([...names, 'C.pdf'], async (i) => {
        history.push('produce ' + i);
        return pdf(i);
      }, (i) => history.push('saved ' + i));
      assert.deepEqual(result, { ...nothing, saved: 1, error: names[1] + ': Disk full' });
      assert.deepEqual(history.filter((s) => /^(produce|close|saved|abort)/.test(s)),
        ['produce 0', 'close ' + names[0], 'saved 0', 'produce 1', 'abort ' + names[1]]);
    }
  });

  test('XFDF directory exports keep their individual filenames and MIME type', async () => {
    const history: string[] = [];
    const parts: Blob[] = [];
    const created = folder(history);
    const targets = ['Binder__p1__L1.xfdf', 'Binder__p2__L2.xfdf'];
    for (const name of targets) created.set(name, file(name, history, parts));
    const saved: number[] = [];
    const result = await saveOutputs(targets, pdf, (i) => saved.push(i));
    assert.deepEqual(result, { ...nothing, saved: 2 });
    assert.deepEqual(saved, [0, 1]);
    assert.deepEqual(history.filter((s) => s.startsWith('close ')), targets.map((name) => 'close ' + name));
    assert.equal(parts.length, 2);
    for (const blob of parts) assert.equal(blob.type, 'application/vnd.adobe.xfdf');
  });

  test('a ZIP picker streams one entry at a time and confirms all only after the archive closes', async () => {
    const history: string[] = [];
    const parts: Blob[] = [];
    browser.window = { showSaveFilePicker: async ({ suggestedName }) => file(suggestedName, history, parts) };
    const result = await saveOutputs(names, (i) => {
      history.push('produce ' + i);
      return pdf(i);
    }, (i) => history.push('saved ' + i));
    assert.deepEqual(result, { ...nothing, saved: names.length });
    assert.equal(history[1], 'write Drawings.zip');
    assert.deepEqual(history.slice(-3), ['close Drawings.zip', 'saved 0', 'saved 1']);
    await checkArchive(new Blob(parts, { type: parts[0].type }));
  });

  test('a ZIP generation failure aborts the archive without confirming earlier entries', async () => {
    const history: string[] = [];
    browser.window = { showSaveFilePicker: async () => file('out.zip', history) };
    const result = await saveOutputs(names, async (i) => i ? new Uint8Array() : pdf(i), unexpected);
    assert.match(result.error!, /empty/);
    assert.equal(result.saved, 0);
    assert.deepEqual(history, ['write out.zip', 'abort out.zip']);
  });

  test('plain downloads request one PDF, XFDF or ZIP without claiming a save', async (t) => {
    browser.window = {};
    const clicks: string[] = [];
    const blobs: Blob[] = [];
    browser.document = { createElement: () => ({ click() { clicks.push(this.download); } }) };
    t.mock.method(URL, 'createObjectURL', (blob: Blob) => { blobs.push(blob); return 'blob:mock'; });
    t.mock.method(globalThis, 'setTimeout', () => 1);
    for (const targets of [['A.pdf'], ['B.xfdf'], names]) {
      assert.deepEqual(await saveOutputs(targets, pdf, unexpected), { ...nothing, requested: targets.length });
    }
    assert.deepEqual(clicks, ['A.pdf', 'B.xfdf', 'Drawings.zip']);
    assert.equal(blobs[0].type, 'application/pdf');
    assert.equal(blobs[1].type, 'application/vnd.adobe.xfdf');
    await checkArchive(blobs[2]);
  });
});
