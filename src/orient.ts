// "Where am I" aids that sit over the plan as plain DOM: the floor badge and
// the scale bar. The locator is in minimap.ts; the rail colours in palette.ts.
// Rationale: docs/design-note-spatial-comprehension.md
import * as A from './actions.ts';
import { diffActive } from './diff.ts';
import { initMinimap, toggleMinimap } from './minimap.ts';
import { FOCUS_INK } from './palette.ts';
import { mmPerStackPx } from './markup/store.ts';
import { S, depthReach, isGhost, levelColour, on, referenceId, saveSettings, settledOpacity, toast } from './state.ts';
import { V } from './view3d.ts';

type Kid = Node | string | null | false | undefined;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style' || k.startsWith('data-')) e.setAttribute(k, String(v));
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else (e as any)[k] = v;
  }
  for (const kid of kids) if (kid) e.append(kid);
  return e;
}

// ---------------------------------------------------------------- ghost opacity & swatches
/** Opacity a level is drawn at once the focus has settled (0 if it is not drawn as a ghost). */
export function ghostOpacity(i: number): number {
  return i === S.focus ? 0 : settledOpacity(i);
}

/** Comment-row borders follow the focus level change here. */
function syncSwatches(): void {
  document.querySelectorAll<HTMLElement>('.note-main.comment[data-li]').forEach((row) => {
    const li = Number(row.dataset.li);
    if (li >= 0) row.style.setProperty('--tint', levelColour(li));
  });
}

// ---------------------------------------------------------------- floor badge
let badge: HTMLElement | null = null;
let badgeSig = '';
let lastFocus = -1;
/** the level viewed before the current one (N flips back to it) */
let prevFocus = -1;
let flashTimer = 0;

function chip(i: number): HTMLElement {
  // white like the paper, text in the colour the floor's linework is drawn in
  return el('span', { class: 'chip-lv', style: `color:${levelColour(i)}`, title: `${S.levels[i]}: drawn at ${Math.round(ghostOpacity(i) * 100)}%` }, S.levels[i]);
}

function legend(): HTMLElement | null {
  const st = S.settings;
  if (!st.whereLegend) return null;
  const sw = (c: string) => el('span', { class: 'sw', style: `--c:${c}` });
  const name = S.levels[S.focus];
  const anyGhost = S.levels.some((_, i) => isGhost(i));
  const rows: Kid[] = [el('div', { class: 'key' }, sw(FOCUS_INK), `${name}, this floor (100%)`)];
  if (!st.ghostsOn || (!anyGhost && st.pickedLevels === null && depthReach() < 1)) rows.push(el('div', { class: 'dim' }, 'Other floors hidden (G)'));
  else if (!anyGhost && st.pickedLevels !== null) rows.push(el('div', { class: 'dim' }, 'Ctrl+click floors on the rail to add ghosts'));
  else {
    rows.push(el('div', { class: 'dim' }, 'other floors: original drawing colours'));
    rows.push(el('div', { class: 'dim' }, st.pickedLevels !== null ? `picked floors (${Math.round(st.ghostOpacity * 100)}% opacity)` : 'fainter = further away'));
  }
  return el('div', { class: 'legend' }, ...rows);
}

function renderBadge(): void {
  if (!badge) return;
  const st = S.settings;
  const n = S.levels.length;
  const plain = V.on || diffActive() || S.mode === 'align'; // those views have their own colour meaning and legend
  const sig = [S.focus, S.mode, S.alignSheet, plain, st.ghostsOn, st.depthAbove, st.depthBelow, st.pickedLevels?.join(',') ?? '', st.ghostOpacity, st.whereLegend,
    S.levels.map((_, i) => `${levelColour(i)}${ghostOpacity(i).toFixed(2)}`).join()].join('|');
  if (sig !== badgeSig) {
    badgeSig = sig;
    const above: number[] = [];
    const below: number[] = [];
    for (let i = S.focus + 1; i < n; i++) if (ghostOpacity(i) > 0.004) above.push(i);
    for (let i = S.focus - 1; i >= 0; i--) if (ghostOpacity(i) > 0.004) below.push(i);
    const nb = (cls: string, arrow: string, word: string, list: number[], end: string) =>
      el('div', { class: 'nb ' + cls }, el('span', { class: 'arrow' }, arrow),
        list.length ? null : el('span', { class: 'dim' }, end),
        ...list.map(chip),
        list.length ? el('span', { class: 'dim' }, word) : null);
    const top = S.focus === n - 1;
    const bottom = S.focus === 0;
    const kids: (Node | null)[] = [
      plain ? null : nb('above', '▲', 'above', above, top ? 'top floor' : 'above: not shown'),
      el('div', { class: 'lvl' },
        el('span', { class: 'name' }, S.levels[S.focus]),
        el('span', { class: 'step', id: 'where-step' }),
        el('span', { class: 'of' }, S.mode === 'align' ? (S.alignSheet ?? 'no sheet') : `floor ${S.focus + 1} of ${n}`)),
      plain ? null : nb('below', '▼', 'below', below, bottom ? 'lowest floor' : 'below: not shown'),
      plain ? null : legend(),
    ];
    badge.replaceChildren(...kids.filter((k): k is Node => !!k));
  }
  // a level change must be noticed: flash the badge and show which way the focus moved
  if (lastFocus >= 0 && lastFocus !== S.focus) {
    prevFocus = lastFocus;
    const up = S.focus > lastFocus;
    const step = badge.querySelector('#where-step');
    if (step) step.textContent = up ? '▲ up' : '▼ down';
    badge.classList.remove('flash', 'up', 'down');
    badge.classList.add('flash', up ? 'up' : 'down');
    announceLevel(up);
    clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => {
      badge!.classList.remove('flash', 'up', 'down');
      const s = badge!.querySelector('#where-step');
      if (s) s.textContent = '';
    }, 900);
  }
  lastFocus = S.focus;
}

// A floor change cross-fades the drawings, and two floors that look alike can change without being noticed.
// So each change is announced in the middle of the plan: the new floor's name, large, with the way it moved,
// sliding in from that side and fading out. One element, one compositor animation: no frame of the plan is drawn for it.
let announce: HTMLElement | null = null;
let announceAnim: Animation | null = null;
function announceLevel(up: boolean): void {
  if (!announce || !badge?.isConnected) return;
  const n = S.levels.length;
  announce.replaceChildren(
    el('span', { class: 'lf-arrow' }, up ? '▲' : '▼'),
    el('span', { class: 'lf-name' }, S.levels[S.focus]),
    el('span', { class: 'lf-sub' }, `${up ? 'up' : 'down'} from ${S.levels[prevFocus] ?? ''} · floor ${S.focus + 1} of ${n}`));
  announce.style.setProperty('--c', levelColour(S.focus));
  announce.hidden = false;
  announceAnim?.cancel();
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const from = still ? 0 : up ? 46 : -46; // it comes from where the old floor went: up a floor slides upward
  if (typeof announce.animate !== 'function') {
    clearTimeout(announceTimer);
    announceTimer = window.setTimeout(() => (announce!.hidden = true), 1100);
    return;
  }
  announceAnim = announce.animate([
    { opacity: 0, transform: `translate(-50%, calc(-50% + ${from}px)) scale(0.9)` },
    { opacity: 1, transform: 'translate(-50%, -50%) scale(1)', offset: 0.14 },
    { opacity: 1, transform: 'translate(-50%, -50%) scale(1)', offset: 0.7 },
    { opacity: 0, transform: `translate(-50%, calc(-50% + ${-from / 3}px)) scale(1)` },
  ], { duration: 1150, easing: 'ease-out' });
  const mine = announceAnim;
  mine.onfinish = () => { if (announceAnim === mine && announce) announce.hidden = true; };
}
let announceTimer = 0;

/** N: back to the level viewed before this one. Flipping between two floors in place makes differences jump out. */
export function flipBack(): void {
  if (prevFocus < 0 || prevFocus === S.focus) {
    toast('No previous level yet: change level first, then N flips back and forth');
    return;
  }
  A.setFocus(prevFocus);
}

// ---------------------------------------------------------------- scale bar
let bar: HTMLElement | null = null;
let barSig = '';

/** Metres on site per building-coordinate pixel, from the drawing scale of the reference sheet (0 if unknown). */
function metresPerPx(): number {
  return mmPerStackPx(referenceId()) / 1000;
}

function renderScaleBar(): void {
  if (!bar) return;
  const mpp = metresPerPx();
  const zoom = S.view.zoom;
  const sig = V.on || !mpp ? '' : `${mpp}|${zoom}`;
  if (sig === barSig) return;
  barSig = sig;
  bar.hidden = !sig;
  if (!sig) return;
  // the longest round length that fits in about 130 px
  const max = (130 / zoom) * mpp;
  const p = Math.pow(10, Math.floor(Math.log10(max)));
  const len = [5, 2, 1].map((k) => k * p).find((v) => v <= max)!;
  bar.style.width = `${((len / mpp) * zoom).toFixed(1)}px`;
  bar.textContent = len >= 1 ? `${len} m` : `${Math.round(len * 1000)} mm`;
}

// ---------------------------------------------------------------- hooks called from main.ts
/** Keys: M locator, N previous level, H legend. Returns true if the key was used. */
export function orientKey(k: string, e: KeyboardEvent): boolean {
  if (e.shiftKey) return false;
  if (k === 'm') toggleMinimap();
  else if (k === 'n') flipBack();
  else if (k === 'h') {
    S.settings.whereLegend = !S.settings.whereLegend;
    saveSettings();
    renderBadge();
  } else return false;
  return true;
}

export function initOrient(canvas: HTMLCanvasElement): void {
  const stage = canvas.parentElement!;
  badge = el('div', { id: 'where', 'aria-live': 'polite' });
  bar = el('div', { id: 'scalebar', hidden: true, title: 'Length on site, from the drawing scale of the reference sheet' });
  announce = el('div', { id: 'level-flash', hidden: true, 'aria-hidden': 'true' });
  stage.append(badge, bar, announce);
  stage.classList.add('has-where'); // the badge replaces the plain level label

  let queued = false;
  const sync = () => {
    queued = false;
    renderBadge();
    renderScaleBar();
  };
  // 'render' fires on every pan, zoom and hover: coalesce to one cheap signature check per frame
  const later = () => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(sync);
    }
  };
  on('render', later);
  on('status', later);
  on('panels', () => {
    renderBadge();
    syncSwatches();
  });
  on('rail', () => {
    renderBadge();
    syncSwatches();
  });
  lastFocus = S.focus;
  sync();
  initMinimap(canvas);
}
