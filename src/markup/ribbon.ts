// The markup ribbon (one slim row under the top bar, grouped like PDF-XChange's
// Comment tab) and the contextual properties bar at its right end.
// Every tool button shows whether it is on; tooltips carry the shortcut.
import { S, emit, on, toast } from '../state.ts';
import { ICONS } from './icons.ts';
import {
  FILLABLE_TYPES,
  LINE_ENDS,
  SHAPE_COLOURS,
  STAMP_PRESETS,
  TEXT_TYPES,
  TOOL_NAMES,
  stampColour,
  type MarkupStyle,
  type MarkupType,
} from './model.ts';
import { fillAlphaOf } from './appearance.ts';
import { MK, editMarkups, markupsChanged, onMarkups, pasteFormat, redoMarkup, savePrefs, selectedMarkups, setAreaMode, setPainter, shadeMode, undoMarkup, type Tool } from './store.ts';
import { keyOf, toolOn } from './tools.ts';

type Kid = Node | string | null | undefined | false;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k === 'style' || k.startsWith('data-') || k.startsWith('aria-')) e.setAttribute(k, String(v));
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else (e as any)[k] = v;
  }
  for (const kid of kids) if (kid != null && kid !== false) e.append(kid as Node | string);
  return e;
}

export interface RibbonActions {
  snapshot(kind: 'clip' | 'png' | 'pdf' | 'region' | 'pngFloor' | 'pdfFloor'): void;
  openTab(tab: 'stack' | 'comments' | 'issues' | 'search'): void;
  currentTab(): string;
  importFiles(): void;
  exportMenu(kind: 'pdf' | 'xfdf' | 'flat' | 'json'): void;
  makeIssue(): void;
}

let host: HTMLElement;
let actions: RibbonActions;
const toolButtons = new Map<Tool | 'select', HTMLButtonElement>();

function tip(name: string, key: string): string {
  return key ? `${name} (${key})` : name;
}

function toolBtn(t: Tool, name?: string): HTMLButtonElement {
  const label = name ?? (t === 'eraser' ? 'Eraser' : t === 'calibrate' ? 'Calibrate scale' : TOOL_NAMES[t as MarkupType]);
  const b = el('button', { class: 'ib', html: ICONS[t] ?? '', title: tip(label, keyOf(t)), 'aria-label': label, onclick: () => toolOn(t) });
  toolButtons.set(t, b);
  return b;
}

function iconBtn(icon: string, title: string, onclick: () => void, cls = ''): HTMLButtonElement {
  return el('button', { class: 'ib ' + cls, html: ICONS[icon] ?? icon, title, 'aria-label': title, onclick });
}

const sep = () => el('span', { class: 'rsep' });

/** A small drop-down menu under a button. */
function menu(anchor: HTMLElement, items: ([string, () => void] | null)[]): void {
  document.querySelector('.rmenu')?.remove();
  const m = el('div', { class: 'rmenu', role: 'menu' });
  for (const it of items) {
    if (!it) {
      m.append(el('hr'));
      continue;
    }
    m.append(el('button', { role: 'menuitem', onclick: () => { m.remove(); it[1](); } }, it[0]));
  }
  const r = anchor.getBoundingClientRect();
  m.style.left = `${Math.min(r.left, window.innerWidth - 240)}px`;
  m.style.top = `${r.bottom + 2}px`;
  document.body.append(m);
  const close = (e: Event) => {
    if (!m.contains(e.target as Node)) {
      m.remove();
      document.removeEventListener('pointerdown', close, true);
    }
  };
  setTimeout(() => document.addEventListener('pointerdown', close, true));
}

let stampBtn: HTMLButtonElement, showBtn: HTMLButtonElement, scopeBtn: HTMLButtonElement, snapBtn: HTMLButtonElement;
let undoBtn: HTMLButtonElement, redoBtn: HTMLButtonElement;
let tabBtns: Record<string, HTMLButtonElement> = {};
let props: HTMLElement;

function stampMenu(anchor: HTMLElement): void {
  const pick = (s: string) => {
    MK.prefs.stamp = s;
    savePrefs();
    if (MK.tool !== 'stamp') toolOn('stamp');
    else markupsChanged();
  };
  menu(anchor, [
    ...STAMP_PRESETS.map((s) => [s, () => pick(s)] as [string, () => void]),
    ...(MK.prefs.customStamps.length ? [null, ...MK.prefs.customStamps.map((s) => [s, () => pick(s)] as [string, () => void])] : []),
    null,
    ['Custom text…', () => {
      const t = prompt('Stamp text', '')?.trim().toUpperCase();
      if (!t) return;
      if (!MK.prefs.customStamps.includes(t) && !STAMP_PRESETS.includes(t)) MK.prefs.customStamps.push(t);
      pick(t);
    }],
  ]);
}

export function initRibbon(h: HTMLElement, a: RibbonActions): void {
  host = h;
  actions = a;
  const select = iconBtn('select', 'Select / move / edit points (Esc)', () => toolOn(null));
  toolButtons.set('select', select);
  stampBtn = el('button', { class: 'ib split', html: ICONS.stamp + ICONS.caret, title: 'Stamp – pick a stamp, then click the plan', onclick: () => stampMenu(stampBtn) });
  toolButtons.set('stamp', stampBtn);
  undoBtn = iconBtn('undo', 'Undo (Ctrl+Z)', () => undoMarkup());
  redoBtn = iconBtn('redo', 'Redo (Ctrl+Y)', () => redoMarkup());
  showBtn = iconBtn('show', 'Show / hide all comments', () => {
    MK.prefs.showAll = !MK.prefs.showAll;
    savePrefs();
    markupsChanged();
  });
  scopeBtn = iconBtn('levelOnly', '', () => {
    MK.prefs.scope = MK.prefs.scope === 'level' ? 'depth' : 'level';
    savePrefs();
    markupsChanged();
  });
  snapBtn = iconBtn('snap', 'Snap to linework: endpoints, midpoints, intersections', () => {
    MK.prefs.snap = !MK.prefs.snap;
    savePrefs();
    markupsChanged();
  });
  const cam = el('button', { class: 'ib split', html: ICONS.camera + ICONS.caret, title: 'Snapshot of the view to the clipboard (S) · Shift+S: drag a region · ▾ PNG / PDF' });
  cam.addEventListener('click', (e) => {
    const r = cam.getBoundingClientRect();
    if (e.clientX > r.right - 12) {
      menu(cam, [
        ['Copy to clipboard  (S)', () => actions.snapshot('clip')],
        ['Region to clipboard  (Shift+S)', () => actions.snapshot('region')],
        ['Save PNG', () => actions.snapshot('png')],
        ['Save PDF  (P)', () => actions.snapshot('pdf')],
        null,
        ['Save PNG – this floor only', () => actions.snapshot('pngFloor')],
        ['Save PDF – this floor only', () => actions.snapshot('pdfFloor')],
      ]);
    } else actions.snapshot('clip');
  });
  const imp = iconBtn('import', 'Import comments: PDF from PDF-XChange / Acrobat, XFDF, markups.json', () => actions.importFiles());
  const exp = el('button', { class: 'ib split', html: ICONS.export + ICONS.caret, title: 'Export comments' });
  exp.addEventListener('click', () =>
    menu(exp, [
      ['Annotated PDF – choose sheets…', () => actions.exportMenu('pdf')],
      ['XFDF – choose sheets…', () => actions.exportMenu('xfdf')],
      ['Flattened PDF (copy) – choose sheets…', () => actions.exportMenu('flat')],
      null,
      ['Save markups.json', () => actions.exportMenu('json')],
    ]),
  );
  tabBtns = {
    comments: iconBtn('comments', 'Comment list (Shift+C)', () => actions.openTab('comments')),
    issues: iconBtn('issues', 'Issue register (Shift+I)', () => actions.openTab('issues')),
    search: iconBtn('search', 'Find tag on all floors (Ctrl+F)', () => actions.openTab('search')),
    stack: iconBtn('stack', 'Stack and layers', () => actions.openTab('stack')),
  };
  props = el('div', { class: 'rprops' });
  host.replaceChildren(
    el('div', { class: 'rgrp', title: '' }, select),
    sep(),
    el('div', { class: 'rgrp' }, toolBtn('note')),
    el('div', { class: 'rgrp' }, toolBtn('textbox'), toolBtn('callout'), toolBtn('typewriter')),
    sep(),
    el('div', { class: 'rgrp' }, toolBtn('line'), toolBtn('arrow'), toolBtn('rect'), toolBtn('ellipse'), toolBtn('polygon'), toolBtn('polyline'), toolBtn('cloud'), toolBtn('ink')),
    sep(),
    el('div', { class: 'rgrp' }, toolBtn('highlight'), stampBtn),
    sep(),
    el('div', { class: 'rgrp' }, toolBtn('distance'), toolBtn('perimeter'), toolBtn('area'), toolBtn('calibrate'), snapBtn),
    sep(),
    el('div', { class: 'rgrp' }, toolBtn('eraser'), undoBtn, redoBtn),
    sep(),
    el('div', { class: 'rgrp' }, showBtn, scopeBtn, imp, exp),
    props,
    el('span', { class: 'rspacer' }),
    el('div', { class: 'rgrp' }, cam, tabBtns.search, tabBtns.comments, tabBtns.issues, tabBtns.stack),
  );
  onMarkups(refresh);
  on('panels', refresh);
  refresh();
}

let propsSig = '';

export function refresh(): void {
  if (!host) return;
  for (const [t, b] of toolButtons) b.classList.toggle('on', t === 'select' ? !MK.tool : MK.tool === t);
  const areaBtn = toolButtons.get('area');
  if (areaBtn) {
    const shade = shadeMode();
    if (areaBtn.dataset.mode !== (shade ? 'shade' : 'measure')) {
      areaBtn.dataset.mode = shade ? 'shade' : 'measure';
      areaBtn.innerHTML = shade ? ICONS.shade : ICONS.area;
      const name = shade ? 'Shade area (no measurement)' : 'Area (m²)';
      areaBtn.title = tip(name, keyOf('area')) + ' – m² in the properties bar switches measure / shade';
      areaBtn.setAttribute('aria-label', name);
    }
  }
  stampBtn.title = `Stamp: ${MK.prefs.stamp} – ▾ other stamps`;
  showBtn.innerHTML = MK.prefs.showAll ? ICONS.show : ICONS.hide;
  showBtn.classList.toggle('off', !MK.prefs.showAll);
  showBtn.title = MK.prefs.showAll ? 'Comments shown – click to hide all' : 'Comments hidden – click to show';
  scopeBtn.innerHTML = MK.prefs.scope === 'level' ? ICONS.levelOnly : ICONS.depth;
  scopeBtn.title = MK.prefs.scope === 'level' ? 'Markups: this level only – click for depth window (faded ghosts)' : 'Markups: depth window (other levels faded, not clickable) – click for this level only';
  snapBtn.classList.toggle('on', MK.prefs.snap);
  undoBtn.disabled = !MK.undo.length;
  redoBtn.disabled = !MK.redo.length;
  const tab = actions.currentTab();
  for (const [k, b] of Object.entries(tabBtns)) b.classList.toggle('on', k === tab);
  renderProps();
}

// ---------------------------------------------------------------- properties bar
/** A small shape preview: filled (tinted fill + outline) or outline only. */
function swatch(c: string, filled: boolean): HTMLSpanElement {
  return el('span', { class: 'psw', html: `<svg viewBox="0 0 16 16" width="16" height="16"><rect x="2" y="3" width="12" height="10" rx="1.5" fill="${filled ? c : 'none'}" fill-opacity="0.55" stroke="${c}" stroke-width="1.6"/></svg>` });
}

/** PDF-XChange-like Shape Style gallery: filled styles, then outline-only styles. */
function styleGallery(anchor: HTMLElement, fillable: boolean, pick: (c: string, filled: boolean) => void): void {
  document.querySelector('.rmenu')?.remove();
  const m = el('div', { class: 'rmenu rgal', role: 'menu' });
  const row = (filled: boolean) =>
    el('div', { class: 'rgal-row' }, ...SHAPE_COLOURS.map((c) => {
      const name = filled ? c.name : `${c.name} Stroke`;
      return el('button', { role: 'menuitem', title: name, 'aria-label': name, onclick: () => { m.remove(); pick(c.hex, filled); } }, swatch(c.hex, filled));
    }));
  if (fillable) m.append(el('div', { class: 'rgal-h' }, 'Filled'), row(true));
  m.append(el('div', { class: 'rgal-h' }, fillable ? 'Stroke' : 'Colour'), row(false));
  const r = anchor.getBoundingClientRect();
  m.style.left = `${Math.min(r.left, window.innerWidth - 220)}px`;
  m.style.top = `${r.bottom + 2}px`;
  document.body.append(m);
  const close = (e: Event) => {
    if (!m.contains(e.target as Node)) {
      m.remove();
      document.removeEventListener('pointerdown', close, true);
    }
  };
  setTimeout(() => document.addEventListener('pointerdown', close, true));
}

function renderProps(): void {
  const sel = selectedMarkups();
  const tool = MK.tool && MK.tool !== 'eraser' && MK.tool !== 'calibrate' ? (MK.tool as MarkupType) : null;
  const style: MarkupStyle | null = tool ? MK.toolStyle : sel[0]?.style ?? null;
  const type: MarkupType | null = tool ?? sel[0]?.type ?? null;
  const sig = JSON.stringify([tool, sel.map((m) => [m.id, m.type]), style, MK.prefs.stamp, sel[0]?.issue?.id, MK.prefs.areaMode, MK.painter, !!MK.styleClip]);
  if (sig === propsSig) return;
  propsSig = sig;
  if (!style || !type) {
    props.replaceChildren();
    props.hidden = true;
    return;
  }
  props.hidden = false;
  const set = (patch: Partial<MarkupStyle>) => {
    if (tool && MK.toolStyle) {
      Object.assign(MK.toolStyle, patch);
      propsSig = '';
      markupsChanged();
    } else {
      editMarkups(sel.map((m) => m.id), (m) => Object.assign(m.style, patch));
    }
  };
  const live = (patch: Partial<MarkupStyle>) => {
    // preview while dragging a slider, committed on change
    if (tool && MK.toolStyle) Object.assign(MK.toolStyle, patch);
    else for (const m of sel) Object.assign(m.style, patch);
    emit('render');
  };
  const kids: Node[] = [];
  const isText = TEXT_TYPES.includes(type);
  const colour = (value: string, title: string, onset: (v: string) => void) =>
    el('input', { type: 'color', value, title, class: 'pc', onchange: (e: Event) => onset((e.target as HTMLInputElement).value) });
  // Area: measure (m² label) or shade (a plain filled polygon that only demarcates). A selected area / polygon converts.
  const areaSel = sel.filter((m) => m.type === 'area' || m.type === 'polygon');
  if (tool === 'area' || (!tool && areaSel.length && areaSel.length === sel.length)) {
    const measuring = tool ? !shadeMode() : areaSel.every((m) => m.type === 'area');
    kids.push(el('button', {
      class: 'pb pm' + (measuring ? ' on' : ''),
      html: ICONS.measureOn,
      title: measuring ? 'Measuring area (m²) – click for a plain shade' : 'Shade only – click to measure the area (m²)',
      'aria-pressed': String(measuring),
      onclick: () => {
        if (tool) return setAreaMode(measuring ? 'shade' : 'measure');
        editMarkups(areaSel.map((m) => m.id), (m) => {
          const fromName = m.subject === TOOL_NAMES.area || m.subject === TOOL_NAMES.polygon || m.subject === 'Shade' || !m.subject;
          m.type = measuring ? 'polygon' : 'area';
          if (!measuring) m.style.textColor = m.style.stroke;
          if (fromName) m.subject = measuring ? 'Shade' : TOOL_NAMES.area;
        });
      },
    }));
  }
  if (!['note', 'typewriter', 'stamp', 'highlight'].includes(type)) {
    const fillable = FILLABLE_TYPES.includes(type);
    const g: HTMLButtonElement = el('button', { class: 'pb pgal', title: 'Shape style', onclick: () => styleGallery(g, fillable, (c, filled) =>
      set(filled ? { stroke: c, fill: c, fillMode: 'solid', ...(type === 'area' ? { textColor: c } : {}) } : { stroke: c, ...(fillable ? { fill: null } : {}) })) },
      swatch(style.stroke, fillable && !!style.fill), el('span', { html: ICONS.caret }));
    kids.push(g);
  }
  if (type !== 'note') kids.push(colour(style.stroke, type === 'stamp' ? 'Stamp colour' : 'Line colour', (v) => set(type === 'stamp' ? { stroke: v, textColor: v } : { stroke: v })));
  if (FILLABLE_TYPES.includes(type) || type === 'note') {
    const none = !style.fill;
    kids.push(el('span', { class: 'pfill' },
      colour(style.fill ?? '#ffffff', 'Fill colour', (v) => set({ fill: v })),
      el('button', { class: 'pb' + (none ? ' on' : ''), title: none ? 'No fill – click to fill' : 'Remove fill', onclick: () => set({ fill: none ? (style.fill ?? style.stroke) || '#ffd43b' : null }) }, '∅'),
      type !== 'note' && type !== 'highlight' ? el('button', { class: 'pb' + (style.fillMode === 'hatch' ? ' on' : ''), title: 'Hatched fill', onclick: () => set({ fillMode: style.fillMode === 'hatch' ? 'solid' : 'hatch', fill: style.fill ?? style.stroke }) }, '▨') : null));
  }
  const pct = el('span', { class: 'ppct' }, `${Math.round(style.opacity * 100)}%`);
  const op = el('input', { type: 'range', min: 5, max: 100, value: Math.round(style.opacity * 100), title: `Opacity ${Math.round(style.opacity * 100)}%`, class: 'pr',
    oninput: (e: Event) => {
      const v = Number((e.target as HTMLInputElement).value);
      pct.textContent = `${v}%`;
      live({ opacity: v / 100 });
    },
    onchange: (e: Event) => set({ opacity: Number((e.target as HTMLInputElement).value) / 100 }) });
  kids.push(el('span', { class: 'pop', title: 'Opacity of the whole markup' }, op, pct));
  // fill opacity: from solid (100 %) to fully see-through (0 %), the outline unchanged
  if (FILLABLE_TYPES.includes(type) && type !== 'highlight' && style.fill) {
    const fo = Math.round(fillAlphaOf({ type, style }) * 100);
    const fpct = el('span', { class: 'ppct' }, `${fo}%`);
    const fr = el('input', { type: 'range', min: 0, max: 100, value: fo, class: 'pr', 'aria-label': 'Fill opacity',
      oninput: (e: Event) => {
        const v = Number((e.target as HTMLInputElement).value);
        fpct.textContent = `${v}%`;
        live({ fillOpacity: v / 100 });
      },
      onchange: (e: Event) => set({ fillOpacity: Number((e.target as HTMLInputElement).value) / 100 }) });
    kids.push(el('span', { class: 'pop pfo', title: `Fill opacity ${fo}% – 100 % solid, 0 % see-through (outline stays)` }, el('span', { class: 'plbl', html: ICONS.fillDrop }), fr, fpct));
  }
  if (FILLABLE_TYPES.includes(type) && type !== 'highlight') {
    kids.push(el('select', { class: 'ps', title: 'Blend mode – Multiply keeps the drawing under a shade dark and readable', onchange: (e: Event) => {
      const v = (e.target as HTMLSelectElement).value;
      set({ blend: v === 'multiply' ? 'multiply' : undefined });
    } },
      el('option', { value: 'normal', selected: style.blend !== 'multiply' }, 'Normal'),
      el('option', { value: 'multiply', selected: style.blend === 'multiply' }, 'Multiply')));
  }
  if (type !== 'note' && type !== 'typewriter') {
    kids.push(el('select', { class: 'ps', title: 'Line width (pt)', onchange: (e: Event) => set({ width: Number((e.target as HTMLSelectElement).value) }) },
      ...[0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8].map((w) => el('option', { value: w, selected: Math.abs(style.width - w) < 1e-6 }, `${w} pt`))));
  }
  if (!['note', 'typewriter', 'stamp', 'highlight', 'ink'].includes(type)) {
    kids.push(el('select', { class: 'ps', title: 'Line style', onchange: (e: Event) => set({ line: (e.target as HTMLSelectElement).value as MarkupStyle['line'] }) },
      el('option', { value: 'solid', selected: style.line === 'solid' }, '───'),
      el('option', { value: 'dashed', selected: style.line === 'dashed' }, '- - -'),
      ['polygon', 'cloud', 'area'].includes(type) ? el('option', { value: 'cloud', selected: style.line === 'cloud' }, '☁') : null));
  }
  if (['line', 'arrow', 'polyline', 'callout', 'distance', 'perimeter'].includes(type)) {
    const glyph: Record<string, string> = { None: '—', OpenArrow: '>', ClosedArrow: '▶', Circle: '○', Square: '□', Diamond: '◇', Butt: '|', Slash: '/' };
    const endSel = (key: 'arrowStart' | 'arrowEnd', title: string) =>
      el('select', { class: 'ps narrow', title, onchange: (e: Event) => set({ [key]: (e.target as HTMLSelectElement).value } as Partial<MarkupStyle>) },
        ...LINE_ENDS.map((le) => el('option', { value: le, selected: style[key] === le }, glyph[le])));
    kids.push(endSel('arrowStart', 'Start'));
    if (type !== 'callout') kids.push(endSel('arrowEnd', 'End'));
  }
  if (isText) {
    kids.push(colour(style.textColor, 'Text colour', (v) => set({ textColor: v })));
    kids.push(el('select', { class: 'ps', title: 'Font size (pt)', onchange: (e: Event) => set({ fontSize: Number((e.target as HTMLSelectElement).value) }) },
      ...[6, 7, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48].map((s) => el('option', { value: s, selected: style.fontSize === s }, `${s}`))));
  }
  if (type === 'stamp' && tool) kids.push(el('span', { class: 'pstamp', style: `color:${stampColour(MK.prefs.stamp)}` }, MK.prefs.stamp));
  const shadeTool = tool === 'area' && shadeMode();
  const defName = shadeTool ? 'Shade' : TOOL_NAMES[type];
  kids.push(el('button', { class: 'pb', html: ICONS.pin, title: `Set as default for ${defName}`, onclick: () => {
    if (shadeTool) MK.prefs.shadeStyle = { ...style };
    else MK.prefs.defaults[type] = { ...style };
    savePrefs();
    toast(`Default style for ${defName} saved`);
  } }));
  if (!tool && sel.length) {
    kids.push(el('button', {
      class: 'pb' + (MK.painter ? ' on' : ''),
      html: ICONS.painter,
      title: MK.painter ? 'Format painter on – click markups to give them this formatting (Esc ends)' : 'Format painter: copy this formatting, then click other markups (Ctrl+Alt+C copies, Ctrl+Alt+V applies to the selection)',
      'aria-pressed': String(MK.painter),
      onclick: () => setPainter(!MK.painter),
    }));
    if (MK.styleClip && !MK.painter) {
      kids.push(el('button', { class: 'pb', html: ICONS.pasteFormat, title: `Apply copied formatting to the ${sel.length > 1 ? `${sel.length} selected markups` : 'selected markup'} (Ctrl+Alt+V)`, onclick: () => {
        const n = pasteFormat(sel.map((m) => m.id));
        if (n) toast(`Formatting applied to ${n} markup${n > 1 ? 's' : ''}`);
      } }));
    }
  }
  if (!tool && sel.length === 1) {
    const m = sel[0];
    kids.push(el('button', { class: 'pb issue' + (m.issue ? ' on' : ''), html: ICONS.issues, title: m.issue ? `${m.issue.id} – open in the issue register` : 'Make this markup an issue (I)', onclick: () => actions.makeIssue() }));
  }
  props.replaceChildren(...kids);
}

/** Opens the drop-down list of stamps (used by the Stamp key path). */
export function openStampMenu(): void {
  stampMenu(stampBtn);
}

void S;
