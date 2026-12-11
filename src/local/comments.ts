// Comments that arrive inside a PDF added as a drawing (shapes, text, measurements made in PDF-XChange
// Editor, Acrobat or exported from this viewer).
//
// pdf.js draws a page with its annotations, so they used to end up in the picture of the drawing: visible,
// but not selectable and not removable. Now the drawing is drawn from a copy of the file without them
// (pdfio.withoutComments), and they are read from the original file as markups on that sheet, exactly as
// "Import comments" does. Exporting writes them back as annotations, so nothing is lost on the way out.
//
// Markups of an added drawing also stay on the drawing when it is moved by alignment (they are kept in
// stack coordinates, so they are moved by the same change). That is what lets the comments be read at once,
// before the drawing has been placed.
import { apply, invert, mul, type Mat } from '../affine.ts';
import { mapMarkup } from '../markup/arrange.ts';
import { MK, beginEdit, byId, mmPerStackPx, pushUndo, touched } from '../markup/store.ts';
import { S, alignMat, onAlignSaved, toast } from '../state.ts';
import type { SheetInfo } from '../types.ts';
import { idb } from './db.ts';
import { clearPendingComments, localRecords } from './project.ts';

const pdfio = () => import('../markup/pdfio.ts');

/** pdf.js annotation subtypes that become markups (as annotspec.ts SUPPORTED). */
const EDITABLE = new Set(['Text', 'FreeText', 'Line', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Ink', 'Stamp']);

/** How many comments of a page (as pdf.js lists its annotations) could be edited here. */
export function countEditable(annotations: { subtype?: string; titleObj?: { str?: string }; inReplyTo?: string }[]): number {
  return annotations.filter((a) => EDITABLE.has(a.subtype ?? '') && !a.inReplyTo && !/^autocad shx text$/i.test((a.titleObj?.str ?? '').trim())).length;
}

/** The file without its editable comments, or null when it has none (or cannot be rewritten). */
export async function cleanCopy(file: File): Promise<File | null> {
  try {
    const out = await (await pdfio()).withoutComments(new Uint8Array(await file.arrayBuffer()));
    return out ? new File([out.bytes as BlobPart], file.name, { type: 'application/pdf', lastModified: file.lastModified }) : null;
  } catch (err) {
    console.warn('comments:', file.name, err);
    return null;
  }
}

/** Reads the comments of a sheet's page from the file as it was given; they become markups on that sheet. Returns how many. */
export async function bringComments(sheet: SheetInfo, from: Blob, fileName: string): Promise<number> {
  const io = await pdfio();
  trackSheet(sheet.id);
  const ctx = { id: sheet.id, level: sheet.level, dpi: S.project.dpi, align: alignMat(sheet.id), fileName, mmPerStackPx: mmPerStackPx(sheet.id) };
  const { annots } = await io.readPdfAnnotations(new Uint8Array(await from.arrayBuffer()), ctx, sheet.page ?? 1);
  const ms = annots.filter((a) => a.markup && !a.isShx && !a.isReplyOrState).map((a) => a.markup!);
  if (!ms.length) return 0;
  // the drawing was placed while the file was being read: the comments go where it is now
  const now = alignMat(sheet.id);
  if (now.some((v, i) => Math.abs(v - ctx.align[i]) > 1e-9)) {
    const T = mul(now, invert(ctx.align));
    for (const m of ms) mapMarkup(m, (p) => apply(T, p));
  }
  pushUndo(beginEdit(ms.map((m) => m.id)));
  MK.list = io.mergeImport(MK.list, ms, [], fileName).markups;
  touched();
  return ms.length;
}

/** After drawings were added: their comments, read in the background. */
export async function bringAll(list: { sheet: SheetInfo; from: Blob; fileName: string }[]): Promise<void> {
  let n = 0;
  for (const x of list) {
    try {
      n += await bringComments(x.sheet, x.from, x.fileName);
    } catch (err) {
      console.warn('comments:', x.fileName, err);
      toast(`The comments in ${x.fileName} could not be read`);
    }
  }
  if (n) toast(`${n} comment${n > 1 ? 's' : ''} from the PDF${list.length > 1 ? 's' : ''} can be edited and deleted (Comments pane)`);
}

/** Start-up: comments of drawings that were stored for this stack before it was opened (a new stack made from files). */
export async function bringPending(): Promise<void> {
  const todo = localRecords().filter((r) => r.comments);
  const list: { sheet: SheetInfo; from: Blob; fileName: string }[] = [];
  for (const rec of todo) {
    const key = rec.comments!;
    const f = await idb.get<{ name: string; blob: Blob }>('files', key).catch(() => undefined);
    const sheet = S.project.sheets.find((s) => s.id === rec.sheet.id);
    clearPendingComments(rec.sheet.id);
    if (f && sheet) list.push({ sheet, from: f.blob, fileName: f.name });
  }
  await bringAll(list);
  for (const key of new Set(todo.map((r) => r.comments!))) void idb.del('files', key).catch(() => {});
}

// ---------------------------------------------------------------- markups stay on their (added) drawing
const last = new Map<string, Mat>();

/** From now on the markups of this added drawing move with it when its alignment changes. */
export function trackSheet(id: string): void {
  if (!last.has(id)) last.set(id, alignMat(id));
}

function follow(): void {
  for (const rec of localRecords()) {
    const id = rec.sheet.id;
    const now = alignMat(id);
    const was = last.get(id);
    last.set(id, now);
    if (!was || was.every((v, i) => Math.abs(v - now[i]) < 1e-9)) continue;
    const ids = MK.list.filter((m) => m.sheet === id).map((m) => m.id);
    if (!ids.length) continue;
    const T = mul(now, invert(was));
    if (!T.every(Number.isFinite)) continue;
    for (const mid of ids) mapMarkup(byId(mid)!, (p) => apply(T, p));
    touched(ids);
  }
}

/** Start-up, once the alignment is loaded. */
export function followAlignment(): void {
  for (const rec of localRecords()) trackSheet(rec.sheet.id);
  onAlignSaved(follow);
}
