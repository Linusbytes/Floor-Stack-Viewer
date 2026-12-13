// Stacks (sheet sets) against each other, for a before / after of the same floor:
//   - the order of the stack tabs over the plan (dragged there);
//   - a pair of stacks that Swipe, Lens and Compare (D) show one against the other;
//   - a wheel mode in which the wheel flips between stacks instead of changing floor.
import { S, emit, saveSettings, toast } from './state.ts';
import type { SheetSet } from './types.ts';

const ids = (): string[] => S.project.sets.map((s) => s.id);
export const stackName = (id: string): string => S.project.sets.find((s) => s.id === id)?.name ?? id;

// ---------------------------------------------------------------- tab order
/** The stacks in the order of their tabs: the saved order, then any stack added since. */
export function tabSets(): SheetSet[] {
  const saved = (S.settings.tabOrder ?? []).filter((id) => ids().includes(id));
  const order = [...saved, ...ids().filter((id) => !saved.includes(id))];
  return order.map((id) => S.project.sets.find((s) => s.id === id)!);
}

export function setTabOrder(order: string[]): void {
  S.settings.tabOrder = order.filter((id) => ids().includes(id));
  saveSettings();
  emit('panels', 'status');
}

// ---------------------------------------------------------------- two sides of stacks to compare
/** One or more stacks on each side: [left of the swipe divider / outside the lens / red, right / inside / blue]. */
export type Sides = [string[], string[]];

/** The two sides as they were chosen, shown or not (for the pickers). A stack may be on both sides. */
export function chosenPair(): Sides | null {
  const p = S.settings.lensPair as unknown as [string | string[], string | string[]] | null;
  if (!p) return null;
  const side = (v: string | string[]) => [...new Set(Array.isArray(v) ? v : [v])].filter((id) => ids().includes(id)); // a single id: saved before sides could hold several
  return [side(p[0]), side(p[1])];
}

/**
 * The sides compared with each other, or null: the chosen stacks that are shown. Each side needs one, and the
 * two sides have to differ.
 */
export function stackPair(): Sides | null {
  const p = chosenPair();
  if (!p) return null;
  const act = S.settings.activeSets;
  const a = p[0].filter((id) => act.includes(id)), b = p[1].filter((id) => act.includes(id));
  if (!a.length || !b.length) return null;
  return a.length === b.length && a.every((id) => b.includes(id)) ? null : [a, b];
}

/** A side in words: its stacks in tab order. */
export const sideName = (side: string[]): string => tabSets().filter((s) => side.includes(s.id)).map((s) => s.name).join(' + ');

function startComparing(was: boolean): void {
  const st = S.settings;
  const p = stackPair();
  if (!p || was) return;
  st.lensSets = [];
  if (st.lens === 'off' && !st.diff) st.lens = 'swipe';
  toast(`${sideName(p[0])}  |  ${sideName(p[1])}. Swipe (Y), Lens (L) and Compare (D) now set these against each other.`);
}

export function setStackPair(a: string[], b: string[]): void {
  const st = S.settings;
  st.wheelStacks = false;
  st.lensPair = [a, b];
  st.activeSets = ids().filter((id) => a.includes(id) || b.includes(id) || st.activeSets.includes(id));
  startComparing(false);
  saveSettings();
  emit('render', 'status', 'panels', 'rail');
}

/** Layers pane: puts a stack on a side (0 left, 1 right) or takes it off. Putting it on also shows it. */
export function toggleSide(id: string, side: 0 | 1): void {
  const st = S.settings;
  const was = !!stackPair();
  const p = chosenPair() ?? [[], []];
  const on = !p[side].includes(id);
  p[side] = on ? [...p[side], id] : p[side].filter((x) => x !== id);
  st.lensPair = p[0].length || p[1].length ? p : null;
  if (on) {
    st.wheelStacks = false;
    st.activeSets = ids().filter((x) => x === id || st.activeSets.includes(x));
  }
  startComparing(was);
  saveSettings();
  emit('render', 'status', 'panels', 'rail');
}

export function clearStackPair(): void {
  S.settings.lensPair = null;
  saveSettings();
  emit('render', 'status', 'panels');
}

export function swapStackPair(): boolean {
  const p = chosenPair();
  if (!p || !stackPair()) return false;
  S.settings.lensPair = [p[1], p[0]];
  saveSettings();
  emit('render', 'status', 'panels');
  return true;
}

/** Ribbon button: the two stacks that are shown become the two sides (or the sides are let go). */
export function quickPair(): void {
  if (stackPair()) {
    clearStackPair();
    toast('Stacks are no longer compared with each other');
    return;
  }
  const shown = tabSets().map((s) => s.id).filter((id) => S.settings.activeSets.includes(id));
  if (shown.length === 2) setStackPair([shown[0]], [shown[1]]);
  else toast(shown.length > 2 ? 'More than two stacks are shown: tick Left and Right for each under Layers (several can go on a side)' : 'Show two stacks (their tabs over the plan), or tick Left and Right under Layers');
}
/**
 * The ready-made before | after: the first stack against the last one (the newest drawings), on the focus floor
 * if both have a drawing of it, else on the lowest floor where both do. Used by "Skip the tutorial" and by
 * ?compare in the address. False when the project has no two stacks with a floor in common.
 */
export function showComparison(setFocus: (level: number) => void): boolean {
  const sets = ids();
  if (sets.length < 2) return false;
  const a = sets[0], b = sets[sets.length - 1];
  const both = (i: number) => onLevel(a, S.levels[i]) && onLevel(b, S.levels[i]);
  const level = both(S.focus) ? S.focus : S.levels.findIndex((_, i) => both(i));
  if (level < 0) return false;
  if (level !== S.focus) setFocus(level);
  S.settings.lens = 'swipe';
  S.settings.diff = false;
  setStackPair([a], [b]);
  return true;
}

// ---------------------------------------------------------------- wheel flips between stacks
export const wheelStacks = (): boolean => !!S.settings.wheelStacks && S.mode !== 'align' && S.project.sets.length > 1;

/** The stacks the wheel goes through, in tab order. */
export function wheelPool(): string[] {
  const pool = (S.settings.wheelPool ?? []).filter((id) => ids().includes(id));
  const use = pool.length ? pool : ids();
  return tabSets().map((s) => s.id).filter((id) => use.includes(id));
}

const onLevel = (set: string, level: string) => S.project.sheets.some((s) => s.set === set && s.level === level);

function showOnly(id: string): void {
  S.settings.activeSets = [id];
  saveSettings();
  emit('render', 'status', 'panels', 'rail');
}

/** One wheel notch: the next (dir 1) or previous stack that has a drawing of this floor, round and round. */
export function cycleStack(dir: number): void {
  const level = S.levels[S.focus];
  const pool = wheelPool();
  const here = pool.filter((id) => onLevel(id, level));
  const list = here.length ? here : pool;
  if (!list.length) return;
  const act = S.settings.activeSets;
  const cur = act.length === 1 ? list.indexOf(act[0]) : -1;
  showOnly(list[cur < 0 ? 0 : (cur + Math.sign(dir) + list.length) % list.length]);
}

export function toggleWheelStacks(): void {
  const st = S.settings;
  if (S.project.sets.length < 2) {
    toast('There is one stack only: add a second one to flip between them');
    return;
  }
  if (st.wheelStacks) {
    st.wheelStacks = false;
    const pool = wheelPool();
    st.activeSets = ids().filter((id) => pool.includes(id)); // the stacks it went through are shown together again
    saveSettings();
    emit('render', 'status', 'panels', 'rail');
    toast('Wheel changes floor again');
    return;
  }
  st.wheelPool = st.activeSets.length >= 2 ? [...st.activeSets] : ids();
  st.wheelStacks = true;
  const pool = wheelPool();
  const level = S.levels[S.focus];
  showOnly(pool.find((id) => onLevel(id, level)) ?? pool[0]);
  toast(`Wheel flips between ${pool.length} stacks: ${pool.map(stackName).join('  ›  ')}. PgUp / PgDn change floor. \` leaves.`);
}

/** A click on a stack tab while the wheel flips between stacks: the stack joins or leaves the ones it goes through. */
export function poolToggle(id: string): void {
  const st = S.settings;
  const pool = wheelPool();
  if (pool.includes(id) && st.activeSets.length === 1 && st.activeSets[0] !== id) {
    showOnly(id); // one of them, not the one shown: go to it
  } else if (pool.includes(id)) {
    if (pool.length <= 2) {
      toast('Two stacks have to stay to flip between');
      return;
    }
    st.wheelPool = pool.filter((x) => x !== id);
    if (st.activeSets.includes(id)) cycleStack(1);
    else emit('panels', 'status');
    saveSettings();
  } else {
    st.wheelPool = [...pool, id];
    showOnly(id);
  }
}

export function stackStatus(): string | null {
  if (!wheelStacks()) return null;
  const pool = wheelPool();
  const act = S.settings.activeSets;
  const i = act.length === 1 ? pool.indexOf(act[0]) : -1;
  return `WHEEL FLIPS STACKS: ${i >= 0 ? `${stackName(pool[i])} (${i + 1} of ${pool.length})` : `${pool.length} stacks`}`;
}

export function stackKey(k: string, e: KeyboardEvent): boolean {
  if (k !== '`' || e.shiftKey) return false;
  toggleWheelStacks();
  return true;
}
