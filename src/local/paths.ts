// Where the added drawings are on this computer: found by the local server when the viewer runs here
// (tools/local-files.mjs), otherwise pasted once from File Explorer. Kept with the drawing in this browser;
// never put in an export or sent anywhere else.
import { el } from '../markup/commentsUi.ts';
import { S, emit, toast } from '../state.ts';
import { localRecords, saveOrigins, type LocalRecord } from './project.ts';
import { folderOf, joinPath, nameOf, readPaths, sameText, settle, type FileOrigin } from './pathText.ts';

/** The page comes from this computer: its server can look for files. */
export const onThisComputer = (): boolean => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

interface Entry { key: string; file: FileOrigin; levels: string[] }
interface Answer { files: { state: 'same' | 'changed' | 'gone' | null; found: string[] }[]; partial: boolean }
type Changes = Map<string, Partial<FileOrigin>>;

/** One entry per file, however many of its pages are on the stack. */
function entries(): Entry[] {
  const out = new Map<string, Entry>();
  for (const r of localRecords()) {
    if (!r.file) continue;
    const e = out.get(r.fileKey);
    if (!e) out.set(r.fileKey, { key: r.fileKey, file: r.file, levels: [r.sheet.level] });
    else if (!e.levels.includes(r.sheet.level)) e.levels.push(r.sheet.level);
  }
  const at = (l: string) => S.levels.indexOf(l);
  for (const e of out.values()) e.levels.sort((a, b) => at(a) - at(b));
  return [...out.values()].sort((a, b) => at(b.levels[0]) - at(a.levels[0]) || a.file.name.localeCompare(b.file.name));
}

const knownFolders = (list: Entry[]) => [...new Set(list.flatMap((e) => (e.file.path ? [folderOf(e.file.path)] : [])))];
const files = (n: number) => `${n} file${n === 1 ? '' : 's'}`;

async function ask(list: Entry[], folders: string[], search: boolean): Promise<Answer | null> {
  if (!onThisComputer() || !list.length) return null;
  try {
    const res = await fetch('/__local/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files: list.map(({ file: { name, size, modified, path } }) => ({ name, size, modified, path })), folders, search }),
    });
    return res.ok ? ((await res.json()) as Answer) : null;
  } catch {
    return null; // another server (or an older one) is serving the page
  }
}

/** Opens File Explorer on this computer with the file selected. Returns what to tell the user. */
async function openFolder(path: string): Promise<string> {
  try {
    const res = await fetch('/__local/files', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reveal: path }) });
    const result = res.ok ? ((await res.json()) as { result?: string }).result : undefined;
    if (result === 'shown') return 'Opened in File Explorer. If you do not see it, look in the taskbar.';
    if (result === 'gone') return 'The file is not there now. It may have been moved or renamed: File › File locations can find it again.';
  } catch {
    /* below */
  }
  return (await copyText(folderOf(path)))
    ? 'The folder could not be opened from here. Its path is copied: paste it in the File Explorer address bar.'
    : `The folder could not be opened from here. It is ${folderOf(path)}`;
}

async function save(changes: Changes): Promise<void> {
  if (!changes.size) return;
  await saveOrigins(changes);
  emit('panels');
}

/** Looks for files whose place is not known. null: this page cannot look. */
async function find(list: Entry[]): Promise<{ settled: number; choose: number; partial: boolean } | null> {
  const used = knownFolders(entries());
  const a = await ask(list, used, true);
  if (!a) return null;
  // copies in folders already in use are offered first
  const mine = (p: string) => Number(used.some((d) => sameText(d, folderOf(p))));
  for (const f of a.files) f.found.sort((x, y) => mine(y) - mine(x));
  // the search takes a while: a place set by hand (or a file removed) in the meantime stands
  const now = new Map(entries().map((e) => [e.key, e.file.path]));
  const paths = settle(list.map((e, i) => ({ batch: e.file.batch, found: a.files[i].found })));
  const changes: Changes = new Map();
  list.forEach((e, i) => {
    const found = a.files[i].found;
    if (!now.has(e.key) || now.get(e.key) !== e.file.path) return;
    if (paths[i]) changes.set(e.key, { path: paths[i], found: found.length > 1 ? found : undefined });
    else if (found.length) changes.set(e.key, { path: undefined, found });
  });
  await save(changes);
  return { settled: paths.filter(Boolean).length, choose: list.filter((_, i) => !paths[i] && a.files[i].found.length).length, partial: a.partial };
}

/** After adding: the new files are looked for in the background. */
export async function findNew(): Promise<void> {
  const r = await find(entries().filter((e) => !e.file.path && !e.file.found)).catch(() => null);
  if (!r || !(r.settled || r.choose)) return;
  toast(r.choose
    ? `${files(r.choose)} found in more than one folder. Choose which in File › File locations.`
    : `Saved where ${files(r.settled)} ${r.settled === 1 ? 'is' : 'are'} on this computer: File › File locations`);
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // clipboard access refused: the older way, from inside an open dialog if there is one
    const area = el('textarea', { value: text, style: 'position:fixed;opacity:0' });
    (document.querySelector('dialog[open]') ?? document.body).append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

/** The button on a row of the Drawings list: to the file's folder on this computer, else its path to the clipboard. */
export function pathButton(rec: LocalRecord): HTMLElement | null {
  const file = rec.file;
  if (!file) return null;
  return el('button', {
    class: 'btn mini dwg-path' + (file.path ? '' : ' none'),
    'aria-label': file.path ? `${onThisComputer() ? 'Open the folder' : 'Copy the file path'} of ${rec.sheet.id}` : `Set the file location of ${rec.sheet.id}`,
    title: file.path ? `${onThisComputer() ? 'Open folder' : 'Copy file path'}\n${file.path}` : 'File location not known yet. Click to set it.',
    onclick: async (e: Event) => {
      e.stopPropagation();
      if (!file.path) return showFileLocations();
      if (onThisComputer()) return toast(await openFolder(file.path));
      toast((await copyText(file.path)) ? 'File path copied. Paste it in the File Explorer address bar.' : `Could not copy. The path is ${file.path}`);
    },
  }, '📁');
}

export function showFileLocations(): void {
  if (document.querySelector('dialog.fl')) return;
  const here = onThisComputer();
  const dialog = el('dialog', { class: 'imp-pop fl', 'aria-labelledby': 'fl-h' });
  const list = el('div', { class: 'fl-list' });
  const said = el('div', { class: 'fl-said', role: 'status' });
  const paste = el('textarea', { class: 'fl-paste', rows: 2, spellcheck: false, 'aria-label': 'File paths', placeholder: 'C:\\Projects\\Drawings\\Level 3.pdf' });
  const look = el('button', { class: 'pb', type: 'button' }, 'Find on this computer');
  const copyAll = el('button', { class: 'pb', type: 'button' }, 'Copy all paths');
  const states = new Map<string, string | null>();
  const say = (t: string) => {
    said.textContent = t;
  };

  const copyButton = (label: string, text: string, title: string) => {
    const b = el('button', { class: 'pb', type: 'button', title }, label);
    b.onclick = async () => {
      const ok = await copyText(text);
      say(ok ? 'Copied. Paste it in the File Explorer address bar and press Enter.' : 'The browser did not allow copying. Select the path and press Ctrl+C.');
      b.textContent = ok ? 'Copied' : label;
      setTimeout(() => (b.textContent = label), 1500);
    };
    return b;
  };

  const openButton = (path: string) => {
    const b = el('button', { class: 'pb on', type: 'button', title: 'Opens File Explorer with this file selected' }, 'Open folder');
    b.onclick = async () => {
      b.disabled = true;
      say(await openFolder(path));
      b.disabled = false;
    };
    return b;
  };

  function draw(): void {
    const all = entries();
    copyAll.disabled = !all.some((e) => e.file.path);
    look.disabled = !all.length;
    if (!all.length) {
      list.replaceChildren(el('p', { class: 'fl-note' }, 'No drawings have been added in this browser yet. The project’s own drawings are not listed here.'));
      return;
    }
    list.replaceChildren(...all.map(({ key, file, levels }) => {
      const state = states.get(key);
      const body: HTMLElement[] = [];
      if (file.path) {
        body.push(el('div', { class: 'fl-path' }, file.path));
        if (state === 'gone') body.push(el('div', { class: 'fl-warn' }, 'Not there now: moved, renamed, or its drive is not connected.'));
        if (state === 'changed') body.push(el('div', { class: 'fl-note' }, 'Changed on disk since you added it. The viewer still shows the version you added.'));
      } else body.push(el('div', { class: 'fl-note' }, file.found?.length ? 'There is more than one exact copy. Choose the one you use.' : 'Location not known.'));
      if (file.found && file.found.length > 1) {
        const pick = el('select', { class: 'fl-pick', 'aria-label': `Copies of ${file.name}` },
          ...(file.path && file.found.includes(file.path) ? [] : [el('option', { value: '' }, `${file.found.length} copies found…`)]),
          ...file.found.map((p) => el('option', { value: p, selected: p === file.path }, folderOf(p))));
        pick.onchange = () => {
          if (pick.value) void choose(key, pick.value);
        };
        body.push(pick);
      }
      return el('div', { class: 'fl-row' },
        el('div', { class: 'fl-file' }, el('b', null, levels.join(', ')), el('span', null, file.name), ...body),
        file.path
          ? el('div', { class: 'fl-btns' },
              here ? openButton(file.path) : '',
              copyButton('Copy file path', file.path, 'Pasted in File Explorer, this opens the file'),
              here ? '' : copyButton('Copy folder', folderOf(file.path), 'Pasted in File Explorer, this opens the folder'))
          : '');
    }));
  }

  /** One copy chosen: other files with a copy in the same folder, and no place yet, take that one. */
  async function choose(key: string, path: string): Promise<void> {
    const changes: Changes = new Map([[key, { path }]]);
    for (const e of entries()) {
      const p = e.key !== key && !e.file.path ? e.file.found?.find((f) => sameText(folderOf(f), folderOf(path))) : undefined;
      if (p) changes.set(e.key, { path: p });
    }
    await keep(changes, changes.size > 1 ? `Saved, and ${changes.size - 1} more from the same folder.` : 'Saved.');
  }

  async function keep(changes: Changes, message: string): Promise<void> {
    try {
      await save(changes);
    } catch (err) {
      return say('Could not save in this browser. ' + (err instanceof Error ? err.message : ''));
    }
    for (const k of changes.keys()) states.delete(k);
    say(message);
    draw();
    await verify();
  }

  async function verify(): Promise<void> {
    const known = entries().filter((e) => e.file.path);
    const a = await ask(known, [], false);
    if (!a || !dialog.isConnected) return;
    known.forEach((e, i) => states.set(e.key, a.files[i].state));
    draw();
  }

  async function take(text: string): Promise<void> {
    const given = readPaths(text);
    const all = entries();
    const changes: Changes = new Map();
    const strangers: string[] = [];
    for (const p of given.files) {
      const named = all.filter((e) => sameText(e.file.name, nameOf(p)));
      if (!named.length) strangers.push(nameOf(p));
      // two revisions can share a name: one without a place yet takes the path first
      const open = named.find((e) => !e.file.path && !changes.has(e.key)) ?? named.find((e) => !changes.has(e.key));
      if (open) changes.set(open.key, { path: p });
    }
    for (const folder of given.folders) {
      const open = all.filter((e) => (!e.file.path || states.get(e.key) === 'gone') && !changes.has(e.key))
        .map((e) => ({ ...e, file: { ...e.file, path: joinPath(folder, e.file.name) } }));
      const a = await ask(open, [], false);
      // on the website nothing can be checked: the folder is taken as given
      open.forEach((e, i) => {
        if (!a || a.files[i].state !== 'gone') changes.set(e.key, { path: e.file.path });
      });
    }
    const notes = [
      changes.size ? `Saved ${changes.size} location${changes.size === 1 ? '' : 's'}.` : '',
      strangers.length ? `No added file is called ${strangers.slice(0, 3).join(', ')}${strangers.length > 3 ? ` (and ${strangers.length - 3} more)` : ''}.` : '',
      given.bad.length ? 'Use a full path, such as C:\\Folder\\Drawing.pdf.' : '',
    ].filter(Boolean).join(' ') || (given.folders.length ? 'No file without a location is in that folder.' : '');
    if (!changes.size) return say(notes);
    paste.value = '';
    await keep(changes, notes);
  }

  paste.addEventListener('paste', () => setTimeout(() => void take(paste.value)));
  paste.onkeydown = (e) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    e.preventDefault();
    void take(paste.value);
  };
  look.onclick = async () => {
    const lost = entries().filter((e) => !e.file.path || states.get(e.key) === 'gone');
    if (!lost.length) return say('Every file has a location.');
    look.disabled = true;
    say(`Looking for ${files(lost.length)} on this computer…`);
    const r = await find(lost).catch(() => null);
    if (!dialog.isConnected) return;
    look.disabled = false;
    const left = r ? lost.length - r.settled - r.choose : 0;
    say(!r
      ? 'The local server could not look. Close the viewer, start it again and retry, or paste the path below.'
      : [`Found ${r.settled} of ${lost.length}.`, r.choose ? `${r.choose} with several copies: choose one.` : '', left ? `${left} not found${r.partial ? ' in the time allowed' : ''}: paste the path below.` : ''].filter(Boolean).join(' '));
    draw();
    void verify();
  };
  copyAll.onclick = async () => {
    const paths = entries().flatMap((e) => (e.file.path ? [e.file.path] : []));
    say((await copyText(paths.join('\r\n'))) ? `Copied ${paths.length} path${paths.length === 1 ? '' : 's'}, one per line.` : 'The browser did not allow copying.');
  };
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  dialog.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  dialog.onkeydown = (e) => e.stopPropagation();
  dialog.append(
    el('header', null, el('h2', { id: 'fl-h' }, 'File locations'),
      el('div', { class: 'fl-note' }, 'Where the drawings you added are on your computer. ' + (here ? 'Open the folder, or copy a path.' : 'Copy a path and paste it in the File Explorer address bar.') + ' Kept only in this browser.')),
    list,
    el('div', { class: 'fl-set' },
      el('div', null, el('b', null, 'Set locations'), el('span', { class: 'fl-note' }, ' In File Explorer, select the file or files, press Ctrl+Shift+C, then paste here. A folder path also works.')),
      paste,
      here ? '' : el('div', { class: 'fl-note' }, 'A website cannot see where your files are. When the viewer runs on your own computer, it finds them for you.')),
    el('div', { class: 'buttons' }, said, here ? look : '', copyAll, el('button', { class: 'pb on', type: 'button', onclick: close }, 'Close')));
  draw();
  document.body.append(dialog);
  dialog.showModal();
  void verify();
}
