// Finds where an added drawing sits on this computer. A browser never tells a page the folder of a chosen
// file, so the viewer asks this server (running on the same computer) for files of that name, size and date.
// Used by tools/serve.mjs and the dev server (vite.config.ts). It only answers the viewer's own page on this
// computer. It reports paths and whether they match, and shows a file in File Explorer: it never reads, changes,
// sends or starts a file.
//
// Looks in Downloads, Desktop, Documents, Pictures and OneDrive. More folders (a project drive, say):
//   set FSV_FILE_ROOTS=Z:\Projects;D:\Drawings
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const LOCAL_FILES_URL = '/__local/files';
const SKIP = new Set(['node_modules', 'appdata', '$recycle.bin', 'system volume information']);
const MAX_BODY = 512 * 1024;
const MAX_FOUND = 40;

export async function defaultRoots() {
  const home = os.homedir();
  const names = await fs.readdir(home).catch(() => []);
  const own = names.filter((n) => /^(downloads|desktop|documents|pictures|onedrive.*)$/i.test(n)).map((n) => path.join(home, n));
  const more = (process.env.FSV_FILE_ROOTS ?? '').split(path.delimiter).map((s) => s.trim()).filter((s) => path.isAbsolute(s));
  return [...new Set([...more, ...own])];
}

/** 'same' file as was added, 'changed' since (or a different one), or 'gone'. */
async function stateOf(file, want) {
  try {
    const st = await fs.stat(file);
    if (!st.isFile()) return 'gone';
    // FAT and some network drives keep times to 2 s only
    return Math.abs(st.mtimeMs - want.modified) < 2000 && (want.size == null || st.size === want.size) ? 'same' : 'changed';
  } catch {
    return 'gone';
  }
}

/**
 * files: [{ name, size?, modified, path? }]. `folders` are looked in directly; with `search` the roots are walked too.
 * Every exact copy is reported: choosing between copies is left to the viewer.
 */
export async function locateFiles({ files, folders = [], search = false }, roots, { limitMs = 60000, stopped = () => false } = {}) {
  const out = files.map(() => ({ state: null, found: [] }));
  const seen = files.map(() => new Set());
  const add = async (i, file) => {
    const key = path.normalize(file).toLowerCase();
    if (seen[i].has(key) || out[i].found.length >= MAX_FOUND) return;
    seen[i].add(key);
    if ((await stateOf(file, files[i])) === 'same') out[i].found.push(path.normalize(file));
  };
  await Promise.all(files.map(async (f, i) => {
    if (f.path) out[i].state = await stateOf(f.path, f);
    for (const dir of folders) await add(i, path.join(dir, f.name));
  }));
  let partial = false;
  if (search) {
    const want = new Map();
    files.forEach((f, i) => want.set(f.name.toLowerCase(), [...(want.get(f.name.toLowerCase()) ?? []), i]));
    const end = Date.now() + limitMs;
    const queue = [...roots];
    const walk = async () => {
      for (;;) {
        const dir = queue.shift();
        if (!dir) return;
        if (stopped() || Date.now() > end) { partial = true; return; }
        const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
        for (const e of entries) {
          // links are not followed: they could lead round in circles
          if (e.isDirectory()) {
            if (!SKIP.has(e.name.toLowerCase()) && !e.name.startsWith('.')) queue.push(path.join(dir, e.name));
          } else if (e.isFile()) {
            for (const i of want.get(e.name.toLowerCase()) ?? []) await add(i, path.join(dir, e.name));
          }
        }
      }
    };
    // a worker that finds the queue empty ends while others may still add to it: go round until nothing is left
    while (queue.length && !partial) await Promise.all(Array.from({ length: 16 }, walk));
  }
  for (const r of out) r.found.sort((a, b) => a.length - b.length || a.localeCompare(b));
  return { files: out, partial };
}

/** The program that shows a file selected in its folder, or null where there is none. No shell reads the path. */
export function revealCommand(file, platform = process.platform) {
  if (/["\0\r\n]/.test(file)) return null;
  // Explorer wants the path in quotes of its own after the comma: folder names can hold commas and spaces
  if (platform === 'win32') return { exe: path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), args: [`/select,"${path.win32.normalize(file)}"`], verbatim: true };
  if (platform === 'darwin') return { exe: '/usr/bin/open', args: ['-R', file], verbatim: false };
  return null;
}

/** 'shown', 'gone' (no such file) or 'unsupported'. */
export async function reveal(file, start = spawn) {
  const st = await fs.stat(file).catch(() => null);
  if (!st?.isFile()) return 'gone';
  const c = revealCommand(file);
  if (!c) return 'unsupported';
  return new Promise((resolve) => {
    const p = start(c.exe, c.args, { windowsVerbatimArguments: c.verbatim, detached: true, stdio: 'ignore' });
    p.once('error', () => resolve('unsupported'));
    p.once('spawn', () => { p.unref(); resolve('shown'); }); // Explorer's exit code says nothing useful
  });
}

const loopback = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';

/** Only the viewer's own page, opened on this computer: not another machine, and not another website in this browser. */
export function allowed(req) {
  const host = String(req.headers.host ?? '');
  return loopback(req.socket.remoteAddress) && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host) &&
    req.headers.origin === `http://${host}` && /^application\/json\b/i.test(String(req.headers['content-type'] ?? ''));
}

const text = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max && !v.includes('\0');

export function readRequest(body) {
  const j = JSON.parse(body);
  if (j?.reveal !== undefined) {
    if (!text(j.reveal, 4096) || !path.isAbsolute(j.reveal)) throw new Error('reveal');
    return { reveal: j.reveal };
  }
  if (!Array.isArray(j?.files) || j.files.length > 1000) throw new Error('files');
  const files = j.files.map((f) => {
    if (!text(f?.name, 260) || /[\\/]/.test(f.name) || f.name === '..' || !Number.isFinite(f.modified)) throw new Error('file');
    return {
      name: f.name,
      modified: f.modified,
      ...(Number.isFinite(f.size) ? { size: f.size } : {}),
      ...(text(f.path, 4096) && path.isAbsolute(f.path) ? { path: f.path } : {}),
    };
  });
  const folders = (Array.isArray(j.folders) ? j.folders : []).filter((d) => text(d, 4096) && path.isAbsolute(d)).slice(0, 50);
  return { files, folders, search: j.search === true };
}

/** Answers a request for LOCAL_FILES_URL; returns false for any other address. */
export function handleLocalFiles(req, res, roots, show = reveal) {
  if (String(req.url).split('?')[0] !== LOCAL_FILES_URL) return false;
  const reply = (code, value) => {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  };
  if (req.method !== 'POST') {
    reply(405, { error: 'POST only' });
    return true;
  }
  if (!allowed(req)) {
    reply(403, { error: 'Only the viewer on this computer can ask' });
    return true;
  }
  const chunks = [];
  let size = 0;
  let gone = false;
  res.on('close', () => { gone = true; });
  req.on('data', (c) => {
    size += c.length;
    if (size <= MAX_BODY) chunks.push(c);
  });
  req.on('end', async () => {
    if (size > MAX_BODY) return reply(413, { error: 'Too large' });
    let ask;
    try {
      ask = readRequest(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return reply(400, { error: 'Bad request' });
    }
    try {
      if (ask.reveal) return reply(200, { result: await show(ask.reveal) });
      reply(200, await locateFiles(ask, roots ?? (await defaultRoots()), { stopped: () => gone }));
    } catch {
      reply(500, { error: 'Search failed' });
    }
  });
  return true;
}
