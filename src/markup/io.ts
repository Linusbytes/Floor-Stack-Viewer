// Import / export of markups: annotated sheet PDFs (PDF-XChange / Acrobat
// compatible), XFDF per sheet, flattened copies, and markups.json. The PDF
// work itself is in pdfio.ts / xfdf.ts (pdf-lib, loaded on first use).
import * as A from '../actions.ts';
import { adoptNotesFile, notesForFile, parseNotes } from '../notes.ts';
import { reportChunkError, sheetPdfUrl } from '../pdfdocs.ts';
import { S, alignMat, sheetById, toast } from '../state.ts';
import type { SheetInfo } from '../types.ts';
import { el } from './commentsUi.ts';
import type { Markup } from './model.ts';
import { pinsForExport } from './pins.ts';
import { MK, markupFileText, measureLabel, mmPerStackPx, openMarkupFile, pushUndo, touched } from './store.ts';

type PdfIo = typeof import('./pdfio.ts');
type Xfdf = typeof import('./xfdf.ts');
let io: Promise<[PdfIo, Xfdf]> | null = null;
// a failed download is not kept: the next export or import asks again
const lib = () =>
  (io ??= Promise.all([import('./pdfio.ts'), import('./xfdf.ts')]).catch((err) => {
    io = null;
    reportChunkError(err);
    throw err;
  }));

async function sheetBytes(sh: SheetInfo): Promise<Uint8Array> {
  const res = await fetch(sheetPdfUrl(S.base, sh), { cache: 'no-store' });
  if (!res.ok) throw new Error(`${sh.source}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

function ctxOf(sh: SheetInfo) {
  return { id: sh.id, level: sh.level, dpi: S.project.dpi, align: alignMat(sh.id), fileName: sh.source, mmPerStackPx: mmPerStackPx(sh.id) };
}

const base = (name: string) => name.replace(/\.[^.]+$/, '');

/** Saves several files: into a folder the user picks when the browser allows it, otherwise as downloads. */
async function saveMany(files: { name: string; data: BlobPart; mime: string }[]): Promise<void> {
  if (files.length === 1) return A.saveFile(files[0].name, files[0].data, files[0].mime);
  const pick = (window as any).showDirectoryPicker;
  if (pick) {
    try {
      const dir = await pick({ mode: 'readwrite' });
      for (const f of files) {
        const h = await dir.getFileHandle(f.name, { create: true });
        const w = await h.createWritable();
        await w.write(new Blob([f.data], { type: f.mime }));
        await w.close();
      }
      toast(`Saved ${files.length} files to ${dir.name}`);
      return;
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
    }
  }
  for (const f of files) await A.saveFile(f.name, f.data, f.mime);
}

export async function exportMarkups(kind: 'pdf' | 'xfdf' | 'flat' | 'json'): Promise<void> {
  if (kind === 'json') {
    // the pinned comments and bookmarks (notes) go in the same file, so one Save keeps everything drawn
    const file = JSON.parse(markupFileText());
    const notes = notesForFile();
    if (notes.bookmarks.length || notes.comments.length) file.notes = notes;
    return A.saveFile('markups.json', JSON.stringify(file, null, 1) + '\n', 'application/json');
  }
  const bySheet = new Map<string, Markup[]>();
  // pinned comments go with the markups (sticky notes; callouts in a flattened copy), so one export carries every edit
  const pins = pinsForExport(kind === 'flat');
  const fromPins = new Set(pins.map((m) => m.id));
  for (const m of [...MK.list, ...pins]) {
    if (!m.sheet || (kind === 'flat' && m.hidden)) continue;
    if (!bySheet.has(m.sheet)) bySheet.set(m.sheet, []);
    bySheet.get(m.sheet)!.push(m);
  }
  if (!bySheet.size) return toast('No markups or comments to export');
  void lib().catch(() => {}); // the PDF writer loads while the sheets are being chosen
  // which sheets: the user picks (the floor in view is ticked); the rest are left out of this export
  const chosen = await chooseExportSheets(kind, bySheet);
  if (!chosen) return;
  for (const id of [...bySheet.keys()]) if (!chosen.includes(id)) bySheet.delete(id);
  if (!bySheet.size) return;
  toast(`Exporting ${bySheet.size} sheet${bySheet.size > 1 ? 's' : ''}…`);
  // the sheet files download together (the browser limits how many at once) while each is written in turn
  const loading = new Map<string, Promise<Uint8Array>>();
  for (const id of bySheet.keys()) {
    const sh = sheetById(id);
    if (!sh?.pdf) continue;
    const p = sheetBytes(sh);
    p.catch(() => {}); // reported where it is awaited
    loading.set(id, p);
  }
  const [pdfio, xfdf] = await lib();
  const files: { name: string; data: BlobPart; mime: string }[] = [];
  try {
    for (const [id, ms] of bySheet) {
      const sh = sheetById(id);
      if (!sh?.pdf) continue;
      const bytes = await loading.get(id)!;
      const ctx = ctxOf(sh);
      if (kind === 'xfdf') {
        const geom = await pdfio.pageGeomOf(bytes, sh.page ?? 1);
        files.push({ name: `${base(sh.source)}.xfdf`, data: xfdf.writeXfdf(ctx, geom, ms, sh.source, measureLabel), mime: 'application/vnd.adobe.xfdf' });
      } else {
        const out = await pdfio.exportAnnotatedPdf(bytes, ctx, ms, { flatten: kind === 'flat', label: measureLabel, page: sh.page ?? 1 });
        files.push({ name: `${base(sh.source)}${kind === 'flat' ? '_flattened' : '_comments'}.pdf`, data: out as BlobPart, mime: 'application/pdf' });
      }
    }
    await saveMany(files);
    if (kind !== 'flat') {
      // remember where each markup went, so a later import can tell a deletion from "never exported"
      for (const [id, ms] of bySheet) for (const m of ms) if (!fromPins.has(m.id)) m.exported = [...new Set([...(m.exported ?? []), id])];
      MK.dirty = true;
      touched();
    }
  } catch (err: any) {
    console.error(err);
    toast(`Export failed: ${err?.message ?? err}`);
  }
}

const KIND_NAME = { pdf: 'Annotated PDF', xfdf: 'XFDF', flat: 'Flattened PDF' } as const;

/** Lets the user choose the sheets to export (those with markups); the sheets of the floor in view start ticked. */
function chooseExportSheets(kind: 'pdf' | 'xfdf' | 'flat', bySheet: Map<string, Markup[]>): Promise<string[] | null> {
  const order = S.project.sheets.filter((s) => bySheet.has(s.id) && s.pdf);
  if (!order.length) {
    toast('No markups on sheets that have a PDF');
    return Promise.resolve(null);
  }
  const here = sheetsOnFocus();
  const anyHere = order.some((s) => here.includes(s.id));
  const checks = order.map((s) => {
    const n = bySheet.get(s.id)!.length;
    const input = el('input', { type: 'checkbox', checked: anyHere ? here.includes(s.id) : false, value: s.id });
    // the file's own name in full (it wraps when the window is narrower; the window can be widened), and in the tooltip
    const what = `${n} markup${n > 1 ? 's' : ''} or comment${n > 1 ? 's' : ''}`;
    return el('label', { class: 'check', title: `${s.source}\n${s.level} · ${s.id} · ${what}` }, input,
      el('span', { class: 'fname' }, `${s.level} · ${s.source}`), el('span', { class: 'dim' }, `${n} item${n > 1 ? 's' : ''}`));
  });
  const inputs = checks.map((c) => c.querySelector('input')!);
  let go: HTMLButtonElement | null = null;
  const sync = () => {
    if (!go) return;
    const n = inputs.filter((i) => i.checked).length;
    go.disabled = !n;
    go.textContent = n ? `Export ${n}` : 'Export';
  };
  const setAll = (fn: (id: string) => boolean) => () => {
    for (const i of inputs) i.checked = fn(i.value);
    sync();
  };
  const quick = el('div', { class: 'quick' },
    el('button', { class: 'pb', onclick: setAll((id) => here.includes(id)), title: `The sheets of ${S.levels[S.focus]}` }, 'This floor'),
    el('button', { class: 'pb', onclick: setAll(() => true) }, 'All'),
    el('button', { class: 'pb', onclick: setAll(() => false) }, 'None'));
  const list = el('div', { class: 'exp-list' }, ...checks);
  return new Promise((resolve) => {
    const box = popover(el('div', null, el('b', null, `Export ${KIND_NAME[kind]}`), el('div', { class: 'dim' }, 'Sheets to export (one file each)')), [quick, list], (ok) => {
      if (!ok) return resolve(null);
      const ids = inputs.filter((i) => i.checked).map((i) => i.value);
      resolve(ids.length ? ids : null);
    }, 'Export', 'export');
    go = box.querySelector('button.on') as HTMLButtonElement;
    for (const i of inputs) i.addEventListener('change', sync);
    sync();
  });
}

// ---------------------------------------------------------------- import
function pickFiles(accept: string): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = true;
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.click();
  });
}

/** The sheet a file belongs to: its name contains a sheet id or the sheet's PDF name. */
export function sheetForName(name: string, hint?: string): SheetInfo | undefined {
  const n = (hint ? `${hint} ` : '') + name;
  const up = n.toUpperCase();
  return (
    S.project.sheets.find((s) => up.includes(base(s.source).toUpperCase())) ??
    [...S.project.sheets].sort((a, b) => b.id.length - a.id.length).find((s) => up.includes(s.id.toUpperCase()))
  );
}

function chooseSheet(file: string): Promise<SheetInfo | null> {
  return new Promise((resolve) => {
    const sel = el('select', null, ...S.project.sheets.map((s) => el('option', { value: s.id, selected: sheetsOnFocus().includes(s.id) }, `${s.level} · ${s.source}`)));
    popover(el('div', null, fileTitle(file), el('div', { class: 'dim' }, 'Which sheet do these comments belong to?')), [sel], (ok) => resolve(ok ? sheetById(sel.value) ?? null : null), 'Import', 'import');
  });
}

const sheetsOnFocus = () => S.project.sheets.filter((s) => s.level === S.levels[S.focus]).map((s) => s.id);

/** A file name as a dialog's heading: in full (it wraps when the window is narrower than the name), and in its tooltip. */
function fileTitle(name: string): HTMLElement {
  return el('b', { class: 'fname', title: name }, name);
}

/**
 * Makes a dialog a window: placed in the middle of the plan, and its size can be dragged at its bottom
 * right corner (long drawing file names then fit). The width chosen is kept for the next time, per kind.
 */
export function asWindow(box: HTMLElement, kind: string): void {
  const stage = box.parentElement;
  if (!stage) return;
  const KEY = `fsv.dlgWidth.${kind}`;
  try {
    const w = Number(localStorage.getItem(KEY));
    if (w > 200) box.style.width = `${Math.min(w, stage.clientWidth - 16)}px`;
  } catch {
    /* default size */
  }
  box.classList.add('win');
  box.style.left = '8px'; // measured with the whole width of the plan to spread into, then centred
  box.style.left = `${Math.max(8, Math.round((stage.clientWidth - box.offsetWidth) / 2))}px`;
  if (typeof ResizeObserver === 'undefined') return;
  let first = true;
  new ResizeObserver(() => {
    if (first) return void (first = false);
    if (!box.style.width || !box.isConnected) return; // set by dragging the corner
    try {
      localStorage.setItem(KEY, String(box.offsetWidth));
    } catch {
      /* not kept */
    }
  }).observe(box);
}

function popover(head: HTMLElement, body: HTMLElement[], done: (ok: boolean) => void, okLabel = 'Import', kind = 'import'): HTMLElement {
  const box = el('div', { class: 'imp-pop', role: 'dialog' });
  let over = false;
  const finish = (ok: boolean) => {
    if (over) return;
    over = true;
    box.remove();
    done(ok);
  };
  const okBtn = el('button', { class: 'pb on', onclick: () => finish(true) }, okLabel);
  box.append(head, ...body, el('div', { class: 'buttons' },
    okBtn,
    el('button', { class: 'pb', onclick: () => finish(false) }, 'Cancel')));
  box.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') finish(false);
    if (e.key === 'Enter' && !okBtn.disabled) finish(true);
  });
  document.getElementById('stage')!.append(box);
  asWindow(box, kind);
  (box.querySelector('button.on') as HTMLButtonElement)?.focus();
  return box;
}

interface Found {
  markup: Markup | null;
  author: string;
  subject: string;
  subtype: string;
  isShx: boolean;
  isReplyOrState: boolean;
}

/** Lets the user choose which authors' annotations to import; drawing text (AutoCAD SHX) starts unticked. */
function chooseAuthors(file: string, sheet: SheetInfo, found: Found[]): Promise<Markup[] | null> {
  const usable = found.filter((f) => f.markup && !f.isReplyOrState);
  const groups = new Map<string, { n: number; shx: boolean }>();
  for (const f of usable) {
    const k = f.author || '(no author)';
    const g = groups.get(k) ?? { n: 0, shx: false };
    g.n++;
    g.shx ||= f.isShx;
    groups.set(k, g);
  }
  if (!groups.size) {
    toast(`${file}: no comments found`);
    return Promise.resolve([]);
  }
  return new Promise((resolve) => {
    const checks = [...groups.entries()].map(([a, g]) => {
      const input = el('input', { type: 'checkbox', checked: !g.shx, value: a });
      return el('label', { class: 'check', title: g.shx ? 'Text of the drawing itself (AutoCAD SHX), not comments' : '' }, input, `${a} (${g.n})`, g.shx ? el('span', { class: 'dim' }, ' drawing text') : null);
    });
    popover(el('div', null, fileTitle(file), el('div', { class: 'dim fname', title: sheet.source }, `→ ${sheet.level} · ${sheet.source}`)), checks, (ok) => {
      if (!ok) return resolve(null);
      const keep = new Set(checks.map((c) => c.querySelector('input')!).filter((i) => i.checked).map((i) => i.value));
      resolve(usable.filter((f) => keep.has(f.author || '(no author)')).map((f) => f.markup!));
    });
  });
}

export async function importMarkups(files?: File[]): Promise<void> {
  void lib().catch(() => {}); // the PDF reader loads while the files are being picked
  files ??= await pickFiles('.pdf,.xfdf,.json');
  if (!files.length) return;
  for (const file of files) {
    try {
      if (/\.json$/i.test(file.name)) {
        const text = await file.text();
        const j = JSON.parse(text);
        const hasMarkups = Array.isArray(j?.markups) && j.markups.length > 0;
        const notes = parseNotes(text, `px at ${S.project.dpi} dpi`);
        const hasNotes = notes.bookmarks.length + notes.comments.length > 0;
        // an empty list of markups does not wipe the markups already here
        if (!hasMarkups && !hasNotes) {
          toast(`${file.name} has no markups or comments: nothing changed`);
          continue;
        }
        const said: string[] = [];
        if (hasMarkups) said.push(`${openMarkupFile(text)} markups`);
        if (hasNotes) {
          adoptNotesFile(notes);
          said.push(`${notes.comments.length} comments` + (notes.bookmarks.length ? ` and ${notes.bookmarks.length} bookmarks` : ''));
        }
        toast(`Loaded ${said.join(' and ')} from ${file.name}`);
        continue;
      }
      const [pdfio, xfdf] = await lib();
      let hint: string | undefined;
      let text = '';
      if (/\.xfdf$/i.test(file.name)) {
        text = await file.text();
        hint = /<f\s+href="([^"]*)"/i.exec(text)?.[1];
      }
      const sheet = sheetForName(file.name, hint) ?? (await chooseSheet(file.name));
      if (!sheet) continue;
      const ctx = ctxOf(sheet);
      let found: Found[];
      if (text) {
        const geom = await pdfio.pageGeomOf(await sheetBytes(sheet), sheet.page ?? 1);
        found = xfdf.readXfdf(text, ctx, geom);
      } else {
        found = (await pdfio.readPdfAnnotations(new Uint8Array(await file.arrayBuffer()), ctx, sheet.page ?? 1)).annots;
      }
      const chosen = await chooseAuthors(file.name, sheet, found);
      if (!chosen) continue;
      pushUndo();
      const r = pdfio.mergeImport(MK.list, chosen, [sheet.id], file.name);
      MK.list = r.markups;
      touched();
      toast(`${file.name}: ${r.added} new · ${r.updated} updated · ${r.unchanged} unchanged` + (r.missing ? ` · ${r.missing} missing (flagged, not deleted)` : ''));
    } catch (err: any) {
      console.error(err);
      toast(`Could not import ${file.name}: ${err?.message ?? err}`);
    }
  }
}
