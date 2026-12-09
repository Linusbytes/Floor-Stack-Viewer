// Comment list panel: every markup grouped by level and sheet, filters by type,
// author and status, per-author show/hide, and the detail of the selected markup
// (text, review status, reply thread, issue). The issue register reuses the detail.
import { S } from '../state.ts';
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

export function initComments(h: HTMLElement, makeIssue: (m: Markup) => void): void {
  host = h;
  onIssue = makeIssue;
  onMarkups(() => {
    if (host && host.offsetParent !== null) renderComments();
  });
}

function summary(m: Markup): string {
  if (MEASURE_TYPES.includes(m.type)) return [measureLabel(m) ?? '', m.text].filter(Boolean).join(' · ');
  if (m.type === 'stamp') return [m.stamp, m.text].filter(Boolean).join(' · ');
  return m.text.split(/\n/)[0] || '';
}

export function renderComments(): void {
  if (!host) return;
  const authors = [...new Set(MK.list.map((m) => m.author))].sort();
  const types = MARKUP_TYPES.filter((t) => MK.list.some((m) => m.type === t));
  const q = F.text.trim().toLowerCase();
  const shown = MK.list.filter((m) =>
    (!F.type || m.type === F.type) &&
    (!F.author || m.author === F.author) &&
    (!F.state || m.state === F.state) &&
    (!F.missing || m.missing) &&
    (!q || (m.text + ' ' + (m.issue?.id ?? '') + ' ' + (m.stamp ?? '') + ' ' + m.replies.map((r) => r.text).join(' ')).toLowerCase().includes(q)),
  );
  const missing = MK.list.filter((m) => m.missing).length;
  const head = el('div', { class: 'cm-head' },
    el('label', { class: 'cm-me', title: 'Your name, written as the author of new comments and replies' },
      el('span', { html: '👤' }),
      el('input', { value: MK.prefs.author, placeholder: 'Author', onchange: (e: Event) => { MK.prefs.author = (e.target as HTMLInputElement).value.trim(); savePrefs(); } })),
    el('input', { class: 'cm-q', type: 'search', placeholder: 'Filter…', value: F.text, oninput: (e: Event) => { F.text = (e.target as HTMLInputElement).value; renderList(); } }),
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
  const list = el('div', { class: 'cm-list', id: 'cm-list' });
  host.replaceChildren(head, filters, ...(authorRow ? [authorRow] : []), list);
  renderList(shown);
}

function renderList(shown?: Markup[]): void {
  const list = document.getElementById('cm-list');
  if (!list) return;
  if (!shown) {
    renderComments();
    return;
  }
  const groups = new Map<string, Markup[]>();
  const order = (m: Markup) => S.levels.indexOf(m.level);
  for (const m of [...shown].sort((a, b) => order(b) - order(a) || (a.sheet ?? '').localeCompare(b.sheet ?? '') || a.created.localeCompare(b.created))) {
    const k = `${m.level} · ${m.sheet ?? '–'}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(m);
  }
  const kids: Node[] = [];
  if (!MK.list.length) kids.push(el('p', { class: 'hint' }, 'No comments yet.'));
  for (const [k, ms] of groups) {
    const lv = ms[0].level;
    const closed = collapsed.has(k);
    kids.push(el('button', { class: 'cm-group' + (lv === S.levels[S.focus] ? ' here' : ''), onclick: () => { if (closed) collapsed.delete(k); else collapsed.add(k); renderList(shown); } },
      el('span', null, closed ? '▸' : '▾'), el('b', null, lv), el('span', { class: 'dim' }, ` · ${ms[0].sheet ?? '–'}`), el('span', { class: 'n' }, String(ms.length))));
    if (closed) continue;
    for (const m of ms) {
      const sel = MK.selected.includes(m.id);
      kids.push(el('div', { class: 'cm-row' + (sel ? ' sel' : '') + (m.hidden ? ' hid' : ''), 'data-id': m.id,
        onclick: () => gotoMarkup(m),
        ondblclick: () => { if (['textbox', 'callout', 'typewriter', 'note'].includes(m.type)) editText(m); } },
        el('span', { class: 'ti', html: ICONS[m.type] ?? '', title: TOOL_NAMES[m.type] }),
        el('span', { class: 'tx' }, summary(m) || el('i', { class: 'dim' }, TOOL_NAMES[m.type])),
        m.issue ? el('span', { class: 'iss', title: `${m.issue.status} · ${m.issue.owner || 'no owner'}`, style: `--c:${issueStatusColour(m.issue.status)}` }, m.issue.id) : null,
        m.state !== 'None' ? el('span', { class: 'st', style: `--c:${STATE_COLOURS[m.state]}`, title: m.state }, m.state[0]) : null,
        m.replies.length ? el('span', { class: 'rp', title: `${m.replies.length} repl${m.replies.length > 1 ? 'ies' : 'y'}` }, `↩${m.replies.length}`) : null,
        m.missing ? el('span', { class: 'miss', title: `Not in ${m.missing.file} (imported ${when(m.missing.since)}): deleted in the other tool? Delete it here, or keep it and export again.` }, '!') : null,
        el('span', { class: 'au' }, m.author)));
      if (sel && MK.selected.length === 1) kids.push(markupDetail(m, { onIssue }));
    }
  }
  list.replaceChildren(...kids);
  list.querySelector('.cm-row.sel')?.scrollIntoView({ block: 'nearest' });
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
