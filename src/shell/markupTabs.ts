// The markup side of the ribbon: the Comment and Review tabs, and the contextual "Commenting
// Tools" tabs (Format, Arrange) that show while a markup tool is armed or markups are selected.
// Format is the former properties bar, laid out as ribbon groups; Arrange is new and works on the
// pure functions of markup/arrange.ts. Every edit is one undo step.
import { diffActive, toggleDiff } from '../diff.ts';
import { toggleLens } from '../lens.ts';
import { alignTo, distribute, flip, reorder, rotate, sameSize, setBox, unionBox, type Edge } from '../markup/arrange.ts';
import { fillAlphaOf } from '../markup/appearance.ts';
import { exportMarkups, importMarkups } from '../markup/io.ts';
import { pinsToStickyNotes } from '../markup/pins.ts';
import { BORDER_STYLES, FILLABLE_TYPES, LINE_ENDS, TEXT_TYPES, TOOL_NAMES, bbox, type LineEnd, type Markup, type MarkupStyle, type MarkupType } from '../markup/model.ts';
import { gotoMarkup } from '../markup/nav.ts';
import {
  MK, adaptStyle, beginEdit, copyFormat, copySelected, heat, deleteMarkups, deleteStylePreset, editMarkups, levelLocked, markupsChanged, mmPerStackPx, onMarkups, paste, pushUndo,
  savePrefs, saveStylePreset, selectedMarkups, setAreaMode, setPainter, shadeMode, sheetAt, styleFor, stylePresets, touched, type StylePreset,
} from '../markup/store.ts';
import { colourPopup } from './colour.ts';
import { S, emit, store, toast } from '../state.ts';
import { icon } from './icons.ts';
import { big, closeMenu, col, el, group, live, mini, popup, small } from './kit.ts';
import { activeRibbonTab, addTab, paneOn, schedule, showRibbonTab, togglePane } from './shell.ts';
import { stampBtn, tool, toolsGroup } from './tabs.ts';

export interface MarkupTabActions {
  /** makes the selected markup an issue, or opens it in the issue register */
  makeIssue(): void;
  /** opens the Properties pane for the selection */
  properties(): void;
}

const CTX = 'Commenting Tools';
const armed = (): MarkupType | null => (MK.tool && MK.tool !== 'eraser' && MK.tool !== 'calibrate' ? (MK.tool as MarkupType) : null);

// ---------------------------------------------------------------- Format
/** Shape Style presets (design-spec.md §2.5). */
const PRESETS: { name: string; fill: string; stroke: string }[] = [
  { name: 'Red', fill: '#ef5350', stroke: '#c62828' },
  { name: 'Purple', fill: '#ab47bc', stroke: '#6a1b9a' },
  { name: 'Indigo', fill: '#5c6bc0', stroke: '#283593' },
  { name: 'Blue', fill: '#42a5f5', stroke: '#1565c0' },
  { name: 'Green', fill: '#66bb6a', stroke: '#2e7d32' },
  { name: 'Yellow', fill: '#ffee58', stroke: '#f9a825' },
];
/** outline-only styles beyond the six colours */
const STROKE_ONLY: { name: string; stroke: string }[] = [{ name: 'Black', stroke: '#000000' }];
const pentagon = (fill: string | null, stroke: string, size = 18) =>
  `<svg viewBox="0 0 20 20" width="${size}" height="${size}"><path d="M10 2l8 6-3 10H5L2 8z" fill="${fill ?? 'none'}" fill-opacity="0.7" stroke="${stroke}" stroke-width="1.6" stroke-linejoin="round"/></svg>`;

/** Large colour button: the square shows the colour; the drop-down (colour.ts) has the palette, RGB / hex, the screen picker and No Color. */
function colourBtn(label: string, value: string | null, pick: (v: string | null) => void, o: { none?: boolean; outline?: boolean; preview?: (v: string | null) => void } = {}): HTMLElement {
  const sq = el('span', { class: 'csq' + (value ? '' : ' none') + (o.outline ? ' outline' : ''), style: value ? `--c:${value}` : null });
  const b: HTMLButtonElement = el('button', { type: 'button', class: 'rb big', title: `${label}${value ? ` ${value}` : ': none'}`, 'aria-label': label, 'aria-haspopup': 'dialog',
    onclick: () => colourPopup(b, value, pick, { none: o.none, preview: o.preview }) }, sq, el('span', { class: 'lb' }, label), el('span', { class: 'ct', html: icon('caret') }));
  return b;
}

/**
 * Saved presets (kept in this browser, store.ts): a click applies one to the selection or the armed tool,
 * ✕ deletes it, and the box at the foot saves the style showing now under a name.
 */
function presetPopup(anchor: HTMLElement, type: MarkupType, style: MarkupStyle, apply: (p: StylePreset) => void): void {
  const name: HTMLInputElement = el('input', { type: 'text', class: 'pname', maxLength: 40, placeholder: 'Name of the new preset', 'aria-label': 'Preset name' });
  const save = () => {
    const n = name.value.trim();
    if (!n) return name.focus();
    const had = stylePresets().some((p) => p.name.toLowerCase() === n.toLowerCase());
    saveStylePreset(n, type, style);
    closeMenu();
    toast(had ? `Preset “${n}” replaced` : `Preset “${n}” saved in this browser`);
  };
  const list = stylePresets();
  const row = (p: StylePreset) => el('div', { class: 'prow' },
    el('button', { type: 'button', class: 'papply', title: `Apply “${p.name}” (saved from a ${TOOL_NAMES[p.type]})`, onclick: () => { closeMenu(); apply(p); } },
      el('span', { class: 'pico', html: pentagon(p.style.fill, p.style.stroke, 16) }), el('span', { class: 'ml' }, p.name), el('span', { class: 'mk' }, TOOL_NAMES[p.type])),
    el('button', { type: 'button', class: 'pdel', title: `Delete “${p.name}”`, 'aria-label': `Delete ${p.name}`, onclick: () => { deleteStylePreset(p.name); presetPopup(anchor, type, style, apply); } }, '✕'));
  const m = el('div', { class: 'cpop ppop', role: 'dialog', 'aria-label': 'Style presets' },
    el('div', { class: 'chead' }, 'Saved presets'),
    list.length ? el('div', { class: 'plist' }, ...list.map(row)) : el('div', { class: 'pnone' }, 'None yet. Set the style you want, then save it below.'),
    el('div', { class: 'chead' }, 'Save this style'),
    el('div', { class: 'ccustom' }, name, el('button', { type: 'button', class: 'cbtn strong', onclick: save }, 'Save')));
  m.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return;
    e.stopPropagation();
    if (e.key === 'Enter' && e.target === name) save();
  });
  popup(anchor, m);
}

function presetBtn(type: MarkupType, style: MarkupStyle, apply: (p: StylePreset) => void): HTMLElement {
  const b: HTMLElement = small('swatch-book', 'Presets', () => presetPopup(b, type, style, apply), { fam: 'note', tip: 'Saved style presets: apply one, or save this style under a name. Kept in this browser' });
  b.append(el('span', { class: 'ct', html: icon('caret') }));
  return b;
}

/** A drawn sample of a line: its width in points, its dashes, or a cloudy edge. */
function lineSample(o: { width?: number; dash?: number[]; cloud?: number }): string {
  const w = Math.max(0.5, Math.min(11, o.width ?? 1.4));
  if (o.cloud) {
    const r = o.cloud === 2 ? 5 : 3.2;
    let d = 'M2 9';
    for (let x = 2; x + 2 * r <= 38.01; x += 2 * r) d += ` a${r} ${r} 0 0 1 ${2 * r} 0`;
    return `<svg viewBox="0 0 40 12" width="40" height="12"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>`;
  }
  return `<svg viewBox="0 0 40 12" width="40" height="12"><line x1="1" y1="6" x2="39" y2="6" stroke="currentColor" stroke-width="${o.width === 0 ? 0 : w}"${o.dash ? ` stroke-dasharray="${o.dash.join(' ')}"` : ''}/></svg>`;
}

/** A field whose drop-down shows each choice drawn (line widths, border styles), as the lists in PDF-XChange. */
function sampleField(label: string, items: { sample: string; text: string; on: boolean; pick: () => void }[], tip: string): HTMLElement {
  const cur = items.find((i) => i.on);
  const b: HTMLButtonElement = el('button', { type: 'button', class: 'rcombo sbox', 'aria-haspopup': 'menu', 'aria-label': label,
    onclick: () => {
      const m = el('div', { class: 'smenu lpop', role: 'menu' }, ...items.map((i) => el('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(i.on), class: i.on ? 'on' : '', onclick: () => { closeMenu(); i.pick(); } },
        el('span', { class: 'ls', html: i.sample }), el('span', { class: 'ml' }, i.text))));
      popup(b, m);
    } }, el('span', { class: 'ls', html: cur?.sample ?? '' }), el('span', { class: 'st' }, cur?.text ?? ''), el('span', { class: 'ct', html: icon('caret') }));
  return el('label', { class: 'rfield', title: tip }, el('span', { class: 'lb' }, label), b);
}

function field(label: string, options: [string, string][], value: string, set: (v: string) => void, tip?: string): HTMLElement {
  const s: HTMLSelectElement = el('select', { class: 'rcombo', onchange: () => { set(s.value); s.blur(); } }, ...options.map(([v, t]) => el('option', { value: v, selected: v === value }, t)));
  return el('label', { class: 'rfield', title: tip ?? label }, el('span', { class: 'lb' }, label), s);
}

let fmtSig = '';
function formatGroups(a: MarkupTabActions): Node[] {
  const sel = selectedMarkups();
  // A selection comes first: the shape just drawn stays selected while its tool is armed, and the tab is about it.
  const toolType = sel.length ? null : armed();
  const style: MarkupStyle | null = toolType ? MK.toolStyle : sel[0]?.style ?? null;
  const type: MarkupType | null = toolType ?? sel[0]?.type ?? null;
  if (!style || !type) return [];
  const ids = sel.map((m) => m.id);
  // ... and the armed tool follows what is changed on its own shapes, so the next one is drawn the same way
  const drawn = armed() === 'area' && shadeMode() ? 'polygon' : armed();
  const follow = () => (!toolType && drawn && MK.toolStyle && sel.every((m) => m.type === drawn) ? MK.toolStyle : null);
  const set = (patch: Partial<MarkupStyle>) => {
    if (toolType && MK.toolStyle) {
      Object.assign(MK.toolStyle, patch);
      fmtSig = '';
      markupsChanged();
    } else {
      const t = follow();
      if (t) Object.assign(t, patch);
      editMarkups(ids, (m) => Object.assign(m.style, patch));
    }
  };
  /** preview while a slider is dragged; committed (one undo step) when it is released */
  const preview = (patch: Partial<MarkupStyle>) => {
    if (toolType && MK.toolStyle) Object.assign(MK.toolStyle, patch);
    else {
      for (const m of sel) Object.assign(m.style, patch);
      heat(ids); // drawn live while they change (the markup pictures are rebuilt once this settles)
    }
    emit('render');
  };
  const applyPreset = (p: StylePreset) => {
    if (toolType && MK.toolStyle) {
      MK.toolStyle = adaptStyle(toolType === 'area' && shadeMode() ? 'polygon' : toolType, MK.toolStyle, p.style);
      fmtSig = '';
      markupsChanged();
    } else {
      const t = follow();
      if (t && drawn) MK.toolStyle = adaptStyle(drawn as MarkupType, t, p.style);
      editMarkups(ids, (m) => { m.style = adaptStyle(m.type, m.style, p.style); });
    }
    toast(`Preset “${p.name}” applied`);
  };
  const range = (label: string, ic: string, value: number, min: number, key: 'opacity' | 'fillOpacity', tip: string) => {
    const out = el('output', null, `${value}%`);
    const input: HTMLInputElement = el('input', { type: 'range', min, max: 100, value, 'aria-label': label,
      oninput: () => { out.textContent = `${input.value}%`; preview({ [key]: Number(input.value) / 100 }); },
      onchange: () => { set({ [key]: Number(input.value) / 100 }); input.blur(); } });
    return el('label', { class: 'rslider', title: tip }, el('span', { html: icon(ic, 'nav') }).firstElementChild, el('span', { class: 'lb' }, label), input, out);
  };
  const fillable = FILLABLE_TYPES.includes(type);
  const isText = TEXT_TYPES.includes(type);
  const out: Node[] = [];

  if (!['note', 'typewriter', 'stamp', 'highlight'].includes(type)) {
    const sw = (p: (typeof PRESETS)[number], filled: boolean) => {
      const name = filled ? p.name : `${p.name} Stroke`;
      return el('button', { type: 'button', class: 'rb mini gal', title: name, 'aria-label': name, html: pentagon(filled ? p.fill : null, filled ? p.stroke : p.fill),
        onclick: () => set(filled ? { stroke: p.stroke, fill: p.fill, fillMode: 'solid', ...(type === 'area' ? { textColor: p.stroke } : {}) } : { stroke: p.fill, ...(fillable ? { fill: null } : {}) }) });
    };
    // the whole gallery with names, as a drop-down (the ribbon shows the twelve colours)
    const all: { name: string; html: string; run: () => void }[] = [
      ...(fillable ? PRESETS.map((p) => ({ name: p.name, html: pentagon(p.fill, p.stroke, 30), run: () => set({ stroke: p.stroke, fill: p.fill, fillMode: 'solid' as const, ...(type === 'area' ? { textColor: p.stroke } : {}) }) })) : []),
      ...[...PRESETS.map((p) => ({ name: p.name, stroke: p.fill })), ...STROKE_ONLY].map((p) => ({ name: `${p.name} Stroke`, html: pentagon(null, p.stroke, 30), run: () => set({ stroke: p.stroke, ...(fillable ? { fill: null } : {}) }) })),
    ];
    const more: HTMLButtonElement = el('button', { type: 'button', class: 'rb mini galmore', title: 'All shape styles, with their names', 'aria-label': 'All shape styles', 'aria-haspopup': 'menu', html: icon('caret'),
      onclick: () => popup(more, el('div', { class: 'cpop galpop', role: 'menu', 'aria-label': 'Shape styles' }, ...all.map((s) => el('button', { type: 'button', class: 'galtile', onclick: () => { closeMenu(); s.run(); } }, el('span', { html: s.html }), el('span', { class: 'lb' }, s.name))))) });
    out.push(group('Shape Style', el('div', { class: 'rgal' }, ...(fillable ? PRESETS.map((p) => sw(p, true)) : []), ...PRESETS.map((p) => sw(p, false))), more));
  }

  const colours: Node[] = [];
  if (fillable || type === 'note') colours.push(colourBtn('Fill Color', style.fill, (v) => set({ fill: v }), { none: type !== 'note', preview: (v) => preview({ fill: v }) }));
  if (type !== 'note' && type !== 'highlight') colours.push(colourBtn(type === 'stamp' ? 'Stamp Color' : 'Stroke Color', style.stroke, (v) => v && set(type === 'stamp' ? { stroke: v, textColor: v } : { stroke: v }), { outline: true, preview: (v) => v && preview(type === 'stamp' ? { stroke: v, textColor: v } : { stroke: v }) }));
  if (isText) colours.push(colourBtn('Text Color', style.textColor, (v) => v && set({ textColor: v }), { preview: (v) => v && preview({ textColor: v }) }));
  const lines: Node[] = [];
  if (type !== 'note' && type !== 'typewriter' && type !== 'highlight') {
    const widths = [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 10, 12];
    const cur = widths.find((w) => Math.abs(style.width - w) < 1e-6);
    lines.push(sampleField('Width', [...(cur == null ? [style.width] : []), ...widths].map((w) => ({ sample: lineSample({ width: w }), text: `${w} pt`, on: Math.abs(style.width - w) < 1e-6, pick: () => set({ width: w }) })), 'Line width in points on the printed sheet'));
  }
  if (!['note', 'typewriter', 'stamp', 'highlight', 'ink'].includes(type)) {
    const cloudy = ['polygon', 'cloud', 'area'].includes(type);
    const same = (b: (typeof BORDER_STYLES)[number]) => b.line === style.line && (b.line !== 'dashed' || (style.dash ?? [3, 3]).join() === b.dash!.join()) && (b.line !== 'cloud' || (style.cloud ?? 1) === (b.cloud ?? 1));
    lines.push(sampleField('Border', BORDER_STYLES.filter((b) => cloudy || b.line !== 'cloud').map((b) => ({
      sample: lineSample({ dash: b.dash, cloud: b.line === 'cloud' ? b.cloud ?? 1 : undefined }), text: b.name, on: same(b),
      pick: () => set({ line: b.line, dash: b.dash ? [...b.dash] : undefined, cloud: b.cloud }),
    })), 'Border style: solid, a dash pattern (in line widths), or a cloudy edge'));
  }
  if (fillable && type !== 'highlight') {
    lines.push(field('Blend', [['normal', 'Normal'], ['multiply', 'Multiply']], style.blend === 'multiply' ? 'multiply' : 'normal', (v) => set({ blend: v === 'multiply' ? 'multiply' : undefined }), 'Blend mode: Multiply keeps the drawing under a fill dark and readable'));
  }
  const fills: Node[] = [range('Opacity', 'droplet', Math.round(style.opacity * 100), 5, 'opacity', 'Opacity of the whole markup')];
  if (fillable && type !== 'highlight' && style.fill) {
    fills.push(range('Fill', 'fillDrop', Math.round(fillAlphaOf({ type, style }) * 100), 0, 'fillOpacity', 'Fill opacity: 100 % solid, 0 % see-through (the outline stays)'));
  }
  if (fillable && type !== 'note' && type !== 'highlight') {
    fills.push(small('weights', 'Hatched Fill', () => set({ fillMode: style.fillMode === 'hatch' ? 'solid' : 'hatch', fill: style.fill ?? style.stroke }), { cls: style.fillMode === 'hatch' ? 'on' : '' }));
  }
  out.push(group('Appearance', ...colours, col(...lines), col(...fills)));

  if (['line', 'arrow', 'polyline', 'callout', 'distance', 'perimeter'].includes(type)) {
    const names: Record<LineEnd, string> = { None: '— None', OpenArrow: '> Open', ClosedArrow: '▶ Closed', Circle: '○ Circle', Square: '□ Square', Diamond: '◇ Diamond', Butt: '| Butt', Slash: '/ Slash' };
    const ends = LINE_ENDS.map((le) => [le, names[le]] as [string, string]);
    out.push(group('Line Ending', col(
      field('Start', ends, style.arrowStart, (v) => set({ arrowStart: v as LineEnd })),
      type !== 'callout' ? field('End', ends, style.arrowEnd, (v) => set({ arrowEnd: v as LineEnd })) : null)));
  }
  if (isText) {
    const sizes = [6, 7, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48];
    out.push(group('Text', col(field('Size', sizes.map((s) => [String(s), `${s} pt`] as [string, string]), String(style.fontSize), (v) => set({ fontSize: Number(v) }), 'Font size in points'))));
  }

  // Area: measured (m² label) or a plain shade that only marks out an area. A selected area / polygon converts.
  const areaSel = sel.filter((m) => m.type === 'area' || m.type === 'polygon');
  if (toolType === 'area' || (!toolType && areaSel.length && areaSel.length === sel.length)) {
    const measuring = toolType ? !shadeMode() : areaSel.every((m) => m.type === 'area');
    out.push(group('Area', big('measureOn', 'Measure m²', () => {
      if (toolType) return setAreaMode(measuring ? 'shade' : 'measure');
      editMarkups(areaSel.map((m) => m.id), (m) => {
        const fromName = m.subject === TOOL_NAMES.area || m.subject === TOOL_NAMES.polygon || m.subject === 'Shade' || !m.subject;
        m.type = measuring ? 'polygon' : 'area';
        if (!measuring) m.style.textColor = m.style.stroke;
        if (fromName) m.subject = measuring ? 'Shade' : TOOL_NAMES.area;
      });
    }, { cls: measuring ? 'on' : '', tip: measuring ? 'Measuring the area (m²) – click for a plain shade' : 'Shade only – click to measure the area (m²)' })));
  }

  const shadeTool = toolType === 'area' && shadeMode();
  const defName = shadeTool ? 'Shade' : TOOL_NAMES[type];
  // Style Tools: one menu, as in PDF-XChange (copy / apply a style, the defaults), with the saved presets and
  // the painter beside it
  const saveDefault = () => {
    if (shadeTool) MK.prefs.shadeStyle = { ...style };
    else MK.prefs.defaults[type] = { ...style };
    savePrefs();
    toast(`Default style for ${defName} saved`);
  };
  /** applies a style, or the named part of it, to the selection (one undo step) or to the armed tool */
  const applyStyle = (src: MarkupStyle, keys: (keyof MarkupStyle)[] | null, what: string) => {
    const part = (own: MarkupStyle): MarkupStyle => (keys ? ({ ...own, ...Object.fromEntries(keys.map((k) => [k, src[k]])) } as MarkupStyle) : src);
    if (toolType && MK.toolStyle) {
      MK.toolStyle = adaptStyle(shadeTool ? 'polygon' : toolType, MK.toolStyle, part(MK.toolStyle));
      fmtSig = '';
      markupsChanged();
    } else editMarkups(ids, (m) => { m.style = adaptStyle(m.type, m.style, part(m.style)); });
    toast(what);
  };
  const LOOK: (keyof MarkupStyle)[] = ['stroke', 'fill', 'fillMode', 'opacity', 'fillOpacity', 'blend', 'width', 'line', 'dash', 'cloud'];
  const TEXT: (keyof MarkupStyle)[] = ['fontSize', 'textColor'];
  const clip = MK.styleClip;
  const tools: HTMLElement = big('swatch-book', 'Style Tools', null, { menu: () => [
    { label: 'Copy Style', icon: 'paintbrush', fam: 'note', key: 'Ctrl+Alt+C', disabled: !!toolType || !sel.length, run: () => { if (copyFormat()) { toast('Style copied'); markupsChanged(); } } },
    { label: 'Apply Copied Style', icon: 'pasteFormat', key: 'Ctrl+Alt+V', disabled: !clip, run: () => { if (clip) applyStyle(clip, null, 'Copied style applied'); } },
    null,
    { label: 'Apply Copied Appearance', disabled: !clip, run: () => { if (clip) applyStyle(clip, LOOK, 'Copied colours, width and border applied'); } },
    { label: 'Apply Copied Text Style', disabled: !clip || !isText, run: () => { if (clip) applyStyle(clip, TEXT, 'Copied text size and colour applied'); } },
    null,
    { label: 'Make Current Properties Default', icon: 'pin', fam: 'note', run: saveDefault },
    { label: 'Apply Default Properties', run: () => applyStyle(shadeTool && MK.prefs.shadeStyle ? MK.prefs.shadeStyle : styleFor(type), null, `Default ${defName} style applied`) },
  ], fam: 'note', tip: 'Copy a style and apply it elsewhere; make this style the default for new markups, or go back to the default' });
  out.push(group('Style Tools', tools, col(
    presetBtn(type, style, applyPreset),
    !toolType && sel.length ? small('paintbrush', 'Format Painter', () => setPainter(!MK.painter), { fam: 'note', cls: MK.painter ? 'on' : '', tip: 'Copy this formatting, then click other markups (Esc ends). Ctrl+Alt+C copies, Ctrl+Alt+V applies' }) : null)));

  if (!toolType && sel.length) {
    // "Layer" in PDF-XChange; here a markup belongs to one level of the stack
    const level = sel.every((m) => m.level === sel[0].level) ? sel[0].level : '';
    out.push(group('Level', col(field('Level', [...(level ? [] : [['', '(mixed)'] as [string, string]]), ...S.levels.map((l) => [l, l] as [string, string]).reverse()], level, (v) => {
      if (!v) return;
      if ([v, ...sel.map((m) => m.level)].some(levelLocked)) return toast('That level is locked');
      editMarkups(ids, (m) => {
        const b = bbox(m);
        m.level = v;
        m.sheet = sheetAt(v, [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2])?.id;
      });
      toast(`Moved to ${v}`);
    }, 'The level this markup belongs to. It stays at the same place on the plan'))));
    out.push(group('Properties',
      sel.length === 1 ? big('issues', sel[0].issue ? sel[0].issue.id : 'Make Issue', a.makeIssue, { cls: sel[0].issue ? 'on' : '', key: 'I', tip: sel[0].issue ? 'Open in the issue register' : 'Make this markup an issue' }) : null,
      big('sliders-horizontal', 'Properties', a.properties, { fam: 'nav', key: 'Shift+P', tip: 'Properties pane: geometry, style, author, dates' })));
  }
  return out;
}

// ---------------------------------------------------------------- Arrange
type Unit = 'pt' | 'mm';
let unit: Unit = 'pt';
/** stack px per display unit: points on the printed sheet, or millimetres on site at the sheet's scale */
function unitPx(ms: Markup[]): number {
  if (unit === 'mm') {
    const k = mmPerStackPx(ms[0]?.sheet);
    if (k > 0) return 1 / k;
  }
  return S.project.dpi / 72;
}

/** Runs a group operation on the selection as one undo step. */
function arrange(fn: (ms: Markup[]) => void, min = 1): void {
  const ms = selectedMarkups();
  if (ms.length < min) return;
  const locked = ms.find((m) => levelLocked(m.level));
  if (locked) return toast(`${locked.level} is locked`);
  let done = false;
  editMarkups(ms.map((m) => m.id), () => {
    if (!done) fn(ms);
    done = true;
  });
}
function zOrder(how: Parameters<typeof reorder>[2]): void {
  if (!MK.selected.length) return;
  pushUndo(beginEdit([]));
  MK.list = reorder(MK.list, MK.selected, how);
  touched();
}

function transformFields(): HTMLElement {
  const num = (label: string, k: 0 | 1 | 2 | 3, tip: string) => {
    const input: HTMLInputElement = el('input', { type: 'number', class: 'rnum', step: 'any', 'aria-label': tip, title: tip,
      onchange: () => {
        const v = Number(input.value);
        const ms = selectedMarkups();
        if (input.value === '' || !Number.isFinite(v) || !ms.length) return;
        const b = unionBox(ms);
        const px = unitPx(ms);
        const to: [number, number, number, number] = [...b];
        if (k === 0) { to[0] = v * px; to[2] = to[0] + (b[2] - b[0]); }
        else if (k === 1) { to[1] = v * px; to[3] = to[1] + (b[3] - b[1]); }
        else if (k === 2) to[2] = b[0] + Math.max(0, v) * px;
        else to[3] = b[1] + Math.max(0, v) * px;
        arrange((sel) => setBox(sel, to));
        input.blur();
      } });
    live(() => {
      const ms = selectedMarkups();
      input.disabled = !ms.length;
      if (document.activeElement === input) return;
      if (!ms.length) return void (input.value = '');
      const b = unionBox(ms);
      const v = (k === 0 ? b[0] : k === 1 ? b[1] : k === 2 ? b[2] - b[0] : b[3] - b[1]) / unitPx(ms);
      const t = v.toFixed(unit === 'pt' ? 2 : 0);
      if (input.value !== t) input.value = t;
    });
    return el('label', { class: 'rfield num', title: tip }, el('span', { class: 'lb' }, label), input);
  };
  const unitBtn = small('scaling', 'pt', () => {
    unit = unit === 'pt' ? 'mm' : 'pt';
    store.set('arrangeUnit', unit);
    schedule();
  }, { text: () => (unit === 'pt' ? 'Points' : 'mm on site'), tip: 'Units: points on the printed sheet, or millimetres on site at the sheet’s scale' });
  return el('div', { class: 'rgrid2' },
    num('X', 0, 'Left edge, from the left of the reference sheet'), num('W', 2, 'Width'),
    num('Y', 1, 'Top edge, from the top of the reference sheet'), num('H', 3, 'Height'),
    unitBtn);
}

// ---------------------------------------------------------------- Review helpers
function stepComment(dir: 1 | -1): void {
  const order = (m: Markup) => S.levels.indexOf(m.level);
  const list = [...MK.list].sort((p, q) => order(q) - order(p) || (p.sheet ?? '').localeCompare(q.sheet ?? '') || p.created.localeCompare(q.created));
  if (!list.length) return toast('No comments yet');
  const i = list.findIndex((m) => m.id === MK.selected[0]);
  gotoMarkup(list[(i + dir + list.length) % list.length] ?? list[0]);
  markupsChanged();
}

const manage = (kind: typeof small) => ({
  show: kind('show', 'Show Comments', () => { MK.prefs.showAll = !MK.prefs.showAll; savePrefs(); markupsChanged(); }, { on: () => MK.prefs.showAll, tip: 'Show or hide every comment on the plan' }),
  scope: kind('levelOnly', 'This Level Only', () => { MK.prefs.scope = MK.prefs.scope === 'level' ? 'depth' : 'level'; savePrefs(); markupsChanged(); },
    { on: () => MK.prefs.scope === 'level', tip: 'On: only this level’s markups. Off: markups of the ghost levels show faded (not clickable)' }),
});

// ---------------------------------------------------------------- tabs
export function registerMarkupTabs(a: MarkupTabActions): void {
  unit = store.get<Unit>('arrangeUnit') === 'mm' ? 'mm' : 'pt';
  const shape = (t: Parameters<typeof tool>[0]) => tool(t, TOOL_NAMES[t as MarkupType] ?? 'Eraser', mini);
  const selN = () => MK.selected.length;

  addTab({
    id: 'comment',
    label: 'Comment',
    build: () => {
      const m = manage(small);
      return [
        toolsGroup(),
        group('Text', col(tool('typewriter', 'Typewriter'), tool('textbox', 'Text Box'), tool('callout', 'Callout'))),
        group('Note', col(tool('note', 'Sticky Note'), tool('highlight', 'Highlight Area'))),
        group('Drawing',
          el('div', { class: 'rgrid3' }, shape('line'), shape('ellipse'), shape('polygon'), shape('arrow'), shape('polyline'), shape('cloud'), shape('rect'), shape('ink'),
            tool('eraser', 'Eraser: deletes whole strokes or markups', mini)),
          stampBtn()),
        group('Measure',
          col(tool('distance', 'Distance'), tool('perimeter', 'Perimeter'), tool('area', 'Area')),
          col(
            tool('calibrate', 'Calibrate'),
            small('snap', 'Snap', () => { MK.prefs.snap = !MK.prefs.snap; savePrefs(); markupsChanged(); }, { on: () => MK.prefs.snap, tip: 'Snap to linework: endpoints, midpoints, intersections (Shift = orthogonal)' }),
            small('shade', 'Shade Only', () => setAreaMode(shadeMode() ? 'measure' : 'shade'), { on: shadeMode, tip: 'The Area tool draws a plain shaded polygon, without a measurement' }))),
        group('Manage Comments',
          big('message-square-text', 'Comments', () => togglePane('comments'), { fam: 'manage', on: () => paneOn('comments'), key: 'Shift+C', tip: 'Comment list: filter, reply, set status' }),
          col(
            small('file-down', 'Import', () => void importMarkups(), { fam: 'manage', tip: 'Import comments: PDF from PDF-XChange / Acrobat, XFDF, markups.json' }),
            small('file-up', 'Export', null, { fam: 'manage', menu: () => [
              { label: 'Annotated PDF – pages and bundles…', run: () => void exportMarkups('pdf') },
              { label: 'XFDF – choose sheets…', run: () => void exportMarkups('xfdf') },
              { label: 'Flattened PDF – pages and bundles…', run: () => void exportMarkups('flat') },
              null,
              { label: 'Save markups.json', run: () => void exportMarkups('json') },
              { label: 'Turn pinned comments into sticky notes', run: () => void pinsToStickyNotes() },
            ] }),
            small('files', 'Flatten', () => void exportMarkups('flat'), { fam: 'manage', tip: 'Flattened PDF copy for issue, every markup and pinned comment drawn in (the source PDF is never changed)' })),
          col(m.show, m.scope)),
      ];
    },
  });

  addTab({
    id: 'review',
    label: 'Review',
    build: () => {
      const m = manage(small);
      return [
        toolsGroup(),
        group('Comments',
          big('message-square-text', 'Comments', () => togglePane('comments'), { fam: 'manage', on: () => paneOn('comments'), key: 'Shift+C' }),
          col(
            small('chevron-up', 'Previous', () => stepComment(-1), { fam: 'nav', tip: 'Go to the previous comment: its level, zoomed to it' }),
            small('chevron-down', 'Next', () => stepComment(1), { fam: 'nav', tip: 'Go to the next comment: its level, zoomed to it' })),
          col(m.show, m.scope)),
        group('Issues',
          big('clipboard-list', 'Issue Register', () => togglePane('issues'), { fam: 'manage', on: () => paneOn('issues'), key: 'Shift+I' }),
          col(small('flag', 'Make Issue', a.makeIssue, { fam: 'bad', key: 'I', disabled: () => selN() !== 1, tip: 'Make the selected markup an issue, or open it in the register' }))),
        group('Compare Levels',
          big('git-compare', 'Compare', toggleDiff, { fam: 'nav', on: diffActive, key: 'D', tip: 'Focus level red, the other blue, identical linework dark' }),
          col(small('square-split-horizontal', 'Swipe', () => toggleLens('swipe'), { fam: 'nav', on: () => S.settings.lens === 'swipe', key: 'Y' }))),
      ];
    },
  });

  addTab({
    id: 'format',
    label: 'Format',
    ctx: CTX,
    shown: () => !!armed() || selN() > 0,
    build: () => {
      const host = el('div', { class: 'rfmt' });
      live(() => {
        const sel = selectedMarkups();
        const sig = JSON.stringify([armed(), sel.map((m) => [m.id, m.type, m.level, m.issue?.id]), sel.length ? sel[0].style : MK.toolStyle, MK.prefs.areaMode, MK.painter, !!MK.styleClip]);
        // never rebuilt under a slider that is being dragged
        if (sig === fmtSig || (host.contains(document.activeElement) && (document.activeElement as HTMLInputElement).type === 'range')) return;
        fmtSig = sig;
        host.replaceChildren(...formatGroups(a));
      });
      return [host];
    },
  });

  addTab({
    id: 'arrange',
    label: 'Arrange',
    ctx: CTX,
    shown: () => selN() > 0,
    build: () => {
      const need = (n: number) => ({ fam: 'arrange' as const, disabled: () => selN() < n });
      const al = (ic: string, label: string, edge: Edge) => small(ic, label, () => arrange((ms) => alignTo(ms, edge), 2), { ...need(2), tip: `Align ${label.toLowerCase()} edges or centres of the selection` });
      return [
        group('Alignment',
          col(al('align-start-vertical', 'Left', 'left'), al('align-center-vertical', 'Center', 'center'), al('align-end-vertical', 'Right', 'right')),
          col(al('align-start-horizontal', 'Top', 'top'), al('align-center-horizontal', 'Middle', 'middle'), al('align-end-horizontal', 'Bottom', 'bottom'))),
        group('Distribute', col(
          small('align-horizontal-space-around', 'Space H.', () => arrange((ms) => distribute(ms, 'h'), 3), { ...need(3), tip: 'Equal gaps left to right (3 or more markups)' }),
          small('align-vertical-space-around', 'Space V.', () => arrange((ms) => distribute(ms, 'v'), 3), { ...need(3), tip: 'Equal gaps top to bottom (3 or more markups)' }))),
        group('Size', col(
          small('proportions', 'Same Size', () => arrange((ms) => sameSize(ms, 'both'), 2), { ...need(2), tip: 'As the first selected markup' }),
          small('proportions', 'Same Width', () => arrange((ms) => sameSize(ms, 'w'), 2), need(2)),
          small('proportions', 'Same Height', () => arrange((ms) => sameSize(ms, 'h'), 2), need(2)))),
        group('Rotate', col(
          small('rotate-ccw', 'Rotate 90° CCW', () => arrange((ms) => ms.forEach((m) => rotate(m, 3))), { fam: 'nav' }),
          small('rotate-cw', 'Rotate 90° CW', () => arrange((ms) => ms.forEach((m) => rotate(m, 1))), { fam: 'nav' }),
          small('rotate-cw', 'Rotate 180°', () => arrange((ms) => ms.forEach((m) => rotate(m, 2))), { fam: 'nav' }))),
        group('Reflect', col(
          small('flip-horizontal', 'Horizontally', () => arrange((ms) => ms.forEach((m) => flip(m, 'h'))), { fam: 'nav' }),
          small('flip-vertical', 'Vertically', () => arrange((ms) => ms.forEach((m) => flip(m, 'v'))), { fam: 'nav' }))),
        group('Z-Order',
          col(small('arrow-up', 'Bring Forward', () => zOrder('forward'), { fam: 'arrange' }), small('bring-to-front', 'Bring to Front', () => zOrder('front'), { fam: 'arrange' })),
          col(small('arrow-down', 'Send Backward', () => zOrder('backward'), { fam: 'arrange' }), small('send-to-back', 'Send to Back', () => zOrder('back'), { fam: 'arrange' }))),
        group('Transform', transformFields(),
          big('copy', 'Duplicate', () => { if (copySelected()) paste(); }, { fam: 'arrange', tip: 'A copy on the level in focus (Ctrl+C, Ctrl+V)' }),
          big('trash-2', 'Delete', () => deleteMarkups([...MK.selected]), { fam: 'bad', key: 'Del' })),
      ];
    },
  });

  // Selecting a markup (no tool armed) brings up its Format tab, as the properties bar used to appear;
  // deselecting returns to the tab that was open (the shell does that when a contextual tab goes away).
  let had = false;
  onMarkups(() => {
    const has = selN() > 0;
    const cur = activeRibbonTab();
    if (has && !had && !armed() && cur !== 'format' && cur !== 'arrange') showRibbonTab('format');
    had = has;
  });
}
