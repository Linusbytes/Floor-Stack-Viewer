// Colours of the Format tab, as in PDF-XChange:
//  - the drop-down under a colour button: No Color, the standard colours, the colours used lately, More Colors…
//  - More Colors: a window with the colour field and hue strip, sliders in several scales (HSV, RGB, Gray,
//    HSL, Lab; any of them can be shown together), hex, a picker that takes a colour from anywhere on the
//    screen, and custom colours kept in this browser. The markup shows the colour while it is being
//    adjusted; OK keeps it (one undo step), Cancel puts the old one back. The window can be dragged by its
//    title and turns see-through when the pointer leaves it, so the drawing under it stays in view.
import { icon } from './icons.ts';
import { closeMenu, el, popup } from './kit.ts';

/** Standard colours (the 8 x 5 grid of PDF-XChange's colour drop-down). */
const STANDARD = [
  '#000000', '#993300', '#003333', '#003300', '#000066', '#000080', '#4b0082', '#333333',
  '#800000', '#ff6600', '#808000', '#008000', '#339999', '#0000ff', '#666699', '#666666',
  '#ff0000', '#ff9933', '#33cc33', '#339966', '#66ffcc', '#6699cc', '#800080', '#808080',
  '#ffb6c1', '#ffcc00', '#ffff00', '#00ff00', '#33cccc', '#ccffff', '#4d0a4d', '#b3b3b3',
  '#ffe4e1', '#d2b48c', '#ffffe0', '#98fb98', '#afeeee', '#607d8b', '#e6e6fa', '#ffffff',
];

type Rgb = [number, number, number];
const clamp = (n: number, hi = 255) => Math.max(0, Math.min(hi, Math.round(Number.isFinite(n) ? n : 0)));
export const rgbToHex = (c: Rgb) => '#' + c.map((n) => clamp(n).toString(16).padStart(2, '0')).join('');
/** "#rrggbb", "rrggbb", "#rgb" or "rgb(r, g, b)" as red, green, blue; null if it is none of them. */
export function parseColour(text: string): Rgb | null {
  const t = text.trim();
  const f = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(t);
  if (f) return [clamp(+f[1]), clamp(+f[2]), clamp(+f[3])];
  let h = t.replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.replace(/./g, (c) => c + c);
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}

// ---------------------------------------------------------------- colour scales
/** hue 0..360, saturation and value 0..100 */
export function rgbToHsv([r, g, b]: Rgb): [number, number, number] {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, mx ? (d / mx) * 100 : 0, (mx / 255) * 100];
}
export function hsvToRgb([h, s, v]: [number, number, number]): Rgb {
  const c = (v / 100) * (s / 100);
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v / 100 - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [clamp((r + m) * 255), clamp((g + m) * 255), clamp((b + m) * 255)];
}
/** hue 0..360, saturation and lightness 0..100 */
export function rgbToHsl(c: Rgb): [number, number, number] {
  const [h] = rgbToHsv(c);
  const mx = Math.max(...c) / 255;
  const mn = Math.min(...c) / 255;
  const l = (mx + mn) / 2;
  const d = mx - mn;
  return [h, d ? (d / (1 - Math.abs(2 * l - 1))) * 100 : 0, l * 100];
}
export function hslToRgb([h, s, l]: [number, number, number]): Rgb {
  const c = (1 - Math.abs((2 * l) / 100 - 1)) * (s / 100);
  const v = l / 100 + c / 2;
  return hsvToRgb([h, v ? (c / v) * 100 : 0, v * 100]);
}
const lin = (u: number) => ((u /= 255) <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4);
const gam = (u: number) => 255 * (u <= 0.0031308 ? 12.92 * u : 1.055 * u ** (1 / 2.4) - 0.055);
/** CIE L*a*b* (D65): L 0..100, a and b about -128..127 */
export function rgbToLab([r, g, b]: Rgb): [number, number, number] {
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047);
  const y = f(0.2126729 * R + 0.7151522 * G + 0.072175 * B);
  const z = f((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
export function labToRgb([L, a, b]: [number, number, number]): Rgb {
  const y = (L + 16) / 116;
  const x = a / 500 + y;
  const z = y - b / 200;
  const g = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  const [X, Y, Z] = [g(x) * 0.95047, g(y), g(z) * 1.08883];
  return [clamp(gam(3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z)), clamp(gam(-0.969266 * X + 1.8760108 * Y + 0.041556 * Z)), clamp(gam(0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z))];
}
const greyOf = ([r, g, b]: Rgb) => Math.round(0.299 * r + 0.587 * g + 0.114 * b);

// ---------------------------------------------------------------- kept in this browser, shared by every project
const RECENT_KEY = 'floor-stack-viewer/recentColours';
const CUSTOM_KEY = 'floor-stack-viewer/customColours';
const SCALES_KEY = 'floor-stack-viewer/colourScales';
function kept(key: string, max: number): string[] {
  try {
    const j = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(j) ? j.filter((c) => typeof c === 'string' && /^#[0-9a-f]{6}$/.test(c)).slice(0, max) : [];
  } catch {
    return [];
  }
}
function keep(key: string, list: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch { /* storage blocked: nothing is remembered */ }
}
const remember = (c: string) => keep(RECENT_KEY, [c, ...kept(RECENT_KEY, 8).filter((x) => x !== c)].slice(0, 8));

export interface ColourOpts {
  /** No Color is offered */
  none?: boolean;
  /** shows a colour on the markup while it is being adjusted (no undo step); null = No Color */
  preview?: (v: string | null) => void;
}

/** Opens the colour drop-down under `anchor`. `pick` gets "#rrggbb", or null for No Color (offered with `none`). */
export function colourPopup(anchor: HTMLElement, value: string | null, pick: (v: string | null) => void, o: ColourOpts = {}): void {
  const cur = value?.toLowerCase() ?? null;
  const commit = (c: string | null) => {
    closeMenu();
    if (c) remember(c);
    pick(c);
  };
  const sw = (c: string) => el('button', { type: 'button', class: 'csw' + (c === cur ? ' on' : ''), style: `--c:${c}`, title: c, 'aria-label': c, onclick: () => commit(c) });
  const used = kept(RECENT_KEY, 8);
  const custom = kept(CUSTOM_KEY, 16);
  const m = el('div', { class: 'cpop', role: 'dialog', 'aria-label': 'Colour' },
    o.none ? el('button', { type: 'button', class: 'cline' + (cur ? '' : ' on'), onclick: () => commit(null) }, el('span', { class: 'csq none' }), 'None') : null,
    el('div', { class: 'chead' }, 'Standard Colors'),
    el('div', { class: 'cgrid' }, ...STANDARD.map(sw)),
    used.length ? el('div', { class: 'chead' }, 'Recent') : null,
    used.length ? el('div', { class: 'cgrid' }, ...used.map(sw)) : null,
    custom.length ? el('div', { class: 'chead' }, 'Custom') : null,
    custom.length ? el('div', { class: 'cgrid' }, ...custom.map(sw)) : null,
    el('button', { type: 'button', class: 'cline', onclick: () => { closeMenu(); moreColours(anchor, cur, pick, o); } }, el('span', { class: 'cwheel' }), 'More Colors…'));
  m.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') e.stopPropagation();
  });
  popup(anchor, m);
}

// ---------------------------------------------------------------- More Colors
type Scale = 'HSV' | 'RGB' | 'Gray' | 'HSL' | 'Lab';
const SCALES: Scale[] = ['HSV', 'RGB', 'Gray', 'HSL', 'Lab'];
function shownScales(): Scale[] {
  try {
    const j = JSON.parse(localStorage.getItem(SCALES_KEY) ?? 'null');
    const v = Array.isArray(j) ? SCALES.filter((s) => j.includes(s)) : [];
    return v.length ? v : ['HSV', 'RGB'];
  } catch {
    return ['HSV', 'RGB'];
  }
}

let dlg: HTMLElement | null = null;
let dlgEnd: (() => void) | null = null;
let dlgAt: { x: number; y: number } | null = null;

function moreColours(anchor: HTMLElement, start: string | null, pick: (v: string | null) => void, o: ColourOpts): void {
  dlgEnd?.();
  const home = anchor.getBoundingClientRect(); // now: the ribbon is rebuilt while a colour is previewed, and the button with it
  const first: Rgb = parseColour(start ?? '') ?? [255, 255, 255];
  let rgb: Rgb = [...first];
  // hue and saturation are kept as set: grey has neither, and they must not jump while a slider is dragged
  let hsv = rgbToHsv(rgb);
  let scales = shownScales();
  const FIELD = 176;

  const field: HTMLCanvasElement = el('canvas', { class: 'cfield', width: FIELD, height: FIELD, title: 'Across: saturation · up: brightness' });
  const dot = el('span', { class: 'cdot' });
  const hue: HTMLInputElement = el('input', { type: 'range', class: 'chue', min: 0, max: 359, 'aria-label': 'Hue', oninput: () => { hsv = [Number(hue.value), hsv[1], hsv[2]]; set(hsvToRgb(hsv), 'hsv'); } });
  const swNew = el('span', { class: 'csq' });
  const swOld = el('span', { class: 'csq' + (start ? '' : ' none'), style: start ? `--c:${start}` : null, title: 'The colour it had: click to go back to it', onclick: () => set([...first], null) });
  const hex: HTMLInputElement = el('input', { type: 'text', class: 'chex', maxLength: 22, spellcheck: false, 'aria-label': 'Hex colour', title: 'Hex (rrggbb) or rgb(r, g, b)' });

  // one row per channel: label, slider on a strip that shows where it leads, number
  interface Row { key: string; scale: Scale; label: string; min: number; max: number; unit: string; get: () => number; put: (v: number) => void; at: (v: number) => Rgb; range: HTMLInputElement; num: HTMLInputElement; row: HTMLElement }
  const rows: Row[] = [];
  const chan = (scale: Scale, label: string, min: number, max: number, unit: string, get: () => number, at: (v: number) => Rgb, keepHsv = false) => {
    const put = (v: number) => {
      if (keepHsv) hsv = rgbToHsvAt(scale, label, v);
      set(at(v), keepHsv ? 'hsv' : null);
    };
    const range: HTMLInputElement = el('input', { type: 'range', min, max, step: 1, class: 'cch', 'aria-label': `${scale} ${label}`, oninput: () => put(Number(range.value)) });
    const num: HTMLInputElement = el('input', { type: 'number', min, max, step: 1, class: 'cnum', 'aria-label': `${scale} ${label}, ${min} to ${max}`, oninput: () => { typing = num; put(Math.max(min, Math.min(max, Number(num.value) || 0))); typing = null; } });
    const row = el('label', { class: 'crow', 'data-scale': scale }, el('span', { class: 'lb' }, label), el('span', { class: 'ctrack' }, range), num, el('span', { class: 'cu' }, unit));
    rows.push({ key: scale + label, scale, label, min, max, unit, get, put, at, range, num, row });
  };
  const rgbToHsvAt = (_s: Scale, label: string, v: number): [number, number, number] => (label === 'H' ? [v, hsv[1], hsv[2]] : label === 'S' ? [hsv[0], v, hsv[2]] : [hsv[0], hsv[1], v]);
  chan('HSV', 'H', 0, 359, '°', () => hsv[0], (v) => hsvToRgb([v, hsv[1], hsv[2]]), true);
  chan('HSV', 'S', 0, 100, '%', () => hsv[1], (v) => hsvToRgb([hsv[0], v, hsv[2]]), true);
  chan('HSV', 'V', 0, 100, '%', () => hsv[2], (v) => hsvToRgb([hsv[0], hsv[1], v]), true);
  (['R', 'G', 'B'] as const).forEach((n, i) => chan('RGB', n, 0, 255, '', () => rgb[i], (v) => rgb.map((c, k) => (k === i ? v : c)) as Rgb));
  chan('Gray', 'K', 0, 255, '', () => greyOf(rgb), (v) => [v, v, v]);
  chan('HSL', 'H', 0, 359, '°', () => hsv[0], (v) => { const l = rgbToHsl(rgb); return hslToRgb([v, l[1], l[2]]); });
  chan('HSL', 'S', 0, 100, '%', () => rgbToHsl(rgb)[1], (v) => { const l = rgbToHsl(rgb); return hslToRgb([hsv[0], v, l[2]]); });
  chan('HSL', 'L', 0, 100, '%', () => rgbToHsl(rgb)[2], (v) => { const l = rgbToHsl(rgb); return hslToRgb([hsv[0], l[1], v]); });
  chan('Lab', 'L', 0, 100, '', () => rgbToLab(rgb)[0], (v) => { const l = rgbToLab(rgb); return labToRgb([v, l[1], l[2]]); });
  chan('Lab', 'a', -128, 127, '', () => rgbToLab(rgb)[1], (v) => { const l = rgbToLab(rgb); return labToRgb([l[0], v, l[2]]); });
  chan('Lab', 'b', -128, 127, '', () => rgbToLab(rgb)[2], (v) => { const l = rgbToLab(rgb); return labToRgb([l[0], l[1], v]); });

  let typing: HTMLInputElement | null = null;
  let fieldHue = -1;
  const paintField = () => {
    if (fieldHue === Math.round(hsv[0])) return;
    fieldHue = Math.round(hsv[0]);
    const g = field.getContext('2d')!;
    g.fillStyle = rgbToHex(hsvToRgb([hsv[0], 100, 100]));
    g.fillRect(0, 0, FIELD, FIELD);
    const white = g.createLinearGradient(0, 0, FIELD, 0);
    white.addColorStop(0, '#fff');
    white.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = white;
    g.fillRect(0, 0, FIELD, FIELD);
    const black = g.createLinearGradient(0, 0, 0, FIELD);
    black.addColorStop(0, 'rgba(0,0,0,0)');
    black.addColorStop(1, '#000');
    g.fillStyle = black;
    g.fillRect(0, 0, FIELD, FIELD);
  };
  /** the colour changed: every control follows, and the markup shows it */
  const set = (c: Rgb, from: 'hsv' | null, quiet = false) => {
    rgb = c;
    if (from !== 'hsv') {
      const n = rgbToHsv(rgb);
      // grey keeps the hue, black keeps the saturation
      hsv = [n[1] < 0.5 || n[2] < 0.5 ? hsv[0] : n[0], n[2] < 0.5 ? hsv[1] : n[1], n[2]];
    }
    const h = rgbToHex(rgb);
    swNew.style.setProperty('--c', h);
    if (typing !== hex) hex.value = h.slice(1).toUpperCase();
    hex.classList.remove('bad');
    hue.value = String(Math.round(hsv[0]));
    paintField();
    dot.style.left = `${(hsv[1] / 100) * FIELD}px`;
    dot.style.top = `${(1 - hsv[2] / 100) * FIELD}px`;
    for (const r of rows) {
      if (!scales.includes(r.scale)) continue;
      const v = Math.round(r.get());
      r.range.value = String(v);
      if (r.num !== typing) r.num.value = String(v);
      // the strip under the slider: the colours this channel runs through from here
      const stops = [0, 0.25, 0.5, 0.75, 1].map((t) => rgbToHex(r.at(r.min + (r.max - r.min) * t)));
      (r.range.parentElement as HTMLElement).style.background = `linear-gradient(to right, ${stops.join(',')})`;
    }
    if (!quiet) o.preview?.(h);
  };
  hex.addEventListener('input', () => {
    const c = parseColour(hex.value);
    hex.classList.toggle('bad', !c);
    if (!c) return;
    typing = hex;
    set(c, null);
    typing = null;
  });
  // the field: press or drag
  const fieldAt = (e: PointerEvent) => {
    const r = field.getBoundingClientRect();
    const s = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const v = 1 - Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    hsv = [hsv[0], s * 100, v * 100];
    set(hsvToRgb(hsv), 'hsv');
  };
  field.addEventListener('pointerdown', (e) => { field.setPointerCapture(e.pointerId); fieldAt(e); });
  field.addEventListener('pointermove', (e) => { if (field.hasPointerCapture(e.pointerId)) fieldAt(e); });

  // which scales show
  const chips = SCALES.map((s) => el('button', { type: 'button', class: 'cchip', 'aria-pressed': 'false', title: `Show or hide the ${s} sliders`, onclick: () => {
    scales = scales.includes(s) ? scales.filter((x) => x !== s) : SCALES.filter((x) => x === s || scales.includes(x));
    if (!scales.length) scales = [s];
    keep(SCALES_KEY, scales);
    showScales();
  } }, s));
  const showScales = () => {
    chips.forEach((c, i) => { c.classList.toggle('on', scales.includes(SCALES[i])); c.setAttribute('aria-pressed', String(scales.includes(SCALES[i]))); });
    for (const r of rows) r.row.hidden = !scales.includes(r.scale);
    set(rgb, 'hsv', true);
    place();
  };

  // custom colours
  const customBox = el('div', { class: 'cgrid ccust' });
  let customSel: string | null = null;
  const showCustom = () => {
    const list = kept(CUSTOM_KEY, 16);
    customBox.replaceChildren(...list.map((c) => el('button', { type: 'button', class: 'csw' + (c === customSel ? ' on' : ''), style: `--c:${c}`, title: c, 'aria-label': c, onclick: () => { customSel = c; set(parseColour(c)!, null); showCustom(); } })));
    del.disabled = !customSel || !list.includes(customSel);
  };
  const add = el('button', { type: 'button', class: 'cbtn', title: 'Keep this colour in the custom colours (in this browser)', onclick: () => { const h = rgbToHex(rgb); keep(CUSTOM_KEY, [h, ...kept(CUSTOM_KEY, 16).filter((x) => x !== h)].slice(0, 16)); customSel = h; showCustom(); } }, 'Add');
  const del: HTMLButtonElement = el('button', { type: 'button', class: 'cbtn', title: 'Remove the chosen custom colour', onclick: () => { keep(CUSTOM_KEY, kept(CUSTOM_KEY, 16).filter((x) => x !== customSel)); customSel = null; showCustom(); } }, 'Delete');

  const Dropper = (window as unknown as { EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> } }).EyeDropper;
  const pickScreen = async () => {
    win.style.visibility = 'hidden'; // out of the way of what is being picked
    try {
      const c = parseColour((await new Dropper!().open()).sRGBHex);
      if (c) set(c, null);
    } catch { /* Esc: nothing picked */ }
    win.style.visibility = '';
  };

  let over = false;
  const end = (keepIt: boolean) => {
    if (over) return;
    over = true;
    win.remove();
    window.removeEventListener('keydown', onKey, true);
    dlg = null;
    dlgEnd = null;
    if (keepIt) {
      const h = rgbToHex(rgb);
      remember(h);
      pick(h);
    } else o.preview?.(start);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      end(false);
    }
  };

  const title = el('div', { class: 'ctitle' }, el('b', null, 'More Colors'), el('span', { class: 'grow' }),
    el('button', { type: 'button', class: 'rb mini', title: 'Cancel (Esc)', 'aria-label': 'Close', onclick: () => end(false) }, '✕'));
  const win = el('div', { class: 'cdlg', role: 'dialog', 'aria-label': 'More Colors' },
    title,
    el('div', { class: 'cbody' },
      el('div', { class: 'cleft' },
        el('div', { class: 'cfwrap' }, field, dot),
        hue,
        el('div', { class: 'cnew' }, swNew, el('span', null, 'new'), swOld, el('span', null, 'current'))),
      el('div', { class: 'cright' },
        el('div', { class: 'cchips' }, ...chips,
          Dropper ? el('button', { type: 'button', class: 'cbtn', title: 'Pick a colour from anywhere on the screen, the drawing included (Esc cancels)', onclick: () => void pickScreen() }, el('span', { html: icon('pipette', 'nav') }).firstElementChild, 'Picker') : null),
        ...rows.map((r) => r.row),
        el('label', { class: 'crow hexrow' }, el('span', { class: 'lb' }, 'Hex'), hex),
        el('div', { class: 'chead' }, 'Custom colors'),
        el('div', { class: 'ccustrow' }, customBox, add, del))),
    el('div', { class: 'cbtns' },
      el('button', { type: 'button', class: 'cbtn', title: 'Back to the colour it had', onclick: () => set([...first], null) }, 'Reset'),
      el('span', { class: 'grow' }),
      el('button', { type: 'button', class: 'cbtn strong', title: 'Use this colour (Enter)', onclick: () => end(true) }, 'OK'),
      el('button', { type: 'button', class: 'cbtn', onclick: () => end(false) }, 'Cancel')));
  win.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return;
    e.stopPropagation(); // digits and arrows typed here are not the plan's shortcuts
    if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
      e.preventDefault();
      end(true);
    }
  });
  // placed under its button the first time, afterwards where it was dragged to
  const place = () => {
    const x = dlgAt ? dlgAt.x : home.left;
    const y = dlgAt ? dlgAt.y : home.bottom + 2;
    win.style.left = `${Math.max(4, Math.min(x, window.innerWidth - win.offsetWidth - 4))}px`;
    win.style.top = `${Math.max(4, Math.min(y, window.innerHeight - win.offsetHeight - 4))}px`;
  };
  let grab: { dx: number; dy: number } | null = null;
  title.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const r = win.getBoundingClientRect();
    grab = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    title.setPointerCapture(e.pointerId);
  });
  title.addEventListener('pointermove', (e) => {
    if (!grab) return;
    dlgAt = { x: e.clientX - grab.dx, y: e.clientY - grab.dy };
    place();
  });
  title.addEventListener('pointerup', () => (grab = null));

  document.body.append(win);
  dlg = win;
  dlgEnd = () => end(false);
  window.addEventListener('keydown', onKey, true);
  showCustom();
  showScales();
  set(rgb, null, true);
  place();
}

/** A More Colors window is open (its colour is being previewed on the markup). */
export const colourDialogOpen = (): boolean => !!dlg;
