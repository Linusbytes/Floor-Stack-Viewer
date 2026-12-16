import type { SheetInfo } from '../types.ts';
import { el } from './commentsUi.ts';
import { groupPdfs, orderByFloor, parsePageSelection, planPdfs, suggestedStem, type OutputMode, type PdfOutput, type RemainderMode } from './binderPlan.ts';

function pageSummary(sheets: SheetInfo[]) {
  if (sheets.some(s => s.pdf !== sheets[0].pdf)) return count(sheets.length, 'page') + ' from multiple files';
  const runs: string[] = [];
  for (let i = 0; i < sheets.length; i++) {
    const start = sheets[i].page ?? 1;
    let end = start;
    while (sheets[i + 1]?.page === end + 1) { i++; end++; }
    runs.push(start === end ? String(start) : start + '–' + end);
  }
  return 'Pages ' + runs.join(', ');
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const option = (value: string, label: string) => el('option', { value }, label);
const title = (label: string) => el('strong', { class: 'bp-title' }, label);
const hint = (text = '') => el('div', { class: 'bp-hint' }, text);
const field = (name: string, ...items: HTMLElement[]) => el('label', { class: 'bp-field' }, title(name), ...items);
const actions = (...children: HTMLElement[]) => el('div', { class: 'quick' }, ...children);
const modes = () => [option('combine', 'One combined PDF'), option('individual', 'Separate PDFs')];

export function choosePdfOutputs(
  flat: boolean, sheets: SheetInfo[], counts: Map<string, number>, project: string, floor: string, sets: Map<string,string>,
  levels: string[],
): Promise<PdfOutput[] | null> {
  const groups = groupPdfs(sheets);
  const dialog = el('dialog', { class: 'imp-pop bp', 'aria-labelledby': 'bp-heading' });
  const source = el('select', { class: 'bp-source', 'aria-label': 'PDF source' },
    ...(groups.length > 1 ? [option('', 'All PDF sources')] : []),
    ...groups.map((g, i) => option(String(i), g.name + ' · ' + count(g.sheets.length, 'page'))));
  const range = el('input', { class: 'bp-range', type: 'text', placeholder: 'Pages 1, 3, 5–7', 'aria-label': 'Original page numbers', maxLength: 1000 });
  const order = el('select', { class: 'bp-order', 'aria-label': 'Page order', title: 'Order of the pages in a combined PDF' },
    option('file', 'Order by file'), option('floor', 'Order by floor'));
  const list = el('div', { class: 'exp-list bp-list', role: 'group', 'aria-label': 'Available pages' });
  const chosen = el('select', { class: 'bp-chosen', 'aria-label': 'Selected pages' }, ...modes());
  const other = el('select', { class: 'bp-other', 'aria-label': 'Remaining pages' }, option('omit', 'Leave out'), ...modes());
  const file = el('input', { class: 'bp-name', 'aria-label': 'Bundle name', maxLength: 60 });
  const naming = field('Bundle name', file);
  const selectedCount = hint(), remainingCount = hint(), total = hint();
  const preview = el('div', { class: 'bp-output', 'aria-live': 'polite' });
  const error = el('div', { class: 'bp-error', role: 'alert' });
  const go = el('button', { class: 'pb on', type: 'button' }, 'Export');
  const cancel = el('button', { class: 'pb', type: 'button' }, 'Cancel');
  let visible: typeof groups = [];
  let scope: SheetInfo[] = [];
  let jobs: PdfOutput[] = [];
  let rangeError = '';
  const inputs = new Map<string, HTMLInputElement>();
  function sync() {
    const selected = new Set(scope.filter(s => inputs.get(s.id)?.checked).map(s => s.id));
    const rest = scope.length - selected.size;
    selectedCount.textContent = count(selected.size, 'page');
    remainingCount.textContent = count(rest, 'page');
    other.disabled = !rest;
    naming.hidden = chosen.value !== 'combine' && (!rest || other.value !== 'combine');
    go.disabled = true;
    jobs = [];
    error.textContent = rangeError;
    range.setAttribute('aria-invalid', String(!!rangeError));
    preview.replaceChildren();
    if (rangeError) { go.textContent = 'Export'; return; }
    if (!selected.size) {
      preview.append(hint('Choose pages to export.'));
      go.textContent = 'Export';
      return;
    }
    jobs = planPdfs(scope, selected, chosen.value as OutputMode, other.value as RemainderMode, file.value || file.placeholder, flat);
    const pages = jobs.reduce((n, j) => n + j.sheets.length, 0);
    preview.append(title(`${count(pages, 'page')} in ${count(jobs.length, 'PDF')}`));
    for (const job of jobs.slice(0, 3)) {
      const item = hint(job.name);
      item.title = job.sheets.map(s => `${s.level} · ${s.source} · p${s.page ?? 1}`).join('\n');
      item.classList.add('bp-filename');
      preview.append(item);
      if (job.sheets.length > 1) {
        const summary = hint(pageSummary(job.sheets));
        summary.title = summary.textContent!;
        summary.classList.add('bp-summary');
        preview.append(summary);
      }
    }
    if (jobs.length > 3) preview.append(hint(`and ${jobs.length - 3} more`));
    if (jobs.length > 1 && typeof Reflect.get(window, 'showDirectoryPicker') !== 'function') preview.append(hint('The PDFs will be in one ZIP file.'));
    go.textContent = 'Export ' + count(jobs.length, 'PDF');
    go.disabled = false;
  }
  function select(test: (s: SheetInfo) => boolean) {
    rangeError = range.value = '';
    for (const s of scope) inputs.get(s.id)!.checked = test(s);
    sync();
  }
  function quick(label: string, test: (s: SheetInfo) => boolean) {
    return el('button', { type: 'button', class: 'pb', onclick: () => select(test) }, label);
  }
  function changeSource() {
    visible = source.value === '' ? groups : [groups[Number(source.value)]];
    scope = visible.flatMap(g => g.sheets);
    file.value = '';
    file.placeholder = suggestedStem(scope, project);
    range.hidden = visible.length !== 1 || scope.length === 1;
    order.hidden = visible.length === 1;
    const edited = scope.filter(s => counts.has(s.id)).length;
    total.textContent = count(scope.length, 'page') + ' · ' + edited + ' with edits';
    draw();
    other.value = 'omit';
    select(s => !edited || counts.has(s.id));
    list.scrollTop = 0;
  }
  function draw() {
    const byFloor = visible.length > 1 && order.value === 'floor';
    scope = visible.flatMap(g => g.sheets);
    if (byFloor) scope = orderByFloor(scope, levels);
    const fileOf = new Map(visible.flatMap(g => g.sheets.map(s => [s, g.name] as const)));
    const sections = new Map<string, SheetInfo[]>();
    for (const s of scope) {
      const k = byFloor ? s.level : s.pdf!;
      if (!sections.has(k)) sections.set(k, []);
      sections.get(k)!.push(s);
    }
    inputs.clear();
    list.replaceChildren();
    for (const sheets of sections.values()) {
      const heading = byFloor ? sheets[0].level : fileOf.get(sheets[0])!;
      if (visible.length > 1) list.append(el('div', { class: 'bp-group', title: heading }, heading));
      for (const s of sheets) {
        const n = counts.get(s.id) ?? 0;
        const input = el('input', { type:'checkbox', value:s.id, onchange: () => { rangeError = range.value = ''; sync(); } });
        inputs.set(s.id, input);
        list.append(el('label', { class: 'bp-row', title: fileOf.get(s) + ' · ' + s.id }, input,
          el('span', { class:'bp-page' }, 'Page ' + (s.page ?? 1)), el('b', null, s.level),
          el('span', { class:'bp-set' }, sets.get(s.set) ?? s.set),
          el('span', { class:n ? 'bp-edited' : 'bp-hint' }, n ? count(n, 'item') : 'Unedited')));
      }
    }
  }
  order.onchange = () => {
    const ticked = new Set([...inputs].filter(([, input]) => input.checked).map(([id]) => id));
    draw();
    select(s => ticked.has(s.id));
    list.scrollTop = 0;
  };
  range.oninput = () => {
    try {
      const ids = range.value.trim() ? parsePageSelection(range.value, scope) : new Set<string>();
      for (const [id, input] of inputs) input.checked = ids.has(id);
      rangeError = '';
    } catch (err) {
      rangeError = (err as Error).message;
    }
    sync();
  };
  source.onchange = changeSource;
  chosen.onchange = other.onchange = file.oninput = sync;
  const left = el('section', { class: 'bp-pages' },
    el('div', { class:'bp-line' }, title('Pages'), total),
    el('div', { class: 'bp-line' }, source, range, order),
    actions(quick('With edits', s => counts.has(s.id)), quick('Unedited', s => !counts.has(s.id)),
      quick('This floor', s => s.level === floor), quick('All', () => true), quick('None', () => false)),
    list, hint('“With edits” includes markups and pins. Combined PDFs get a bookmark for each page.'));
  const right = el('section', { class:'bp-layout' },
    field('Selected pages', chosen, selectedCount), field('Remaining pages', other, remainingCount), naming, preview);
  dialog.append(
    el('header', null, el('h2', { id:'bp-heading' }, flat ? 'Export flattened PDF' : 'Export annotated PDF'),
      hint(flat ? 'Visible markups and pins are drawn onto the pages.' : 'Markups and pinned comments stay editable as PDF annotations.')),
    el('div', { class:'bp-body' }, left, right),
    el('div', { class:'buttons' }, error, cancel, go));
  changeSource();
  return new Promise(resolve => {
    const finish = (result: PdfOutput[] | null) => {
      dialog.close();
      dialog.remove();
      resolve(result);
    };
    go.onclick = () => { if (!go.disabled && jobs.length) finish(jobs); };
    cancel.onclick = () => finish(null);
    dialog.oncancel = e => { e.preventDefault(); finish(null); };
    dialog.onkeydown = e => e.stopPropagation();
    document.body.append(dialog);
    dialog.showModal();
  });
}
