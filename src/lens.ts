// Spyglass lens (L) and swipe curtain (S): show another level alone and as drawn
// inside a circle at the cursor or to the right of a draggable divider.
import { canvasBox } from './canvasBox.ts';
import type { Clip } from './glsheets.ts';
import { S, emit, levelTint, saveSettings, toast, type Settings } from './state.ts';
import { sideName, stackPair, swapStackPair } from './stacks.ts';
import type { Pt } from './types.ts';
import { view3dOn } from './view3d.ts';

export type LensMode = Settings['lens'];

let cursor: Pt | null = null;
let dragging = false;

export function lensMode(): LensMode {
  return S.mode === 'align' || view3dOn() ? 'off' : S.settings.lens;
}

export function lensLevel(): number {
  if (lensMode() === 'off') return -1;
  const i = Math.round(S.focusPos) + S.settings.lensOffset;
  return i >= 0 && i < S.levels.length ? i : -1;
}

/**
 * Layers (sheet sets) left out inside the lens / right of the divider. With any, the lens compares layers:
 * outside, every shown layer; inside, the same picture without these. Needs two or more shown layers, and
 * at least one stays.
 */
export function lensLeftOut(): string[] {
  if (stackPair()) return []; // two stacks against each other come first (lensSkip)
  const act = S.settings.activeSets;
  const out = (S.settings.lensSets ?? []).filter((id) => act.includes(id));
  return act.length >= 2 && out.length && out.length < act.length ? out : [];
}

/**
 * Stacks not drawn outside the lens / left of the divider, and not drawn inside / right. Two stacks against each
 * other: one alone on each side. Layers left out: everything outside, the same without them inside.
 */
export function lensSkip(): { pair: boolean; outside: string[]; inside: string[] } {
  const p = lensMode() === 'off' ? null : stackPair();
  if (!p) return { pair: false, outside: [], inside: lensLeftOut() };
  const all = S.project.sets.map((s) => s.id);
  return { pair: true, outside: all.filter((id) => !p[0].includes(id)), inside: all.filter((id) => !p[1].includes(id)) };
}

const setName = (id: string) => S.project.sets.find((s) => s.id === id)?.name ?? id;
const short = (s: string) => (s.length > 44 ? s.slice(0, 43) + '…' : s);
/** The shown layers that stay inside the lens while it compares layers. */
function keptNames(): string {
  const out = lensLeftOut();
  return short(S.settings.activeSets.filter((id) => !out.includes(id)).map(setName).join(' + '));
}

/** Marks a layer as left out inside the lens / right of the divider, or takes the mark off. */
export function toggleLensSet(id: string): void {
  const act = S.settings.activeSets;
  if (act.length < 2 || !act.includes(id)) {
    toast('Show two or more layers to compare them with the lens or swipe');
    return;
  }
  const cur = lensLeftOut();
  const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
  if (next.length >= act.length) {
    toast('One layer has to stay: the lens would be empty');
    return;
  }
  S.settings.lensSets = next;
  saveSettings();
  emit('render', 'status', 'panels');
  if (next.length && S.settings.lens === 'off') toast('Now turn on Lens (L) or Swipe (Y) to compare');
}

export function clearLensSets(): void {
  S.settings.lensSets = [];
  saveSettings();
  emit('render', 'status', 'panels');
}

export function lensClip(W: number, H: number, dpr: number): Clip {
  const m = lensMode();
  if (m === 'lens') return cursor ? { kind: 'circle', x: cursor[0] * dpr, y: cursor[1] * dpr, r: S.settings.lensRadius * dpr } : null;
  if (m === 'swipe') return { kind: 'right', x: Math.round(S.settings.swipe * W * dpr) };
  return null;
}

function pill(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, bg: string, align: 'left' | 'center' | 'right' = 'center'): void {
  ctx.font = '600 12px system-ui, sans-serif';
  const w = ctx.measureText(text).width + 14;
  const left = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(left, y - 10, w, 20, 10);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(text, left + 7, y + 0.5);
}

export function drawLensOverlay(ctx: CanvasRenderingContext2D, W: number, H: number): void {
  const m = lensMode();
  if (m === 'off') return;
  const li = lensLevel();
  const pair = stackPair();
  const layers = !!pair || lensLeftOut().length > 0;
  const label = pair ? short(sideName(pair[1])) : layers ? keptNames() : li >= 0 ? S.levels[li] : `no level ${S.settings.lensOffset < 0 ? 'below' : 'above'}`;
  const col = layers ? '#0b6bcb' : li >= 0 ? levelTint(li) : '#868e96';
  ctx.save();
  ctx.globalAlpha = 1;
  if (m === 'lens') {
    if (cursor) {
      const r = S.settings.lensRadius;
      for (const [w, c] of [
        [4, '#ffffff'],
        [2, col],
      ] as const) {
        ctx.beginPath();
        ctx.arc(cursor[0], cursor[1], r, 0, Math.PI * 2);
        ctx.lineWidth = w;
        ctx.strokeStyle = c;
        ctx.stroke();
      }
      pill(ctx, label, cursor[0], cursor[1] - r, col);
    }
  } else {
    const x = Math.round(S.settings.swipe * W) + 0.5;
    for (const [w, c] of [
      [5, '#ffffff'],
      [2, '#212529'],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.lineWidth = w;
      ctx.strokeStyle = c;
      ctx.stroke();
    }
    ctx.fillStyle = '#212529';
    ctx.beginPath();
    ctx.roundRect(x - 7, H / 2 - 22, 14, 44, 7);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const dx of [-2.5, 2.5]) {
      ctx.moveTo(x + dx, H / 2 - 9);
      ctx.lineTo(x + dx, H / 2 + 9);
    }
    ctx.stroke();
    pill(ctx, pair ? short(sideName(pair[0])) : layers ? `all ${S.settings.activeSets.length} layers` : S.levels[Math.round(S.focusPos)], x - 12, 22, '#212529', 'right');
    pill(ctx, label, x + 12, 22, col, 'left');
  }
  ctx.restore();
}

export function setLens(mode: LensMode): void {
  S.settings.lens = mode;
  saveSettings();
  emit('render', 'status', 'panels');
}

function describeTarget(): string {
  const pair = stackPair();
  if (pair) return `${short(sideName(pair[1]))} (against ${short(sideName(pair[0]))})`;
  const out = lensLeftOut();
  if (out.length) return `${keptNames()} only (without ${short(out.map(setName).join(', '))})`;
  const li = lensLevel();
  const dir = S.settings.lensOffset < 0 ? 'below' : 'above';
  return li >= 0
    ? `${S.levels[li]} (${Math.abs(S.settings.lensOffset) === 1 ? `the level ${dir}` : `${Math.abs(S.settings.lensOffset)} levels ${dir}`})`
    : `nothing: there is no level ${dir}`;
}

export function toggleLens(want: 'lens' | 'swipe'): void {
  if (S.mode === 'align' || view3dOn()) {
    toast('The lens works on the flat plan in View and Edit mode');
    return;
  }
  setLens(S.settings.lens === want ? 'off' : want);
  const layers = !!stackPair() || lensLeftOut().length > 0;
  if (S.settings.lens === 'lens') toast(`Lens shows ${describeTarget()}. Shift+L ${layers ? 'swaps the layers' : 'changes the level'}, Alt+wheel the size.`);
  else if (S.settings.lens === 'swipe') toast(`Right of the divider: ${describeTarget()}. Drag the divider; Shift+S swaps ${layers ? 'the layers' : 'upper / lower floor'}.`);
}

/** Shift+S while swiping swaps the compared floor (upper / lower), as it always did; otherwise Shift+S is the region snapshot. */
export function swipeSwapKey(k: string, e: KeyboardEvent): boolean {
  if (k !== 's' || !e.shiftKey || S.settings.lens !== 'swipe') return false;
  return lensKey('y', e);
}

export function lensKey(k: string, e: KeyboardEvent): boolean {
  // S is the snapshot key; swipe is on Y (Shift+S still swaps the floor while swiping: swipeSwapKey)
  if (k !== 'l' && k !== 'y') return false;
  const want = k === 'l' ? 'lens' : 'swipe';
  if (e.shiftKey && S.settings.lens !== 'off') {
    if (swapStackPair()) {
      toast(`Lens shows ${describeTarget()}`); // two stacks against each other: they change sides
      return true;
    }
    const out = lensLeftOut();
    // comparing layers: the layers kept and the layers left out change places
    if (out.length) S.settings.lensSets = S.settings.activeSets.filter((id) => !out.includes(id));
    else S.settings.lensOffset = -S.settings.lensOffset;
    saveSettings();
    emit('render', 'status', 'panels');
    toast(`Lens shows ${describeTarget()}`);
  } else {
    toggleLens(want);
  }
  return true;
}

export function lensEscape(): boolean {
  if (S.settings.lens === 'off') return false;
  setLens('off');
  return true;
}

export function lensStatus(): string | null {
  const m = lensMode();
  if (m === 'off') return null;
  const li = lensLevel();
  const pair = stackPair();
  if (pair) return `${m === 'lens' ? 'LENS' : 'SWIPE'}: ${short(sideName(pair[0]))}  |  ${short(sideName(pair[1]))}`;
  if (lensLeftOut().length) return `${m === 'lens' ? 'LENS' : 'SWIPE'}: ${keptNames()} only`;
  return `${m === 'lens' ? 'LENS' : 'SWIPE'}: ${li >= 0 ? S.levels[li] : 'no level there'}`;
}

export function initLens(canvas: HTMLCanvasElement, request: () => void): void {
  const pos = (e: MouseEvent): Pt => {
    const r = canvasBox(canvas);
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const onDivider = (p: Pt) => lensMode() === 'swipe' && Math.abs(p[0] - S.settings.swipe * canvas.clientWidth) < 8;

  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button === 0 && onDivider(pos(e))) {
        dragging = true;
        canvas.setPointerCapture(e.pointerId);
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    },
    { capture: true },
  );

  canvas.addEventListener(
    'pointermove',
    (e) => {
      const p = pos(e);
      cursor = p;
      if (dragging) {
        S.settings.swipe = Math.max(0.03, Math.min(0.97, p[0] / canvas.clientWidth));
        e.stopImmediatePropagation();
        request();
      } else {
        if (lensMode() === 'lens') request();
        if (onDivider(p)) {
          canvas.style.cursor = 'ew-resize';
          e.stopImmediatePropagation();
        }
      }
    },
    { capture: true },
  );

  const stop = (e: PointerEvent) => {
    if (dragging) {
      dragging = false;
      saveSettings();
      e.stopImmediatePropagation();
    }
  };
  canvas.addEventListener('pointerup', stop, { capture: true });
  canvas.addEventListener('pointercancel', stop, { capture: true });
  canvas.addEventListener('pointerleave', () => {
    cursor = null;
    if (lensMode() === 'lens') request();
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (e.altKey && lensMode() === 'lens') {
        e.preventDefault();
        e.stopImmediatePropagation();
        S.settings.lensRadius = Math.max(50, Math.min(500, S.settings.lensRadius * Math.exp(-e.deltaY * 0.0015)));
        saveSettings();
        request();
      }
    },
    { capture: true, passive: false },
  );
}
