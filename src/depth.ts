// The depth window: how many floors above and how many below the focus floor
// are drawn as ghosts. The two sides are independent, and both are offsets from
// the focus floor, so the window travels with the focus and is simply cut off
// at the top and bottom of the building. Pure functions (no DOM, no app state).

export interface DepthWindow {
  above: number;
  below: number;
}

export type DepthPreset = 'both' | 'above' | 'below' | 'all' | 'focus';
/** in the order the rail shows them and W cycles through them */
export const DEPTH_PRESETS: DepthPreset[] = ['both', 'above', 'below', 'all', 'focus'];

/** Whole floors, 0 .. n-1 on each side (n = number of levels). */
export function clampWindow(w: DepthWindow, n: number): DepthWindow {
  const c = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(Math.max(0, n - 1), Math.round(v))) : 0);
  return { above: c(w.above), below: c(w.below) };
}

export function presetWindow(p: DepthPreset, n: number): DepthWindow {
  const all = Math.max(0, n - 1);
  if (p === 'both') return clampWindow({ above: 1, below: 1 }, n);
  if (p === 'above') return clampWindow({ above: 1, below: 0 }, n);
  if (p === 'below') return clampWindow({ above: 0, below: 1 }, n);
  if (p === 'all') return { above: all, below: all };
  return { above: 0, below: 0 };
}

/** The preset a window is equal to, if any ("all" also when it only covers the building from this focus floor). */
export function matchPreset(w: DepthWindow, n: number, focus?: number): DepthPreset | null {
  for (const p of DEPTH_PRESETS) {
    const q = presetWindow(p, n);
    if (q.above === w.above && q.below === w.below) return p;
  }
  if (focus != null && n > 2) {
    const r = shownRange(focus, w, n);
    if (r.lo === 0 && r.hi === n - 1 && w.above > 1 && w.below > 1) return 'all';
  }
  return null;
}

/** Lowest and highest level index inside the window, cut off at the ends of the building. */
export function shownRange(focus: number, w: DepthWindow, n: number): { lo: number; hi: number } {
  return { lo: Math.max(0, focus - w.below), hi: Math.min(n - 1, focus + w.above) };
}

/**
 * A handle of the rail control was dragged to (or the track clicked at) `level`.
 * The top handle can only sit on or above the focus floor, the bottom handle on
 * or below it: the focus floor always stays between the two.
 */
export function dragHandle(w: DepthWindow, handle: 'above' | 'below', level: number, focus: number, n: number): DepthWindow {
  const l = Math.max(0, Math.min(n - 1, Math.round(level)));
  return handle === 'above' ? { above: Math.max(0, l - focus), below: w.below } : { above: w.above, below: Math.max(0, focus - l) };
}

/** A click on the track beside `level`: above the focus it sets the top end, below it the bottom end, on it it closes both. */
export function clickTrack(w: DepthWindow, level: number, focus: number, n: number): DepthWindow {
  if (level > focus) return dragHandle(w, 'above', level, focus, n);
  if (level < focus) return dragHandle(w, 'below', level, focus, n);
  return { above: 0, below: 0 };
}

/** Short text for tooltips and bookmarks: "±1", "+1", "−2", "+3 −1", "all", "focus". */
export function windowLabel(w: DepthWindow, n: number): string {
  if (w.above === 0 && w.below === 0) return 'focus';
  if (w.above >= n - 1 && w.below >= n - 1) return 'all';
  if (w.above === w.below) return `±${w.above}`;
  return [w.above ? `+${w.above}` : '', w.below ? `−${w.below}` : ''].filter(Boolean).join(' ');
}

// ---------------------------------------------------------------- non-adjacent floor picking
/** Clean sorted unique level indices in 0 .. n-1, or null if in contiguous range mode. */
export function normalisePicked(picked: unknown, n: number): number[] | null {
  if (!Array.isArray(picked)) return null;
  const set = new Set<number>();
  for (const v of picked) {
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < n) set.add(v);
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * Ctrl+clicking (or clicking the pick dot on) level `target` on the rail.
 * Starting from range mode (`picked === null`), picks the current focus floor
 * plus `target` — so only those exact floors are shown (e.g. L1 + L6).
 * In picked mode, adds or removes `target`; if the focus floor itself is
 * unpicked while other picked floors remain, focus moves to the nearest one.
 */
export function togglePickedLevel(
  picked: number[] | null,
  target: number,
  focus: number,
  n: number,
): { picked: number[]; focus: number } {
  const f = Math.max(0, Math.min(n - 1, focus));
  const t = Math.max(0, Math.min(n - 1, Math.round(target)));
  if (picked === null) {
    const init = t === f ? [f] : [f, t].sort((a, b) => a - b);
    return { picked: init, focus: f };
  }
  const active = new Set<number>([...(normalisePicked(picked, n) ?? []), f]);
  if (!active.has(t)) {
    active.add(t);
    return { picked: [...active].sort((a, b) => a - b), focus: f };
  }
  if (active.size <= 1) return { picked: [f], focus: f };
  active.delete(t);
  const list = [...active].sort((a, b) => a - b);
  let nextFocus = f;
  if (t === f) {
    nextFocus = list.reduce((best, i) => (Math.abs(i - f) < Math.abs(best - f) ? i : best), list[0]);
  }
  return { picked: list, focus: nextFocus };
}
