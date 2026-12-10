// Line weights (Ctrl+5), as in PDF-XChange / Acrobat: when switched off, every stroke of the
// drawings is drawn as a hairline (one device pixel) whatever its width in the PDF. SHX text is
// stroked linework, so it thins too. The sheets are then drawn from their PDFs at every zoom
// (sharp.ts); the picture tiles are only shown until that is ready.
import { emit, store } from './state.ts';

let thin = false;
/** Ctrl+5 has been used on this computer: the sharp pass then keeps the other kind ready (see sharp.ts) */
let used = false;
export function lineWeightsUsed(): boolean {
  return used;
}
let btn: HTMLButtonElement | null = null;
const subs = new Set<() => void>();

/** True while line weights are off (hairlines). */
export function thinLines(): boolean {
  return thin;
}

export function onThinLines(fn: () => void): void {
  subs.add(fn);
}

export function setThinLines(on: boolean): void {
  if (on === thin) return;
  thin = on;
  store.set('thinLines', on);
  if (!used) {
    used = true;
    store.set('lineWeightsUsed', true);
  }
  paint();
  subs.forEach((fn) => fn());
  emit('render', 'status');
}

export function toggleThinLines(): void {
  setThinLines(!thin);
}

/** Ctrl+5 (also Ctrl+Numpad 5). Returns true if handled. */
export function lineWeightsKey(e: KeyboardEvent): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return false;
  if (e.key !== '5' && e.code !== 'Digit5' && e.code !== 'Numpad5') return false;
  toggleThinLines();
  return true;
}

function paint(): void {
  if (!btn) return;
  btn.classList.toggle('on', thin);
  btn.setAttribute('aria-pressed', String(thin));
  btn.title = thin ? 'Line weights off: hairlines – Ctrl+5 to show line weights' : 'Line weights shown – Ctrl+5 for hairlines';
}

const ICON =
  '<svg viewBox="0 0 18 18" width="14" height="14" aria-hidden="true"><path d="M2 4h14" stroke="currentColor" stroke-width="3"/><path d="M2 9h14" stroke="currentColor" stroke-width="1.6"/><path d="M2 14h14" stroke="currentColor" stroke-width=".7"/></svg>';

/** Reads the saved state and puts the small toggle at the bottom of the side bar. */
export function initLineWeights(side: HTMLElement | null): void {
  thin = store.get<boolean>('thinLines') === true;
  used = thin || store.get<boolean>('lineWeightsUsed') === true;
  if (side) {
    const foot = document.createElement('div');
    foot.id = 'side-foot';
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lw-btn';
    btn.setAttribute('aria-label', 'Line weights');
    btn.innerHTML = `${ICON}<kbd>Ctrl+5</kbd>`;
    btn.addEventListener('click', () => toggleThinLines());
    foot.append(btn);
    side.append(foot);
  }
  paint();
}
