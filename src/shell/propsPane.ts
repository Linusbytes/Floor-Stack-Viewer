// Properties pane: what the selected markup is (author, subject, status, level, sheet, dates),
// where it is (position and size in points and in millimetres on site) and how it looks. Author,
// subject, status and text are edited here; style is edited on the Format tab, position on Arrange.
import { unionBox } from '../markup/arrange.ts';
import { ICONS } from '../markup/icons.ts';
import { REVIEW_STATES, TOOL_NAMES, type Markup, type ReviewState } from '../markup/model.ts';
import { gotoMarkup } from '../markup/nav.ts';
import { deleteMarkups, editMarkups, measureLabel, mmPerStackPx, onMarkups, scaleText, selectedMarkups } from '../markup/store.ts';
import { S } from '../state.ts';
import { currentTab } from '../sideTabs.ts';
import { el } from './kit.ts';

let host: HTMLElement | null = null;

export function initProps(h: HTMLElement): void {
  host = h;
  onMarkups(() => {
    if (host && currentTab() === 'props' && document.body.dataset.side !== 'closed' && !host.contains(document.activeElement)) renderProps();
  });
}

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '–' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
};
const same = <T>(ms: Markup[], f: (m: Markup) => T): T | null => (ms.every((m) => f(m) === f(ms[0])) ? f(ms[0]) : null);

export function renderProps(): void {
  if (!host) return;
  const sel = selectedMarkups();
  if (!sel.length) {
    host.replaceChildren(el('p', { class: 'hint' }, 'Select a markup on the plan or in the comment list to see its properties.'));
    return;
  }
  const ids = sel.map((m) => m.id);
  const m = sel[0];
  const one = sel.length === 1;
  const row = (k: string, v: Node | string | null) => (v == null ? null : el('tr', null, el('th', null, k), el('td', null, v)));
  const text = (get: (x: Markup) => string, set: (x: Markup, v: string) => void, label: string) => {
    const v = same(sel, get);
    const input: HTMLInputElement = el('input', { value: v ?? '', placeholder: v == null ? '(mixed)' : '', 'aria-label': label,
      onchange: () => { const val = input.value.trim(); input.blur(); editMarkups(ids, (x) => set(x, val)); } });
    return input;
  };
  const state = same(sel, (x) => x.state);
  const status: HTMLSelectElement = el('select', { 'aria-label': 'Status', onchange: () => { const v = status.value as ReviewState; status.blur(); editMarkups(ids, (x) => (x.state = v)); } },
    state == null ? el('option', { value: '', selected: true, disabled: true }, '(mixed)') : null,
    ...REVIEW_STATES.map((s) => el('option', { value: s, selected: s === state }, s === 'None' ? 'No status' : s)));

  const b = unionBox(sel);
  const pt = 72 / S.project.dpi;
  const mm = mmPerStackPx(m.sheet);
  const dim = (px: number) => `${(px * pt).toFixed(2)} pt` + (mm > 0 ? `  ·  ${Math.round(px * mm).toLocaleString()} mm` : '');
  const sw = (c: string | null) => (c ? el('span', null, el('span', { class: 'psq', style: `--c:${c}` }), ` ${c}`) : 'none');
  const st = m.style;
  const meas = one ? measureLabel(m) : undefined;
  const body: HTMLTextAreaElement = el('textarea', { class: 'cm-text', rows: 3, value: m.text, placeholder: 'Text…', 'aria-label': 'Text',
    onchange: () => { const v = body.value; body.blur(); editMarkups([m.id], (x) => (x.text = v)); } });

  const kids: (Node | null)[] = [
    el('div', { class: 'pp-head' }, one ? el('span', { class: 'ti', html: ICONS[m.type] ?? '' }) : null,
      el('b', null, one ? TOOL_NAMES[m.type] : `${sel.length} markups`), m.issue && one ? el('span', { class: 'dim' }, ` · ${m.issue.id}`) : null),
    el('details', { open: true }, el('summary', null, 'General'),
      el('table', { class: 'kv' },
        el('tr', null, el('th', null, 'Author'), el('td', { class: 'field1' }, text((x) => x.author, (x, v) => (x.author = v), 'Author'))),
        el('tr', null, el('th', null, 'Subject'), el('td', { class: 'field1' }, text((x) => x.subject, (x, v) => (x.subject = v), 'Subject'))),
        el('tr', null, el('th', null, 'Status'), el('td', { class: 'field1' }, status)),
        row('Level', same(sel, (x) => x.level) ?? '(mixed)'),
        row('Sheet', same(sel, (x) => x.sheet ?? '–') ?? '(mixed)'),
        one ? row('Created', when(m.created)) : null,
        one ? row('Modified', when(m.modified)) : null,
        one && m.origin ? row('Imported from', m.origin.file) : null,
        one ? row('Replies', String(m.replies.length)) : null),
      one ? body : null),
    el('details', { open: true }, el('summary', null, 'Position and size'),
      el('table', { class: 'kv' },
        row('X', dim(b[0])), row('Y', dim(b[1])), row('Width', dim(b[2] - b[0])), row('Height', dim(b[3] - b[1])),
        meas ? row('Measured', `${meas}  (${scaleText(m.sheet)})`) : null),
      el('p', { class: 'hint' }, 'From the top-left of the reference sheet. Type new values on the Arrange tab.')),
    one ? el('details', { open: true }, el('summary', null, 'Appearance'),
      el('table', { class: 'kv' },
        row('Stroke', sw(st.stroke)), row('Fill', sw(st.fill)), row('Width', `${st.width} pt`), row('Border', st.line),
        row('Opacity', `${Math.round(st.opacity * 100)}%`), st.blend === 'multiply' ? row('Blend', 'Multiply') : null,
        ['textbox', 'callout', 'typewriter'].includes(m.type) ? row('Text', el('span', null, sw(st.textColor), ` · ${st.fontSize} pt`)) : null),
      el('p', { class: 'hint' }, 'Change these on the Format tab.')) : null,
    el('div', { class: 'buttons pp-foot' },
      el('button', { class: 'btn', title: 'Show its level with the markup in the middle of the window', onclick: () => gotoMarkup(m) }, 'Go to'),
      el('button', { class: 'btn', title: 'Delete (Del)', onclick: () => deleteMarkups(ids) }, 'Delete')),
  ];
  host.replaceChildren(...kids.filter((k): k is Node => !!k));
}
