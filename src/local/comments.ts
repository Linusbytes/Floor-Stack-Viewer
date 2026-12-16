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
import { MK, beginEdit, byId, mmPerStackPx, pushUndo, saveNow, touched } from '../markup/store.ts';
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
type Reader = Awaited<ReturnType<typeof import('../markup/pdfio.ts').annotationReader>>;

async function bringComments(sheet: SheetInfo, read: Reader, fileName: string): Promise<number> {
  const io = await pdfio();
  if (!S.project.sheets.includes(sheet)) return 0;
  trackSheet(sheet.id);
  const ctx = { id: sheet.id, level: sheet.level, dpi: S.project.dpi, align: alignMat(sheet.id), fileName, mmPerStackPx: mmPerStackPx(sheet.id) };
  const { annots } = read(ctx, sheet.page ?? 1);
  const ms = annots.filter((a) => a.markup && !a.isShx && !a.isReplyOrState).map((a) => a.markup!);
  if (!ms.length) return 0;
  const names = new Set(ms.map((m) => m.id));
  pushUndo(beginEdit(MK.list.filter((m) => m.sheet === sheet.id && names.has(m.pdfName ?? m.id)).map((m) => m.id)));
  MK.list = io.mergeImport(MK.list, ms, [], fileName).markups;
  touched();
  return ms.length;
}

const importing = new Set<string>();

/** Keep the original until every converted page has been saved. Interrupted imports retry on reload. */
export async function bringPending(): Promise<void> {
  const todo = localRecords().filter((r) => r.comments);
  for (const key of new Set(todo.map((r) => r.comments!))) {
    if (importing.has(key)) continue;
    importing.add(key);
    try {
      const f = await idb.get<{ name: string; blob: Blob }>('files', key);
      if (!f) throw new Error('Original PDF missing');
      const read = await (await pdfio()).annotationReader(new Uint8Array(await f.blob.arrayBuffer()));
      const done = [];
      let n = 0;
      for (const rec of todo) {
        if (rec.comments !== key || !localRecords().includes(rec)) continue;
        const sheet = S.project.sheets.find((s) => s.id === rec.sheet.id);
        if (!sheet) continue;
        const count = await bringComments(sheet, read, f.name);
        if (!count) continue;
        n += count;
        done.push(rec);
      }
      if (done.length && await saveNow()) {
        for (const rec of done) await clearPendingComments(rec);
        toast(`${n} PDF comment${n === 1 ? '' : 's'} imported`);
      } else if (!done.length) toast('No editable comments found. The original PDF was retained.');
    } catch (err) {
      console.warn('Pending PDF comments', err);
      toast('PDF comments could not be imported. Reload to retry.');
    } finally {
      importing.delete(key);
    }
  }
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
