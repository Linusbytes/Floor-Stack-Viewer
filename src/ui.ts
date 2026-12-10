import * as A from './actions.ts';
import { aidButtons, aidStatus } from './aids.ts';
import { thinLines } from './lineWeights.ts';
import { notesPanels, statusHint } from './notesUi.ts';
import { updateRail as drawRail } from './rail.ts';
import { FIELDS } from './register.ts';
import { snapshot } from './snapshot.ts';
import { toolStatus } from './markup/tools.ts';
import { autoAlign, snapAlign } from './align/auto.ts';
import { localRecords, removeLocalSheet } from './local/project.ts';
import { addDrawings } from './local/upload.ts';
import { importMarkups } from './markup/io.ts';
import { shapePath } from './renderer.ts';
import {
  S,
  compareId,
  emit,
  getAlign,
  highlightedStack,
  isGhost,
  levelSettings,
  on,
  pointsOf,
  referenceId,
  residual,
  riserByKey,
  saveSettings,
  serviceStyle,
  sheetsAt,
  type Riser,
  type Stack,
} from './state.ts';

type Kid = Node | string | number | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Record<string, any> | null,
  ...kids: Kid[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' || k === 'list') el.setAttribute(k, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el) (el as any)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids) if (kid != null && kid !== false) el.append(kid as Node | string);
  return el;
}

const $ = (id: string) => document.getElementById(id)!;
const pct = (v: number) => `${Math.round(v * 100)}%`;
const fmt = (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '–');

function btn(label: string, onclick: () => void, opts: { title?: string; active?: boolean; disabled?: boolean } = {}) {
  return h('button', { class: 'btn' + (opts.active ? ' active' : ''), onclick, title: opts.title, disabled: opts.disabled }, label);
}

function check(label: Kid, checked: boolean, onchange: (v: boolean) => void, title?: string) {
  const input = h('input', { type: 'checkbox', checked, onchange: () => onchange(input.checked) });
  return h('label', { class: 'check', title }, input, label);
}

function swatch(service: string): HTMLCanvasElement {
  const c = h('canvas', { width: 36, height: 36, class: 'swatch' });
  const ctx = c.getContext('2d')!;
  const { color, shape } = serviceStyle(service);
  ctx.scale(2, 2);
  shapePath(ctx, shape, 9, 9, 5.5);
  ctx.lineWidth = 2;
  ctx.strokeStyle = color;
  ctx.stroke();
  return c;
}

// ---------------------------------------------------------------- toast
let toastTimer = 0;
on('toast', (msg: string) => {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 3200);
});

// ---------------------------------------------------------------- top bar
function renderTopbar(): void {
  const st = S.settings;
  $('topbar').replaceChildren(
    h('div', { class: 'title' }, 'Floor Stack Viewer', h('span', { class: 'sub' }, S.project.name)),
    h(
      'div',
      { class: 'group' },
      btn('View', () => A.setMode('view'), { active: S.mode === 'view', title: 'Browse the stack (Esc)' }),
      btn('Edit risers', () => A.setMode('edit'), { active: S.mode === 'edit', title: 'Add, move and edit register entries (E)' }),
      btn('Align', () => A.setMode('align'), { active: S.mode === 'align', title: 'Align sheets to the shared grid (A)' }),
    ),
    h(
      'div',
      { class: 'group sets' },
      ...S.project.sets.map((set) =>
        check(set.name, st.activeSets.includes(set.id), (v) => {
          st.activeSets = S.project.sets.map((s) => s.id).filter((id) => (id === set.id ? v : st.activeSets.includes(id)));
          if (S.mode === 'align') A.pickAlignSheet();
          saveSettings();
          emit('render', 'panels', 'rail');
        }),
      ),
    ),
    h('div', { class: 'group' },
      h('button', { class: 'btn add-dwg', onclick: () => void addDrawings(undefined, { asComments: (fs) => void importMarkups(fs) }), title: 'Add drawings: PDFs or pictures from this computer (Ctrl+O). You can also drop them on the plan. They stay in this browser.' }, '＋')),
    aidButtons(), // Crosshair, Diff, 3D
    h('div', { class: 'spacer' }),
    h(
      'div',
      { class: 'group' },
      btn('Fit', A.fitView, { title: 'Fit the sheet to the window (F)' }),
      btn('100%', A.setZoom100, { title: 'One sheet pixel per screen pixel' }),
      btn('PNG', () => void snapshot('png'), { title: 'Save the current view as a PNG with the stamp strip' }),
      btn('PDF', () => void snapshot('pdf'), { title: 'Save the current view as a PDF with the stamp strip (P)' }),
      btn('?', () => $('help').classList.toggle('show'), { title: 'Keyboard and mouse help' }),
    ),
  );
}

// ---------------------------------------------------------------- level rail
function updateRail(): void {
  drawRail(); // rail.ts: level cells, the two-handled depth window, presets
  syncDepthRows();
  $('hud-level').textContent = S.mode === 'align' ? `${S.levels[S.focus]} · ${S.alignSheet ?? 'no sheet'}` : S.levels[S.focus];
}
// ---------------------------------------------------------------- display
/** One side of the depth window as a precise value (the rail has the handles). */
function depthRow(label: string, key: 'depthAbove' | 'depthBelow'): HTMLElement {
  const st = S.settings;
  const n = S.levels.length;
  const out = h('output', null, String(st[key]));
  return h('label', { class: 'row' }, label,
    h('input', {
      type: 'range', min: 0, max: n - 1, value: st[key], 'data-depth': key,
      oninput: (e: Event) => {
        const v = Number((e.target as HTMLInputElement).value);
        A.setDepth({ above: st.depthAbove, below: st.depthBelow, [key === 'depthAbove' ? 'above' : 'below']: v });
        out.textContent = String(st[key]);
      },
    }),
    out);
}

/** Keeps the two precise sliders and ghost toggle in step when the window is changed on the rail or by key. */
function syncDepthRows(): void {
  document.querySelectorAll<HTMLInputElement>('input[data-depth]').forEach((input) => {
    const v = String(S.settings[input.dataset.depth as 'depthAbove' | 'depthBelow']);
    if (input.value !== v && document.activeElement !== input) input.value = v;
    const out = input.nextElementSibling;
    if (out && out.textContent !== v) out.textContent = v;
  });
  const ghostsOn = document.querySelector<HTMLInputElement>('input[data-ghosts-on]');
  if (ghostsOn) ghostsOn.checked = S.settings.ghostsOn;
}
function renderDisplay(): HTMLElement {
  const st = S.settings;
  const opLabel = h('output', null, pct(st.ghostOpacity));
  return h(
    'details',
    { open: true, id: 'p-display' },
    h('summary', null, 'Stack display'),
    h(
      'label',
      { class: 'row' },
      'Ghost opacity',
      h('input', {
        type: 'range', min: 0, max: 100, value: Math.round(st.ghostOpacity * 100),
        oninput: (e: Event) => {
          st.ghostOpacity = Number((e.target as HTMLInputElement).value) / 100;
          opLabel.textContent = pct(st.ghostOpacity);
          saveSettings();
          emit('render', 'rail');
        },
      }),
      opLabel,
    ),
    depthRow('Floors above', 'depthAbove'),
    depthRow('Floors below', 'depthBelow'),
    st.pickedLevels !== null
      ? h('div', { class: 'picked-bar' },
          h('span', null, `Picked: ${[...new Set([...st.pickedLevels, S.focus])].sort((a, b) => a - b).map((i) => S.levels[i]).join(', ')}`),
          h('button', { class: 'btn mini', onclick: () => A.clearPickedLevels(), title: 'Return to contiguous Floors above / below range' }, 'Use range'))
      : h('p', { class: 'hint' }, 'Ctrl+click floors (or their top-right dot) on the rail to pick non-adjacent floors (e.g. L1 + L6).'),
    (() => {
      const lbl = check('Ghost levels on (G)', st.ghostsOn, () => A.toggleGhosts());
      lbl.querySelector('input')!.dataset.ghostsOn = '1';
      return lbl;
    })(),
    check('Wheel up moves up the building', st.wheelInverted, (v) => {
      st.wheelInverted = v;
      saveSettings();
    }, 'Default: wheel up moves down the building'),
  );
}

// ---------------------------------------------------------------- levels
function renderLevels(): HTMLElement {
  const rows = S.levels
    .map((name, i) => {
      const ls = levelSettings(i);
      const change = () => {
        saveSettings();
        emit('render', 'rail');
      };
      return h(
        'tr',
        null,
        h('td', { class: 'lv' }, name),
        h('td', null, h('input', { type: 'checkbox', checked: ls.visible, title: 'Visible', onchange: (e: Event) => { ls.visible = (e.target as HTMLInputElement).checked; change(); } })),
        h('td', null, h('input', { type: 'range', min: 0, max: 100, value: Math.round(ls.opacity * 100), title: 'Opacity', oninput: (e: Event) => { ls.opacity = Number((e.target as HTMLInputElement).value) / 100; change(); } })),
        h('td', null, h('input', { type: 'checkbox', checked: ls.locked, title: 'Lock: no riser or alignment edits on this level', onchange: (e: Event) => { ls.locked = (e.target as HTMLInputElement).checked; change(); } })),
      );
    })
    .reverse();
  return h(
    'details',
    { id: 'p-levels' },
    h('summary', null, 'Levels'),
    h('table', { class: 'levels' }, h('thead', null, h('tr', null, ...['', 'Show', 'Opacity', 'Lock'].map((t) => h('th', null, t)))), h('tbody', null, ...rows)),
  );
}

// ---------------------------------------------------------------- services
function renderServices(): HTMLElement {
  const st = S.settings;
  const counts = new Map<string, number>();
  for (const r of S.risers) counts.set(r.service, (counts.get(r.service) ?? 0) + 1);
  const all = [...S.services, ...(counts.has('') ? [''] : [])];
  const toggle = (svc: string, v: boolean) => {
    st.hiddenServices = st.hiddenServices.filter((s) => s !== svc);
    if (!v) st.hiddenServices.push(svc);
    saveSettings();
    emit('render');
  };
  return h(
    'details',
    { open: true, id: 'p-services' },
    h('summary', null, 'Services'),
    all.length
      ? h(
          'div',
          { class: 'services' },
          ...all.map((svc) =>
            check(h('span', { class: 'svc' }, swatch(svc), svc || '(none)', h('span', { class: 'count' }, counts.get(svc) ?? 0)), !st.hiddenServices.includes(svc), (v) => toggle(svc, v)),
          ),
        )
      : h('p', { class: 'hint' }, 'No register entries yet. Switch to Edit risers and click on the plan to add one, or import a register.'),
    check('Show excluded (Include = N) entries', st.showExcluded, (v) => { st.showExcluded = v; saveSettings(); emit('render'); }),
    check('Show risers of ghost levels', st.ghostRisers, (v) => { st.ghostRisers = v; saveSettings(); emit('render'); }),
  );
}

// ---------------------------------------------------------------- riser panel
function stackColumn(stack: Stack): HTMLElement {
  const rows = S.levels
    .map((name, i) => {
      const members = stack.byLevel.get(i) ?? [];
      const included = members.find((m) => m.include);
      let cls = 'none';
      let text = '';
      if (stack.breaks.includes(i)) { cls = 'break'; text = members.length ? 'excluded – break' : 'missing – break'; }
      else if (included) { cls = 'on'; text = members.map((m) => m.id).join(', '); }
      else if (members.length) { cls = 'excluded'; text = members.map((m) => m.id).join(', ') + ' (excluded)'; }
      const m = included ?? members[0];
      return h(
        'button',
        { class: `srow ${cls}${i === S.focus ? ' focus' : ''}`, onclick: () => { A.setFocus(i); if (m) A.selectRiser(m.key); } },
        h('span', { class: 'lv' }, name),
        h('span', { class: 'pin', style: included ? `--c:${serviceStyle(included.service).color}` : '' }),
        h('span', { class: 'what' }, text),
      );
    })
    .reverse();
  const nb = stack.breaks.length;
  return h(
    'div',
    { class: 'stack' },
    h('div', { class: 'stack-head' + (nb ? ' bad' : '') }, `Stack ${stack.id}: ${stack.byLevel.size} level${stack.byLevel.size === 1 ? '' : 's'}`, nb ? `, ${nb} break${nb > 1 ? 's' : ''} (${stack.breaks.map((i) => S.levels[i]).join(', ')})` : ', continuous'),
    ...rows,
  );
}

function riserForm(r: Riser): HTMLElement {
  const reg = S.register;
  const cell = (f: (typeof FIELDS)[number]) => reg.get(r.row, f);
  const edit = (f: (typeof FIELDS)[number]) => (e: Event) => A.editField(r.key, f, (e.target as HTMLInputElement).value);
  const field = (label: string, control: HTMLElement) => h('label', { class: 'field' }, h('span', null, label), control);
  const select = (f: 'level' | 'direction', options: string[]) => {
    const cur = cell(f);
    const opts = options.includes(cur) ? options : [cur, ...options];
    return h('select', { onchange: edit(f) }, ...opts.map((o) => h('option', { value: o, selected: o === cur }, o || '—')));
  };
  const known = new Set<number>(FIELDS.map((f) => reg.col[f]));
  const extras = reg.columns.map((name, i) => ({ name, i })).filter((c) => !known.has(c.i));
  return h(
    'div',
    { class: 'form' },
    h('datalist', { id: 'dl-services' }, ...S.services.map((s) => h('option', { value: s }))),
    h('datalist', { id: 'dl-stacks' }, ...[...S.stacks.keys()].sort().map((s) => h('option', { value: s }))),
    field('ID', h('input', { value: cell('id'), onchange: edit('id') })),
    field('Level', select('level', S.levels)),
    field('Service', h('input', { value: cell('service'), onchange: edit('service'), placeholder: 'CHW, F/A, T/A…' , list: 'dl-services' })),
    field('Direction', select('direction', ['', 'up', 'down', 'up/down', 'in', 'out'])),
    field('Stack ID', h('input', { value: cell('stack'), onchange: edit('stack'), list: 'dl-stacks' })),
    field('X', h('input', { type: 'number', step: 0.1, value: cell('x'), onchange: edit('x') })),
    field('Y', h('input', { type: 'number', step: 0.1, value: cell('y'), onchange: edit('y') })),
    ...extras.map((c) => field(c.name || `col ${c.i + 1}`, h('input', { value: r.row.cells[c.i], onchange: (e: Event) => A.editCell(r.key, c.i, (e.target as HTMLInputElement).value) }))),
    check('Include (I)', r.include, () => A.toggleInclude(r.key)),
    h('div', { class: 'buttons' }, btn('Delete riser', () => A.deleteRiser(r.key), { title: 'Delete (Del)' })),
  );
}

function renderRiser(): void {
  const host = $('p-riser-body');
  const hovering = S.hover != null && S.hover !== S.selected;
  const r = riserByKey(hovering ? S.hover : S.selected);
  if (!r) {
    host.replaceChildren(
      h('p', { class: 'hint' }, S.mode === 'edit'
        ? 'Click the plan to add a riser on the focus level. Click a faded marker from the level above or below to continue that riser here (same position, service and stack). Drag a marker to move it; click it to edit its register row.'
        : 'Hover or click a riser marker to see its register row. Clicking one highlights its whole stack on every level.'),
    );
    return;
  }
  const editable = S.mode === 'edit' && !hovering && A.canEdit(r.key);
  const stack = r.stack ? S.stacks.get(r.stack) : undefined;
  const kids: (Node | null)[] = [
    h('div', { class: 'riser-head' }, swatch(r.service), h('b', null, r.id || '(no ID)'), h('span', { class: 'sub' }, hovering ? 'hover' : S.mode === 'edit' && !editable ? 'level locked' : 'selected')),
    editable
      ? riserForm(r)
      : h('table', { class: 'kv' }, ...S.register.columns.map((name, i) => h('tr', null, h('th', null, name || `col ${i + 1}`), h('td', null, r.row.cells[i])))),
    r.level < 0 ? h('p', { class: 'warn' }, `Level "${S.register.get(r.row, 'level')}" is not a level of this project.`) : null,
    stack ? stackColumn(stack) : null,
  ];
  host.replaceChildren(...kids.filter((k): k is Node => !!k));
}

// ---------------------------------------------------------------- register
function renderRegister(): HTMLElement {
  const broken = [...S.stacks.values()].filter((s) => s.breaks.length);
  return h(
    'details',
    { open: true, id: 'p-register' },
    h('summary', null, 'Register'),
    h('p', { class: 'meta' }, `${S.register.rows.length} entries · ${S.stacks.size} stacks`, S.regDirty ? h('span', { class: 'dirty', title: 'Edits are kept in this browser. Export and replace register.csv in the project folder to share them.' }, ' · edited, not exported') : null),
    S.badRows ? h('p', { class: 'warn' }, `${S.badRows} row${S.badRows > 1 ? 's have' : ' has'} no usable level or X/Y and cannot be drawn.`) : null,
    broken.length
      ? h(
          'div',
          { class: 'breaks' },
          h('span', { class: 'warn' }, `${broken.length} stack${broken.length > 1 ? 's' : ''} with breaks:`),
          ...broken.map((s) => h('button', { class: 'chip', title: `Missing on ${s.breaks.map((i) => S.levels[i]).join(', ')}`, onclick: () => { A.selectRiser(s.members[0].key); A.setFocus(s.breaks[0]); } }, s.id)),
        )
      : null,
    h(
      'div',
      { class: 'buttons' },
      btn('Undo', A.undo, { disabled: !S.undo.length, title: 'Ctrl+Z' }),
      btn('Redo', A.redo, { disabled: !S.redo.length, title: 'Ctrl+Y' }),
      btn('Import…', () => void A.importRegister(), { title: 'Load a CSV or XLSX register' }),
      btn('Export CSV', () => void A.exportCsv()),
      btn('Export XLSX', () => void A.exportXlsx()),
      btn('Revert', () => void A.revertRegister(), { title: 'Reload register.csv from the project folder' }),
    ),
  );
}

// ---------------------------------------------------------------- alignment
/** How a sheet got its transform: computed by tools/auto-align.mjs, set by hand, or not at all. */
function alignStatus(id: string): { kind: 'auto' | 'manual' | 'none'; text: string; title: string } {
  const al = S.alignment.sheets[id];
  if (al?.auto) {
    const a = al.auto;
    if (a.method === 'reference') return { kind: 'auto', text: 'auto – reference sheet', title: 'The other sheets were matched to this one' };
    if (a.method === 'image') return { kind: 'auto', text: `auto – by picture, ±${fmt(a.spreadPx, 0)} px: check it`, title: `Matched as pictures${a.against ? ' against ' + a.against : ''} (no linework in the file). Good to a few pixels: refine with control points if needed.` };
    return { kind: 'auto', text: `auto – ${a.lines} matching lines, spread ${fmt(a.spreadPx, 2)} px`, title: `Computed from the linework (${a.method}${a.against ? ', against ' + a.against : ''}). The next-best offset had ${a.nextBest} matching lines.` };
  }
  if (id === referenceId()) return { kind: 'manual', text: 'reference', title: 'The reference sheet defines the shared grid' };
  const untouched = !al || (al.scale === 1 && al.rotation === 0 && al.tx === 0 && al.ty === 0 && !al.points?.some(Boolean));
  if (untouched) return { kind: 'none', text: 'not aligned', title: 'No offset has been set: align this sheet with control points' };
  return { kind: 'manual', text: 'manual', title: 'Set by hand (control points, nudge, reset or copy)' };
}

function renderAlign(): void {
  const host = $('p-align-body');
  const kids: Kid[] = [];
  const ref = referenceId();
  const anyAuto = Object.values(S.alignment.sheets).some((a) => a.auto);
  if (anyAuto) kids.push(h('p', { class: 'hint' }, 'Alignment was computed automatically from the drawings’ linework; manual points are only needed for sheets marked “not aligned”.'));
  const busy = S.alignBusy;
  if (S.mode === 'align') {
    const id = S.alignSheet;
    const here = sheetsAt(S.focus);
    if (!id) kids.push(h('p', { class: 'warn' }, 'No visible sheet on this level. Turn on a sheet set in the top bar.'));
    else {
      const al = getAlign(id);
      const res = residual(id);
      const pts = pointsOf(id);
      const isRef = id === ref;
      kids.push(
        h('label', { class: 'field' }, h('span', null, 'Sheet'), h('select', { onchange: (e: Event) => { S.alignSheet = (e.target as HTMLSelectElement).value; A.pickAlignSheet(); emit('render', 'align', 'rail'); } }, ...here.map((s) => h('option', { value: s.id, selected: s.id === id }, s.id)))),
        isRef
          ? h('p', { class: 'meta' }, 'This is the reference sheet: its points define the shared grid.')
          : h('label', { class: 'field' }, h('span', { title: 'The sheet drawn underneath to align against. Control points always go to the reference sheet’s grid.' }, 'Over'),
              h('select', { onchange: (e: Event) => A.setAlignCompare((e.target as HTMLSelectElement).value || null) },
                h('option', { value: '', selected: compareId() === ref }, `${ref} (reference)`),
                ...S.project.sheets.filter((s) => s.id !== id && s.id !== ref && S.settings.activeSets.includes(s.set)).map((s) => h('option', { value: s.id, selected: s.id === compareId() }, `${s.level} · ${s.id}`)))),
        h('div', { class: 'al-tog' },
          btn('◐', () => A.setAlignPref('alignColours', !S.alignColours), { active: S.alignColours, title: 'Contrast colours: this sheet red, the one underneath blue; matching lines turn dark (K)' }),
          btn('⌖', () => A.setAlignPref('alignSnap', !S.alignSnap), { active: S.alignSnap, title: 'Clicks snap to the drawing’s linework: line ends and crossings (hold Ctrl to place freely)' }),
          btn('✥', () => A.setAlignPref('alignDrag', !S.alignDrag), { active: S.alignDrag, title: 'Drag moves the sheet instead of the view (or hold Alt and drag; Alt+Shift turns it)' }),
          btn('⇅', () => { const o = compareId(); const sh = S.project.sheets.find((s) => s.id === o); if (sh && o !== id) { S.alignCompare = id; S.alignSheet = o; A.setFocus(S.levels.indexOf(sh.level), false); A.pickAlignSheet(); emit('render', 'align', 'rail'); } }, { disabled: isRef && compareId() === ref, title: 'Swap with the sheet underneath (T)' }),
          btn('↶', () => A.alignUndoStep(), { disabled: !S.alignUndo.length, title: 'Undo the last alignment change (Ctrl+Z)' }),
          btn('↷', () => A.alignUndoStep(true), { disabled: !S.alignRedo.length, title: 'Redo (Ctrl+Y)' })),
        h('div', { class: 'buttons' },
          btn(busy === 'snap' ? 'Snapping…' : 'Snap to linework', () => void snapAlign(id), { disabled: !!busy || (isRef && compareId() === ref), title: 'Put the sheet roughly in place, then this finds the exact fit nearest to it from the linework (Q)' }),
          btn(busy && busy !== 'snap' ? `Aligning ${busy}…` : 'Auto-align sheet', () => void autoAlign([id]), { disabled: !!busy || isRef, title: 'Find scale, quarter turn and position from scratch (Shift+Q)' })),
        h('p', { class: 'meta st ' + alignStatus(id).kind, title: alignStatus(id).title }, `This sheet: ${alignStatus(id).text}`),
        h('p', { class: 'hint' }, isRef
          ? 'Click 2–3 grid intersections that exist on every level (far apart is best).'
          : 'Click the same grid intersections as on the reference sheet, in the same order. The sheet snaps into place after each click.'),
        h(
          'div',
          { class: 'slots' },
          ...pts.map((p, k) =>
            h('button', { class: 'btn slot' + (k === S.alignSlot ? ' active' : '') + (p ? ' set' : ''), onclick: () => { S.alignSlot = k; emit('align'); }, ondblclick: () => A.gotoAlignPoint(k), title: p ? `Sheet px ${fmt(p[0])}, ${fmt(p[1])} – click to re-pick, double-click to go to it` : 'Not picked yet' },
              `P${k + 1}`, h('small', null, p ? (res.per[k] != null && !isRef ? `${fmt(res.per[k]!, 2)} px` : 'set') : '–')),
          ),
        ),
        isRef ? null : h('p', { class: 'residual' + (res.max > 2 ? ' bad' : res.n ? ' good' : '') },
          res.n === 0 ? 'Residual: no matching points yet'
            : res.n < 3 && res.max < 0.005 ? `Residual: exact fit on ${res.n} point${res.n > 1 ? 's' : ''} – add a 3rd as a check`
            : `Residual: RMS ${fmt(res.rms, 2)} px · max ${fmt(res.max, 2)} px`),
        h('table', { class: 'kv al-num' },
          h('tr', null, h('th', null, 'Scale'), h('td', null, numIn(al.scale, 6, 0.0001, (v) => A.setAlignValues({ scale: v }), 'Scale (1 = same drawing scale as the reference)'))),
          h('tr', null, h('th', null, 'Rotation'), h('td', null, numIn(al.rotation, 3, 0.01, (v) => A.setAlignValues({ rotation: v }), 'Rotation in degrees'), '°')),
          h('tr', null, h('th', null, 'Offset'), h('td', null, numIn(al.tx, 2, 1, (v) => A.setAlignValues({ tx: v }), 'X offset, px'), numIn(al.ty, 2, 1, (v) => A.setAlignValues({ ty: v }), 'Y offset, px'), ' px'))),
        h('div', { class: 'nudge' },
          btn('←', () => A.nudge(-1, 0)), btn('↑', () => A.nudge(0, -1)), btn('↓', () => A.nudge(0, 1)), btn('→', () => A.nudge(1, 0)),
          btn('⟲', () => A.nudgeRotScale(-0.01, 1), { title: 'Rotate −0.01° about the view centre (,)' }),
          btn('⟳', () => A.nudgeRotScale(0.01, 1), { title: 'Rotate +0.01° about the view centre (.)' }),
          btn('−', () => A.nudgeRotScale(0, 1 / 1.0002), { title: 'Scale −0.02% about the view centre' }),
          btn('+', () => A.nudgeRotScale(0, 1.0002), { title: 'Scale +0.02% about the view centre' })),
        h('p', { class: 'hint' }, 'Arrows nudge 1 px (Shift 10, Ctrl 0.1). , and . rotate (Shift ×10, Ctrl ÷10). Alt+drag moves the sheet, Alt+Shift+drag turns it.'),
        h('div', { class: 'buttons' },
          btn('Refit sheet', () => A.refit(false), { disabled: isRef, title: 'Recompute this sheet from its points' }),
          btn('Refit all', () => A.refit(true), { title: 'Recompute every sheet from its points' }),
          btn('Clear points', A.clearAlignPoints),
          btn('Reset sheet', A.resetAlign, { title: 'Back to no scale, rotation or offset' }),
          btn('Copy to level', A.copyAlignToLevel, { title: 'Give the other sheets of this level (other sheet sets) the same scale, rotation and offset' }),
          btn('Make reference', A.setReference, { disabled: isRef })),
      );
    }
  } else if (!anyAuto) {
    kids.push(h('p', { class: 'hint' }, 'Sheets start with no offset. Enter alignment mode to match grid intersections between sheets.'));
  }
  // every visible sheet: how it was aligned, and how well its control points agree
  const shown = S.project.sheets.filter((s) => S.settings.activeSets.includes(s.set));
  const rows = shown.map((s) => {
    const res = residual(s.id);
    const isRef = s.id === ref;
    const stat = alignStatus(s.id);
    return h('tr', { class: s.id === S.alignSheet && S.mode === 'align' ? 'cur' : '', onclick: () => { S.alignSheet = s.id; A.setFocus(S.levels.indexOf(s.level)); A.pickAlignSheet(); emit('render', 'align', 'rail'); } },
      h('td', null, s.level), h('td', null, s.id),
      h('td', { class: 'st ' + stat.kind, title: stat.title }, stat.text),
      h('td', { class: 'pts' + (!isRef && res.max > 2 ? ' bad' : ''), title: 'Control points on this sheet that also exist on the reference sheet, and their worst error' }, isRef ? 'ref' : res.n ? `${res.n} pt · ${fmt(res.max, 2)} px` : ''));
  }).reverse();
  kids.push(h('table', { class: 'sheets' }, h('thead', null, h('tr', null, ...['Lvl', 'Sheet', 'Alignment', 'Points · max err'].map((t) => h('th', null, t)))), h('tbody', null, ...rows)));
  const tally = { auto: 0, manual: 0, none: 0 };
  for (const s of S.project.sheets) tally[alignStatus(s.id).kind]++;
  kids.push(
    h('p', { class: 'meta' }, `${S.project.sheets.length} sheets: ${tally.auto} auto · ${tally.manual} manual · `, h('span', { class: tally.none ? 'warn' : '' }, `${tally.none} not aligned`), S.alignDirty ? h('span', { class: 'dirty', title: 'Kept in this browser. Save and replace alignment.json in the project folder to share it.' }, ' · edited, not saved') : null),
    h('div', { class: 'buttons' },
      btn(S.mode === 'align' ? 'Leave alignment mode' : 'Alignment mode', () => A.setMode('align'), { active: S.mode === 'align', title: 'A' }),
      btn(busy && busy !== 'snap' ? `Aligning ${busy}…` : 'Auto-align all', () => void autoAlign(S.project.sheets.filter((s) => S.settings.activeSets.includes(s.set)).map((s) => s.id)), { disabled: !!busy, title: 'Align every shown sheet to the reference sheet from the linework. One undo step.' }),
      btn('Not aligned only', () => void autoAlign(S.project.sheets.filter((s) => alignStatus(s.id).kind === 'none').map((s) => s.id)), { disabled: !!busy || !tally.none, title: 'Auto-align only the sheets that have no alignment yet' }),
      btn('Save alignment.json', () => void A.exportAlignment()),
      btn('Load…', () => void A.importAlignment())),
  );
  host.replaceChildren(...(kids.filter(Boolean) as Node[]));
  $('hud-level').textContent = S.mode === 'align' ? `${S.levels[S.focus]} · ${S.alignSheet ?? 'no sheet'}` : S.levels[S.focus];
}

/** A number that can be typed over (Enter or leaving the box applies it). */
function numIn(value: number, digits: number, step: number, set: (v: number) => void, title: string): HTMLInputElement {
  const input = h('input', { type: 'number', class: 'al-in', step, value: Number(value.toFixed(digits)), title });
  input.addEventListener('change', () => {
    const v = Number(input.value);
    if (input.value !== '' && Number.isFinite(v)) set(v);
  });
  input.addEventListener('keydown', (e) => e.stopPropagation());
  return input;
}

// ---------------------------------------------------------------- drawings added in this browser
function renderDrawings(): HTMLElement {
  const recs = localRecords();
  const order = new Map(S.levels.map((l, i) => [l, i]));
  recs.sort((a, b) => (order.get(b.sheet.level) ?? 0) - (order.get(a.sheet.level) ?? 0));
  return h(
    'details',
    { id: 'p-drawings', open: recs.length > 0 },
    h('summary', null, 'Drawings'),
    recs.length
      ? h('table', { class: 'sheets dwg' }, h('tbody', null, ...recs.map((r) =>
          h('tr', { onclick: () => { A.setFocus(S.levels.indexOf(r.sheet.level)); } },
            h('td', null, r.sheet.level), h('td', { title: r.sheet.source + (r.replaces ? ' – stands in for the project’s own sheet' : '') }, r.sheet.id, r.replaces ? h('span', { class: 'dim' }, ' ⟳') : null),
            h('td', { class: 'dim' }, S.project.sets.find((s) => s.id === r.sheet.set)?.name ?? r.sheet.set),
            h('td', null, h('button', { class: 'btn mini', title: r.replaces ? 'Remove this file: the project’s own sheet comes back' : 'Remove this drawing from the stack', onclick: (e: Event) => { e.stopPropagation(); if (confirm(`Remove ${r.sheet.id} (${r.sheet.source})?`)) removeLocalSheet(r.sheet.id); } }, '✕'))))))
      : h('p', { class: 'hint' }, 'Add your own PDFs or pictures of drawings: they are placed on their level and aligned automatically. They stay in this browser.'),
    h('div', { class: 'buttons' },
      btn('Add drawings…', () => void addDrawings(undefined, { asComments: (fs) => void importMarkups(fs) }), { title: 'PDFs or pictures (Ctrl+O), or drop them on the plan' })),
  );
}

// ---------------------------------------------------------------- status
export function updateStatus(): void {
  const parts = [`${S.levels[S.focus]}`, `zoom ${pct(S.view.zoom)}`];
  if (S.cursor) parts.push(`X ${fmt(S.cursor[0], 0)}  Y ${fmt(S.cursor[1], 0)}`);
  parts.push(...aidStatus()); // crosshair, diff view, 3D view
  if (thinLines()) parts.push('hairlines (Ctrl+5)');
  if (S.mode === 'edit') parts.push('EDIT: click to add · click a faded marker to continue it here · drag to move · I include · Del delete');
  if (S.mode === 'align') parts.push(S.alignBusy ? (S.alignBusy === 'snap' ? 'ALIGN: snapping…' : `ALIGN: auto-aligning ${S.alignBusy}`) : `ALIGN: click to set P${S.alignSlot + 1} · Alt+drag moves the sheet · Q snaps to linework`);
  else if (S.alignBusy && S.alignBusy !== 'snap') parts.push(`aligning ${S.alignBusy}`);
  const note = statusHint(); // comment placement
  if (note) parts.push(note);
  const tool = toolStatus(); // markup tool / selection
  if (tool) parts.push(tool);
  $('status').textContent = parts.join('   ·   ');
}

// ---------------------------------------------------------------- assembly
function renderPanels(): void {
  const side = $('side-stack');
  const openState = new Map<string, boolean>();
  side.querySelectorAll('details').forEach((d) => openState.set(d.id, d.open));
  const scroll = side.scrollTop;
  const riser = h('details', { open: true, id: 'p-riser' }, h('summary', null, 'Riser'), h('div', { id: 'p-riser-body' }));
  const align = h('details', { open: S.mode === 'align', id: 'p-align' }, h('summary', null, 'Alignment'), h('div', { id: 'p-align-body' }));
  side.replaceChildren(renderDisplay(), renderLevels(), renderServices(), riser, ...notesPanels(), renderRegister(), renderDrawings(), align);
  side.querySelectorAll('details').forEach((d) => {
    if (openState.has(d.id) && !(d.id === 'p-align' && S.mode === 'align')) d.open = openState.get(d.id)!;
  });
  renderRiser();
  renderAlign();
  renderTopbar();
  side.scrollTop = scroll;
  document.body.dataset.mode = S.mode;
}

export function initUI(): void {
  on('panels', renderPanels);
  on('riser', renderRiser);
  on('align', renderAlign);
  // The rail and the status bar are rebuilt at most once per frame, however many
  // events a slider drag or a wheel burst fires (rebuilding them per input event
  // was a measurable part of the lag while dragging the opacity and depth sliders).
  const oncePerFrame = (fn: () => void) => {
    let queued = false;
    return () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        fn();
      });
    };
  };
  on('rail', oncePerFrame(updateRail));
  on('status', oncePerFrame(updateStatus));
  renderPanels();
  updateRail();
  updateStatus();
}
