// Pointer and keyboard input for the markup tools: drawing each type, select /
// move / resize / vertex edit, eraser, calibrate, inline text editing.
// main.ts calls the pointer hooks first; a hook returning true has used the event.
import { pdfQuiet } from '../pdfdocs.ts';
import { S, emit, on, sheetById, sheetsAt, store, toast } from '../state.ts';
import type { Pt } from '../types.ts';
import { cloudPath, drawOne, handleCursor, hitAll, hitHandle, hitMarkup, ptScale, resizeBox, type View } from './draw.ts';
import {
  BOX_TYPES,
  CLOSED_TYPES,
  MEASURE_TYPES,
  POLY_TYPES,
  TEXT_TYPES,
  TOOL_NAMES,
  bbox,
  fmtLength,
  normRect,
  nowIso,
  stampColour,
  translate,
  type Markup,
  type MarkupType,
} from './model.ts';
import { drawSnap, prefetch, snapAt, type Snap } from './snap.ts';
import {
  MK,
  addMarkup,
  beginEdit,
  beginRemove,
  heat,
  byId,
  copySelected,
  deleteMarkups,
  editMarkups,
  levelLocked,
  markupsChanged,
  paste,
  pushUndo,
  redoMarkup,
  select,
  selectedMarkups,
  copyFormat,
  markupAlpha,
  pasteFormat,
  setCalibration,
  setPainter,
  setTool,
  shadeMode,
  shadeStyle,
  sheetAt,
  touched,
  undoMarkup,
  type Tool,
  type UndoEntry,
} from './store.ts';

interface Port extends View {
  toBuilding(sx: number, sy: number): Pt;
  readonly canvas: HTMLCanvasElement;
}
let port: Port;

/** Tools that place one item then hand back to Select, so the user can type. */
const ONE_SHOT: Tool[] = ['note', 'textbox', 'callout', 'typewriter', 'stamp'];
const LINE_TOOLS: Tool[] = ['line', 'arrow', 'distance', 'calibrate'];
const SNAP_TOOLS: Tool[] = ['distance', 'perimeter', 'area', 'calibrate', 'line', 'arrow', 'polygon', 'polyline', 'cloud', 'rect', 'highlight'];
/** Boxes drawn corner to corner: a drag, or a click on each of two opposite corners. A lone click never makes one. */
const CORNER_TOOLS: Tool[] = ['rect', 'ellipse', 'highlight'];
/** Tools whose Shift constraint is "orthogonal from the last point" (the box tools use Shift for a square). */
const ORTHO_TOOLS: Tool[] = [...LINE_TOOLS, 'polygon', 'cloud', 'area', 'polyline', 'perimeter'];

const ptPx = () => S.project.dpi / 72; // stack px per PDF point

// ---------------------------------------------------------------- state
let draft: null | { type: Tool; pts: Pt[]; ink?: Pt[]; down: Pt | null } = null;
/** linework point a handle being dragged has snapped to (shown while it is dragged) */
let dragSnap: Snap | null = null;
let drag: null | {
  kind: 'move' | 'handle' | 'erase' | 'deselect';
  ids: string[];
  start: Pt; // stack
  sx: number;
  sy: number;
  before: UndoEntry | null;
  handle: number;
  moved: boolean;
  orig: Markup[];
  /** eraser: the markups rubbed out so far */
  gone?: Markup[];
} = null;
let cursor: Pt | null = null; // stack, after snapping
let shiftDown = false; // Shift at the last pointer move (a box preview is drawn square)
let snap: Snap | null = null;

function focusSheets(): string[] {
  return sheetsAt(S.focus).map((s) => s.id);
}

/** Cursor position in stack px with snapping and Shift constraint. */
function place(sx: number, sy: number, shift: boolean, from?: Pt): Pt {
  let p = port.toBuilding(sx, sy);
  snap = null;
  if (MK.prefs.snap && MK.tool && SNAP_TOOLS.includes(MK.tool)) {
    const s = snapAt(focusSheets(), p, 10 / S.view.zoom);
    if (s) {
      snap = s;
      p = s.p;
    }
  }
  if (shift && from) {
    const dx = p[0] - from[0], dy = p[1] - from[1];
    p = Math.abs(dx) >= Math.abs(dy) ? [p[0], from[1]] : [from[0], p[1]];
    if (snap) {
      // keep a snap only along the constrained axis
      const s = snapAt(focusSheets(), p, 10 / S.view.zoom);
      snap = s && (Math.abs(s.p[0] - p[0]) < 1e-6 || Math.abs(s.p[1] - p[1]) < 1e-6) ? s : null;
      if (snap) p = Math.abs(dx) >= Math.abs(dy) ? [snap.p[0], from[1]] : [from[0], snap.p[1]];
    }
  }
  return p;
}

/** The point the Shift constraint of the tool being used works from (none for the box tools). */
function orthoFrom(): Pt | undefined {
  if (!draft || !ORTHO_TOOLS.includes(draft.type)) return undefined;
  return draft.pts.at(-1) ?? draft.down ?? undefined;
}

/** Opposite corners of a box drawn from a to p; `square` (Shift) makes the sides equal. */
function cornerBox(a: Pt, p: Pt, square: boolean): [Pt, Pt] {
  if (square) {
    const s = Math.max(Math.abs(p[0] - a[0]), Math.abs(p[1] - a[1]));
    p = [a[0] + (p[0] >= a[0] ? s : -s), a[1] + (p[1] >= a[1] ? s : -s)];
  }
  return normRect(a, p);
}

/** True while a tool is armed that lets existing markups be picked up between two drawings. */
function armedCanGrab(e: { altKey: boolean }): boolean {
  return !!MK.tool && MK.tool !== 'eraser' && MK.tool !== 'calibrate' && !draft && !e.altKey && S.mode === 'view';
}

/** What is under the cursor that a press would pick up: a handle of the selected markup, or a markup. */
function grabTarget(sx: number, sy: number): { id: string; cursor: string } | null {
  const h = hitHandle(sx, sy);
  if (h >= 0) return { id: MK.selected[0], cursor: handleCursor(h) };
  const id = hitMarkup(sx, sy);
  return id ? { id, cursor: 'move' } : null;
}

/**
 * A press on a handle of the selected markup starts resizing it; a press on a markup selects it and
 * starts moving it. Used with no tool armed and, as in PDF-XChange, while a drawing tool is armed
 * (`armed`: Shift then belongs to the tool, so it does not toggle the selection).
 */
function grab(sx: number, sy: number, e: PointerEvent, armed: boolean): boolean {
  const h = hitHandle(sx, sy);
  const p = port.toBuilding(sx, sy);
  if (h >= 0) {
    const m = selectedMarkups()[0];
    if (levelLocked(m.level)) return false;
    prefetch(m.sheet);
    // `before` (the undo snapshot of every markup) is taken at the first movement: a press alone changes nothing
    drag = { kind: 'handle', ids: [m.id], start: p, sx, sy, before: null, handle: h, moved: false, orig: [JSON.parse(JSON.stringify(m))] };
    return true;
  }
  const id = hitMarkup(sx, sy);
  if (!id) return false;
  if (e.shiftKey && !armed) {
    select(MK.selected.includes(id) ? MK.selected.filter((x) => x !== id) : [...MK.selected, id]);
    return true;
  }
  if (!MK.selected.includes(id)) select([id]);
  const ids = MK.selected.filter((x) => !levelLocked(byId(x)?.level ?? ''));
  drag = { kind: 'move', ids, start: p, sx, sy, before: null, handle: -1, moved: false, orig: ids.map((x) => JSON.parse(JSON.stringify(byId(x)))) };
  return true;
}

function canDraw(): boolean {
  if (S.mode !== 'view') {
    toast('Markups are drawn in View mode (Esc)');
    return false;
  }
  if (levelLocked(S.levels[S.focus])) {
    toast(`${S.levels[S.focus]} is locked`);
    return false;
  }
  return true;
}

// ---------------------------------------------------------------- creation
function defaultBox(type: MarkupType, p: Pt): [Pt, Pt] {
  const k = ptPx();
  if (type === 'typewriter') return [p, [p[0] + 160 * k, p[1] + (MK.toolStyle?.fontSize ?? 10) * 1.6 * k]];
  if (type === 'textbox') return [p, [p[0] + 150 * k, p[1] + 40 * k]];
  if (type === 'stamp') {
    const label = MK.prefs.stamp;
    const h = 26 * k;
    const w = Math.max(70, label.length * 10.5 + 18) * k;
    return [[p[0] - w / 2, p[1] - h / 2], [p[0] + w / 2, p[1] + h / 2]];
  }
  const s = 60 * k;
  return [p, [p[0] + s, p[1] + s * 0.6]];
}

function finishTool(m: Markup | null): void {
  draft = null;
  if (m && MK.tool && ONE_SHOT.includes(MK.tool)) {
    MK.tool = null;
    MK.toolStyle = null;
    document.body.dataset.tool = '';
  }
  // any other tool stays armed for the next shape; the new one stays selected, so it can be moved,
  // resized by its handles or restyled at once (pointerDown: grab)
  markupsChanged();
  if (m && (TEXT_TYPES.includes(m.type) || m.type === 'note')) editText(m);
}

function create(type: MarkupType, pts: Pt[], extra: Partial<Markup> = {}): Markup {
  return addMarkup(type, pts, extra);
}

function finishPoly(): void {
  if (!draft) return;
  const type = draft.type as MarkupType;
  const pts = draft.pts.slice();
  const need = CLOSED_TYPES.includes(type) ? 3 : 2;
  if (pts.length < need) {
    toast(`${TOOL_NAMES[type]}: at least ${need} points`);
    return;
  }
  // Area tool in shade mode: a plain filled polygon that only demarcates (no measurement).
  if (type === 'area' && shadeMode()) finishTool(create('polygon', pts, { style: { ...(MK.toolStyle ?? shadeStyle()) }, subject: 'Shade' }));
  else finishTool(create(type, pts));
}

// ---------------------------------------------------------------- pointer hooks
export function pointerDown(sx: number, sy: number, e: PointerEvent): boolean {
  if (e.button !== 0) return false;
  const tool = MK.tool;
  if (tool) {
    // between two drawings an existing markup can be picked up: moved, or resized by a handle (Alt: draw over it)
    if (armedCanGrab(e) && grab(sx, sy, e, true)) return true;
    if (!canDraw()) return true;
    const p = place(sx, sy, e.shiftKey, orthoFrom());
    if (tool !== 'eraser' && MK.selected.length) {
      // a new drawing starts: the last one is done with (Backspace and Delete now belong to the drawing)
      MK.selected = [];
      markupsChanged();
    }
    if (tool === 'eraser') {
      drag = { kind: 'erase', ids: [], start: p, sx, sy, before: beginRemove([]), handle: -1, moved: false, orig: [], gone: [] };
      eraseAt(sx, sy);
      return true;
    }
    if (tool === 'ink') {
      draft = { type: 'ink', pts: [], ink: [port.toBuilding(sx, sy)], down: p };
      return true;
    }
    if (POLY_TYPES.includes(tool as MarkupType)) {
      if (!draft) draft = { type: tool, pts: [p], down: null };
      else {
        const first = draft.pts[0];
        const fs = port.toScreen(first);
        if (CLOSED_TYPES.includes(tool as MarkupType) && draft.pts.length >= 3 && Math.hypot(fs[0] - sx, fs[1] - sy) < 8) {
          finishPoly();
          return true;
        }
        const last = draft.pts[draft.pts.length - 1];
        if (Math.hypot(last[0] - p[0], last[1] - p[1]) * S.view.zoom > 2) draft.pts.push(p);
      }
      emit('render');
      return true;
    }
    if (LINE_TOOLS.includes(tool)) {
      if (draft && draft.pts.length === 1) {
        // second click of a click-click line
        const a = draft.pts[0];
        draft = null;
        commitLine(tool, a, p);
      } else draft = { type: tool, pts: [p], down: p };
      emit('render');
      return true;
    }
    if (CORNER_TOOLS.includes(tool) && draft && draft.type === tool && !draft.down && draft.pts.length === 1) {
      // the second click of a box drawn by two clicks: the opposite corner
      const a = draft.pts[0];
      const far = Math.hypot(...(port.toScreen(p).map((v, i) => v - port.toScreen(a)[i]) as [number, number])) > 6;
      if (far) {
        draft = null;
        finishTool(create(tool as MarkupType, cornerBox(a, p, e.shiftKey)));
      }
      return true;
    }
    // box tools, note, callout, stamp: press, drag, release
    draft = { type: tool, pts: [p], down: p };
    return true;
  }

  // ---- select / move / resize (View mode only)
  if (S.mode !== 'view') return false;
  if (MK.painter && hitHandle(sx, sy) < 0) {
    // format painter: the markup clicked takes the copied formatting; a click on paper (or a pan) does nothing
    const id = hitMarkup(sx, sy);
    if (!id) return false;
    const m = byId(id);
    if (m && levelLocked(m.level)) toast(`${m.level} is locked`);
    else if (pasteFormat([id])) select([id]);
    return true;
  }
  if (grab(sx, sy, e, false)) return true;
  if (MK.selected.length) drag = { kind: 'deselect', ids: [], start: port.toBuilding(sx, sy), sx, sy, before: null, handle: -1, moved: false, orig: [] };
  return false;
}

export function pointerMove(sx: number, sy: number, e: PointerEvent): boolean {
  const tool = MK.tool;
  if (drag) {
    if (!drag.moved && Math.hypot(sx - drag.sx, sy - drag.sy) < 3) return drag.kind !== 'deselect';
    if (!drag.moved && (drag.kind === 'move' || drag.kind === 'handle')) {
      // the first movement: the state to undo to (the markups being dragged, as they were), and from here on
      // only these are redrawn each frame
      drag.before = { ...beginEdit([]), items: new Map(drag.orig.map((o) => [o.id, o])) };
      heat(drag.ids);
    }
    drag.moved = true;
    if (drag.kind === 'move' || drag.kind === 'handle') heat(drag.ids); // still being edited
    if (drag.kind === 'deselect') {
      drag = null;
      return false;
    }
    if (drag.kind === 'erase') {
      eraseAt(sx, sy);
      return true;
    }
    if (drag.kind === 'move') {
      const p = port.toBuilding(sx, sy);
      const dx = p[0] - drag.start[0], dy = p[1] - drag.start[1];
      drag.ids.forEach((id, i) => {
        const m = byId(id);
        if (!m) return;
        m.pts = drag!.orig[i].pts.map((q) => [q[0], q[1]] as Pt);
        if (drag!.orig[i].inks) m.inks = drag!.orig[i].inks!.map((s) => s.map((q) => [q[0], q[1]] as Pt));
        translate(m, dx, dy);
      });
      port.canvas.style.cursor = 'move';
      emit('render');
      return true;
    }
    if (drag.kind === 'handle') {
      const m = byId(drag.ids[0]);
      if (!m) return true;
      const i = drag.handle;
      const o = drag.orig[0];
      // a handle snaps to the drawing's linework like the tool that drew the shape (text and stamps do not)
      let p = port.toBuilding(sx, sy);
      dragSnap = MK.prefs.snap && !TEXT_TYPES.includes(m.type) && m.type !== 'stamp' ? snapAt([m.sheet ?? ''], p, 10 / S.view.zoom) : null;
      if (dragSnap) p = dragSnap.p;
      const n = o.pts.length;
      if (BOX_TYPES.includes(m.type) && n === 2) {
        m.pts = resizeBox(o.pts, i, p, e.shiftKey);
        port.canvas.style.cursor = handleCursor(i);
        emit('render');
        return true;
      }
      if (e.shiftKey && n > 1) {
        const ref = o.pts[BOX_TYPES.includes(m.type) ? 1 - i : i > 0 ? i - 1 : 1];
        const dx = p[0] - ref[0], dy = p[1] - ref[1];
        p = Math.abs(dx) >= Math.abs(dy) ? [p[0], ref[1]] : [ref[0], p[1]];
      }
      m.pts = o.pts.map((q, j) => (j === i ? p : ([q[0], q[1]] as Pt)));
      emit('render');
      return true;
    }
    return true;
  }
  if (tool) {
    shiftDown = e.shiftKey;
    cursor = place(sx, sy, e.shiftKey, orthoFrom());
    if (draft?.type === 'ink' && draft.ink && e.buttons & 1) {
      const p = port.toBuilding(sx, sy);
      const last = draft.ink[draft.ink.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) * S.view.zoom > 1.5) draft.ink.push(p);
    }
    // between two drawings: a markup under the cursor would be picked up, and the cursor says so
    const over = armedCanGrab(e) && !e.buttons ? grabTarget(sx, sy) : null;
    if (over) snap = null;
    MK.hover = over?.id ?? null;
    port.canvas.style.cursor = over ? over.cursor : tool === 'eraser' ? 'cell' : 'crosshair';
    emit('render');
    return true;
  }
  if (S.mode !== 'view' || e.buttons) return false;
  // hover
  const over = grabTarget(sx, sy);
  const id = over?.id ?? null;
  if (id !== MK.hover) {
    MK.hover = id;
    emit('render');
  }
  if (over) {
    port.canvas.style.cursor = over.cursor;
    return true;
  }
  return false;
}

/** Finish an interrupted drag at its last valid position. Do not create a shape or a click. */
export function interruptPointer(): void {
  if (drag && drag.kind !== 'deselect') finishDrag(drag.sx, drag.sy);
  drag = null;
  dragSnap = null;
  if (draft?.down) draft = null;
  emit('render');
}

function finishDrag(sx: number, sy: number): boolean {
  if (drag) {
    const d = drag;
    drag = null;
    if (d.kind === 'deselect') {
      // a click on empty paper drops the selection; a pan (main.ts handled the moves) keeps it
      if (Math.hypot(sx - d.sx, sy - d.sy) < 4 && !hitMarkup(sx, sy)) select([]);
      return false;
    }
    if (d.kind === 'erase') {
      if (d.gone?.length) {
        pushUndo({ ...d.before!, items: new Map(d.gone.map((m) => [m.id, m])) });
        touched();
      }
      return true;
    }
    dragSnap = null;
    if (d.moved) {
      pushUndo(d.before!);
      const now = nowIso();
      for (const id of d.ids) {
        const m = byId(id);
        if (!m) continue;
        m.modified = now;
        // a box dragged inside out by a handle: its corners are stored top-left, bottom-right again
        if (d.kind === 'handle' && BOX_TYPES.includes(m.type) && m.pts.length === 2) m.pts = normRect(m.pts[0], m.pts[1]);
        // a markup dragged onto another sheet of its level follows it (export and measurement scale)
        const b = bbox(m);
        if (d.kind === 'move') m.sheet = sheetAt(m.level, [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2])?.id ?? m.sheet;
      }
      touched(d.ids);
    }
    port.canvas.style.cursor = '';
    return true;
  }
  return false;
}

export function pointerUp(sx: number, sy: number, e: PointerEvent): boolean {
  if (drag) return finishDrag(sx, sy);
  const tool = MK.tool;
  if (!tool || !draft) return !!tool;
  const p = place(sx, sy, e.shiftKey, orthoFrom());
  const down = draft.down;
  const dragged = !!down && Math.hypot(...(port.toScreen(p).map((v, i) => v - port.toScreen(down)[i]) as [number, number])) > 6;

  if (tool === 'ink') {
    const ink = draft.ink ?? [];
    draft = null;
    if (ink.length > 1) finishTool(create('ink', [], { inks: [ink] }));
    else emit('render');
    return true;
  }
  if (POLY_TYPES.includes(tool as MarkupType)) return true;
  if (LINE_TOOLS.includes(tool)) {
    if (dragged && down) {
      draft = null;
      commitLine(tool, down, p);
    } else if (draft) draft.down = null; // click-click: wait for the second click
    return true;
  }
  const type = tool as MarkupType;
  if (CORNER_TOOLS.includes(tool)) {
    // corner to corner: a drag makes the box; a click only sets the first corner and the next click the opposite one
    if (!down) return true;
    if (dragged) {
      draft = null;
      finishTool(create(type, cornerBox(down, p, e.shiftKey)));
    } else {
      draft.down = null;
      emit('render', 'status');
    }
    return true;
  }
  draft = null;
  if (!down) return true;
  if (type === 'note') {
    finishTool(create('note', [down]));
    return true;
  }
  if (type === 'callout') {
    const k = ptPx();
    const end: Pt = dragged ? p : [down[0] + 40 / S.view.zoom, down[1] - 40 / S.view.zoom];
    const w = 120 * k, h = 30 * k;
    const right = end[0] >= down[0];
    const b0: Pt = [right ? end[0] : end[0] - w, end[1] - h / 2];
    const b1: Pt = [b0[0] + w, b0[1] + h];
    const knee: Pt = [(down[0] + end[0]) / 2, end[1]];
    finishTool(create('callout', [down, knee, b0, b1]));
    return true;
  }
  let [a, b] = dragged ? normRect(down, p) : defaultBox(type, down);
  if (dragged && e.shiftKey && type !== 'typewriter') {
    const s = Math.max(b[0] - a[0], b[1] - a[1]);
    b = [a[0] + s, a[1] + s];
  }
  const extra: Partial<Markup> = {};
  if (type === 'stamp') {
    extra.stamp = MK.prefs.stamp;
    extra.style = { ...(MK.toolStyle ?? { ...MK.prefs.defaults.stamp! }), stroke: stampColour(MK.prefs.stamp), textColor: stampColour(MK.prefs.stamp) } as Markup['style'];
    if (!extra.style.width) extra.style.width = 2;
  }
  finishTool(create(type, [a, b], extra));
  return true;
}

function commitLine(tool: Tool, a: Pt, b: Pt): void {
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) * S.view.zoom < 3) return;
  if (tool === 'calibrate') {
    calibrate(a, b);
    return;
  }
  finishTool(create(tool as MarkupType, [a, b]));
}

function eraseAt(sx: number, sy: number): void {
  const ids = hitAll(sx, sy, 5).filter((id) => !levelLocked(byId(id)?.level ?? ''));
  if (!ids.length || !drag) return;
  drag.gone!.push(...MK.list.filter((m) => ids.includes(m.id)));
  MK.list = MK.list.filter((m) => !ids.includes(m.id));
  MK.selected = MK.selected.filter((id) => !ids.includes(id));
  drag.ids.push(...ids);
  MK.rev++;
  markupsChanged();
}

export function doubleClick(sx: number, sy: number): boolean {
  if (MK.tool && POLY_TYPES.includes(MK.tool as MarkupType) && draft) {
    // the double click's first click added a vertex at the same place: drop it
    if (draft.pts.length > 1) {
      const a = draft.pts[draft.pts.length - 1], b = draft.pts[draft.pts.length - 2];
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) * S.view.zoom < 6) draft.pts.pop();
    }
    finishPoly();
    return true;
  }
  if (MK.tool || S.mode !== 'view') return false;
  const id = hitMarkup(sx, sy);
  const m = byId(id);
  if (m && (TEXT_TYPES.includes(m.type) || m.type === 'note' || m.type === 'stamp')) {
    if (m.type === 'stamp') return false;
    editText(m);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- calibrate
let calBox: HTMLElement | null = null;

function calibrate(a: Pt, b: Pt): void {
  const sheet = sheetAt(S.levels[S.focus], [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  if (!sheet) return;
  const stackLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const al = (S.alignment.sheets[sheet.id]?.scale ?? 1) || 1;
  const sheetPx = stackLen / al;
  calBox?.remove();
  const sp = port.toScreen([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  const input = document.createElement('input');
  input.type = 'number';
  input.min = '0';
  input.step = 'any';
  input.placeholder = 'mm';
  input.title = `Real length (mm) for ${sheet.id} · Enter sets the scale · empty + Enter resets to the stated scale`;
  const box = document.createElement('div');
  box.className = 'cal-box';
  box.append(input, document.createTextNode('mm'));
  box.style.left = `${sp[0] + port.canvas.offsetLeft}px`;
  box.style.top = `${sp[1] + port.canvas.offsetTop}px`;
  port.canvas.parentElement!.append(box);
  calBox = box;
  calLine = [a, b];
  input.focus();
  const done = (ok: boolean) => {
    box.remove();
    calBox = null;
    calLine = null;
    if (!ok) return emit('render');
    const v = parseFloat(input.value);
    if (input.value.trim() === '') {
      setCalibration(sheet.id, null);
      toast(`${sheet.id}: stated scale`);
    } else if (v > 0) {
      setCalibration(sheet.id, v / sheetPx);
      toast(`${sheet.id}: calibrated 1:${((v / sheetPx) * S.project.dpi / 25.4).toFixed(1)}`);
    }
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') done(true);
    else if (e.key === 'Escape') done(false);
  });
  input.addEventListener('blur', () => box.isConnected && done(false));
}
let calLine: [Pt, Pt] | null = null;

// ---------------------------------------------------------------- inline text editing
let editor: HTMLTextAreaElement | null = null;

export function editText(m: Markup): void {
  closeEditor();
  if (levelLocked(m.level)) return;
  const before = beginEdit([m.id]);
  const start = m.text;
  heat([m.id]); // redrawn as it is typed
  const ta = document.createElement('textarea');
  ta.className = 'mk-editor' + (m.type === 'note' ? ' note' : '');
  ta.value = m.text;
  ta.spellcheck = true;
  const k = ptScale();
  const position = () => {
    const sp = m.pts.map((p) => port.toScreen(p));
    let x: number, y: number, w: number, h: number;
    if (m.type === 'note') {
      x = sp[0][0] + 24; y = sp[0][1]; w = 240; h = 110;
    } else {
      const [p0, p1] = m.type === 'callout' ? [sp[2], sp[3]] : [sp[0], sp[1]];
      x = Math.min(p0[0], p1[0]); y = Math.min(p0[1], p1[1]);
      w = Math.max(80, Math.abs(p1[0] - p0[0])); h = Math.max(24, Math.abs(p1[1] - p0[1]));
      ta.style.font = `${Math.max(11, m.style.fontSize * k)}px Helvetica, Arial, sans-serif`;
      ta.style.color = m.style.textColor;
    }
    ta.style.left = `${x + port.canvas.offsetLeft}px`;
    ta.style.top = `${y + port.canvas.offsetTop}px`;
    ta.style.width = `${w}px`;
    ta.style.height = `${h}px`;
  };
  position();
  port.canvas.parentElement!.append(ta);
  editor = ta;
  editing = m.id;
  ta.focus();
  ta.addEventListener('input', () => {
    m.text = ta.value;
    heat([m.id]);
    emit('render');
  });
  const commit = () => {
    if (editor !== ta) return;
    editor = null;
    editing = null;
    ta.remove();
    if (m.text !== start) {
      m.modified = nowIso();
      pushUndo(before);
      touched([m.id]);
    } else markupsChanged();
  };
  ta.addEventListener('blur', commit);
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      ta.blur();
    }
  });
}
let editing: string | null = null;

export function closeEditor(): void {
  editor?.blur();
}

// ---------------------------------------------------------------- keys
const KEYS: Record<string, Tool> = {
  t: 'textbox', T: 'typewriter',
  r: 'rect', R: 'ellipse',
  q: 'cloud', Q: 'polygon',
  k: 'ink', K: 'eraser',
  z: 'distance', Z: 'area',
  N: 'note', A: 'arrow', H: 'highlight',
};

/** Shortcut text for tooltips. */
export function keyOf(t: Tool): string {
  for (const [k, v] of Object.entries(KEYS)) if (v === t) return k === k.toUpperCase() && k !== k.toLowerCase() ? `Shift+${k}` : k.toUpperCase();
  return '';
}

/** Keyboard: tool keys, Enter/Backspace while drawing, Delete, copy/paste. Returns true if used. */
export function markupKey(e: KeyboardEvent): boolean {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key;
  if (k === 'Escape' && MK.painter) {
    setPainter(false);
    return true;
  }
  if (mod && e.altKey && S.mode === 'view') {
    // formatting: Ctrl+Alt+C copies the selected markup's, Ctrl+Alt+V gives it to the selected markups
    const code = e.code;
    if (code === 'KeyC') {
      if (copyFormat()) toast('Formatting copied – select markups, then Ctrl+Alt+V');
      return true;
    }
    if (code === 'KeyV') {
      if (!MK.styleClip) toast('No formatting copied yet (Ctrl+Alt+C on a markup)');
      else {
        const n = pasteFormat(MK.selected);
        if (n) toast(`Formatting applied to ${n} markup${n > 1 ? 's' : ''}`);
      }
      return true;
    }
  }
  if (mod) {
    if (S.mode === 'edit') return false; // riser editing keeps its own undo
    const l = k.toLowerCase();
    if (l === 'z' && !e.shiftKey) return undoMarkup() || true;
    if (l === 'y' || (l === 'z' && e.shiftKey)) return redoMarkup() || true;
    if (l === 'c' && MK.selected.length) {
      toast(`Copied ${copySelected()} markup${MK.selected.length > 1 ? 's' : ''}`);
      return true;
    }
    if (l === 'v' && MK.clip.length) {
      const n = paste();
      if (n) toast(`Pasted ${n} on ${S.levels[S.focus]}`);
      return true;
    }
    if (l === 'a' && S.mode === 'view' && !MK.tool) {
      select(MK.list.filter((m) => m.level === S.levels[S.focus]).map((m) => m.id));
      return true;
    }
    return false;
  }
  if (e.altKey) return false;
  if (draft) {
    if (k === 'Enter' && POLY_TYPES.includes(draft.type as MarkupType)) {
      finishPoly();
      return true;
    }
    if (k === 'Backspace' && draft.pts.length > 1) {
      draft.pts.pop();
      emit('render');
      return true;
    }
  }
  if ((k === 'Delete' || k === 'Backspace') && MK.selected.length && S.mode === 'view') {
    deleteMarkups([...MK.selected]);
    return true;
  }
  if (k === 'Enter' && MK.selected.length === 1 && !MK.tool) {
    const m = selectedMarkups()[0];
    if (TEXT_TYPES.includes(m.type) || m.type === 'note') {
      editText(m);
      return true;
    }
  }
  if (S.mode !== 'view') return false;
  const key = k.length === 1 ? (e.shiftKey ? k.toUpperCase() : k.toLowerCase()) : k;
  const t = KEYS[key];
  if (t) {
    toolOn(t);
    return true;
  }
  return false;
}

/** Turn a tool on (or off if it is on). */
export function toolOn(t: Tool | null): void {
  draft = null;
  closeEditor();
  setTool(t);
  if (t && snaps(t)) {
    for (const id of focusSheets()) prefetch(id);
    if (!snapUsed) store.set('snapUsed', (snapUsed = true));
  }
  if (t === 'calibrate') toast('Calibrate: click two points a known distance apart');
}

// ---------------------------------------------------------------- linework ready before it is asked for
// Snapping needs the sheet's linework, read from its PDF (seconds for a dense sheet); until then clicks land
// unsnapped. So it is read ahead: at once for a level stepped to while a snapping tool is armed, and, on a
// computer where such a tool has been used before, in a quiet moment for the level in view.
const snaps = (t: Tool) => MEASURE_TYPES.includes(t as MarkupType) || t === 'calibrate' || SNAP_TOOLS.includes(t);
let snapUsed = false;
let warmTimer = 0;
let warmTries = 0;
function warmLinework(): void {
  if (!MK.prefs.snap) return;
  const armed = !!MK.tool && snaps(MK.tool);
  clearTimeout(warmTimer);
  if (armed) {
    for (const id of focusSheets()) prefetch(id);
    return;
  }
  if (!snapUsed) return;
  warmTries = 0;
  const go = () => {
    // not while the plan is loading or sharpening, or the user is busy (as the PDF warm-up: pdfdocs.ts)
    if (!pdfQuiet() && ++warmTries < 8) return void (warmTimer = window.setTimeout(go, 1500));
    for (const id of focusSheets()) prefetch(id);
  };
  warmTimer = window.setTimeout(go, 1500);
}

/** Esc: drop the drawing in progress, then the tool, then the selection. */
export function markupEscape(): boolean {
  if (MK.painter) {
    setPainter(false);
    return true;
  }
  if (editor) {
    closeEditor();
    return true;
  }
  if (draft) {
    draft = null;
    emit('render', 'status');
    return true;
  }
  if (MK.tool) {
    toolOn(null);
    return true;
  }
  if (MK.selected.length) {
    select([]);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- box select (Shift / Ctrl + drag across markups)
let selBox: [number, number, number, number] | null = null; // screen px

/** Shows (or hides, null) the selection box being dragged. */
export function boxPreview(r: [number, number, number, number] | null): void {
  selBox = r;
  emit('render');
}

/** Selects the markups of the focus level the box touches; with `add` they join the current selection. */
export function boxSelect(r: [number, number, number, number], add: boolean): number {
  selBox = null;
  const a = port.toBuilding(Math.min(r[0], r[2]), Math.min(r[1], r[3]));
  const b = port.toBuilding(Math.max(r[0], r[2]), Math.max(r[1], r[3]));
  const level = S.levels[S.focus];
  const ids = MK.list
    .filter((m) => m.level === level && markupAlpha(m, S.focus) > 0)
    .filter((m) => {
      const bb = bbox(m);
      return bb[0] <= b[0] && bb[2] >= a[0] && bb[1] <= b[1] && bb[3] >= a[1];
    })
    .map((m) => m.id);
  select(add ? [...new Set([...MK.selected, ...ids])] : ids);
  return ids.length;
}

// ---------------------------------------------------------------- overlay: the item being drawn, snap marker
export function drawToolOverlay(ctx: CanvasRenderingContext2D, view: View): void {
  if (selBox) {
    const [x0, y0, x1, y1] = selBox;
    ctx.save();
    ctx.fillStyle = 'rgba(28, 126, 214, 0.08)';
    ctx.strokeStyle = '#1c7ed6';
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 3]);
    ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    ctx.strokeRect(Math.min(x0, x1) + 0.5, Math.min(y0, y1) + 0.5, Math.abs(x1 - x0), Math.abs(y1 - y0));
    ctx.restore();
  }
  const k = ptScale();
  if (calLine) {
    const [a, b] = calLine.map((p) => view.toScreen(p));
    ctx.save();
    ctx.strokeStyle = '#2f9e44';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
    ctx.restore();
  }
  if (dragSnap) drawSnap(ctx, dragSnap, view.toScreen(dragSnap.p));
  const tool = MK.tool;
  if (!tool) return;
  if (snap && cursor && !drag) drawSnap(ctx, snap, view.toScreen(snap.p));
  if (!draft || !cursor) return;
  const type = draft.type;
  const style = MK.toolStyle ?? { ...(MK.prefs.defaults[type as MarkupType] ?? {}) } as Markup['style'];
  const temp = (t: MarkupType, pts: Pt[], extra: Partial<Markup> = {}): Markup => ({
    id: '', type: t, level: '', pts, text: '', style, author: '', subject: '', created: '', modified: '', state: 'None', replies: [], ...extra,
  });
  ctx.save();
  ctx.globalAlpha = 0.85 * (style?.opacity ?? 1);
  if (type === 'ink' && draft.ink) {
    const m = temp('ink', [], { inks: [draft.ink] });
    drawOne(ctx, m, [], [draft.ink.map((p) => view.toScreen(p))], k, true);
  } else if (type === 'calibrate') {
    const a = view.toScreen(draft.pts[0]), b = view.toScreen(cursor);
    ctx.strokeStyle = '#2f9e44';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
    const sh = sheetById(focusSheets()[0] ?? null);
    const al = (sh && S.alignment.sheets[sh.id]?.scale) || 1;
    const set = S.project.sets.find((s) => s.id === sh?.set);
    const mm = set?.scale ? (Math.hypot(cursor[0] - draft.pts[0][0], cursor[1] - draft.pts[0][1]) / al) * (25.4 / S.project.dpi) * set.scale : 0;
    if (mm) {
      ctx.fillStyle = '#2f9e44';
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.fillText(fmtLength(mm / 1000), b[0] + 10, b[1] - 8);
    }
  } else if (LINE_TOOLS.includes(type)) {
    const pts = [draft.pts[0], cursor];
    drawOne(ctx, temp(type as MarkupType, pts, { sheet: sheetAt(S.levels[S.focus], pts[0])?.id }), pts.map((p) => view.toScreen(p)), undefined, k, true);
  } else if (POLY_TYPES.includes(type as MarkupType)) {
    const pts = [...draft.pts, cursor];
    const sp = pts.map((p) => view.toScreen(p));
    const m = temp(type === 'area' && shadeMode() ? 'polygon' : (type as MarkupType), pts, { sheet: sheetAt(S.levels[S.focus], pts[0])?.id });
    if (pts.length > 2 || !CLOSED_TYPES.includes(type as MarkupType)) drawOne(ctx, m, sp, undefined, k, true);
    else {
      ctx.strokeStyle = style.stroke;
      ctx.lineWidth = Math.max(1, style.width * k);
      ctx.beginPath();
      ctx.moveTo(sp[0][0], sp[0][1]);
      ctx.lineTo(sp[1][0], sp[1][1]);
      ctx.stroke();
    }
    for (const p of sp.slice(0, -1)) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(p[0] - 3, p[1] - 3, 6, 6);
      ctx.strokeStyle = '#1c7ed6';
      ctx.lineWidth = 1;
      ctx.strokeRect(p[0] - 3, p[1] - 3, 6, 6);
    }
  } else if (CORNER_TOOLS.includes(type)) {
    // from the first corner (pressed, or clicked and waiting for the second click) to the cursor
    const [a, b] = cornerBox(draft.down ?? draft.pts[0], cursor, shiftDown);
    const sp = [a, b].map((p) => view.toScreen(p));
    drawOne(ctx, temp(type as MarkupType, [a, b]), sp, undefined, k, true);
    if (!draft.down) {
      const c = view.toScreen(draft.pts[0]);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#fff';
      ctx.fillRect(c[0] - 3, c[1] - 3, 6, 6);
      ctx.strokeStyle = '#1c7ed6';
      ctx.lineWidth = 1;
      ctx.strokeRect(c[0] - 3, c[1] - 3, 6, 6);
    }
  } else if (draft.down && type !== 'note' && type !== 'callout') {
    const [a, b] = normRect(draft.down, cursor);
    if (type === 'stamp') {
      const m = temp('stamp', [a, b], { stamp: MK.prefs.stamp, style: { ...style, stroke: stampColour(MK.prefs.stamp), width: style.width || 2 } });
      drawOne(ctx, m, [a, b].map((p) => view.toScreen(p)), undefined, k, true);
    } else if (BOX_TYPES.includes(type as MarkupType)) {
      const sp = [a, b].map((p) => view.toScreen(p));
      if (type === 'typewriter' || type === 'textbox') {
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = '#1c7ed6';
        ctx.lineWidth = 1;
        ctx.strokeRect(sp[0][0], sp[0][1], sp[1][0] - sp[0][0], sp[1][1] - sp[0][1]);
      } else drawOne(ctx, temp(type as MarkupType, [a, b]), sp, undefined, k, true);
    }
  } else if (type === 'callout' && draft.down) {
    const a = view.toScreen(draft.down), b = view.toScreen(cursor);
    ctx.strokeStyle = style.stroke;
    ctx.lineWidth = Math.max(1, style.width * k);
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
  }
  ctx.restore();
  void cloudPath;
}

/** A measuring tool is armed: the points placed so far and where the cursor is (stack px, after snapping). */
export function measureDraft(): { tool: 'distance' | 'perimeter' | 'area'; shade: boolean; pts: Pt[]; cursor: Pt | null } | null {
  const t = MK.tool;
  if (t !== 'distance' && t !== 'perimeter' && t !== 'area') return null;
  return { tool: t, shade: t === 'area' && shadeMode(), pts: draft && draft.type === t ? draft.pts : [], cursor };
}

export function toolStatus(): string | null {
  const t = MK.tool;
  if (!t) return MK.selected.length ? `${MK.selected.length} selected · Del delete · Ctrl+C/V copy to another level · drag handles to edit` : null;
  const name = t === 'eraser' ? 'Eraser' : t === 'calibrate' ? 'Calibrate' : t === 'area' && shadeMode() ? 'Shade' : TOOL_NAMES[t];
  if (POLY_TYPES.includes(t as MarkupType)) return `${name.toUpperCase()}: click points · double-click / Enter finishes · Backspace undoes a point · Shift orthogonal · drag a shape to move it · Esc`;
  if (LINE_TOOLS.includes(t)) return `${name.toUpperCase()}: drag or click two points · Shift orthogonal · snaps to linework · Esc`;
  if (CORNER_TOOLS.includes(t)) {
    if (draft && !draft.down) return `${name.toUpperCase()}: click the opposite corner · Shift square · Esc`;
    return `${name.toUpperCase()}: drag, or click two corners · Shift square${SNAP_TOOLS.includes(t) ? ' · snaps to linework' : ''} · drag a shape to move it, its handles to resize · Esc`;
  }
  return `${name.toUpperCase()} · Esc`;
}

export function initTools(p: Port): void {
  port = p;
  p.canvas.addEventListener('dblclick', (e) => {
    const r = p.canvas.getBoundingClientRect();
    if (doubleClick(e.clientX - r.left, e.clientY - r.top)) e.preventDefault();
  });
  // keep an open text editor in place when the view moves
  p.canvas.addEventListener('wheel', () => closeEditor(), { passive: true });
  // 'rail' is announced when the level or the sheet sets change
  snapUsed = store.get<boolean>('snapUsed') === true;
  let seen = '';
  on('rail', () => {
    const now = focusSheets().join('|');
    if (now === seen) return;
    seen = now;
    warmLinework();
  });
  window.setTimeout(warmLinework, 2500);
  void editing;
  void editMarkups;
}
