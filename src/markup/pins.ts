// Pinned comments (notes.ts) as markups, so they travel with every PDF / XFDF export, and can be
// turned into sticky notes for good. A pin keeps its own id with a "pin-" prefix: an export of a
// pin that was already turned into a sticky note is not written twice.
import { N, type Comment } from '../notes.ts';
import { S, toast } from '../state.ts';
import { nowIso, type Markup } from './model.ts';
import { MK, author, beginEdit, byId, pushUndo, sheetAt, styleFor, touched } from './store.ts';

export const pinMarkupId = (c: Comment) => `pin-${c.id}`;

/** Lines the text takes in a box `width` points wide (Helvetica is about half a point per point of size). */
function lineCount(text: string, width: number, size: number): number {
  const perLine = Math.max(8, Math.floor(width / (size * 0.5)));
  return text.split(/\r?\n/).reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0);
}

/**
 * A pin as a markup on the sheet under it: a sticky note at the pin, or (readable) a callout whose
 * box shows the text, for a flattened copy where a sticky note would only be an icon.
 */
export function pinAsMarkup(c: Comment, readable = false): Markup | null {
  const sh = S.project.sheets.find((s) => s.id === c.sheet && s.level === c.level) ?? sheetAt(c.level, [c.x, c.y]);
  if (!sh) return null;
  const now = nowIso();
  const common = {
    id: pinMarkupId(c),
    level: c.level,
    sheet: sh.id,
    text: c.text || '(comment)',
    author: author(),
    subject: 'Comment',
    created: c.created || now,
    modified: now,
    state: c.resolved ? ('Completed' as const) : ('None' as const),
    replies: [],
  };
  if (!readable) return { ...common, type: 'note', pts: [[c.x, c.y]], style: styleFor('note') };
  const k = (S.project.dpi || 200) / 72; // stack px per point
  const style = styleFor('callout');
  const w = 170;
  const hgt = lineCount(common.text, w - 8, style.fontSize) * style.fontSize * 1.2 + 8;
  const x0 = c.x + 24 * k;
  const y1 = c.y - 12 * k;
  const y0 = y1 - hgt * k;
  return { ...common, type: 'callout', pts: [[c.x, c.y], [x0, (y0 + y1) / 2], [x0, y0], [x0 + w * k, y1]], style };
}

/** The pins to add to an export, by sheet: those not already turned into sticky notes. */
export function pinsForExport(flat: boolean): Markup[] {
  const out: Markup[] = [];
  for (const c of N.comments) {
    if (byId(pinMarkupId(c))) continue;
    if (flat && c.resolved && !S.settings.resolvedPins) continue; // a flattened copy follows what the plan shows
    const m = pinAsMarkup(c, flat);
    if (m) out.push(m);
  }
  return out;
}

/** Turns the pinned comments into sticky-note markups (one undo step). The pins themselves stay. */
export function pinsToStickyNotes(): number {
  const add = N.comments.filter((c) => !byId(pinMarkupId(c))).map((c) => pinAsMarkup(c)).filter((m): m is Markup => !!m);
  const skipped = N.comments.length - add.length;
  if (!add.length) {
    toast(N.comments.length ? 'Every pinned comment already has a sticky note' : 'No pinned comments to turn into sticky notes');
    return 0;
  }
  pushUndo(beginEdit([]));
  MK.list.push(...add);
  touched(add.map((m) => m.id));
  const off = N.comments.filter((c) => !byId(pinMarkupId(c))).length;
  toast(`${add.length} pinned comment${add.length > 1 ? 's' : ''} are now sticky notes (Ctrl+Z undoes)` + (off ? ` · ${off} not on a sheet` : '') + (skipped - off > 0 ? ` · ${skipped - off} already had one` : ''));
  return add.length;
}
