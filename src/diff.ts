// Diff view: the focus level in one colour, a neighbouring level in the
// complementary colour, multiplied onto white. Linework that is the same on
// both floors turns dark; whatever only one floor has keeps its colour.
import { diffWeights } from './aidmath.ts';
import { sideName, stackPair } from './stacks.ts';
import { S, emit, saveSettings, sheetsAt, toast } from './state.ts';
import type { SheetInfo } from './types.ts';

export const DIFF_FOCUS = '#e8202a';
export const DIFF_OTHER = '#00a3cc';

/** The renderer's cached, tinted, viewport-sized rendering of a sheet (null if off screen). */
export type LayerFn = (sheet: SheetInfo, tint: string, tag: string) => HTMLCanvasElement | null;

export function diffActive(): boolean {
  return S.settings.diff && S.mode !== 'align';
}

/** Level the focus level is compared with, or -1 at the top/bottom of the building. */
export function diffOther(focus = S.focus): number {
  const w = S.settings.diffWith;
  if (w != null) return w >= 0 && w < S.levels.length && w !== focus ? w : -1;
  const i = focus + S.settings.diffDir;
  return i >= 0 && i < S.levels.length ? i : -1;
}

export function toggleDiff(): void {
  S.settings.diff = !S.settings.diff;
  saveSettings();
  emit('render', 'rail', 'status');
  const pair = stackPair();
  if (S.settings.diff && pair) toast(`Compare: ${sideName(pair[0])} red, ${sideName(pair[1])} blue, the same on both dark`);
  else if (S.settings.diff) {
    const o = diffOther();
    toast(o < 0 ? `Diff view: ${S.levels[S.focus]} has no level ${S.settings.diffDir < 0 ? 'below' : 'above'}` : `Diff view: ${S.levels[S.focus]} against ${S.levels[o]}`);
  } else toast('Diff view off');
}

/** Compare the focus level with one fixed level (null: back to the neighbour below/above). */
export function setDiffWith(level: number | null): void {
  S.settings.diffWith = level;
  saveSettings();
  emit('render', 'rail', 'status');
}

export function setDiffDir(dir: -1 | 1): void {
  S.settings.diffWith = null;
  S.settings.diffDir = dir;
  saveSettings();
  emit('render', 'rail', 'status');
}

/**
 * Canvas filter that reduces a sheet to its ink before it is tinted: every
 * channel becomes 6 x mean(r, g, b) - 4.6, clamped. White paper and pale area
 * fills end up white; linework of any colour (the sheets draw ducts in cyan,
 * magenta, yellow...) ends up black, so the tint that follows gives one
 * colour per level instead of a mix of the sheet's own colours.
 */
export function diffInkFilter(): string {
  const id = 'fsv-diff-ink';
  if (!document.getElementById(id)) {
    const holder = document.createElement('div');
    holder.innerHTML =
      `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute" aria-hidden="true">` +
      `<filter id="${id}" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">` +
      `<feColorMatrix type="matrix" values="2 2 2 0 -4.6  2 2 2 0 -4.6  2 2 2 0 -4.6  0 0 0 1 0"/></filter></svg>`;
    document.body.append(holder.firstChild!);
  }
  return `url(#${id})`;
}

export function drawDiff(ctx: CanvasRenderingContext2D, layer: LayerFn): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'multiply';
  const pair = stackPair();
  if (pair) {
    // two stacks of the same floor: one red, the other blue
    for (const sheet of sheetsAt(Math.round(S.focusPos))) {
      for (const side of [0, 1]) {
        if (!pair[side].includes(sheet.set)) continue;
        const canvas = layer(sheet, side ? DIFF_OTHER : DIFF_FOCUS, side ? '|diffB' : '|diffA');
        if (canvas) ctx.drawImage(canvas, 0, 0);
      }
    }
    return;
  }
  for (const w of diffWeights(S.focusPos, S.settings.diffDir, S.levels.length)) {
    for (const sheet of sheetsAt(w.level)) {
      for (const [alpha, tint, tag] of [[w.a, DIFF_FOCUS, '|diffA'], [w.b, DIFF_OTHER, '|diffB']] as const) {
        if (alpha < 0.004) continue;
        const canvas = layer(sheet, tint, tag);
        if (!canvas) break;
        ctx.globalAlpha = alpha;
        ctx.drawImage(canvas, 0, 0);
      }
    }
  }
  ctx.globalAlpha = 1;
}

/** Pre-render what the next wheel step in either direction will blend. */
export function preloadDiff(layer: LayerFn): void {
  for (let f = S.focus - 1; f <= S.focus + 1; f++) {
    if (f < 0 || f >= S.levels.length) continue;
    for (const sheet of sheetsAt(f)) layer(sheet, DIFF_FOCUS, '|diffA');
    const o = diffOther(f);
    if (o >= 0) for (const sheet of sheetsAt(o)) layer(sheet, DIFF_OTHER, '|diffB');
  }
}

/** Layer canvases the diff view keeps alive on top of the normal ones. */
export function diffLayerBudget(): number {
  return diffActive() ? 6 * S.settings.activeSets.length : 0;
}
