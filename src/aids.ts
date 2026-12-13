// Wiring for the analysis aids: cross-floor crosshair (X), diff view (D) and
// the 3D exploded view (V). Toolbar buttons, the legend / 3D controls shown
// over the plan, keys and the status-bar text live here; the drawing is in
// crosshair.ts, diff.ts and view3d.ts.
import { canvasBox } from './canvasBox.ts';
import { X, crosshairStatus, escapeCrosshair, pinCrosshair, toggleCrosshair, unpinCrosshair } from './crosshair.ts';
import { DIFF_FOCUS, DIFF_OTHER, diffActive, diffOther, setDiffDir, setDiffWith, toggleDiff } from './diff.ts';
import { lensStatus, toggleLens } from './lens.ts';
import { sideName, stackPair, stackStatus } from './stacks.ts';
import { S, emit, on, saveSettings, toast } from './state.ts';
import type { Pt } from './types.ts';
import { GAP_MAX, GAP_MIN, TILT_MAX, TILT_MIN, V, bindView3d, exit3d, key3d, onCamera, reset3d, status3d, toggle3d } from './view3d.ts';

type Kid = Node | string | null | false;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style') e.setAttribute(k, v);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else (e as any)[k] = v;
  }
  for (const kid of kids) if (kid) e.append(kid);
  return e;
}

// ---------------------------------------------------------------- toolbar
let group: HTMLElement | null = null;
let bCross: HTMLButtonElement, bDiff: HTMLButtonElement, b3d: HTMLButtonElement, bLens: HTMLButtonElement, bSwipe: HTMLButtonElement;

/** The toolbar group; the same element every time, so the top bar can be rebuilt around it. */
export function aidButtons(): HTMLElement {
  if (!group) {
    bCross = el('button', { class: 'btn', title: 'Crosshair at the cursor, to compare a point between floors (X). Shift+click pins it.', onclick: () => toggleCrosshair() }, 'Crosshair');
    bDiff = el('button', { class: 'btn', title: 'Diff view: colour what differs between the focus level and its neighbour (D)', onclick: () => toggleDiff() }, 'Compare');
    b3d = el('button', { class: 'btn', title: '3D exploded view of the levels (V)', onclick: () => toggle3d() }, '3D');
    bLens = el('button', { class: 'btn', title: 'Spyglass lens: inside a circle at the cursor, another level alone and as drawn (L). Shift+L flips below/above, Alt+wheel resizes.', onclick: () => { toggleLens('lens'); refresh(); } }, 'Lens');
    bSwipe = el('button', { class: 'btn', title: 'Swipe: a draggable divider with the focus level on the left and another level on the right (Y). Shift+S swaps upper / lower floor.', onclick: () => { toggleLens('swipe'); refresh(); } }, 'Swipe');
    group = el('div', { class: 'group aids' }, bCross, bDiff, bLens, bSwipe, b3d);
  }
  refresh();
  return group;
}

// ---------------------------------------------------------------- legend and 3D controls over the plan
let overlay: HTMLElement | null = null;
let overlaySig = '';

function slider(label: string, min: number, max: number, step: number, value: number, set: (v: number) => void, id: string): HTMLElement {
  return el('label', { class: 'row' }, label, el('input', {
    type: 'range', min, max, step, value, id,
    oninput: (e: Event) => {
      set(Number((e.target as HTMLInputElement).value));
      saveSettings();
      emit('render');
    },
  }));
}

function syncSliders(): void {
  const v = S.settings.view3d;
  for (const [id, val] of [['v3-yaw', v.yaw], ['v3-tilt', v.tilt], ['v3-gap', v.gap]] as const) {
    const input = document.getElementById(id) as HTMLInputElement | null;
    if (input && document.activeElement !== input) input.value = String(val);
  }
}

function refresh(): void {
  const st = S.settings;
  if (group) {
    bCross.classList.toggle('active', st.crosshair);
    bDiff.classList.toggle('active', st.diff);
    b3d.classList.toggle('active', V.on);
    bLens.classList.toggle('active', st.lens === 'lens');
    bSwipe.classList.toggle('active', st.lens === 'swipe');
  }
  if (!overlay) return;
  const diff = diffActive() && !V.on;
  const sig = V.on ? '3d' : diff ? `diff|${S.focus}|${st.diffDir}|${st.diffWith}` : '';
  if (sig === overlaySig) return;
  overlaySig = sig;
  overlay.hidden = !sig;
  if (V.on) {
    const v = st.view3d;
    overlay.replaceChildren(
      el('b', {}, '3D exploded view'),
      slider('Rotate', -180, 180, 1, v.yaw, (x) => (v.yaw = x), 'v3-yaw'),
      slider('Tilt', TILT_MIN, TILT_MAX, 1, v.tilt, (x) => (v.tilt = x), 'v3-tilt'),
      slider('Spacing', GAP_MIN, GAP_MAX, 0.01, v.gap, (x) => (v.gap = x), 'v3-gap'),
      el('div', { class: 'buttons' },
        el('button', { class: 'btn', onclick: () => reset3d(), title: 'Default rotation, tilt and spacing, fitted to the window' }, 'Reset'),
        el('button', { class: 'btn', onclick: () => exit3d(), title: 'Back to the flat view (V or Esc)' }, 'Flat view')),
      el('p', { class: 'hint' }, 'Drag rotates and tilts, Shift+drag pans, Ctrl+wheel zooms, wheel changes level. Click a level to open it flat.'),
    );
  } else if (diff && stackPair()) {
    const [a, b] = stackPair()!;
    const sw = (c: string) => el('span', { class: 'sw', style: `background:${c}` });
    overlay.replaceChildren(
      el('b', {}, `Compare two stacks · ${S.levels[S.focus]}`),
      el('div', { class: 'key' }, sw(DIFF_FOCUS), `only on ${sideName(a)}`),
      el('div', { class: 'key' }, sw(DIFF_OTHER), `only on ${sideName(b)}`),
      el('div', { class: 'key' }, sw('#1d1d1d'), 'same on both'),
    );
  } else if (diff) {
    const o = diffOther();
    const side = st.diffWith != null ? 'fixed' : st.diffDir < 0 ? 'below' : 'above';
    const sw = (c: string) => el('span', { class: 'sw', style: `background:${c}` });
    overlay.replaceChildren(
      el('b', {}, 'Compare two levels'),
      el('div', { class: 'key' }, sw(DIFF_FOCUS), `only on ${S.levels[S.focus]} (focus)`),
      el('div', { class: 'key' }, sw(DIFF_OTHER), o < 0 ? (st.diffWith != null ? 'pick another level to compare with' : `no level ${side} ${S.levels[S.focus]}`) : `only on ${S.levels[o]} (${side})`),
      el('div', { class: 'key' }, sw('#1d1d1d'), 'same on both'),
      el('div', { class: 'buttons' },
        'Compare with',
        el('button', { class: 'btn' + (st.diffWith == null && st.diffDir < 0 ? ' active' : ''), onclick: () => setDiffDir(-1), title: 'Compare the focus level with the level below' }, 'below'),
        el('button', { class: 'btn' + (st.diffWith == null && st.diffDir > 0 ? ' active' : ''), onclick: () => setDiffDir(1), title: 'Compare the focus level with the level above' }, 'above'),
        el('select', { title: 'Compare the focus level with one fixed level, whichever level is in focus', onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; setDiffWith(v === '' ? null : Number(v)); } },
          el('option', { value: '', selected: st.diffWith == null }, 'or level…'),
          ...S.levels.map((l, i) => el('option', { value: String(i), selected: st.diffWith === i }, l)).reverse())),
    );
  } else overlay.replaceChildren();
}

// ---------------------------------------------------------------- hooks called from main.ts / ui.ts
/** Keys of the analysis aids. Returns true if the key was used. */
export function aidKey(k: string, e: KeyboardEvent): boolean {
  if (key3d(k, e.shiftKey)) return true;
  if (k === 'x') {
    if (!e.shiftKey) toggleCrosshair();
    else if (X.pin) unpinCrosshair();
    else if (S.cursor) pinCrosshair(S.cursor);
    else toast('Move the cursor over the plan to pin the crosshair there');
  } else if (k === 'd') toggleDiff();
  else if (k === 'v') toggle3d();
  else return false;
  refresh();
  return true;
}

/** Esc, first call: leave the 3D view. */
export function aidEscape3d(): boolean {
  if (!V.on) return false;
  exit3d();
  return true;
}

/** Esc, after deselecting: unpin, then hide, the crosshair. */
export function aidEscapeCrosshair(): boolean {
  const used = escapeCrosshair();
  if (used) refresh();
  return used;
}

/** A plain click on the flat plan at building point `p`. True if the aids took it (Shift+click pins the crosshair). */
export function aidClick(p: Pt, shift: boolean): boolean {
  if (!shift || !S.settings.crosshair) return false;
  pinCrosshair(p);
  return true;
}

export function aidStatus(): string[] {
  const three = status3d();
  if (three) return [three];
  const out: string[] = [];
  const stacks = stackStatus();
  if (stacks) out.push(stacks);
  const lens = lensStatus();
  if (lens) out.push(lens);
  const c = crosshairStatus();
  if (c) out.push(c);
  const pair = diffActive() ? stackPair() : null;
  if (pair) out.push(`DIFF: ${sideName(pair[0])} red · ${sideName(pair[1])} blue`);
  else if (diffActive()) {
    const o = diffOther();
    out.push(o < 0 ? 'DIFF: no neighbour level' : `DIFF: ${S.levels[S.focus]} red · ${S.levels[o]} blue`);
  }
  return out;
}

export function initAids(canvas: HTMLCanvasElement, request: () => void): void {
  const stage = canvas.parentElement!;
  overlay = el('div', { id: 'aids', hidden: true });
  stage.append(overlay);
  bindView3d(stage, canvas);
  onCamera(syncSliders);

  // an unpinned crosshair follows the cursor
  canvas.addEventListener('pointermove', (e) => {
    const r = canvasBox(canvas);
    X.cursor = [e.clientX - r.left, e.clientY - r.top];
    if (S.settings.crosshair && !X.pin && !V.on) request();
  });
  canvas.addEventListener('pointerleave', () => {
    X.cursor = null;
    if (S.settings.crosshair && !X.pin) request();
  });

  // 'rail' fires on every focus change, 'panels' on mode changes
  on('rail', refresh);
  on('panels', () => {
    if (V.on && S.mode !== 'view') exit3d(); // editing and aligning happen on the flat plan
    refresh();
  });
  on('status', refresh);
  refresh();
}
