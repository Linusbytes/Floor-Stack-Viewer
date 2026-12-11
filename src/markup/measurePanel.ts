// The read-out of the measuring tools (Distance, Perimeter, Area), as PDF-XChange shows it in the corner of
// the page while one of them is armed: the segment being drawn, the running perimeter and area, the
// segment's angle and its run across and up the sheet, and the drawing scale the figures are taken at.
// It is see-through and takes no clicks, so the drawing under it stays in view and in reach. It exists only
// while a measuring tool is armed, and does nothing otherwise.
import { S, on } from '../state.ts';
import type { Pt } from '../types.ts';
import { el } from './commentsUi.ts';
import { TOOL_NAMES, fmtArea, fmtLength, polyArea, polyLength } from './model.ts';
import { mmPerStackPx, sheetAt } from './store.ts';
import { measureDraft } from './tools.ts';

let box: HTMLElement | null = null;
let title: HTMLElement;
let grid: HTMLElement;
let shown = '';

function make(stage: HTMLElement): void {
  title = el('b');
  grid = el('div', { class: 'mi-grid' });
  box = el('div', { id: 'measure-info', role: 'status', 'aria-live': 'off' }, title, grid);
  stage.append(box);
}

/** bottom right, above the locator when that sits there */
function place(stage: HTMLElement): void {
  const mm = document.getElementById('minimap');
  const s = stage.getBoundingClientRect();
  const r = mm && !mm.hidden ? mm.getBoundingClientRect() : null;
  const atCorner = r && r.width > 0 && r.right > s.right - 260 && r.bottom > s.bottom - 220;
  box!.style.bottom = `${atCorner ? Math.round(s.bottom - r!.top + 8) : 12}px`;
}

function update(stage: HTMLElement): void {
  const d = measureDraft();
  if (!d) {
    if (box && !box.hidden) {
      box.hidden = true;
      shown = '';
    }
    return;
  }
  const level = S.levels[S.focus];
  const at = d.cursor ?? d.pts[d.pts.length - 1] ?? null;
  const sheet = at ? sheetAt(level, at) : sheetAt(level, [0, 0]);
  const k = mmPerStackPx(sheet?.id); // mm on site per stack px
  const len = (px: number) => (k > 0 ? fmtLength((px * k) / 1000) : '–');
  const last = d.pts[d.pts.length - 1];
  const seg: [Pt, Pt] | null = last && d.cursor ? [last, d.cursor] : d.pts.length >= 2 ? [d.pts[d.pts.length - 2], last] : null;
  const all = d.cursor && d.pts.length ? [...d.pts, d.cursor] : d.pts;
  const rows: [string, string][] = [];
  const dx = seg ? seg[1][0] - seg[0][0] : 0;
  const dy = seg ? seg[1][1] - seg[0][1] : 0;
  rows.push(['Distance', seg ? len(Math.hypot(dx, dy)) : '–']);
  if (d.tool !== 'distance') rows.push(['Perimeter', all.length >= 2 ? len(polyLength(all, d.tool === 'area' && all.length > 2)) : '–']);
  if (d.tool === 'area') rows.push(['Area', all.length >= 3 && k > 0 ? fmtArea((polyArea(all) * k * k) / 1e6) : '–']);
  // up the sheet counts as positive, as on a drawing
  rows.push(['Angle', seg && (dx || dy) ? `${(((Math.atan2(-dy, dx) * 180) / Math.PI + 360) % 360).toFixed(1)}°` : '–']);
  rows.push(['ΔX', seg ? len(Math.abs(dx)) : '–'], ['ΔY', seg ? len(Math.abs(dy)) : '–']);
  const ratio = k > 0 ? k / (25.4 / (S.project.dpi || 200)) : 0;
  rows.push(['Scale', ratio ? `1:${Number(ratio.toFixed(ratio < 20 ? 1 : 0))}` : 'not set']);
  const name = d.shade ? 'Shade' : TOOL_NAMES[d.tool];
  const sig = name + '|' + rows.map((r) => r[1]).join('|');
  if (!box) make(stage);
  if (box!.hidden || shown === '') {
    box!.hidden = false;
    place(stage);
  }
  if (sig === shown) return;
  shown = sig;
  title.textContent = `${name} Tool`;
  // the cells are made once per tool; afterwards only their text changes
  if (grid.childElementCount !== rows.length * 2 || grid.dataset.tool !== name) {
    grid.dataset.tool = name;
    grid.replaceChildren(...rows.flatMap(([l, v]) => [el('span', { class: 'l' }, `${l}:`), el('span', { class: 'v' }, v)]));
  } else rows.forEach(([, v], i) => {
    const c = grid.children[2 * i + 1];
    if (c.textContent !== v) c.textContent = v;
  });
}

export function initMeasurePanel(stage: HTMLElement): void {
  on('render', () => update(stage));
}
