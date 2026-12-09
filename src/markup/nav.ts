// Jumping to a place in the stack: a level plus a box in stack px. Used by the
// comment list, the issue register, search hits and issue links (#issue=ID).
import * as A from '../actions.ts';
import { S, emit, saveSettings } from '../state.ts';
import { bbox, type Markup } from './model.ts';
import { MK, flash, markupsChanged } from './store.ts';

let size = () => ({ w: 1000, h: 700 });
export function bindNav(fn: () => { w: number; h: number }): void {
  size = fn;
}

/** Focus a level and frame a box (stack px) so it fills about `fill` of the window. */
export function gotoBox(level: string, box: [number, number, number, number], fill = 0.35, minZoom = 0): void {
  const { w, h } = size();
  const bw = Math.max(box[2] - box[0], 30), bh = Math.max(box[3] - box[1], 30);
  let z = Math.min((w * fill) / bw, (h * fill) / bh);
  z = Math.max(minZoom, Math.min(A.MAX_ZOOM, z));
  // never zoom further out than a whole sheet would need
  z = Math.max(z, 0.05);
  S.view.zoom = z;
  S.view.x = w / 2 - ((box[0] + box[2]) / 2) * z;
  S.view.y = h / 2 - ((box[1] + box[3]) / 2) * z;
  const i = S.levels.indexOf(level);
  if (i >= 0) A.setFocus(i);
  saveSettings();
  emit('render', 'status');
}

export function gotoMarkup(m: Markup, opts: { select?: boolean } = {}): void {
  const b = bbox(m);
  if (m.type === 'note') {
    b[2] = b[0] + 40;
    b[3] = b[1] + 36;
  }
  // make sure the markup's sheet set is on, so it is not floating over nothing
  const sh = S.project.sheets.find((s) => s.id === m.sheet);
  if (sh && !S.settings.activeSets.includes(sh.set)) {
    S.settings.activeSets = S.project.sets.map((s) => s.id).filter((id) => id === sh.set || S.settings.activeSets.includes(id));
    emit('panels');
  }
  gotoBox(m.level, b, 0.3);
  if (opts.select !== false) MK.selected = [m.id];
  if (!MK.prefs.showAll || MK.prefs.hiddenAuthors.includes(m.author) || m.hidden) {
    // the user asked to see it: it is drawn while selected
  }
  flash(m.id);
  markupsChanged();
}
