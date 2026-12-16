// Issue register: any markup can be an issue (auto ID such as L5-ACMV-012).
// A sortable, filterable table; clicking a row jumps to the level, frames the
// markup and flashes it. Exports the rows shown to Excel and PDF with crops.
import * as A from '../actions.ts';
import { S, toast } from '../state.ts';
import { currentTab } from '../sideTabs.ts';
import { ICONS } from '../markup/icons.ts';
import {
  CATEGORIES,
  ISSUE_STATUSES,
  PRIORITIES,
  TOOL_NAMES,
  bbox,
  isOverdue,
  nextIssueId,
  nowIso,
  type Issue,
  type IssueStatus,
  type Markup,
  type Priority,
} from '../markup/model.ts';
import { el, issueStatusColour, markupDetail, when } from '../markup/commentsUi.ts';
import { gotoMarkup } from '../markup/nav.ts';
import { MK, byId, editMarkups, measureLabel, onMarkups } from '../markup/store.ts';
import type { CommentRow } from './pdfReport.ts';
import type { IssueRow } from './xlsxReport.ts';

type Col = 'id' | 'level' | 'title' | 'status' | 'owner' | 'due' | 'priority' | 'category';
const F = {
  level: '',
  discipline: '',
  status: new Set<IssueStatus>(),
  owner: '',
  overdue: false,
  text: '',
  sort: 'id' as Col,
  dir: 1,
};
let host: HTMLElement | null = null;
let current: string | null = null; // markup id of the issue shown in the editor

export interface CaptureFn {
  (m: Markup, maxPx: number): Promise<{ png: Uint8Array; width: number; height: number } | null>;
}
let capture: CaptureFn | null = null;

export function initIssues(h: HTMLElement, cap: CaptureFn): void {
  host = h;
  capture = cap;
  onMarkups(() => {
    if (host && currentTab() === 'issues' && document.body.dataset.side !== 'closed') renderIssues();
  });
}

export function issueMarkups(): Markup[] {
  return MK.list.filter((m) => m.issue);
}

/** Turns a markup into an issue (or opens the one it already is). Returns its id. */
export function makeIssue(m: Markup): string {
  if (m.issue) {
    current = m.id;
    return m.issue.id;
  }
  const disc = MK.prefs.discipline || 'ACMV';
  const id = nextIssueId(m.level, disc, issueMarkups().map((x) => x.issue!.id));
  const title = m.text.split(/\n/)[0].slice(0, 80) || (m.type === 'stamp' && m.stamp ? m.stamp : `${TOOL_NAMES[m.type]} on ${m.level}`);
  const issue: Issue = { id, title, status: 'Open', owner: '', due: '', priority: 'Medium', category: m.type === 'cloud' ? 'Discrepancy' : '', discipline: disc, raised: nowIso() };
  editMarkups([m.id], (x) => (x.issue = issue));
  current = m.id;
  toast(`Issue ${id} raised`);
  return id;
}

const PRI_RANK: Record<Priority, number> = { Critical: 0, High: 1, Medium: 2, Low: 3 };

function filtered(): Markup[] {
  const q = F.text.trim().toLowerCase();
  const rows = issueMarkups().filter((m) => {
    const i = m.issue!;
    return (!F.level || m.level === F.level) &&
      (!F.discipline || i.discipline === F.discipline) &&
      (!F.status.size || F.status.has(i.status)) &&
      (!F.owner || i.owner === F.owner) &&
      (!F.overdue || isOverdue(i)) &&
      (!q || `${i.id} ${i.title} ${i.owner} ${i.category} ${m.text}`.toLowerCase().includes(q));
  });
  const lv = (m: Markup) => S.levels.indexOf(m.level);
  const key = (m: Markup): string | number => {
    const i = m.issue!;
    switch (F.sort) {
      case 'level': return lv(m);
      case 'priority': return PRI_RANK[i.priority];
      case 'status': return ISSUE_STATUSES.indexOf(i.status);
      case 'due': return i.due || '9999';
      default: return (i[F.sort] as string).toLowerCase();
    }
  };
  return rows.sort((a, b) => {
    const ka = key(a), kb = key(b);
    const c = typeof ka === 'number' && typeof kb === 'number' ? ka - kb : String(ka).localeCompare(String(kb), undefined, { numeric: true });
    return c * F.dir || a.issue!.id.localeCompare(b.issue!.id, undefined, { numeric: true });
  });
}

export function renderIssues(): void {
  if (!host) return;
  const all = issueMarkups();
  const owners = [...new Set(all.map((m) => m.issue!.owner).filter(Boolean))].sort();
  const discs = [...new Set(all.map((m) => m.issue!.discipline))].sort();
  const levels = S.levels.filter((l) => all.some((m) => m.level === l));
  const rows = filtered();
  const sel = (value: string, opts: [string, string][], title: string, set: (v: string) => void) =>
    el('select', { title, onchange: (e: Event) => { set((e.target as HTMLSelectElement).value); renderIssues(); } }, ...opts.map(([v, t]) => el('option', { value: v, selected: v === value }, t)));
  const overdueN = all.filter((m) => isOverdue(m.issue!)).length;
  const filters = el('div', { class: 'is-filters' },
    sel(F.level, [['', 'Level'], ...levels.map((l) => [l, l] as [string, string])], 'Level', (v) => (F.level = v)),
    sel(F.discipline, [['', 'Discipline'], ...discs.map((d) => [d, d] as [string, string])], 'Discipline', (v) => (F.discipline = v)),
    sel(F.owner, [['', 'Owner'], ...owners.map((o) => [o, o] as [string, string])], 'Owner', (v) => (F.owner = v)),
    ...ISSUE_STATUSES.map((s) => el('button', { class: 'chip st' + (F.status.has(s) ? ' on' : ''), style: `--c:${issueStatusColour(s)}`, title: `Show ${s}`, onclick: () => { if (F.status.has(s)) F.status.delete(s); else F.status.add(s); renderIssues(); } }, s)),
    el('button', { class: 'chip' + (F.overdue ? ' on' : ''), title: 'Overdue only', onclick: () => { F.overdue = !F.overdue; renderIssues(); } }, `⏰ ${overdueN}`),
    el('input', { type: 'search', placeholder: 'Filter…', value: F.text, oninput: (e: Event) => { F.text = (e.target as HTMLInputElement).value; const shown = filtered(); renderTable(shown, tbody); count.textContent = `${shown.length} / ${all.length}`; }, class: 'is-q' }),
  );
  const head = (c: Col, t: string, title = t) => el('th', { class: F.sort === c ? (F.dir > 0 ? 'asc' : 'desc') : '', title: `Sort by ${title}`, onclick: () => { F.dir = F.sort === c ? -F.dir : 1; F.sort = c; renderIssues(); } }, t);
  const tbody = el('tbody');
  const table = el('table', { class: 'is-table' },
    el('thead', null, el('tr', null, head('id', 'ID'), head('level', 'Lvl', 'level'), head('title', 'Title'), head('status', 'Status'), head('owner', 'Owner'), head('due', 'Due'), head('priority', 'Pri', 'priority'), head('category', 'Cat', 'category'))),
    tbody);
  const count = el('span', { class: 'dim' }, `${rows.length} / ${all.length}`);
  const bar = el('div', { class: 'is-bar' },
    count,
    el('span', { class: 'grow' }),
    el('button', { class: 'pb', title: 'Export the issues shown to Excel (one row each, thumbnail, link back)', onclick: () => void exportXlsx(filtered()) }, 'XLSX'),
    el('button', { class: 'pb', title: 'Export the issues shown as PDF issue sheets (crop, fields, replies) with a summary of all visible comments', onclick: () => void exportPdf(filtered()) }, 'PDF'),
  );
  renderTable(rows, tbody);
  const editor = el('div', { class: 'is-editor', id: 'is-editor' });
  host.replaceChildren(filters, bar, el('div', { class: 'is-wrap' }, table), editor);
  renderEditor();
  if (!all.length) host.append(el('p', { class: 'hint' }, 'Select a markup, then press I (or the flag) to raise an issue.'));
}

function renderTable(rows: Markup[], tbody: HTMLElement): void {
  tbody.replaceChildren(...rows.map((m) => {
    const i = m.issue!;
    const od = isOverdue(i);
    return el('tr', { class: (m.id === current ? 'cur ' : '') + (od ? 'od' : ''), onclick: () => { current = m.id; gotoMarkup(m); renderIssues(); } },
      el('td', { class: 'id' }, i.id),
      el('td', null, m.level),
      el('td', { class: 'ttl', title: i.title }, i.title),
      el('td', null, el('span', { class: 'stc', style: `--c:${issueStatusColour(i.status)}` }, i.status)),
      el('td', null, i.owner),
      el('td', { class: od ? 'bad' : '' }, i.due),
      el('td', null, i.priority[0]),
      el('td', null, i.category));
  }));
}

function renderEditor(): void {
  const box = document.getElementById('is-editor');
  if (!box) return;
  const m = byId(current);
  if (!m?.issue) {
    box.replaceChildren();
    return;
  }
  const i = m.issue;
  const set = (patch: Partial<Issue>) => editMarkups([m.id], (x) => Object.assign(x.issue!, patch));
  const field = (label: string, control: HTMLElement) => el('label', { class: 'f' }, el('span', null, label), control);
  const owners = [...new Set(issueMarkups().map((x) => x.issue!.owner).filter(Boolean))];
  const stop = (e: KeyboardEvent) => e.stopPropagation();
  box.replaceChildren(
    el('div', { class: 'is-title' },
      el('b', null, i.id),
      el('input', { value: i.title, placeholder: 'Title', onkeydown: stop, onchange: (e: Event) => set({ title: (e.target as HTMLInputElement).value }) }),
      el('button', { class: 'pb', html: ICONS.search, title: 'Show on the plan', onclick: () => gotoMarkup(m) })),
    el('div', { class: 'is-grid' },
      field('Status', el('select', { onchange: (e: Event) => set({ status: (e.target as HTMLSelectElement).value as IssueStatus }) }, ...ISSUE_STATUSES.map((s) => el('option', { value: s, selected: s === i.status }, s)))),
      field('Priority', el('select', { onchange: (e: Event) => set({ priority: (e.target as HTMLSelectElement).value as Priority }) }, ...PRIORITIES.map((s) => el('option', { value: s, selected: s === i.priority }, s)))),
      field('Owner', el('input', { value: i.owner, list: 'is-owners', onkeydown: stop, onchange: (e: Event) => set({ owner: (e.target as HTMLInputElement).value.trim() }) })),
      field('Due', el('input', { type: 'date', value: i.due, onkeydown: stop, onchange: (e: Event) => set({ due: (e.target as HTMLInputElement).value }) })),
      field('Category', el('input', { value: i.category, list: 'is-cats', onkeydown: stop, onchange: (e: Event) => set({ category: (e.target as HTMLInputElement).value.trim() }) })),
      field('Discipline', el('input', { value: i.discipline, onkeydown: stop, onchange: (e: Event) => set({ discipline: (e.target as HTMLInputElement).value.trim() || 'ACMV' }) })),
    ),
    el('datalist', { id: 'is-owners' }, ...owners.map((o) => el('option', { value: o }))),
    el('datalist', { id: 'is-cats' }, ...CATEGORIES.map((c) => el('option', { value: c }))),
    el('div', { class: 'dim small' }, `${m.level} · ${m.sheet ?? '–'} · raised ${when(i.raised)} by ${m.author}`),
    markupDetail(m),
    el('button', { class: 'pb', title: 'Remove the issue fields (the markup stays)', onclick: () => { if (confirm(`Remove issue ${i.id}? The markup stays.`)) editMarkups([m.id], (x) => delete x.issue); } }, 'Remove issue'),
  );
}

export function showIssue(markupId: string): void {
  current = markupId;
  renderIssues();
}

/** #issue=L5-ACMV-012 in the URL: jump there (links in the Excel export). */
export function gotoIssueId(id: string): boolean {
  const m = issueMarkups().find((x) => x.issue!.id.toLowerCase() === id.toLowerCase());
  if (!m) return false;
  current = m.id;
  gotoMarkup(m);
  return true;
}

// ---------------------------------------------------------------- export
function linkFor(id: string): string {
  return `${location.origin}${location.pathname}${location.search}#issue=${encodeURIComponent(id)}`;
}

// The location picture of each issue takes a second or so to render. They are kept while nothing they show
// has changed, so the second export (PDF after Excel, or the same again) does not render them all once more.
const thumbs = new Map<string, IssueRow['thumb']>();
let thumbsFor = '';

async function rowsFor(ms: Markup[], withThumbs: boolean): Promise<IssueRow[]> {
  const out: IssueRow[] = [];
  let n = 0;
  const st = S.settings;
  const now = JSON.stringify([MK.rev, MK.editRev, MK.list.length, S.project.sheets.map((s) => [s.id, s.pdf, s.rev]), st.activeSets, st.setOpacity, st.depthAbove, st.depthBelow, st.ghostsOn, st.ghostOpacity, st.pickedLevels, st.levels, S.alignment, document.getElementById('view')?.clientWidth, document.getElementById('view')?.clientHeight]);
  if (now !== thumbsFor) {
    thumbsFor = now;
    thumbs.clear();
  }
  for (const m of ms) {
    const i = m.issue!;
    const b = bbox(m);
    let thumb: IssueRow['thumb'];
    if (withThumbs && capture) {
      thumb = thumbs.get(m.id);
      if (!thumb) {
        toast(`Rendering location ${++n}/${ms.length}…`);
        thumb = (await capture(m, 900)) ?? undefined;
        if (thumb && thumbsFor === now) thumbs.set(m.id, thumb);
      }
    }
    const sheet = S.project.sheets.find((s) => s.id === m.sheet);
    out.push({
      id: i.id, level: m.level, sheet: m.sheet ?? '', set: sheet?.set ?? '', discipline: i.discipline, title: i.title,
      status: i.status, priority: i.priority, category: i.category, owner: i.owner, due: i.due, overdue: isOverdue(i),
      raised: i.raised || m.created, author: m.author, markupType: TOOL_NAMES[m.type],
      text: [measureLabel(m), m.text].filter(Boolean).join('\n'),
      replies: m.replies.map((r) => ({ author: r.author, date: when(r.date), text: r.text })),
      state: m.state, link: linkFor(i.id), x: Math.round((b[0] + b[2]) / 2), y: Math.round((b[1] + b[3]) / 2), thumb,
    });
  }
  return out;
}

const stamp = () => {
  const d = new Date();
  const p = (v: number) => String(v).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
};
const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, '_');

async function exportXlsx(ms: Markup[]): Promise<void> {
  if (!ms.length) return toast('No issues to export');
  const [{ writeIssuesXlsx }, rows] = await Promise.all([import('./xlsxReport.ts'), rowsFor(ms, true)]);
  const bytes = writeIssuesXlsx(rows, { project: S.project.name, generated: new Date() });
  await A.saveFile(safe(`${S.project.name} issues ${stamp()}.xlsx`), bytes as BlobPart, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

async function exportPdf(ms: Markup[]): Promise<void> {
  if (!ms.length) return toast('No issues to export');
  const [{ writeIssuesPdf }, rows] = await Promise.all([import('./pdfReport.ts'), rowsFor(ms, true)]);
  // comment summary: every visible-level comment, grouped by level/sheet
  const comments: CommentRow[] = MK.list
    .filter((m) => !m.hidden)
    .sort((a, b) => S.levels.indexOf(b.level) - S.levels.indexOf(a.level) || (a.sheet ?? '').localeCompare(b.sheet ?? ''))
    .map((m) => ({
      level: m.level, sheet: m.sheet ?? '', type: TOOL_NAMES[m.type], author: m.author, date: when(m.modified || m.created), state: m.state,
      text: [measureLabel(m), m.stamp, m.text].filter(Boolean).join(' · '), issueId: m.issue?.id,
      replies: m.replies.map((r) => ({ author: r.author, date: when(r.date), text: r.text })),
    }));
  const bytes = writeIssuesPdf(rows, { project: S.project.name, generated: new Date(), user: MK.prefs.author || 'EWC', comments, images: 'jpeg' });
  await A.saveFile(safe(`${S.project.name} issues ${stamp()}.pdf`), bytes as BlobPart, 'application/pdf');
}
