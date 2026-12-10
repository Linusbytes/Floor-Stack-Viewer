// Ribbon building blocks (design-spec.md §4.4): large, small and icon-only buttons, toggles, split
// buttons, groups with a caption, drop-down menus. A control is built once; the function it is
// given for "on" / "disabled" is run again by refresh(), which only touches the DOM when the
// answer changed. Nothing here re-renders on input events.
import { icon, type Fam } from './icons.ts';

type Kid = Node | string | number | null | undefined | false;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> | null = null, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k === 'style' || k.startsWith('data-') || k.startsWith('aria-') || k === 'role' || k === 'list') e.setAttribute(k, String(v));
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else (e as any)[k] = v;
  }
  for (const kid of kids) if (kid != null && kid !== false) e.append(kid as Node | string);
  return e;
}

// ---------------------------------------------------------------- refresh scopes
/** Updaters of the controls being built (one list per ribbon tab, title bar, ...). */
let scope: (() => void)[] | null = null;
export function collect<T>(build: () => T): { made: T; update: () => void } {
  const prev = scope;
  const mine: (() => void)[] = [];
  scope = mine;
  try {
    return { made: build(), update: () => mine.forEach((fn) => fn()) };
  } finally {
    scope = prev;
  }
}
/** Registers an updater for the control being built, and runs it once. */
export function live(fn: () => void): void {
  scope?.push(fn);
  fn();
}

// ---------------------------------------------------------------- menus
export type MenuItem =
  | null // separator
  | { head: string }
  | { label: string; run: () => void; key?: string; checked?: boolean; disabled?: boolean; icon?: string; fam?: Fam };

let openMenu: HTMLElement | null = null;
export function closeMenu(): void {
  openMenu?.remove();
  openMenu = null;
}

/** A drop-down under (or beside) an anchor. Esc, a click outside or a choice closes it. */
export function menu(anchor: HTMLElement, items: MenuItem[], cls = ''): HTMLElement {
  closeMenu();
  const m = el('div', { class: 'smenu ' + cls, role: 'menu' });
  for (const it of items) {
    if (!it) m.append(el('hr'));
    else if ('head' in it) m.append(el('div', { class: 'mhead' }, it.head));
    else {
      m.append(el('button', { role: it.checked == null ? 'menuitem' : 'menuitemcheckbox', 'aria-checked': it.checked == null ? null : String(it.checked), disabled: it.disabled, class: it.checked ? 'chk' : '',
        onclick: () => { closeMenu(); it.run(); } },
        el('span', { class: 'mi', html: it.checked ? '✓' : it.icon ? icon(it.icon, it.fam) : '' }),
        el('span', { class: 'ml' }, it.label),
        it.key ? el('span', { class: 'mk' }, it.key) : null));
    }
  }
  return popup(anchor, m);
}

/** Shows any panel as a drop-down under an anchor. Esc or a click outside closes it. */
export function popup<T extends HTMLElement>(anchor: HTMLElement, m: T): T {
  closeMenu();
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  m.style.left = `${Math.max(2, Math.min(r.left, window.innerWidth - m.offsetWidth - 4))}px`;
  m.style.top = `${Math.min(r.bottom + 1, window.innerHeight - m.offsetHeight - 4)}px`;
  openMenu = m;
  const away = (e: Event) => {
    if (openMenu !== m) return stop();
    if (e instanceof KeyboardEvent ? e.key === 'Escape' : !m.contains(e.target as Node)) {
      closeMenu();
      stop();
      if (e instanceof KeyboardEvent) e.stopPropagation();
    }
  };
  const stop = () => {
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', away, true);
  };
  setTimeout(() => {
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', away, true);
  });
  return m;
}

// ---------------------------------------------------------------- buttons
export interface BtnOpts {
  /** tooltip text (the label is used if omitted) */
  tip?: string;
  /** shortcut, shown in the tooltip */
  key?: string;
  fam?: Fam;
  /** checked state (a toggle, or the active tool) */
  on?: () => boolean;
  disabled?: () => boolean;
  /** the whole button opens this menu */
  menu?: () => MenuItem[];
  /** a separate ▾ segment that opens this menu; the button itself runs the action */
  split?: () => MenuItem[];
  /** label that changes with the state */
  text?: () => string;
  cls?: string;
}

const tipOf = (label: string, o: BtnOpts) => (o.tip ?? label) + (o.key ? ` (${o.key})` : '');

function make(kind: 'big' | 'small' | 'mini', ic: string, label: string, run: (() => void) | null, o: BtnOpts = {}): HTMLElement {
  const lb = kind === 'mini' ? null : el('span', { class: 'lb' }, label);
  const b: HTMLButtonElement = el('button', { type: 'button', class: `rb ${kind} ${o.cls ?? ''}`, title: tipOf(label, o), 'aria-label': label,
    onclick: () => (o.menu ? menu(b, o.menu()) : run?.()) },
    el('span', { html: icon(ic, o.fam) }).firstElementChild, lb,
    o.menu ? el('span', { class: 'ct', html: icon('caret') }) : null);
  if (o.on || o.disabled || o.text) {
    let sig = '';
    live(() => {
      const on = !!o.on?.(), dis = !!o.disabled?.(), text = o.text?.() ?? '';
      const now = `${on}|${dis}|${text}`;
      if (now === sig) return;
      sig = now;
      b.classList.toggle('on', on);
      if (o.on) b.setAttribute('aria-pressed', String(on));
      b.disabled = dis;
      if (lb && o.text) lb.textContent = text;
    });
  }
  if (!o.split) return b;
  const more: HTMLButtonElement = el('button', { type: 'button', class: 'rb more', title: `${label}: more`, 'aria-label': `${label}: more`, 'aria-haspopup': 'menu', onclick: () => menu(wrap, o.split!()), html: icon('caret') });
  const wrap = el('span', { class: `rsplit ${kind}` }, b, more);
  return wrap;
}

/** Large button: 32 px icon over a one- or two-line label. */
export const big = (ic: string, label: string, run: (() => void) | null, o?: BtnOpts) => make('big', ic, label, run, o);
/** Small button: 16 px icon and label on one 24 px row. */
export const small = (ic: string, label: string, run: (() => void) | null, o?: BtnOpts) => make('small', ic, label, run, o);
/** Icon-only 24 px button; the tooltip carries the name. */
export const mini = (ic: string, label: string, run: (() => void) | null, o?: BtnOpts) => make('mini', ic, label, run, o);

/** A column of up to three 24 px rows. */
export const col = (...kids: Kid[]) => el('div', { class: 'rcol' }, ...kids);
/** One 24 px row of controls inside a column. */
export const row = (...kids: Kid[]) => el('div', { class: 'rrow' }, ...kids);
/** A ribbon group: controls over a centred caption. */
export const group = (caption: string, ...kids: Kid[]) => el('div', { class: 'rgroup', role: 'group', 'aria-label': caption }, el('div', { class: 'rgc' }, ...kids), el('div', { class: 'rcap' }, caption));

/** A labelled slider row whose value follows the state (never while it is being dragged). */
export function slider(label: string, o: { min: number; max: number; get: () => number; set: (v: number) => void; fmt: (v: number) => string; tip?: string; attr?: string; ic?: string; fam?: Fam }): HTMLElement {
  const out = el('output', null, '');
  const input = el('input', { type: 'range', min: o.min, max: o.max, title: o.tip ?? label, 'aria-label': label,
    oninput: () => { o.set(Number(input.value)); out.textContent = o.fmt(o.get()); },
    onchange: () => input.blur() });
  if (o.attr) input.setAttribute(o.attr, '1');
  live(() => {
    const v = o.get();
    if (document.activeElement !== input && Number(input.value) !== v) input.value = String(v);
    const t = o.fmt(v);
    if (out.textContent !== t) out.textContent = t;
  });
  return el('label', { class: 'rslider', title: o.tip ?? label }, o.ic ? el('span', { html: icon(o.ic, o.fam) }).firstElementChild : null, el('span', { class: 'lb' }, label), input, out);
}

/** A drop-down list whose options and value follow the state. */
export function combo(label: string, o: { options: () => [string, string][]; get: () => string; set: (v: string) => void; width?: number; tip?: string }): HTMLSelectElement {
  const s: HTMLSelectElement = el('select', { class: 'rcombo', title: o.tip ?? label, 'aria-label': label, style: o.width ? `width:${o.width}px` : null,
    onchange: () => { o.set(s.value); s.blur(); } });
  let sig = '';
  live(() => {
    const opts = o.options();
    const now = JSON.stringify(opts);
    if (now !== sig) {
      sig = now;
      s.replaceChildren(...opts.map(([v, t]) => el('option', { value: v }, t)));
    }
    const v = o.get();
    if (document.activeElement !== s && s.value !== v) s.value = v;
  });
  return s;
}
