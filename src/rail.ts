// The level rail: one cell per floor (top floor at the top), and beside the
// cells the depth window as a two-handled range. The top handle is how many
// floors above the focus floor are drawn, the bottom handle how many below; the
// focus floor always sits between the two. Under the cells: the window presets
// and the ghost switch.
//
// The rail is also the legend of the drawing: a cell carries the colour its
// floor is drawn in, as strongly as the floor is drawn.
import * as A from './actions.ts';
import { DEPTH_PRESETS, clickTrack, dragHandle, matchPreset, shownRange, type DepthPreset, type DepthWindow } from './depth.ts';
import { ABOVE, BELOW } from './palette.ts';
import { S, highlightedStack, isGhost, levelColour, levelSettings, settledOpacity } from './state.ts';

const NS = 'http://www.w3.org/2000/svg';
type Kid = Node | string | null | false | undefined;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== 'style') (e as any)[k] = v;
    else e.setAttribute(k, String(v));
  }
  for (const kid of kids) if (kid) e.append(kid);
  return e;
}

const win = (): DepthWindow => ({ above: S.settings.depthAbove, below: S.settings.depthBelow });

// ---------------------------------------------------------------- preset glyphs
/** Five stacked bars: the focus floor in the middle, the floors a preset shows above and below it. */
function glyph(p: DepthPreset): SVGElement {
  const on: Record<DepthPreset, number[]> = { both: [-1, 0, 1], above: [0, 1], below: [-1, 0], all: [-2, -1, 0, 1, 2], focus: [0] };
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 18 18');
  svg.setAttribute('aria-hidden', 'true');
  for (let k = 2; k >= -2; k--) {
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('x', k === 0 ? '2' : '4');
    r.setAttribute('y', String(8 - k * 3.4 - (k === 0 ? 0.4 : 0)));
    r.setAttribute('width', k === 0 ? '14' : '10');
    r.setAttribute('height', k === 0 ? '2.8' : '2');
    r.setAttribute('rx', '1');
    r.setAttribute('class', !on[p].includes(k) ? 'off' : k > 0 ? 'above' : k < 0 ? 'below' : 'focus');
    svg.append(r);
  }
  return svg;
}

const PRESET_TIP: Record<DepthPreset, string> = {
  both: 'One each side',
  above: 'One above',
  below: 'One below',
  all: 'All floors',
  focus: 'This floor only',
};

// ---------------------------------------------------------------- build (once)
let grid: HTMLElement | null = null;
let cells: HTMLButtonElement[] = [];
let segAbove: HTMLElement, segBelow: HTMLElement, hTop: HTMLElement, hBot: HTMLElement;
let presetBtns = new Map<DepthPreset, HTMLButtonElement>();
let ghostBtn: HTMLButtonElement;
let dragging: 'above' | 'below' | null = null;

/** Fractional level index under a client Y (level i occupies i .. i+1, counted from the bottom of the rail). */
function levelAt(clientY: number): number {
  const r = grid!.getBoundingClientRect();
  const n = S.levels.length;
  return ((r.bottom - clientY) / r.height) * n;
}

function handle(side: 'above' | 'below'): HTMLElement {
  const h = el('div', { class: `dh ${side}`, role: 'slider', tabIndex: 0, 'aria-orientation': 'vertical', 'aria-valuemin': 0 });
  h.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    h.setPointerCapture(e.pointerId);
    dragging = side;
    h.classList.add('drag');
  });
  h.addEventListener('pointermove', (e) => {
    if (dragging !== side) return;
    // the top handle rests on the top edge of the highest floor shown, the bottom handle on the bottom edge of the lowest
    const u = levelAt(e.clientY);
    A.setDepth(dragHandle(win(), side, side === 'above' ? Math.round(u) - 1 : Math.round(u), S.focus, S.levels.length));
  });
  const end = () => {
    dragging = null;
    h.classList.remove('drag');
  };
  h.addEventListener('pointerup', end);
  h.addEventListener('pointercancel', end);
  h.addEventListener('dblclick', () => A.setDepth({ ...win(), [side]: 0 }));
  h.addEventListener('keydown', (e) => {
    // on the handle itself the arrows move that end of the window
    const grow = side === 'above' ? 'ArrowUp' : 'ArrowDown';
    const shrink = side === 'above' ? 'ArrowDown' : 'ArrowUp';
    if (e.key !== grow && e.key !== shrink) return;
    e.preventDefault();
    e.stopPropagation();
    A.nudgeDepth(side, e.key === grow ? 1 : -1);
  });
  return h;
}

function build(host: HTMLElement): void {
  const n = S.levels.length;
  grid = el('div', { class: 'rail-grid', style: `--n:${n}` });
  const track = el('div', { class: 'dtrack', title: 'Depth window' });
  track.addEventListener('pointerdown', (e) => {
    const l = Math.max(0, Math.min(n - 1, Math.floor(levelAt(e.clientY))));
    A.setDepth(clickTrack(win(), l, S.focus, n));
  });
  segAbove = el('div', { class: 'dw above' });
  segBelow = el('div', { class: 'dw below' });
  hTop = handle('above');
  hBot = handle('below');
  cells = S.levels.map((name, i) => {
    const pick = el('span', {
      class: 'pick',
      role: 'checkbox',
      onclick: (e: MouseEvent) => {
        e.stopPropagation();
        A.togglePickLevel(i);
      },
    });
    const b = el('button', {
      class: 'cell',
      onclick: (e: MouseEvent) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey) A.togglePickLevel(i);
        else A.setFocus(i);
      },
    },
      pick,
      el('span', { class: 'name' }, name),
      el('span', { class: 'marks' }));
    b.style.gridRow = String(n - i);
    return b;
  });
  grid.append(track, segAbove, segBelow, ...cells, hTop, hBot);

  presetBtns = new Map(DEPTH_PRESETS.map((p) => [p, el('button', { class: 'pbtn', title: `${PRESET_TIP[p]} (W)`, 'aria-label': PRESET_TIP[p], onclick: () => A.depthPreset(p) }, glyph(p) as unknown as Node)]));
  ghostBtn = el('button', { class: 'pbtn ghosts', onclick: () => A.toggleGhosts() }, '◐');
  host.replaceChildren(grid, el('div', { class: 'presets' }, ...presetBtns.values(), ghostBtn));

  // the wheel over the rail changes floor, as it does over the plan
  host.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (Math.abs(e.deltaY) < 4) return;
    A.stepLevel(Math.sign(e.deltaY) * (S.settings.wheelInverted ? -1 : 1));
  }, { passive: false });
}

// ---------------------------------------------------------------- update (every change)
export function updateRail(): void {
  const host = document.getElementById('rail');
  if (!host) return;
  if (!grid || cells.length !== S.levels.length || !host.contains(grid)) build(host);
  const st = S.settings;
  const n = S.levels.length;
  const pickedMode = st.pickedLevels !== null;
  host.style.setProperty('--above', ABOVE);
  host.style.setProperty('--below', BELOW);
  host.classList.toggle('ghosts-off', !st.ghostsOn);
  host.classList.toggle('picked-mode', pickedMode);

  const hl = highlightedStack();
  cells.forEach((b, i) => {
    const ls = levelSettings(i);
    const a = i === S.focus ? 0 : settledOpacity(i);
    const ghost = isGhost(i);
    const isPicked = pickedMode && (i === S.focus || st.pickedLevels!.includes(i));
    b.className = 'cell' + (i === S.focus ? ' focus' : ghost ? ' ghost' : '') + (isPicked ? ' picked' : '') + (ls.visible ? '' : ' hidden');
    b.style.setProperty('--tint', levelColour(i));
    // the cell is filled with the floor's rail colour as strongly as the floor is drawn
    b.style.setProperty('--ghost', `${Math.round(14 + 62 * Math.min(1, a))}%`);
    const k = i - S.focus;
    b.title = `${S.levels[i]}${i < 9 ? ` (${i + 1})` : ''}` + (ghost ? ` · ${k > 0 ? '+' : '−'}${Math.abs(k)} · ${Math.round(a * 100)}%` : '') + ' · Ctrl+click to pick non-adjacent floors';
    const pick = b.firstElementChild as HTMLElement;
    pick.setAttribute('aria-checked', String(i === S.focus || ghost));
    pick.title = isPicked
      ? `Unpick ${S.levels[i]} (Ctrl+click)`
      : `Pick ${S.levels[i]} to show alongside focus (Ctrl+click)`;
    if (i === S.focus) b.setAttribute('aria-current', 'true');
    else b.removeAttribute('aria-current');
    const marks: Kid[] = [];
    if (ls.locked) marks.push(el('span', { class: 'mark lock', title: 'Locked' }, '🔒'));
    if (hl) {
      if (hl.breaks.includes(i)) marks.push(el('span', { class: 'mark break', title: `${hl.id} missing` }, '✕'));
      else if (hl.byLevel.has(i)) marks.push(el('span', { class: 'mark on', title: hl.id }, '●'));
    }
    const box = b.lastElementChild as HTMLElement;
    const sig = marks.map((m) => (m as HTMLElement).className).join();
    if (box.dataset.sig !== sig) {
      box.dataset.sig = sig;
      box.replaceChildren(...(marks as Node[]));
    }
  });

  // the window, cut off silently at the top and bottom of the building
  const w = win();
  const r = shownRange(S.focus, w, n);
  const row = (i: number) => n - i; // grid row of level i (1 = top)
  const fr = row(S.focus);
  segAbove.style.gridRow = `${row(r.hi)} / ${fr}`;
  segAbove.hidden = r.hi === S.focus;
  segBelow.style.gridRow = `${fr + 1} / ${row(r.lo) + 1}`;
  segBelow.hidden = r.lo === S.focus;
  hTop.style.gridRow = String(row(r.hi));
  hBot.style.gridRow = String(row(r.lo));
  const tip = (side: 'above' | 'below', shown: number) => {
    const hEl = side === 'above' ? hTop : hBot;
    const key = side === 'above' ? 'U' : 'J';
    hEl.title = pickedMode ? 'Drag to switch back to contiguous depth range' : `${shown} ${side} (${key}, Shift+${key})`;
    hEl.setAttribute('aria-label', `Floors ${side}`);
    hEl.setAttribute('aria-valuenow', String(shown));
    hEl.setAttribute('aria-valuemax', String(side === 'above' ? n - 1 - S.focus : S.focus));
    hEl.dataset.n = shown ? String(shown) : '';
  };
  tip('above', r.hi - S.focus);
  tip('below', S.focus - r.lo);

  const cur = st.ghostsOn && !pickedMode ? matchPreset(w, n, S.focus) : null;
  for (const [p, b] of presetBtns) b.classList.toggle('active', p === cur);
  ghostBtn.classList.toggle('active', st.ghostsOn);
  ghostBtn.title = st.ghostsOn ? 'Hide ghosts (G)' : 'Show ghosts (G)';
  ghostBtn.setAttribute('aria-pressed', String(st.ghostsOn));
}
