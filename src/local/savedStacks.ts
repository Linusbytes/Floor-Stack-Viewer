// Saved stacks: every stack worked on in this browser, to go back to where it was left. The drawings, markups, view
// and settings are already kept per stack; this is the list of them, and a file that opens one from File Explorer.
import * as A from '../actions.ts';
import { el } from '../markup/commentsUi.ts';
import { S } from '../state.ts';
import { inTutorial } from '../tutorial/entry.ts';
import { idb } from './db.ts';
import { onThisComputer } from './paths.ts';
import { fileNameOf, launcherHtml, localQuery, readEntries, remember, stackList, type StackEntry } from './stackFile.ts';

const KEY = 'floor-stack-viewer/savedStacks';

function recent(): StackEntry[] {
  try {
    return readEntries(JSON.parse(localStorage.getItem(KEY) ?? '[]'));
  } catch {
    return [];
  }
}

/** Names of the stacks with drawings kept in this browser; null when that cannot be read. */
async function storedNames(): Promise<string[] | null> {
  if (!idb.available) return null;
  try {
    return [...new Set((await idb.keys('sheets', '')).map((k) => decodeURIComponent(k.slice(0, k.indexOf('/')))))];
  } catch {
    return null;
  }
}

export async function savedStacks(): Promise<StackEntry[]> {
  return stackList(recent(), await storedNames());
}

/** The stack of added drawings opened last: what a viewer without a project of its own starts with. */
export async function lastLocalStack(except: string): Promise<string | null> {
  const e = (await savedStacks()).find((x) => x.query === localQuery(x.name) && x.name !== except);
  return e?.name ?? null;
}

/** The address that opens the stack now on screen. */
const currentQuery = () => (S.base === './no-project/' ? localQuery(S.project.name) : '?' + new URLSearchParams({ project: S.base }));

/** Once the stack is up: it heads the list, and is noted again each time it is left. */
export function trackStack(): void {
  if (inTutorial()) return;
  const note = () => {
    if (!S.project.sheets.length) return; // everything discarded
    try {
      localStorage.setItem(KEY, JSON.stringify(remember(recent(), {
        name: S.project.name, query: currentQuery(), at: Date.now(), sheets: S.project.sheets.length, level: S.levels[S.focus],
      })));
    } catch {
      /* storage full or blocked: the stack itself is not affected */
    }
  };
  note();
  window.addEventListener('pagehide', note);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') note();
  });
}

function addressOf(e: StackEntry): string {
  const u = new URL(location.href);
  u.hash = '';
  u.search = e.query;
  return u.href;
}

function when(at: number): string {
  if (!at) return '';
  const d = new Date(at), now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 864e5);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return days === 0 ? `today ${time}` : days === 1 ? `yesterday ${time}` : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}

function row(e: StackEntry, open: boolean): HTMLElement {
  const about = [e.sheets ? `${e.sheets} drawing${e.sheets === 1 ? '' : 's'}` : '', e.level ? `last on ${e.level}` : '', when(e.at)].filter(Boolean).join(' · ');
  return el('div', { class: 'fl-row ss-row' },
    el('a', { class: 'ss-open' + (open ? ' now' : ''), href: addressOf(e), title: open ? 'Open now' : 'Open where you left off' },
      el('b', null, e.name), el('span', { class: 'fl-note' }, (open ? 'Open now' : about) || 'Open')),
    el('div', { class: 'fl-btns' },
      el('button', {
        class: 'pb', type: 'button', title: 'Saves a small file. Double-click it in File Explorer to open this stack.',
        onclick: () => void A.saveFile(fileNameOf(e.name), launcherHtml(e.name, addressOf(e), onThisComputer()), 'text/html'),
      }, 'Save to File Explorer')));
}

/** `startNew` opens the Add drawings dialog for a new stack. */
export function showSavedStacks(startNew: () => void): void {
  if (document.querySelector('dialog.ss')) return;
  const dialog = el('dialog', { class: 'imp-pop fl ss', 'aria-labelledby': 'ss-h' });
  const list = el('div', { class: 'fl-list' });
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
    el('header', null, el('h2', { id: 'ss-h' }, 'Saved stacks'),
      el('div', { class: 'fl-note' }, 'Click a stack to continue where you left off: same floor, zoom, sheet sets and markups. Everything is saved as you work.')),
    list,
    el('div', { class: 'buttons' },
      el('div', { class: 'fl-said' }, 'Stacks are kept in this browser on this computer. A saved file opens the stack; it does not contain the drawings.'),
      el('button', { class: 'pb', type: 'button', onclick: () => { close(); startNew(); } }, 'New stack…'),
      el('button', { class: 'pb on', type: 'button', onclick: close }, 'Close')));
  document.body.append(dialog);
  dialog.showModal();
  void savedStacks().then((all) => {
    const now = inTutorial() ? '' : currentQuery();
    list.replaceChildren(...(all.length ? all.map((e) => row(e, e.query === now)) : [el('p', { class: 'fl-note' }, 'No stacks yet. Add drawings to make one.')]));
    list.querySelector<HTMLElement>('.ss-open:not(.now)')?.focus();
  });
}

/** Start screen: the stacks to go back to. */
export async function offerStacks(hint: HTMLElement | null): Promise<void> {
  const all = hint ? await savedStacks() : [];
  if (!hint || !all.length) return;
  const box = el('div', { class: 'fl ss-start' }, el('b', null, 'Continue with'), ...all.slice(0, 6).map((e) => row(e, false)));
  box.addEventListener('click', (e) => e.stopPropagation()); // the start screen opens the file dialog on any other click
  hint.append(box);
}
