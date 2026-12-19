import * as A from './actions.ts';
import { aidStatus } from './aids.ts';
import { toggleDiff } from './diff.ts';
import { clearLensSets, lensLeftOut, toggleLens, toggleLensSet } from './lens.ts';
import { chosenPair, clearStackPair, sideName, stackPair, swapStackPair, tabSets, toggleSide } from './stacks.ts';
import { thinLines } from './lineWeights.ts';
import { currentTab } from './sideTabs.ts';
import { notesPanels, statusHint } from './notesUi.ts';
import { updateRail as drawRail } from './rail.ts';
import { FIELDS } from './register.ts';
import { prefetchSheetFrame } from './markup/snap.ts';
import { toolStatus } from './markup/tools.ts';
import { bbox } from './markup/model.ts';
import { selectedMarkups } from './markup/store.ts';
import { autoAlign, snapAlign } from './align/auto.ts';
import { discardDrawings } from './local/discard.ts';
import { localRecords, moveLocalSheet, removeLocalSheet, type LocalRecord } from './local/project.ts';
import { addDrawings } from './local/upload.ts';
import { pathButton, showFileLocations } from './local/paths.ts';
import { importMarkups } from './markup/io.ts';
import { shapePath } from './renderer.ts';
import {
  S,
  compareId,
  emit,
  getAlign,
  highlightedStack,
  isGhost,
  layerOrder,
  levelSettings,
  on,
  pointsOf,
  referenceId,
  residual,
  riserByKey,
  saveSettings,
  serviceStyle,
  setOpacity,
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

// ---------------------------------------------------------------- level rail
function updateRail(): void {
  drawRail(); // rail.ts: level cells, the two-handled depth window, presets
  $('hud-level').textContent = S.mode === 'align' ? `${S.levels[S.focus]} · ${S.alignSheet ?? 'no sheet'}` : S.levels[S.focus];
  if (layersBox?.isConnected && layersLevel !== S.focus) fillLayers(); // the Layers list is the focus floor's
}

// ---------------------------------------------------------------- layers: the sheet sets of the floor in focus
// One sheet set is one layer (ideally one system). The list is the floor's stack of layers, top first: drag a
// row (or use the arrows) to say which lies on top, tick to show, slide for opacity. The lowest shown layer is
// drawn as before; each layer above covers the ones below where it has ink, so the order shows as soon as
// two layers overlap. A floor uses the common order unless it is given its own.
let layersBox: HTMLElement | null = null;
let layersLevel = -1;
function fillLayers(): void {
  if (!layersBox) return;
  layersLevel = S.focus;
  const st = S.settings;
  const level = S.levels[S.focus];
  const order = layerOrder(level); // top first
  const own = !!st.layerOrder?.[level];
  const here = new Set(S.project.sheets.filter((s) => s.level === level).map((s) => s.set));
  const redraw = () => {
    saveSettings();
    emit('render', 'panels', 'rail');
  };
  const setOrder = (next: string[]) => {
    st.layerOrder = { ...(st.layerOrder ?? {}), [own ? level : '*']: next };
    redraw();
  };
  const move = (id: string, to: number) => {
    const next = order.filter((x) => x !== id);
    next.splice(Math.max(0, Math.min(next.length, to)), 0, id);
    setOrder(next);
  };
  let dragged: string | null = null;
  const leftOut = lensLeftOut();
  const rows = order.map((id, i) => {
    const set = S.project.sets.find((s) => s.id === id)!;
    const shown = st.activeSets.includes(id);
    const pct = h('span', { class: 'ly-pct' }, `${Math.round(setOpacity(id) * 100)}%`);
    const row: HTMLElement = h('div', {
      class: 'ly-row' + (shown ? '' : ' off') + (here.has(id) ? '' : ' none'),
      ondragover: (e: DragEvent) => {
        if (!dragged || dragged === id) return;
        e.preventDefault();
        row.classList.add('drop');
      },
      ondragleave: () => row.classList.remove('drop'),
      ondrop: (e: DragEvent) => {
        e.preventDefault();
        if (dragged && dragged !== id) move(dragged, i);
        dragged = null;
      },
    },
      h('span', {
        class: 'ly-grip', draggable: true, title: 'Drag up or down: the layer at the top of the list lies on top',
        ondragstart: (e: DragEvent) => {
          dragged = id;
          e.dataTransfer?.setData('text/plain', id);
          e.dataTransfer?.setDragImage(row, 8, 10);
        },
        ondragend: () => { dragged = null; },
      }, '⋮⋮'),
      h('input', {
        type: 'checkbox', checked: shown, title: 'Show this layer',
        onchange: () => {
          const on = !st.activeSets.includes(id);
          st.activeSets = S.project.sets.map((s) => s.id).filter((x) => (x === id ? on : st.activeSets.includes(x)));
          if (!st.activeSets.length) st.activeSets = [id];
          if (S.mode === 'align') A.pickAlignSheet();
          redraw();
        },
      }),
      h('span', { class: 'ly-name', title: here.has(id) ? set.name : `${set.name}: no drawing on ${level}` }, set.name),
      h('input', {
        type: 'range', min: 0, max: 100, step: 5, value: Math.round(setOpacity(id) * 100), title: `Opacity of ${set.name} (on every floor). Double-click: 100%`, 'aria-label': `Opacity of ${set.name}`,
        oninput: (e: Event) => {
          const v = Number((e.target as HTMLInputElement).value) / 100;
          st.setOpacity = { ...(st.setOpacity ?? {}), [id]: v };
          pct.textContent = `${Math.round(v * 100)}%`;
          saveSettings();
          emit('render');
        },
        ondblclick: (e: Event) => {
          (e.target as HTMLInputElement).value = '100';
          (e.target as HTMLInputElement).dispatchEvent(new Event('input'));
        },
      }),
      pct,
      h('button', { class: 'pb ly-b', title: 'Move up (towards the top)', 'aria-label': `Move ${set.name} up`, disabled: i === 0, onclick: () => move(id, i - 1) }, '▲'),
      h('button', { class: 'pb ly-b', title: 'Move down', 'aria-label': `Move ${set.name} down`, disabled: i === order.length - 1, onclick: () => move(id, i + 1) }, '▼'),
      h('button', {
        class: 'pb ly-b' + (leftOut.includes(id) ? ' on' : ''), disabled: !shown || st.activeSets.length < 2, 'aria-pressed': String(leftOut.includes(id)), 'aria-label': `Leave ${set.name} out inside the lens / swipe`,
        title: leftOut.includes(id) ? `${set.name} is left out inside the lens / right of the swipe divider. Click to keep it in.` : 'Compare layers: leave this layer out inside the lens / right of the swipe divider',
        onclick: () => toggleLensSet(id),
      }, '◐'),
    );
    return row;
  });
  layersBox.replaceChildren(...[
    h('summary', null, `Layers · ${level}`),
    h('div', { class: 'ly-list' }, ...rows),
    order.length > 1
      ? h('div', { class: 'ly-foot' },
          h('label', { class: 'check', title: `Ticked: ${level} keeps an order of its own. Unticked: it uses the order common to all floors.` },
            h('input', {
              type: 'checkbox', checked: own,
              onchange: (e: Event) => {
                const next = { ...(st.layerOrder ?? {}) };
                if ((e.target as HTMLInputElement).checked) next[level] = order;
                else delete next[level];
                st.layerOrder = next;
                redraw();
              },
            }), `Own order for ${level}`),
          own ? h('button', { class: 'pb', title: 'Every floor takes this order (floors with an order of their own lose it)', onclick: () => { st.layerOrder = { '*': order }; redraw(); } }, 'Use on every floor') : null)
      : null,
    S.project.sets.length > 1 ? stackPairRow() : null,
    st.activeSets.length > 1 && !stackPair()
      ? h('div', { class: 'ly-foot ly-cmp' },
          h('span', { class: 'ly-cmp-t', title: 'Mark with ◐ the layers to leave out. Lens and Swipe then show every layer outside the circle / left of the divider, and the plan without the marked layers inside / right. Shift+L or Shift+S swaps the two groups.' },
            leftOut.length ? `Compare: ${leftOut.length} of ${st.activeSets.length} left out` : 'Compare layers: mark ◐, then'),
          h('span', { class: 'ly-cmp-b' },
            h('button', { class: 'pb' + (st.lens === 'lens' ? ' on' : ''), title: 'Lens at the cursor (L)', onclick: () => toggleLens('lens') }, 'Lens'),
            h('button', { class: 'pb' + (st.lens === 'swipe' ? ' on' : ''), title: 'Swipe divider (Y)', onclick: () => toggleLens('swipe') }, 'Swipe'),
            leftOut.length ? h('button', { class: 'pb', title: 'Take the marks off: Lens and Swipe show another level again', onclick: clearLensSets }, 'Clear') : null))
      : null,
  ].filter((x): x is HTMLElement => !!x));
}

/**
 * Layers pane: stacks against stacks (before | after of the same floor). Each stack can be ticked for the left
 * side, the right side, both or neither. Swipe, Lens and Compare then show the left stacks alone left of the
 * divider / outside the lens / in red, and the right stacks alone on the right / inside / in blue.
 */
function stackPairRow(): HTMLElement {
  const st = S.settings;
  const chosen = chosenPair();
  const live = stackPair();
  const tick = (id: string, name: string, side: 0 | 1) =>
    h('input', {
      type: 'checkbox', checked: !!chosen?.[side].includes(id), 'aria-label': `${name} on the ${side ? 'right' : 'left'}`,
      title: side ? `${name}: right of the swipe divider / inside the lens / blue in Compare` : `${name}: left of the swipe divider / outside the lens / red in Compare`,
      onchange: () => toggleSide(id, side),
    });
  return h('div', { class: 'ly-foot ly-pair' },
    h('div', { class: 'ly-pair-t', title: 'Tick the stacks for each side, for example the drawings before the removals on the left and after them on the right. Several stacks can go on a side, and a stack can be on both. Swipe, Lens and Compare then show one side against the other.' },
      live ? `${sideName(live[0])}  |  ${sideName(live[1])}` : chosen ? 'Compare stacks: tick at least one per side' : 'Compare stacks: tick Left and Right'),
    h('div', { class: 'ly-pair-g' },
      h('span', { class: 'ly-pair-h' }, 'Left'), h('span', { class: 'ly-pair-h' }, 'Right'), h('span', null),
      ...tabSets().flatMap((s) => [tick(s.id, s.name, 0), tick(s.id, s.name, 1), h('span', { class: 'ly-pair-n' + (st.activeSets.includes(s.id) ? '' : ' off'), title: s.name }, s.name)])),
    chosen
      ? h('div', { class: 'ly-cmp-b' },
          h('button', { class: 'pb', title: 'Swap the sides (Shift+Y or Shift+L)', disabled: !live, onclick: () => swapStackPair() }, '⇄'),
          h('button', { class: 'pb' + (st.lens === 'swipe' ? ' on' : ''), title: 'Swipe divider (Y)', disabled: !live, onclick: () => toggleLens('swipe') }, 'Swipe'),
          h('button', { class: 'pb' + (st.lens === 'lens' ? ' on' : ''), title: 'Lens at the cursor (L)', disabled: !live, onclick: () => toggleLens('lens') }, 'Lens'),
          h('button', { class: 'pb' + (st.diff ? ' on' : ''), title: 'Compare: left red, right blue, the same on both dark (D)', disabled: !live, onclick: () => { toggleDiff(); renderPanels(); } }, 'Colours'),
          h('button', { class: 'pb', title: 'Untick everything: Swipe and Lens show another floor again', onclick: clearStackPair }, 'Clear'))
      : null);
}
function renderLayers(): HTMLElement {
  layersBox = h('details', { id: 'p-layers', open: true });
  fillLayers();
  return layersBox;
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
    if (a.method === 'image-check') return { kind: 'auto', text: 'auto – by picture: look it over', title: `Matched as pictures${a.against ? ' against ' + a.against : ''}: ${a.lines} areas of the sheet agree, but a second placement fits ${a.nextBest} areas (usually the papers' frames line up at one and the plans at the other). Check it against the sheet underneath; Snap or two control points settle it.` };
    if (a.method === 'vector-check') return { kind: 'auto', text: 'auto \u2013 by linework: look it over', title: `Fitted on the linework${a.against ? ' against ' + a.against : ''} (any scale and turn): ${a.lines} line ends agree to ±${fmt(a.spreadPx, 2)} px, but not by a wide enough margin (${a.nextBest} agree elsewhere, or by chance nearby). Check it against the sheet underneath; Snap or two control points settle it.` };
    if (a.method === 'vector-similarity') return { kind: 'auto', text: `auto \u2013 scale and turn fitted, ${a.lines} line ends agree, ±${fmt(a.spreadPx, 2)} px`, title: `Fitted on the linework${a.against ? ' against ' + a.against : ''}: scale, rotation and offset from the labels the sheets share or from the linework alone, refined on the ends of the lines that fall on each other. At most ${a.nextBest} line ends agree at any other placement tried, or by chance nearby.` };
    if (a.method === 'image') return { kind: 'auto', text: `auto – by picture, ${a.lines} areas agree, ±${fmt(a.spreadPx, 1)} px`, title: `Matched as pictures${a.against ? ' against ' + a.against : ''} (a scan, a photo, or a file whose linework did not match): scale, rotation and position that ${a.lines} areas of the sheet agree on.` };
    return { kind: 'auto', text: `auto – ${a.lines} matching lines, spread ${fmt(a.spreadPx, 2)} px`, title: `Computed from the linework (${a.method}${a.against ? ', against ' + a.against : ''}). The next-best offset had ${a.nextBest} matching lines.` };
  }
  if (id === referenceId()) return { kind: 'manual', text: 'reference', title: 'The reference sheet defines the shared grid' };
  const untouched = !al || (al.scale === 1 && al.rotation === 0 && al.tx === 0 && al.ty === 0 && !al.points?.some(Boolean));
  if (untouched) return { kind: 'none', text: 'not aligned', title: 'No offset has been set: align this sheet with control points' };
  return { kind: 'manual', text: 'manual', title: 'Set by hand (control points, nudge, reset or copy)' };
}

// The alignment controls live in one window over the plan (not in the Layers pane): it opens in the
// centre of the screen when alignment mode starts, can be dragged aside by its header or folded to the
// header alone, and closes with the mode. The plan behind it stays live: clicks still set points.
// Left: every shown sheet with its status, and the actions on all sheets. Right: the sheet being aligned.
interface AlignWin {
  win: HTMLElement;
  sub: HTMLElement;
  list: HTMLElement;
  foot: HTMLElement;
  detail: HTMLElement;
}
let alignWin: AlignWin | null = null;
/** where the user dragged the window to in this session (null: centred) */
let alignWinAt: { x: number; y: number } | null = null;

function placeAlignWin(): void {
  const w = alignWin?.win;
  if (!w || w.hidden) return;
  const x = alignWinAt ? alignWinAt.x : (window.innerWidth - w.offsetWidth) / 2;
  const y = alignWinAt ? alignWinAt.y : (window.innerHeight - w.offsetHeight) / 2;
  // always reachable: the header stays inside the window of the browser
  w.style.left = `${Math.round(Math.max(4 - w.offsetWidth + 120, Math.min(window.innerWidth - 120, x)))}px`;
  w.style.top = `${Math.round(Math.max(4, Math.min(window.innerHeight - 32, y)))}px`;
}

function ensureAlignWin(): AlignWin {
  if (alignWin) return alignWin;
  const sub = h('span', { class: 'sub' });
  const fold = () => {
    win.classList.toggle('min');
    placeAlignWin();
  };
  const head = h('div', { class: 'alw-head', title: 'Drag to move · double-click to fold' },
    h('b', null, 'Align sheets'), sub,
    h('button', { type: 'button', class: 'rb mini', title: 'Fold to the title bar, or unfold', 'aria-label': 'Fold', onclick: fold }, '–'),
    h('button', { type: 'button', class: 'rb mini', title: 'Leave alignment mode (A or Esc)', 'aria-label': 'Close', onclick: () => { if (S.mode === 'align') A.setMode('align'); } }, '✕'));
  const list = h('div', { id: 'alw-list' });
  const foot = h('div', { id: 'alw-foot' });
  const detail = h('div', { id: 'p-align-body' });
  const win = h('div', { id: 'align-win', role: 'dialog', 'aria-label': 'Align sheets', hidden: true },
    head, h('div', { class: 'alw-body' }, h('div', { class: 'alw-left' }, list, foot), detail));
  document.body.append(win);
  // drag by the header
  let grab: { dx: number; dy: number } | null = null;
  head.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('button') || e.button !== 0) return;
    const r = win.getBoundingClientRect();
    grab = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    head.setPointerCapture(e.pointerId);
  });
  head.addEventListener('pointermove', (e) => {
    if (!grab) return;
    alignWinAt = { x: e.clientX - grab.dx, y: e.clientY - grab.dy };
    placeAlignWin();
  });
  const drop = () => { grab = null; };
  head.addEventListener('pointerup', drop);
  head.addEventListener('pointercancel', drop);
  head.addEventListener('dblclick', (e) => { if (!(e.target as HTMLElement).closest('button')) fold(); });
  window.addEventListener('resize', placeAlignWin);
  alignWin = { win, sub, list, foot, detail };
  return alignWin;
}

function renderAlign(): void {
  $('hud-level').textContent = S.mode === 'align' ? `${S.levels[S.focus]} · ${S.alignSheet ?? 'no sheet'}` : S.levels[S.focus];
  if (S.mode !== 'align') {
    if (alignWin && !alignWin.win.hidden) alignWin.win.hidden = true;
    return;
  }
  const aw = ensureAlignWin();
  prefetchSheetFrame(S.alignSheet); // its linework is read now, so the first click on the plan already snaps
  const ref = referenceId();
  const busy = S.alignBusy;
  const id = S.alignSheet;
  const sec = (t: string) => h('div', { class: 'alw-sec' }, t);

  // ---- right: the sheet being aligned
  const kids: Kid[] = [];
  const here = sheetsAt(S.focus);
  if (!id) kids.push(h('p', { class: 'warn' }, 'No visible sheet on this level. Turn on a sheet set in the tabs above the plan.'));
  else {
    const al = getAlign(id);
    const res = residual(id);
    const pts = pointsOf(id);
    const isRef = id === ref;
    const stat = alignStatus(id);
    const swap = () => { const o = compareId(); const sh = S.project.sheets.find((s) => s.id === o); if (sh && o !== id) { S.alignCompare = id; S.alignSheet = o; A.setFocus(S.levels.indexOf(sh.level), false); A.pickAlignSheet(); emit('render', 'align', 'rail'); } };
    kids.push(
      h('label', { class: 'field' }, h('span', null, 'Sheet'), h('select', { onchange: (e: Event) => { S.alignSheet = (e.target as HTMLSelectElement).value; A.pickAlignSheet(); emit('render', 'align', 'rail'); } }, ...here.map((s) => h('option', { value: s.id, selected: s.id === id }, s.id)))),
      isRef
        ? h('p', { class: 'meta' }, 'This is the reference sheet: its points define the shared grid.')
        : h('label', { class: 'field' }, h('span', { title: 'The sheet drawn underneath to align against. Control points always go to the reference sheet’s grid.' }, 'Over'),
            h('select', { onchange: (e: Event) => A.setAlignCompare((e.target as HTMLSelectElement).value || null) },
              h('option', { value: '', selected: compareId() === ref }, `${ref} (reference)`),
              ...S.project.sheets.filter((s) => s.id !== id && s.id !== ref && S.settings.activeSets.includes(s.set)).map((s) => h('option', { value: s.id, selected: s.id === compareId() }, `${s.level} · ${s.id}`)))),
      h('p', { class: 'meta st ' + stat.kind, title: stat.title }, `Status: ${stat.text}`),
      sec('Fit automatically'),
      h('div', { class: 'buttons' },
        btn(busy === 'snap' ? 'Snapping…' : 'Snap to linework', () => void snapAlign(id), { disabled: !!busy || (isRef && compareId() === ref), title: 'Put the sheet roughly in place, then this finds the exact fit nearest to it from the linework (Q)' }),
        btn(busy && busy !== 'snap' ? `Aligning ${busy}…` : 'Auto-align sheet', () => void autoAlign([id]), { disabled: !!busy || isRef, title: 'Find scale, quarter turn and position from scratch (Shift+Q)' })),
      sec('Control points'),
      h('p', { class: 'hint' }, isRef
        ? 'Click 2–3 grid intersections on the plan that exist on every level (far apart is best).'
        : 'Click the same grid intersections on the plan as on the reference sheet, in the same order.'),
      h('div', { class: 'slots' },
        ...pts.map((p, k) =>
          h('button', { class: 'btn slot' + (k === S.alignSlot ? ' active' : '') + (p ? ' set' : ''), onclick: () => { S.alignSlot = k; emit('align'); }, ondblclick: () => A.gotoAlignPoint(k), title: p ? `Sheet px ${fmt(p[0])}, ${fmt(p[1])} – click to re-pick, double-click to go to it` : 'Not picked yet' },
            `P${k + 1}`, h('small', null, p ? (res.per[k] != null && !isRef ? `${fmt(res.per[k]!, 2)} px` : 'set') : '–')))),
      isRef ? null : h('p', { class: 'residual' + (res.max > 2 ? ' bad' : res.n ? ' good' : '') },
        res.n === 0 ? 'Residual: no matching points yet'
          : res.n < 3 && res.max < 0.005 ? `Residual: exact fit on ${res.n} point${res.n > 1 ? 's' : ''} – add a 3rd as a check`
          : `Residual: RMS ${fmt(res.rms, 2)} px · max ${fmt(res.max, 2)} px`),
      h('div', { class: 'buttons' },
        btn('Refit', () => A.refit(false), { disabled: isRef, title: 'Recompute this sheet from its points' }),
        btn('Clear points', A.clearAlignPoints),
        btn('Make reference', A.setReference, { disabled: isRef })),
      sec('By hand'),
      h('div', { class: 'al-tog' },
        btn('Contrast', () => A.setAlignPref('alignColours', !S.alignColours), { active: S.alignColours, title: 'Contrast colours: this sheet red, the one underneath blue; matching lines turn dark (K)' }),
        btn('Snap clicks', () => A.setAlignPref('alignSnap', !S.alignSnap), { active: S.alignSnap, title: 'Clicks snap to the drawing’s linework: line ends and crossings (hold Ctrl to place freely)' }),
        btn('Drag moves sheet', () => A.setAlignPref('alignDrag', !S.alignDrag), { active: S.alignDrag, title: 'Drag moves the sheet instead of the view (or hold Alt and drag; Alt+Shift turns it)' }),
        btn('Swap', swap, { disabled: isRef && compareId() === ref, title: 'Swap with the sheet underneath (T)' })),
      h('table', { class: 'kv al-num' },
        h('tr', null, h('th', null, 'Scale'), h('td', null, numIn(al.scale, 6, 0.0001, (v) => A.setAlignValues({ scale: v }), 'Scale (1 = same drawing scale as the reference)'))),
        h('tr', null, h('th', null, 'Rotation'), h('td', null, numIn(al.rotation, 3, 0.01, (v) => A.setAlignValues({ rotation: v }), 'Rotation in degrees'), '°')),
        h('tr', null, h('th', null, 'Offset'), h('td', null, numIn(al.tx, 2, 1, (v) => A.setAlignValues({ tx: v }), 'X offset, px'), numIn(al.ty, 2, 1, (v) => A.setAlignValues({ ty: v }), 'Y offset, px'), ' px'))),
      h('div', { class: 'nudge', title: 'Arrows nudge 1 px (Shift 10, Ctrl 0.1). , and . rotate (Shift ×10, Ctrl ÷10). Alt+drag moves the sheet, Alt+Shift+drag turns it.' },
        btn('←', () => A.nudge(-1, 0)), btn('↑', () => A.nudge(0, -1)), btn('↓', () => A.nudge(0, 1)), btn('→', () => A.nudge(1, 0)),
        btn('⟲', () => A.nudgeRotScale(-0.01, 1), { title: 'Rotate −0.01° about the view centre (,)' }),
        btn('⟳', () => A.nudgeRotScale(0.01, 1), { title: 'Rotate +0.01° about the view centre (.)' }),
        btn('−', () => A.nudgeRotScale(0, 1 / 1.0002), { title: 'Scale −0.02% about the view centre' }),
        btn('+', () => A.nudgeRotScale(0, 1.0002), { title: 'Scale +0.02% about the view centre' })),
      h('div', { class: 'buttons' },
        btn('Undo', () => A.alignUndoStep(), { disabled: !S.alignUndo.length, title: 'Undo the last alignment change (Ctrl+Z)' }),
        btn('Redo', () => A.alignUndoStep(true), { disabled: !S.alignRedo.length, title: 'Redo (Ctrl+Y)' }),
        btn('Reset sheet', A.resetAlign, { title: 'Back to no scale, rotation or offset' }),
        btn('Copy to level', A.copyAlignToLevel, { title: 'Give the other sheets of this level (other sheet sets) the same scale, rotation and offset' })),
    );
  }
  aw.detail.replaceChildren(...(kids.filter(Boolean) as Node[]));

  // ---- left: every shown sheet, how it was aligned and how well its control points agree
  const shown = S.project.sheets.filter((s) => S.settings.activeSets.includes(s.set));
  const rows = shown.map((s) => {
    const res = residual(s.id);
    const isRef = s.id === ref;
    const stat = alignStatus(s.id);
    return h('tr', { class: s.id === id ? 'cur' : '', onclick: () => { S.alignSheet = s.id; A.setFocus(S.levels.indexOf(s.level)); A.pickAlignSheet(); emit('render', 'align', 'rail'); } },
      h('td', null, s.level), h('td', null, s.id),
      h('td', { class: 'st ' + stat.kind, title: stat.title }, stat.text),
      h('td', { class: 'pts' + (!isRef && res.max > 2 ? ' bad' : ''), title: 'Control points on this sheet that also exist on the reference sheet, and their worst error' }, isRef ? 'ref' : res.n ? `${res.n} pt · ${fmt(res.max, 2)} px` : ''));
  }).reverse();
  aw.list.replaceChildren(h('table', { class: 'sheets' }, h('thead', null, h('tr', null, ...['Lvl', 'Sheet', 'Alignment', 'Points · max err'].map((t) => h('th', null, t)))), h('tbody', null, ...rows)));
  const tally = { auto: 0, manual: 0, none: 0 };
  for (const s of S.project.sheets) tally[alignStatus(s.id).kind]++;
  aw.foot.replaceChildren(
    h('p', { class: 'meta' }, `${S.project.sheets.length} sheets: ${tally.auto} auto · ${tally.manual} manual · `, h('span', { class: tally.none ? 'warn' : '' }, `${tally.none} not aligned`), S.alignDirty ? h('span', { class: 'dirty', title: 'Kept in this browser. Save and replace alignment.json in the project folder to share it.' }, ' · edited, not saved') : null),
    h('div', { class: 'buttons' },
      btn(busy && busy !== 'snap' ? `Aligning ${busy}…` : 'Auto-align all', () => void autoAlign(S.project.sheets.filter((s) => S.settings.activeSets.includes(s.set)).map((s) => s.id)), { disabled: !!busy, title: 'Align every shown sheet to the reference sheet from the linework. One undo step.' }),
      btn('Not aligned only', () => void autoAlign(S.project.sheets.filter((s) => alignStatus(s.id).kind === 'none').map((s) => s.id)), { disabled: !!busy || !tally.none, title: 'Auto-align only the sheets that have no alignment yet' }),
      btn('Refit all', () => A.refit(true), { title: 'Recompute every sheet from its control points' }),
      btn('Save alignment.json', () => void A.exportAlignment()),
      btn('Load…', () => void A.importAlignment())));
  aw.sub.textContent = id ? `${S.levels[S.focus]} · ${id}` : S.levels[S.focus];
  if (aw.win.hidden) {
    aw.win.hidden = false;
    placeAlignWin(); // centred, unless it was dragged somewhere in this session
  }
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
/** Drawings ticked in the list, for discarding them together. */
const dwgTicked = new Set<string>();

function renderDrawings(): HTMLElement {
  const recs = localRecords();
  const order = new Map(S.levels.map((l, i) => [l, i]));
  recs.sort((a, b) => (order.get(b.sheet.level) ?? 0) - (order.get(a.sheet.level) ?? 0));
  for (const id of [...dwgTicked]) if (!recs.some((r) => r.sheet.id === id)) dwgTicked.delete(id);
  const ticked = () => recs.filter((r) => dwgTicked.has(r.sheet.id)).map((r) => r.sheet.id);
  const boxes: HTMLInputElement[] = [];
  const all = h('input', { type: 'checkbox', title: 'Tick every drawing', 'aria-label': 'Tick every drawing' });
  const some = btn('Discard ticked', () => void discardDrawings(ticked(), 'the ticked drawings'), { title: 'Removes the ticked drawings from this browser' });
  const sync = () => {
    const n = ticked().length;
    all.checked = n > 0 && n === recs.length;
    all.indeterminate = n > 0 && n < recs.length;
    some.disabled = !n;
    some.textContent = n ? `Discard ticked (${n})` : 'Discard ticked';
  };
  all.addEventListener('change', () => {
    for (const r of recs) all.checked ? dwgTicked.add(r.sheet.id) : dwgTicked.delete(r.sheet.id);
    boxes.forEach((b) => (b.checked = all.checked));
    sync();
  });
  const rows = recs.map((r) => {
    const box = h('input', {
      type: 'checkbox', checked: dwgTicked.has(r.sheet.id), 'aria-label': `Tick ${r.sheet.id}`, title: 'Tick to discard several at once',
      onclick: (e: Event) => e.stopPropagation(),
      onchange: () => { box.checked ? dwgTicked.add(r.sheet.id) : dwgTicked.delete(r.sheet.id); sync(); },
    });
    boxes.push(box);
    return h('tr', { onclick: () => { A.setFocus(S.levels.indexOf(r.sheet.level)); } },
      h('td', null, box),
      h('td', null, floorPicker(r)), h('td', { title: r.sheet.source + (r.replaces ? ' – stands in for the project’s own sheet' : '') }, r.sheet.id, r.replaces ? h('span', { class: 'dim' }, ' ⟳') : null),
      h('td', { class: 'dim' }, S.project.sets.find((s) => s.id === r.sheet.set)?.name ?? r.sheet.set),
      h('td', null, pathButton(r)),
      h('td', null, h('button', { class: 'btn mini', title: r.replaces ? 'Remove this file: the project’s own sheet comes back' : 'Remove this drawing from the stack', onclick: (e: Event) => { e.stopPropagation(); if (confirm(`Remove ${r.sheet.id} (${r.sheet.source})?`)) removeLocalSheet(r.sheet.id); } }, '✕')));
  });
  sync();
  return h(
    'details',
    { id: 'p-drawings', open: recs.length > 0 },
    h('summary', null, recs.length ? `Drawings (${recs.length})` : 'Drawings'),
    recs.length
      ? h('table', { class: 'sheets dwg' },
          h('thead', null, h('tr', null, h('th', null, all), h('th', { colSpan: 5, class: 'dim' }, 'tick to discard several'))),
          h('tbody', null, ...rows))
      : h('p', { class: 'hint' }, 'Add your own PDFs or pictures of drawings: they are placed on their level and aligned automatically. They stay in this browser.'),
    h('div', { class: 'buttons' },
      btn('Add drawings…', () => void addDrawings(undefined, { asComments: (fs) => void importMarkups(fs) }), { title: 'PDFs or pictures (Ctrl+O), or drop them on the plan' }),
      recs.length ? btn('File locations…', showFileLocations, { title: 'Where these files are on your computer: open the folder or copy a path' }) : null,
      recs.length ? some : null,
      recs.length ? btn(`Discard all (${recs.length})`, () => void discardDrawings(recs.map((r) => r.sheet.id), 'every drawing added in this browser'), { title: 'Removes every drawing added in this browser, at once' }) : null),
  );
}
/** The floor of an added drawing, as a list to pick another one from (a floor given by mistake when it was added). */
function floorPicker(r: LocalRecord): HTMLElement | string {
  if (r.replaces) return r.sheet.level; // it stands in for the project's own sheet of that floor
  const NEW = '\u0000new';
  const sel: HTMLSelectElement = h('select', {
    class: 'dwg-lv', title: `Floor of ${r.sheet.id}. Pick another one if it was put on the wrong floor: its alignment and comments go with it.`, 'aria-label': `Floor of ${r.sheet.id}`,
    onclick: (e: Event) => e.stopPropagation(),
    onchange: () => {
      let want = sel.value;
      if (want === NEW) want = prompt(`Floor for ${r.sheet.id} (for example L3, B1, RF)`, '')?.trim() ?? '';
      sel.value = r.sheet.level;
      if (!want || want === r.sheet.level) return;
      sel.disabled = true;
      void moveLocalSheet(r.sheet.id, want)
        .catch((err: unknown) => alert(err instanceof Error ? err.message : 'Could not change the floor. Please retry.'))
        .finally(() => { sel.disabled = false; });
    },
  },
    ...[...S.levels].reverse().map((l) => h('option', { value: l, selected: l === r.sheet.level }, l)),
    h('option', { value: NEW }, 'New floor…'));
  return sel;
}

// ---------------------------------------------------------------- status
// The bar shows only what is not already on a control: the level and the zoom have their own boxes at the
// right, so they are not repeated as text. Sheet size and cursor position are in millimetres on the sheet,
// as a PDF editor shows them. Each part is its own fixed-width cell and is written only when its text
// changes, so a moving cursor changes one text node and nothing else is laid out again.
const shown: Record<string, string> = {};
function put(id: string, text: string): void {
  if (shown[id] === text) return;
  const e = document.getElementById(id);
  if (!e) return;
  shown[id] = text;
  if (e.firstChild instanceof Text && !e.firstChild.nextSibling) e.firstChild.data = text;
  else e.textContent = text;
}

let selShown = false;
export function updateStatus(): void {
  const mm = 25.4 / (S.project.dpi || 200);
  const sheet = sheetsAt(S.focus)[0];
  // a selection shows its own size and place (paper mm, from the top-left of the reference sheet); else the sheet's size
  const sel = selectedMarkups();
  if (!!sel.length !== selShown) {
    selShown = !!sel.length;
    document.getElementById('st-size')?.classList.toggle('sel', selShown); // the wider cell
  }
  if (sel.length) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const m of sel) {
      const b = bbox(m);
      x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]);
    }
    put('st-size', `Selection  W: ${fmt((x1 - x0) * mm, 1)}  H: ${fmt((y1 - y0) * mm, 1)} mm  at X: ${fmt(x0 * mm, 1)}  Y: ${fmt(y0 * mm, 1)} mm`);
  } else put('st-size', sheet ? `W: ${fmt(sheet.width * mm, 0)} mm  H: ${fmt(sheet.height * mm, 0)} mm` : '');
  put('st-xy', S.cursor ? `X: ${fmt(S.cursor[0] * mm, 1)} mm   Y: ${fmt(S.cursor[1] * mm, 1)} mm` : '');
  const parts = [...aidStatus()]; // crosshair, diff view, 3D view
  if (thinLines()) parts.push('Hairlines');
  if (S.mode === 'edit') parts.push('EDIT: click to add · click a faded marker to continue it here · drag to move · I include · Del delete');
  if (S.mode === 'align') parts.push(S.alignBusy ? (S.alignBusy === 'snap' ? 'ALIGN: snapping…' : `ALIGN: auto-aligning ${S.alignBusy}`) : `ALIGN: click to set P${S.alignSlot + 1} · Alt+drag moves the sheet · Q snaps to linework`);
  else if (S.alignBusy && S.alignBusy !== 'snap') parts.push(`aligning ${S.alignBusy}`);
  const note = statusHint(); // comment placement
  if (note) parts.push(note);
  const tool = toolStatus(); // markup tool / selection
  if (tool) parts.push(tool);
  put('status', parts.join('   ·   '));
}

// ---------------------------------------------------------------- assembly
// The Layers pane is rebuilt whole on every change of state. While it is closed or another pane is showing
// that work is skipped: opening it announces 'panels' again, and it is built then.
let panelsBuilt = false;
let panelsQueued = false;
function renderPanels(): void {
  document.body.dataset.mode = S.mode;
  renderAlign(); // the alignment window is its own: it follows the mode whichever pane shows
  if (panelsBuilt && (document.body.dataset.side === 'closed' || currentTab() !== 'stack')) return;
  if (!panelsBuilt) return buildPanels();
  // about 23 ms with three stacks: rebuilt after the next paint, so a stack flip or a toggle shows on the plan first
  if (panelsQueued) return;
  panelsQueued = true;
  requestAnimationFrame(() =>
    setTimeout(() => {
      panelsQueued = false;
      if (document.body.dataset.side === 'closed' || currentTab() !== 'stack') return;
      buildPanels();
    }, 0),
  );
}
function buildPanels(): void {
  panelsBuilt = true;
  const side = $('side-stack');
  const openState = new Map<string, boolean>();
  side.querySelectorAll('details').forEach((d) => openState.set(d.id, d.open));
  const scroll = side.scrollTop;
  const riser = h('details', { open: true, id: 'p-riser' }, h('summary', null, 'Riser'), h('div', { id: 'p-riser-body' }));
  side.replaceChildren(renderLayers(), renderLevels(), renderServices(), riser, ...notesPanels(), renderRegister(), renderDrawings());
  side.querySelectorAll('details').forEach((d) => {
    if (openState.has(d.id)) d.open = openState.get(d.id)!;
  });
  renderRiser();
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
