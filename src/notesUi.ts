// Side panels, hover tooltip and pointer handling for bookmarks and comments (model: notes.ts).
import { canvasBox } from './canvasBox.ts';
import { windowLabel } from './depth.ts';
import { pinsToStickyNotes } from './markup/pins.ts';
import * as Notes from './notes.ts';
import { N, type Bookmark, type Comment } from './notes.ts';
import { S, emit, levelColour, saveSettings } from './state.ts';
import { h } from './ui.ts';

const $ = (id: string) => document.getElementById(id);

function btn(label: string, onclick: () => void, opts: { title?: string; active?: boolean; cls?: string } = {}) {
  return h('button', { class: 'btn' + (opts.active ? ' active' : '') + (opts.cls ? ' ' + opts.cls : ''), onclick, title: opts.title }, label);
}

function check(label: string, checked: boolean, onchange: (v: boolean) => void, title?: string) {
  const input = h('input', { type: 'checkbox', checked, onchange: () => onchange(input.checked) });
  return h('label', { class: 'check', title }, input, label);
}

/** A delete button that asks once more before it acts. */
function deleteBtn(title: string, fn: () => void) {
  const b: HTMLButtonElement = btn('✕', () => {
    if (b.dataset.armed) return fn();
    b.dataset.armed = '1';
    b.textContent = 'Delete?';
    b.classList.add('danger');
    setTimeout(() => {
      delete b.dataset.armed;
      b.textContent = '✕';
      b.classList.remove('danger');
    }, 2500);
  }, { title, cls: 'mini' });
  return b;
}

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
};
const snippet = (text: string) => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t ? (t.length > 90 ? t.slice(0, 88) + '…' : t) : '(no text)';
};

// ---------------------------------------------------------------- bookmarks
let renaming: string | null = null;

function nameInput(value: string, commit: (v: string) => void, cancel: () => void): HTMLElement {
  const input = h('input', {
    class: 'note-name',
    value,
    maxLength: 80,
    'aria-label': 'Bookmark name',
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit(input.value);
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        cancel();
      }
    },
  });
  return h('div', { class: 'note-row naming' }, input, btn('Save', () => commit(input.value), { cls: 'mini' }), btn('Cancel', cancel, { cls: 'mini' }));
}

function bookmarkRow(b: Bookmark): HTMLElement {
  if (renaming === b.id) {
    const done = () => {
      renaming = null;
    };
    return nameInput(b.name, (v) => { done(); Notes.renameBookmark(b.id, v); }, () => { done(); renderNotes(); });
  }
  const sets = S.project.sets.filter((s) => b.sets.includes(s.id)).map((s) => s.id).join(' + ');
  return h(
    'div',
    { class: 'note-row' },
    h('button', { class: 'note-main', title: 'Go to this view', onclick: () => Notes.gotoBookmark(b.id), 'data-id': b.id },
      h('span', { class: 'lv' }, b.level),
      h('span', { class: 'what' }, b.name, h('small', null, `${Math.round(b.view.zoom * 100)}%${sets ? ' · ' + sets : ''}${b.ghosts ? ` · ghosts ${b.ghosts.on ? `${b.ghosts.picked?.length ? b.ghosts.picked.map((i) => S.levels[i] ?? '?').join('+') : windowLabel({ above: b.ghosts.above ?? b.ghosts.depth, below: b.ghosts.depth }, S.levels.length)} ${Math.round(b.ghosts.opacity * 100)}%` : 'off'}` : ''}`))),
    btn('✎', () => { renaming = b.id; renderNotes(); }, { title: 'Rename', cls: 'mini' }),
    deleteBtn('Delete this bookmark', () => Notes.deleteBookmark(b.id)),
  );
}

function bookmarksBody(): Node[] {
  const st = S.settings;
  const kids: (Node | null)[] = [
    N.pending
      ? nameInput(N.pending.name, (v) => Notes.commitBookmark(v), () => Notes.cancelBookmark())
      : h('div', { class: 'buttons' }, btn('Bookmark this view', () => Notes.startBookmark(), { title: 'Save the level, pan/zoom and sheet sets you are looking at (B)' })),
    N.pending ? h('p', { class: 'hint' }, `Name the view of ${N.pending.level} – Enter saves, Esc cancels.`) : null,
    N.bookmarks.length
      ? h('div', { class: 'note-list' }, ...N.bookmarks.map(bookmarkRow))
      : h('p', { class: 'hint' }, 'No bookmarks yet. Press B to save the view you are looking at; click a bookmark to come back to it.'),
    check('Bookmarks also keep the ghost depth and opacity', st.bookmarkGhosts, (v) => { st.bookmarkGhosts = v; saveSettings(); }),
  ];
  return kids.filter((k): k is Node => !!k);
}

// ---------------------------------------------------------------- comments
let snippets = new Map<string, HTMLElement>();

function commentEditor(c: Comment): HTMLElement {
  const area = h('textarea', {
    id: 'note-text',
    rows: 4,
    placeholder: 'Write the comment…',
    value: c.text,
    oninput: () => {
      Notes.setCommentText(c.id, area.value);
      const s = snippets.get(c.id);
      if (s) s.textContent = snippet(c.text);
      refreshMeta();
    },
  });
  return h(
    'div',
    { class: 'note-edit' },
    h('p', { class: 'meta' }, `Comment on ${c.level}${c.sheet ? ` · ${c.sheet}` : ' · every stack'}`, c.created ? ` · ${when(c.created)}` : '', ` · X ${c.x.toFixed(0)}  Y ${c.y.toFixed(0)}`),
    area,
    h('div', { class: 'buttons' },
      check('Resolved', !!c.resolved, (v) => Notes.setResolved(c.id, v)),
      h('span', { class: 'grow' }),
      btn('Go to', () => Notes.gotoComment(c.id), { title: 'Show its level with the pin in the middle of the window', cls: 'mini' }),
      btn('Close', () => Notes.selectComment(null), { title: 'Deselect (Esc)', cls: 'mini' }),
      deleteBtn('Delete this comment', () => Notes.deleteComment(c.id))),
  );
}

function commentRow(c: Comment): HTMLElement {
  const text = h('span', { class: 'text' }, snippet(c.text));
  snippets.set(c.id, text);
  const li = S.levels.indexOf(c.level);
  const tint = li < 0 ? '#868e96' : levelColour(li); // the colour that level is drawn in
  return h('button', {
    class: 'note-main comment' + (c.resolved ? ' resolved' : '') + (c.id === N.selected ? ' cur' : ''),
    style: `--tint:${tint}`,
    title: `${c.resolved ? 'Resolved. ' : ''}Go to this comment`,
    'data-id': c.id,
    'data-li': li, // orient.ts keeps --tint current when the focus level changes
    onclick: () => Notes.gotoComment(c.id),
  }, h('span', { class: 'lv' }, c.level || '?'), h('span', { class: 'what' }, text));
}

let metaEl: HTMLElement | null = null;
function metaKids(): (Node | string)[] {
  const open = N.comments.filter((c) => !c.resolved).length;
  const out: (Node | string)[] = [`notes.json: ${N.bookmarks.length} bookmark${N.bookmarks.length === 1 ? '' : 's'} · ${N.comments.length} comment${N.comments.length === 1 ? '' : 's'}${N.comments.length ? ` (${open} open)` : ''}`];
  if (N.dirty) out.push(h('span', { class: 'dirty', title: 'Kept in this browser. Export and put notes.json in the project folder to share them.' }, ' · edited, not exported'));
  return out;
}
function refreshMeta(): void {
  metaEl?.replaceChildren(...metaKids());
}

function commentsBody(): Node[] {
  const st = S.settings;
  snippets = new Map();
  const sel = Notes.commentById(N.selected);
  const order = [...N.comments].sort((a, b) => S.levels.indexOf(b.level) - S.levels.indexOf(a.level) || a.created.localeCompare(b.created));
  metaEl = h('p', { class: 'meta' }, ...metaKids());
  const kids: (Node | null)[] = [
    h('div', { class: 'buttons' }, btn(N.placing ? 'Click the plan… (Esc)' : 'Add comment', () => Notes.togglePlacing(), { active: N.placing, title: 'Pin a comment to a point on the focus level (C)' })),
    N.placing ? h('p', { class: 'hint' }, `Click the plan to drop the pin on ${S.levels[S.focus]}. Esc cancels.`) : null,
    sel ? commentEditor(sel) : null,
    order.length
      ? h('div', { class: 'note-list' }, ...order.map(commentRow))
      : h('p', { class: 'hint' }, 'No comments yet. Press C, then click the plan to pin one to that spot on the focus level. Hover a pin to read it; click it to edit.'),
    check('Show comment pins on the plan', st.commentPins, (v) => { st.commentPins = v; saveSettings(); emit('render'); }),
    check('Show pins of resolved comments', st.resolvedPins, (v) => { st.resolvedPins = v; saveSettings(); emit('render'); }),
    metaEl,
    h('div', { class: 'buttons' },
      btn('Export notes.json', () => void Notes.exportNotes(), { title: 'Bookmarks and comments. Put the file in the project folder (public/project/notes.json) to share them.' }),
      btn('Import…', () => void Notes.importNotes(), { title: 'Load a notes.json (replaces the bookmarks and comments shown)' }),
      btn('Revert', () => void Notes.revertNotes(), { title: 'Reload notes.json from the project folder' })),
    order.length
      ? h('div', { class: 'buttons' },
        btn('Turn into sticky notes', () => void pinsToStickyNotes(), { title: 'Adds a sticky-note markup at every pin, with its text: they can then be moved, styled and replied to like any markup. The pins stay. PDF exports include the pins either way.' }))
      : null,
  ];
  return kids.filter((k): k is Node => !!k);
}

// ---------------------------------------------------------------- panels
/** The two <details> panels; ui.ts puts them in the side bar. */
export function notesPanels(): HTMLElement[] {
  return [
    h('details', { open: true, id: 'p-bookmarks' }, h('summary', null, 'Bookmarks'), h('div', { id: 'p-bookmarks-body', class: 'note-body' }, ...bookmarksBody())),
    h('details', { open: true, id: 'p-comments' }, h('summary', null, 'Comments'), h('div', { id: 'p-comments-body', class: 'note-body' }, ...commentsBody())),
  ];
}

function reveal(el: HTMLElement | null): void {
  if (!el) return;
  const d = el.closest('details');
  if (d) d.open = true;
  el.scrollIntoView({ block: 'nearest' });
}

/** Re-render the two panel bodies in place. */
export function renderNotes(): void {
  document.body.toggleAttribute('data-placing', N.placing);
  const bm = $('p-bookmarks-body');
  const cm = $('p-comments-body');
  if (!bm || !cm) return;
  bm.replaceChildren(...bookmarksBody());
  cm.replaceChildren(...commentsBody());
  const name = bm.querySelector<HTMLInputElement>('input.note-name');
  if (name) {
    reveal(name);
    name.focus();
    name.select();
  }
  if (N.focusText) {
    N.focusText = false;
    const area = $('note-text') as HTMLTextAreaElement | null;
    reveal(area?.parentElement ?? null);
    area?.focus();
  }
  if (N.hover !== tipFor) hideTip();
}

/** Extra text for the status line. */
export function statusHint(): string | null {
  return N.placing ? `COMMENT: click to pin a comment on ${S.levels[S.focus]} · Esc cancels` : null;
}

// ---------------------------------------------------------------- hover tooltip
let tip: HTMLElement | null = null;
let tipFor: string | null = null;

function hideTip(): void {
  tipFor = null;
  tip?.classList.remove('show');
}

function showTip(c: Comment, canvas: HTMLCanvasElement, view: Notes.ViewPort): void {
  if (!tip) return;
  const stage = tip.parentElement!;
  tip.replaceChildren(
    h('div', { class: 'head' }, c.level, c.resolved ? ' · resolved' : '', c.created ? ` · ${when(c.created)}` : ''),
    h('div', { class: 'body' + (c.text.trim() ? '' : ' empty') }, c.text.trim() || 'No text yet – click the pin to write it.'),
  );
  tip.classList.add('show');
  tipFor = c.id;
  const [sx, sy] = view.toScreen([c.x, c.y]);
  const x = Math.min(canvas.offsetLeft + sx + 20, stage.clientWidth - tip.offsetWidth - 6);
  let y = canvas.offsetTop + sy + 10;
  if (y + tip.offsetHeight > stage.clientHeight - 26) y = canvas.offsetTop + sy - 30 - tip.offsetHeight;
  tip.style.left = `${Math.max(4, x)}px`;
  tip.style.top = `${Math.max(4, y)}px`;
}

/** Call once after the UI exists. Adds the tooltip and the hover handling on the plan. */
export function initNotes(view: Notes.ViewPort, canvas: HTMLCanvasElement): void {
  Notes.bindPort(view);
  Notes.onNotes(renderNotes);
  tip = h('div', { id: 'pin-tip', role: 'tooltip' });
  canvas.parentElement!.append(tip);

  // registered after the main pointer handlers, so the cursor set here wins
  canvas.addEventListener('pointermove', (e) => {
    const r = canvasBox(canvas);
    const id = e.buttons === 0 && S.mode !== 'align' ? Notes.hitPin(e.clientX - r.left, e.clientY - r.top) : null;
    if (id !== N.hover) {
      N.hover = id;
      emit('render');
    }
    const c = Notes.commentById(id);
    if (c) {
      if (tipFor !== c.id) showTip(c, canvas, view);
    } else hideTip();
    if (N.placing) canvas.style.cursor = 'crosshair';
    else if (c && S.mode === 'view') canvas.style.cursor = 'pointer';
  });
  const off = () => {
    hideTip();
    if (N.hover != null) {
      N.hover = null;
      emit('render');
    }
  };
  canvas.addEventListener('pointerleave', off);
  canvas.addEventListener('pointerdown', off);
  canvas.addEventListener('wheel', off, { passive: true });
  renderNotes();
}
