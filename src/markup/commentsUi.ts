// Comment list panel: every markup grouped by level and sheet, filters by type,
// author and status, per-author show/hide, and the detail of the selected markup
// (text, review status, reply thread, issue). The issue register reuses the detail.
import { S, sheetShown } from '../state.ts';
import { ICONS } from './icons.ts';
import {
  MARKUP_TYPES,
  MEASURE_TYPES,
  REVIEW_STATES,
  TOOL_NAMES,
  newName,
  nowIso,
  type Markup,
  type ReviewState,
} from './model.ts';
import { gotoMarkup } from './nav.ts';
import { MK, author, byId, deleteMarkups, editMarkups, markupsChanged, measureLabel, onMarkups, savePrefs, scaleText } from './store.ts';
import { editText } from './tools.ts';
import { currentTab } from '../sideTabs.ts';

type Kid = Node | string | null | undefined | false;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> | null = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k === 'style' || k.startsWith('data-') || k.startsWith('aria-') || k === 'list') e.setAttribute(k, String(v));
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else (e as any)[k] = v;
  }
  for (const kid of kids) if (kid != null && kid !== false) e.append(kid as Node | string);
  return e;
}

export const STATE_COLOURS: Record<ReviewState, string> = { None: '#868e96', Accepted: '#2b8a3e', Rejected: '#e03131', Cancelled: '#495057', Completed: '#1c7ed6' };

export function when(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const F = { type: '', author: '', state: '' as '' | ReviewState, text: '', missing: false };
const collapsed = new Set<string>();
let host: HTMLElement | null = null;
let onIssue: (m: Markup) => void = () => {};

const shown = () => currentTab() === 'comments' && document.body.dataset.side !== 'closed';

export function initComments(h: HTMLElement, makeIssue: (m: Markup) => void): void {
  host = h;
  onIssue = makeIssue;
  onMarkups(() => {
    if (host && shown()) renderComments();
  });
}

function summary(m: Markup): string {
  if (MEASURE_TYPES.includes(m.type)) return [measureLabel(m) ?? '', m.text].filter(Boolean).join(' · ');
  if (m.type === 'stamp') return [m.stamp, m.text].filter(Boolean).join(' · ');
  return m.text.split(/\n/)[0] || '';
}

// The list holds every markup of the stack, which can be thousands. Only the rows in view exist as
// elements (a few dozen); the rest is empty height, so opening the list, selecting a markup and every
// edit cost the same however long the list is. Rows have fixed heights; the selected markup's detail
// (the one tall row) is measured once it is shown.
const ROW_H = 24, GROUP_H = 30;
type Line =
  | { kind: 'group'; key: string; level: string; sheet: string; n: number; closed: boolean }
  | { kind: 'row'; m: Markup }
  | { kind: 'detail'; m: Markup };
let lines: Line[] = [];
let tops: number[] = [0];
let detailH = 150;
let headSig = '';
let listEl: HTMLElement | null = null;
let spacer: HTMLElement | null = null;
let win: HTMLElement | null = null;
let lastSel = '';
let detail: { sig: string; el: HTMLElement } | null = null;
let scrollDue = false;

function heightOf(l: Line): number {
  return l.kind === 'row' ? ROW_H : l.kind === 'group' ? GROUP_H : detailH;
}
function layout(): void {
  tops = new Array(lines.length + 1);
  let y = 0;
  for (let i = 0; i < lines.length; i++) {
    tops[i] = y;
    y += heightOf(lines[i]);
  }
  tops[lines.length] = y;
  if (spacer) spacer.style.height = `${y}px`;
}

export function renderComments(): void {
  if (!host) return;
  // ---- head and filters: rebuilt only when what they offer changes (so a box being typed in keeps the cursor)
  const authors = [...new Set(MK.list.map((m) => m.author))].sort();
  const present = new Set(MK.list.map((m) => m.type));
  const types = MARKUP_TYPES.filter((t) => present.has(t));
  let missing = 0;
  for (const m of MK.list) if (m.missing) missing++;
  const sig = [authors.join('\u0001'), types.join(), missing, F.type, F.author, F.state, F.missing, MK.prefs.author, MK.prefs.hiddenAuthors.join('\u0001')].join('|');
  if (sig !== headSig || !listEl?.isConnected) {
    headSig = sig;
    const head = el('div', { class: 'cm-head' },
      el('label', { class: 'cm-me', title: 'Your name, written as the author of new comments and replies' },
        el('span', { html: '👤' }),
        el('input', { value: MK.prefs.author, placeholder: 'Author', onchange: (e: Event) => { MK.prefs.author = (e.target as HTMLInputElement).value.trim(); savePrefs(); } })),
      el('input', { class: 'cm-q', type: 'search', placeholder: 'Filter…', value: F.text, oninput: (e: Event) => { F.text = (e.target as HTMLInputElement).value; renderComments(); } }),
    );
    const sel = (value: string, opts: [string, string][], title: string, set: (v: string) => void) =>
      el('select', { title, onchange: (e: Event) => { set((e.target as HTMLSelectElement).value); renderComments(); } },
        ...opts.map(([v, t]) => el('option', { value: v, selected: v === value }, t)));
    const filters = el('div', { class: 'cm-filters' },
      sel(F.type, [['', 'All types'], ...types.map((t) => [t, TOOL_NAMES[t]] as [string, string])], 'Type', (v) => (F.type = v)),
      sel(F.author, [['', 'All authors'], ...authors.map((a) => [a, a || '(none)'] as [string, string])], 'Author', (v) => (F.author = v)),
      sel(F.state, [['', 'Any status'], ...REVIEW_STATES.map((s) => [s, s === 'None' ? 'No status' : s] as [string, string])], 'Status', (v) => (F.state = v as ReviewState | '')),
      missing ? el('button', { class: 'pb' + (F.missing ? ' on' : ''), title: `${missing} exported markup(s) not found in the last imported file`, onclick: () => { F.missing = !F.missing; renderComments(); } }, `! ${missing}`) : null,
    );
    const authorRow = authors.length > 1 || MK.prefs.hiddenAuthors.length
      ? el('div', { class: 'cm-authors' }, ...authors.map((a) => {
          const off = MK.prefs.hiddenAuthors.includes(a);
          return el('button', { class: 'chip' + (off ? ' off' : ''), title: off ? `${a}: hidden – click to show` : `${a}: shown – click to hide`, onclick: () => {
            MK.prefs.hiddenAuthors = off ? MK.prefs.hiddenAuthors.filter((x) => x !== a) : [...MK.prefs.hiddenAuthors, a];
            savePrefs();
            markupsChanged();
          } }, el('span', { html: off ? ICONS.hide : ICONS.show }), a || '(none)');
        }))
      : null;
    const keep = listEl?.scrollTop ?? 0;
    win = el('div', { class: 'cm-win' });
    spacer = el('div', { class: 'cm-space' }, win);
    listEl = el('div', { class: 'cm-list', id: 'cm-list' }, spacer);
    listEl.addEventListener('scroll', () => {
      if (scrollDue) return;
      scrollDue = true;
      requestAnimationFrame(() => {
        scrollDue = false;
        renderWindow();
      });
    }, { passive: true });
    host.replaceChildren(head, filters, ...(authorRow ? [authorRow] : []), listEl);
    listEl.scrollTop = keep;
  }

  // ---- the lines: groups by level and sheet (top level first), the selected markup's detail under its row
  const q = F.text.trim().toLowerCase();
  const li = new Map(S.levels.map((l, i) => [l, i]));
  const pass = MK.list.filter((m) =>
    (!F.type || m.type === F.type) &&
    (!F.author || m.author === F.author) &&
    (!F.state || m.state === F.state) &&
    (!F.missing || m.missing) &&
    (!q || (m.text + ' ' + (m.issue?.id ?? '') + ' ' + (m.stamp ?? '') + ' ' + m.replies.map((r) => r.text).join(' ')).toLowerCase().includes(q)),
  );
  const lv = (m: Markup) => li.get(m.level) ?? -1;
  pass.sort((a, b) => lv(b) - lv(a) || cmp(a.sheet ?? '', b.sheet ?? '') || cmp(a.created, b.created));
  const one = MK.selected.length === 1 ? MK.selected[0] : '';
  lines = [];
  let group: Extract<Line, { kind: 'group' }> | null = null;
  for (const m of pass) {
    const key = `${m.level} · ${m.sheet ?? '–'}`;
    if (!group || group.key !== key) {
      group = { kind: 'group', key, level: m.level, sheet: m.sheet ?? '–', n: 0, closed: collapsed.has(key) };
      lines.push(group);
    }
    group.n++;
    if (group.closed) continue;
    lines.push({ kind: 'row', m });
    if (m.id === one) lines.push({ kind: 'detail', m });
  }
  layout();
  // a markup newly selected (on the plan, by a search) is brought into view
  const selKey = MK.selected.join();
  if (selKey !== lastSel) {
    lastSel = selKey;
    const i = one ? lines.findIndex((l) => l.kind === 'row' && l.m.id === one) : -1;
    if (i >= 0 && listEl) {
      const top = tops[i], bottom = tops[Math.min(lines.length, i + 2)];
      if (top < listEl.scrollTop) listEl.scrollTop = top;
      else if (bottom > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = Math.max(0, Math.min(top, bottom - listEl.clientHeight));
    }
  }
  renderWindow();
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function rowEl(m: Markup): HTMLElement {
  const sel = MK.selected.includes(m.id);
  return el('div', { class: 'cm-row' + (sel ? ' sel' : '') + (m.hidden || !sheetShown(m.sheet) ? ' hid' : ''), 'data-id': m.id,
    ...(sheetShown(m.sheet) ? {} : { title: `On ${m.sheet}, whose stack is not shown: click to go to it` }),
    onclick: () => gotoMarkup(m),
    ondblclick: () => { if (['textbox', 'callout', 'typewriter', 'note'].includes(m.type)) editText(m); } },
    el('span', { class: 'ti', html: ICONS[m.type] ?? '', title: TOOL_NAMES[m.type] }),
    el('span', { class: 'tx' }, summary(m) || el('i', { class: 'dim' }, TOOL_NAMES[m.type])),
    m.issue ? el('span', { class: 'iss', title: `${m.issue.status} · ${m.issue.owner || 'no owner'}`, style: `--c:${issueStatusColour(m.issue.status)}` }, m.issue.id) : null,
    m.state !== 'None' ? el('span', { class: 'st', style: `--c:${STATE_COLOURS[m.state]}`, title: m.state }, m.state[0]) : null,
    m.replies.length ? el('span', { class: 'rp', title: `${m.replies.length} repl${m.replies.length > 1 ? 'ies' : 'y'}` }, `↩${m.replies.length}`) : null,
    m.missing ? el('span', { class: 'miss', title: `Not in ${m.missing.file} (imported ${when(m.missing.since)}): deleted in the other tool? Delete it here, or keep it and export again.` }, '!') : null,
    el('span', { class: 'au' }, m.author));
}

/** Makes the elements of the lines in view (and a few either side). */
function renderWindow(): void {
  if (!listEl || !win) return;
  if (!MK.list.length) {
    win.style.top = '0';
    win.replaceChildren(el('p', { class: 'hint' }, 'No comments yet.'));
    return;
  }
  const y0 = listEl.scrollTop - 200, y1 = listEl.scrollTop + (listEl.clientHeight || 600) + 200;
  // first line that ends below y0
  let lo = 0, hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tops[mid + 1] <= y0) lo = mid + 1;
    else hi = mid;
  }
  const kids: Node[] = [];
  let i = lo;
  let shownDetail: HTMLElement | null = null;
  const focus = S.levels[S.focus];
  for (; i < lines.length && tops[i] < y1; i++) {
    const l = lines[i];
    if (l.kind === 'group') {
      kids.push(el('button', { class: 'cm-group' + (l.level === focus ? ' here' : ''), onclick: () => { if (l.closed) collapsed.delete(l.key); else collapsed.add(l.key); renderComments(); } },
        el('span', null, l.closed ? '▸' : '▾'), el('b', null, l.level), el('span', { class: 'dim' }, ` · ${l.sheet}`), el('span', { class: 'n' }, String(l.n))));
    } else if (l.kind === 'row') kids.push(rowEl(l.m));
    else {
      // kept while the markup is as it was, so a reply being typed survives scrolling and other markups' edits
      const m = l.m;
      const sig = [m.id, m.modified, m.replies.length, m.state, m.text, !!m.issue, m.issue?.status, !!m.hidden, !!m.missing].join('|');
      if (!detail || detail.sig !== sig) detail = { sig, el: markupDetail(m, { onIssue }) };
      shownDetail = detail.el;
      kids.push(shownDetail);
    }
  }
  win.style.top = `${tops[lo]}px`;
  win.replaceChildren(...kids);
  if (shownDetail) {
    const h = shownDetail.offsetHeight + 8;
    if (Math.abs(h - detailH) > 1) {
      detailH = h;
      layout();
    }
  }
}
export function issueStatusColour(s: string): string {
  return ({ Open: '#e03131', 'In progress': '#f08c00', Closed: '#2b8a3e', Rejected: '#868e96' } as Record<string, string>)[s] ?? '#e03131';
}

/** Detail editor of one markup: text, review status, replies, issue, hide, delete. */
export function markupDetail(m: Markup, opts: { onIssue?: (m: Markup) => void; compact?: boolean } = {}): HTMLElement {
  const meas = MEASURE_TYPES.includes(m.type) ? measureLabel(m) : undefined;
  const reply = el('textarea', { placeholder: 'Reply…', rows: 1 });
  const addReply = () => {
    const t = reply.value.trim();
    if (!t) return;
    editMarkups([m.id], (x) => x.replies.push({ id: newName('r'), author: author(), date: nowIso(), text: t }));
  };
  reply.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      addReply();
    }
  });
  const text = el('textarea', { class: 'cm-text', rows: 2, placeholder: m.type === 'note' ? 'Note…' : 'Comment…', value: m.text,
    onkeydown: (e: KeyboardEvent) => e.stopPropagation(),
    onchange: (e: Event) => editMarkups([m.id], (x) => (x.text = (e.target as HTMLTextAreaElement).value)) });
  return el('div', { class: 'cm-detail' },
    el('div', { class: 'cm-meta' },
      el('span', null, `${TOOL_NAMES[m.type]} · ${m.author || '–'} · ${when(m.modified || m.created)}`),
      meas ? el('b', { class: 'meas', title: `Scale ${scaleText(m.sheet)} on ${m.sheet}` }, `${meas}  (${scaleText(m.sheet)})`) : null),
    text,
    el('div', { class: 'cm-actions' },
      el('select', { title: 'Status', style: `border-left:4px solid ${STATE_COLOURS[m.state]}`, onchange: (e: Event) => editMarkups([m.id], (x) => (x.state = (e.target as HTMLSelectElement).value as ReviewState)) },
        ...REVIEW_STATES.map((s) => el('option', { value: s, selected: s === m.state }, s === 'None' ? 'No status' : s))),
      opts.onIssue ? el('button', { class: 'pb issue' + (m.issue ? ' on' : ''), html: ICONS.issues, title: m.issue ? `${m.issue.id}: open in the issue register` : 'Make issue (I)', onclick: () => opts.onIssue!(m) }) : null,
      el('button', { class: 'pb', html: m.hidden ? ICONS.hide : ICONS.show, title: m.hidden ? 'Hidden on the plan – show' : 'Hide on the plan', onclick: () => editMarkups([m.id], (x) => (x.hidden ? delete x.hidden : (x.hidden = true))) }),
      m.missing ? el('button', { class: 'pb', title: 'Keep it (clear the "missing" flag)', onclick: () => editMarkups([m.id], (x) => delete x.missing) }, 'Keep') : null,
      el('span', { class: 'grow' }),
      el('button', { class: 'pb danger', title: 'Delete (Del)', onclick: () => deleteMarkups([m.id]) }, '🗑')),
    m.replies.length
      ? el('div', { class: 'cm-replies' }, ...m.replies.map((r) => el('div', { class: 'reply' },
          el('div', { class: 'rh' }, el('b', null, r.author || '–'), ` ${when(r.date)}`,
            el('button', { class: 'x', title: 'Delete reply', onclick: () => editMarkups([m.id], (x) => (x.replies = x.replies.filter((y) => y.id !== r.id))) }, '×')),
          el('div', { class: 'rt' }, r.text))))
      : null,
    el('div', { class: 'cm-reply' }, reply, el('button', { class: 'pb', title: 'Add reply (Enter)', onclick: addReply }, '↩')),
  );
}

export function selectAndShow(id: string): void {
  const m = byId(id);
  if (m) gotoMarkup(m);
}
