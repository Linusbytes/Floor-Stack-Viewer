import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { folderOf, joinPath, nameOf, readPaths, settle } from '../src/local/pathText.ts';
// @ts-ignore plain JavaScript
import { handleLocalFiles, locateFiles, readRequest, reveal, revealCommand } from '../tools/local-files.mjs';

test('paths pasted from Explorer: quotes, several lines, network drives, file links and folders', () => {
  assert.deepEqual(readPaths('"C:\\From Full List, ACMV\\1. ASTAR\\L3 (rev B).pdf"\r\n"\\\\server\\share\\L4.PDF"\r\n'),
    { files: ['C:\\From Full List, ACMV\\1. ASTAR\\L3 (rev B).pdf', '\\\\server\\share\\L4.PDF'], folders: [], bad: [] });
  assert.deepEqual(readPaths('"C:\\a.pdf" "D:\\b.png"').files, ['C:\\a.pdf', 'D:\\b.png']);
  assert.deepEqual(readPaths('file:///C:/My%20Drawings/%E5%9B%BE.pdf').files, ['C:\\My Drawings\\图.pdf']);
  assert.deepEqual(readPaths('file://server/share/L1.pdf').files, ['\\\\server\\share\\L1.pdf']);
  assert.deepEqual(readPaths('C:\\1. ASTAR\\\nZ:\\\n/Users/me/plans').folders, ['C:\\1. ASTAR', 'Z:\\', '/Users/me/plans']);
  assert.deepEqual(readPaths('L3.pdf\nhttps://example.com/L3.pdf').bad, ['L3.pdf', 'https://example.com/L3.pdf']);
  assert.deepEqual(readPaths('  \n"" '), { files: [], folders: [], bad: [] });
});

test('folder and file name come apart and go together again', () => {
  for (const p of ['C:\\a\\b c.pdf', 'C:\\b.pdf', '\\\\s\\d\\b.pdf', '/home/x/b.pdf']) assert.equal(joinPath(folderOf(p), nameOf(p)), p);
  assert.equal(folderOf('C:\\b.pdf'), 'C:\\');
});

test('several copies: files added together point to the one folder that holds them all, else nothing is guessed', () => {
  const a = { batch: 1, found: ['C:\\new\\a.pdf', 'C:\\old\\a.pdf'] };
  const b = { batch: 1, found: ['C:\\NEW\\b.pdf'] };
  assert.deepEqual(settle([a, b]), ['C:\\new\\a.pdf', 'C:\\NEW\\b.pdf']);
  assert.deepEqual(settle([a, { batch: 1, found: ['C:\\new\\b.pdf', 'C:\\old\\b.pdf'] }]), [undefined, undefined]);
  assert.deepEqual(settle([a, { batch: 2, found: ['C:\\new\\b.pdf'] }]), [undefined, 'C:\\new\\b.pdf']);
  assert.deepEqual(settle([{ found: a.found }, { found: [] }]), [undefined, undefined]);
});

async function tree() {
  const root = await mkdtemp(join(tmpdir(), 'fsv-files-'));
  const at = new Date('2026-12-01T10:00:00Z');
  const put = async (rel: string[], body: string, time = at) => {
    const file = join(root, ...rel);
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, body);
    await utimes(file, time, time);
    return file;
  };
  return { root, at: at.getTime(), put, done: () => rm(root, { recursive: true, force: true }) };
}

test('the search reports every exact copy and no file of another size or date', async () => {
  const t = await tree();
  try {
    const one = await t.put(['x', 'y', 'L3.pdf'], 'same');
    const two = await t.put(['z', 'l3.PDF'], 'same');
    await t.put(['other', 'L3.pdf'], 'longer text');
    await t.put(['newer', 'L3.pdf'], 'same', new Date(t.at + 60000));
    await t.put(['node_modules', 'L3.pdf'], 'same');
    await t.put(['.hidden', 'L3.pdf'], 'same');
    const want = { name: 'L3.pdf', size: 4, modified: t.at };
    const r = await locateFiles({ files: [want, { ...want, name: 'none.pdf' }], search: true }, [t.root]);
    assert.deepEqual(r.files[0].found.sort(), [one, two].sort());
    assert.deepEqual(r.files[1].found, []);
    assert.equal(r.partial, false);
    assert.equal((await locateFiles({ files: [want] }, [t.root])).files[0].found.length, 0, 'no search unless asked');
    assert.deepEqual((await locateFiles({ files: [want], folders: [join(t.root, 'x', 'y')] }, [])).files[0].found, [one]);
    const states = await locateFiles({ files: [one, join(t.root, 'other', 'L3.pdf'), join(t.root, 'no.pdf'), t.root].map((path) => ({ ...want, path })) }, []);
    assert.deepEqual(states.files.map((f: any) => f.state), ['same', 'changed', 'gone', 'gone']);
    assert.equal((await locateFiles({ files: [want], search: true }, [t.root], { stopped: () => true })).partial, true);
  } finally {
    await t.done();
  }
});

test('only the viewer page on this computer gets an answer', async () => {
  const t = await tree();
  const file = await t.put(['L3.pdf'], 'same');
  const shown: string[] = [];
  const server = http.createServer((req, res) => { if (!handleLocalFiles(req, res, [t.root], async (f: string) => (shown.push(f), 'shown'))) res.writeHead(404).end(); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const host = `127.0.0.1:${port}`;
  const body = JSON.stringify({ files: [{ name: 'L3.pdf', size: 4, modified: t.at }], search: true });
  const send = (headers: Record<string, string>, method = 'POST', data = body, path = '/__local/files') => new Promise<{ code: number; text: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers: { Host: host, Origin: `http://${host}`, 'Content-Type': 'application/json', ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c)).on('end', () => resolve({ code: res.statusCode!, text }));
    });
    req.on('error', reject);
    req.end(method === 'GET' ? undefined : data);
  });
  try {
    const ok = await send({});
    assert.equal(ok.code, 200);
    assert.deepEqual(JSON.parse(ok.text).files[0].found, [file]);
    assert.equal((await send({ Origin: 'https://evil.example' })).code, 403);
    assert.equal((await send({ Origin: 'null' })).code, 403);
    assert.equal((await send({ Host: 'evil.example', Origin: 'http://evil.example' })).code, 403, 'a name pointed at this computer');
    assert.equal((await send({ 'Content-Type': 'text/plain' })).code, 403);
    const open = JSON.stringify({ reveal: file });
    assert.equal((await send({ Origin: 'https://evil.example' }, 'POST', open)).code, 403);
    assert.equal((await send({}, 'POST', JSON.stringify({ reveal: 'relative.pdf' }))).code, 400);
    assert.deepEqual(shown, []);
    assert.deepEqual(JSON.parse((await send({}, 'POST', open)).text), { result: 'shown' });
    assert.deepEqual(shown, [file]);
    assert.equal((await send({}, 'GET')).code, 405);
    assert.equal((await send({}, 'POST', '{')).code, 400);
    assert.equal((await send({}, 'POST', body, '/other')).code, 404);
  } finally {
    server.close();
    await t.done();
  }
});

test('a request cannot name a file outside the folders looked in', () => {
  for (const name of ['..', '..\\x.pdf', 'a/b.pdf', '', 'x\0.pdf']) assert.throws(() => readRequest(JSON.stringify({ files: [{ name, modified: 1 }] })));
  const r = readRequest(JSON.stringify({ files: [{ name: 'a.pdf', modified: 1, path: 'relative.pdf' }], folders: ['relative', 5] }));
  assert.deepEqual(r, { files: [{ name: 'a.pdf', modified: 1 }], folders: [], search: false });
});

test('showing a file selects it and never runs it', async () => {
  const win = revealCommand('C:\\From Full List, ACMV\\1. ASTAR\\L3 & (b).pdf', 'win32')!;
  assert.match(win.exe, /\\explorer\.exe$/i);
  assert.deepEqual(win.args, ['/select,"C:\\From Full List, ACMV\\1. ASTAR\\L3 & (b).pdf"']);
  assert.equal(revealCommand('C:\\a".pdf', 'win32'), null, 'a quote cannot end the argument');
  assert.deepEqual(revealCommand('/Users/me/a.pdf', 'darwin')!.args, ['-R', '/Users/me/a.pdf']);
  assert.equal(revealCommand('/home/me/a.pdf', 'linux'), null);
  let started = 0;
  assert.equal(await reveal(join(tmpdir(), 'fsv-no-such-file.pdf'), () => { started++; }), 'gone');
  assert.equal(await reveal(tmpdir(), () => { started++; }), 'gone', 'a folder is not a drawing');
  assert.equal(started, 0);
});
