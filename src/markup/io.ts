// Import / export of markups: annotated sheet PDFs (PDF-XChange / Acrobat
// compatible), XFDF per sheet, flattened copies, and markups.json. The PDF
// work itself is in pdfio.ts / xfdf.ts (pdf-lib, loaded on first use).
import * as A from '../actions.ts';
import { localRecords } from '../local/project.ts';
import { choosePdfOutputs } from './binderDialog.ts';
import { originalName, pageTitle, stemOf as base, standaloneStem, resolvePageMap, type PdfOutput } from './binderPlan.ts';
import { saveOutputs } from './exportFiles.ts';
import { adoptNotesFile, notesForFile, parseNotes } from '../notes.ts';
import { reportChunkError, sheetPdfUrl } from '../pdfdocs.ts';
import { S, alignMat, sheetById, toast } from '../state.ts';
import type { SheetInfo } from '../types.ts';
import { el } from './commentsUi.ts';
import type { Markup } from './model.ts';
import { pinsForExport } from './pins.ts';
import { MK, byId, measureLabel, mmPerStackPx, openMarkupFile, pushUndo, touched } from './store.ts';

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
  return { id: sh.id, page: sh.page ?? 1, level: sh.level, dpi: S.project.dpi, align: alignMat(sh.id), fileName: sh.source, mmPerStackPx: mmPerStackPx(sh.id) };
}

export function exportStem(sh: SheetInfo, sheets: SheetInfo[]): string {
  const stem = base(sh.source);
  const duplicate = sheets.some((s) => s !== sh && base(s.source).toLowerCase() === stem.toLowerCase());
  return duplicate || (sh.page ?? 1) !== 1 ? `${stem}__p${sh.page ?? 1}__${sh.id}` : stem;
}

export async function exportMarkups(kind: 'pdf' | 'xfdf' | 'flat' | 'json'): Promise<void> {
  if (kind === 'json') {
    // the pinned comments and bookmarks (notes) go in the same file, so one Save keeps everything drawn
    const file = { version: 1, project: S.project.name, units: `px at ${S.project.dpi} dpi (stack)`, markups: MK.list, calibration: MK.calibration };
    const notes = notesForFile();
    const data = notes.bookmarks.length || notes.comments.length ? { ...file, notes } : file;
    return A.saveFile('markups.json', JSON.stringify(data, null, 1) + '\n', 'application/json');
  }
  if (exporting) return toast('An export is already in progress.');
  exporting = true;
  try {
    await exportSheets(kind);
  } catch (err) {
    console.error(err);
    alert('Export failed. ' + (err instanceof Error ? err.message : String(err)));
  } finally {
    exporting = false;
  }
}

let exporting = false;

async function exportSheets(kind: 'pdf' | 'xfdf' | 'flat') {
  const project = S.project;
  if (!project.sheets.some(s => s.pdf)) return toast('This stack has no PDF pages.');
  const pins = pinsForExport(kind === 'flat');
  const fromPins = new Set(pins);
  const bySheet = new Map<string, Markup[]>();
  for (const m of [...MK.list, ...pins]) {
    if (!m.sheet || (kind === 'flat' && m.hidden)) continue;
    if (!bySheet.has(m.sheet)) bySheet.set(m.sheet, []);
    bySheet.get(m.sheet)!.push(m);
  }
  // Start the lazy import while the dialog is open. Keep the save picker in the click gesture.
  void lib().catch(() => {});
  const setNames = new Map(project.sets.map(set => [set.id, set.name]));
  const revision = [MK.rev, MK.editRev];
  let jobs: PdfOutput[];
  if (kind === 'xfdf') {
    const chosen = await chooseXfdfSheets(bySheet);
    if (!chosen) return;
    jobs = project.sheets.filter(s => s.pdf && chosen.includes(s.id)).map(s => ({
      name: exportStem(s, project.sheets).replace(/[\\/:*?"<>|]/g, '_') + '.xfdf', sheets: [s],
    }));
  } else {
    const picked = await choosePdfOutputs(kind === 'flat', project.sheets,
      new Map([...bySheet].map(([id, items]) => [id, items.length])), project.name, S.levels[S.focus], setNames, S.levels);
    if (!picked) return;
    jobs = picked;
  }
  if (project !== S.project || MK.rev !== revision[0] || MK.editRev !== revision[1])
    return toast('The review changed during selection. Reopen Export to see the new page counts.');
  const pending = new Set(localRecords().filter(r => r.comments).map(r => r.sheet.id));
  const selected = jobs.flatMap(j => j.sheets);
  if (selected.some(sh => pending.has(sh.id)))
    throw new Error('Some PDF comments are still being imported. Wait for the import to finish or reload to retry.');
  // Capture transforms, labels and edits together before the first asynchronous write.
  const labels = new Map<string, string | undefined>();
  const last = new Map<string, number>();
  const snapshot = new Map(selected.map(sh => {
    if (sheetById(sh.id) !== sh) throw new Error('A selected sheet has changed. Choose the pages again.');
    const originals = bySheet.get(sh.id) ?? [];
    for (const m of originals) labels.set(m.id, measureLabel(m));
    return [sh, { sheet: ctxOf(sh), markups: structuredClone(originals), originals, pdf: sh.pdf! }];
  }));
  jobs.forEach((job, i) => job.sheets.forEach(sh => last.set(sh.pdf!, i)));
  const sources = new Map<string, import('./pdfio.ts').Binder>();
  const label = (m: Markup) => labels.get(m.id);
  const result = await saveOutputs(jobs.map(job => job.name), async i => {
    const [pdfio, xfdf] = await lib();
    const pages = [];
    toast(`Preparing file ${i + 1} of ${jobs.length} · ${jobs[i].name}`);
    for (const sh of jobs[i].sheets) {
      const { sheet, pdf, markups } = snapshot.get(sh)!;
      if (S.project !== project || sheetById(sh.id) !== sh || sh.pdf !== pdf)
        throw new Error('A source was removed or replaced during export.');
      let source = sources.get(pdf);
      if (!source) {
        source = await pdfio.openBinder(await sheetBytes(sh));
        sources.set(pdf, source);
      }
      if (kind === 'xfdf') {
        const text = xfdf.writeXfdf(sheet, source.pageGeom(sheet.page), markups, originalName(sh.source), label);
        if (last.get(pdf) === i) sources.delete(pdf);
        return new TextEncoder().encode(text);
      }
      pages.push({ source, sheet, page: sheet.page, markups, title: pageTitle(sh, setNames.get(sh.set)) });
    }
    // Different outputs can share an input binder. Release it as soon as its final PDF is prepared.
    for (const sh of jobs[i].sheets) if (last.get(sh.pdf!) === i) sources.delete(sh.pdf!);
    return pdfio.exportBinder(pages, { flatten: kind === 'flat', label });
  }, i => {
    if (kind === 'flat' || project !== S.project) return;
    const kept: string[] = [];
    for (const sh of jobs[i].sheets) {
      if (sheetById(sh.id) !== sh) continue;
      const { originals, markups } = snapshot.get(sh)!;
      originals.forEach((m, index) => {
        // Only the exact version written to disk is eligible for missing-comment tracking.
        if (fromPins.has(m) || byId(m.id) !== m || JSON.stringify(m) !== JSON.stringify(markups[index])) return;
        if (!m.exported?.includes(sh.id)) {
          m.exported = [...(m.exported ?? []), sh.id];
          kept.push(m.id);
        }
      });
    }
    if (kept.length) touched(kept);
  });
  const n = jobs.length;
  if (result.error) {
    const saved = jobs.slice(0, result.saved).map(j => j.name);
    alert(`Export stopped. Saved ${result.saved} of ${n} files.\n${result.error}` +
      (saved.length ? '\n\nAlready saved\n' + saved.join('\n') : ''));
  } else if (result.cancelled) toast('Export cancelled.');
  else if (result.requested) toast(n > 1 ? `ZIP download requested for ${n} files. Check your downloads.` : 'Download requested. Check your downloads.');
  else toast(`Saved ${n} file${n === 1 ? '' : 's'} · ${selected.length} page${selected.length === 1 ? '' : 's'}`);
}

/** XFDF references the original PDF page and stays one file per edited sheet. */
function chooseXfdfSheets(bySheet: Map<string, Markup[]>): Promise<string[] | null> {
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
    const box = popover(el('div', null, el('b', null, 'Export XFDF'), el('div', { class: 'dim' }, 'Sheets to export (one file each)')), [quick, list], (ok) => {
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
    input.oncancel = () => resolve([]);
    input.click();
  });
}

/** The sheet a file belongs to: its name contains a sheet id or the sheet's PDF name. */
export function sheetForName(name: string, hint?: string, page?: number): SheetInfo | undefined {
  const candidates = S.project.sheets.filter((s) => s.pdf && (page == null || (s.page ?? 1) === page));
  const stem = base(name).replace(/_(comments|flattened)$/i, '').toUpperCase();
  const exact = candidates.filter((s) => standaloneStem(s).toUpperCase() === stem || exportStem(s, S.project.sheets).toUpperCase() === stem);
  if (exact.length === 1) return exact[0];
  const up = ((hint ?? '') + ' ' + name).toUpperCase();
  const matches = candidates.filter((s) => up.includes(base(s.source).toUpperCase()));
  if (matches.length) return matches.length === 1 ? matches[0] : undefined;
  const byId = candidates.filter((s) => up.includes(s.id.toUpperCase()));
  return byId.length === 1 ? byId[0] : undefined;
}

function chooseSheet(file: string, page?: number): Promise<SheetInfo | null> {
  const candidates = S.project.sheets.filter((s) => s.pdf && (page == null || (s.page ?? 1) === page));
  if (!candidates.length) throw new Error('No matching PDF page in this stack');
  return new Promise((resolve) => {
    const sel = el('select', null, ...candidates.map((s) => el('option', { value: s.id, selected: sheetsOnFocus().includes(s.id) }, `${s.level} · ${s.source} · p${s.page ?? 1} · ${s.id}`)));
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
function chooseAuthors(file: string, sheets: SheetInfo[], found: Found[]): Promise<Markup[] | null> {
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
    const summary = sheets.map(s => `${s.level} · ${s.source} · p${s.page ?? 1}`);
    popover(el('div', null, fileTitle(file), el('div', { class: 'dim fname', title: summary.join('\n') },
      sheets.length === 1 ? summary[0] : `${sheets.length} matched pages · ${sheets.map(s => s.level).join(', ')}`)), checks, (ok) => {
      if (!ok) return resolve(null);
      const keep = new Set(checks.map((c) => c.querySelector('input')!).filter((i) => i.checked).map((i) => i.value));
      resolve(usable.filter((f) => keep.has(f.author || '(no author)')).map((f) => f.markup!));
    });
  });
}

/** A subset PDF numbers its pages from 1 again. Match by the original source record before reading geometry. */
async function importPdf(file: File, pdfio: PdfIo) {
  const doc = await pdfio.openBinder(new Uint8Array(await file.arrayBuffer()));
  const entries = doc.sourceMap();
  const mapped = resolvePageMap(entries, S.project.sheets);
  const targets: { sheet: SheetInfo; page: number }[] = [];
  if (mapped) {
    const digests = new Map<string, string>();
    for (const [i, sheet] of mapped.entries()) {
      const expected = entries[i]?.fingerprint;
      if (expected) {
        const url = sheet.pdf!;
        if (!digests.has(url)) {
          const hash = await pdfio.fingerprintOf(await sheetBytes(sheet));
          if (!hash) throw new Error('Use localhost or HTTPS to verify the original binder.');
          digests.set(url, hash);
        }
        if (digests.get(url) !== expected) throw new Error(`The revision of ${sheet.source} differs from the exported source. Open the original stack.`);
      }
      targets.push({ sheet, page: i + 1 });
    }
  } else {
    // Older full-binder exports carried only a sheet-specific filename. A one-page extraction
    // from another tool may still be destined for a sheet whose original page number was higher.
    const sheet = sheetForName(file.name) ?? await chooseSheet(file.name);
    if (!sheet) return;
    targets.push({ sheet, page: doc.pageCount === 1 ? 1 : sheet.page ?? 1 });
  }
  const found = targets.flatMap(({ sheet, page }) => doc.readAnnotations(ctxOf(sheet), page).annots);
  const chosen = await chooseAuthors(file.name, targets.map(t => t.sheet), found);
  if (!chosen?.length) return;
  if (targets.some(t => sheetById(t.sheet.id) !== t.sheet)) throw new Error('A selected drawing changed. Choose the review again.');
  // the page records prove which pages the file holds: one whose comments were all deleted counts as reviewed too
  applyComments(pdfio, file.name, found, chosen, mapped?.map(s => s.id));
}

/** Apply all selected pages as one undoable import, after every page has been validated. */
function applyComments(pdfio: PdfIo, name: string, found: Found[], chosen: Markup[], pages?: string[]) {
  const complete = chosen.length === found.filter(f => f.markup && !f.isReplyOrState).length;
  const ids = complete ? pages ?? [...new Set(chosen.flatMap(m => m.sheet ? [m.sheet] : []))] : [];
  const r = pdfio.mergeImport(MK.list, chosen, ids, name);
  pushUndo();
  MK.list = r.markups;
  touched();
  toast(`${name} · ${r.added} new · ${r.updated} updated · ${r.unchanged} unchanged` + (r.missing ? ` · ${r.missing} missing (flagged, not deleted)` : ''));
}

export async function importMarkups(files?: File[]): Promise<void> {
  void lib().catch(() => {}); // the PDF reader loads while the files are being picked
  files ??= await pickFiles('.pdf,.xfdf,.json');
  if (!files.length) return;
  if (files.filter((f) => /\.json$/i.test(f.name)).length > 1) return toast('Open one JSON review at a time to avoid replacing earlier imports.');
  for (const file of files) {
    try {
      if (/\.json$/i.test(file.name)) {
        const text = await file.text();
        const j = JSON.parse(text);
        const hasMarkups = Array.isArray(j?.markups) && j.markups.length > 0;
        const notes = parseNotes(text, `px at ${S.project.dpi} dpi`);
        const hasNotes = !!(notes.bookmarks.length + notes.comments.length);
        const raw = j.notes ?? j;
        if (['bookmarks', 'comments'].some((k) => raw[k] != null && (!Array.isArray(raw[k]) || raw[k].length !== notes[k as 'comments' | 'bookmarks'].length)))
          throw new Error('Invalid bookmark or comment records');
        if (!hasMarkups && !hasNotes && !Object.keys(j.calibration ?? {}).length) {
          toast(`${file.name} contains no review data. Nothing changed.`);
          continue;
        }
        const other = (j.project && j.project !== S.project.name) || (j.units && !j.units.startsWith(`px at ${S.project.dpi} dpi`));
        const replacing = (hasMarkups && (MK.list.length || Object.keys(MK.calibration).length)) ||
          (hasNotes && (notesForFile().bookmarks.length || notesForFile().comments.length));
        if ((other || replacing) && !confirm((other ? 'The project or units differ. ' : '') +
            `Load ${file.name} and replace the corresponding review data? You can undo this import.`)) continue;
        let next = notes;
        const count = openMarkupFile(text, hasNotes ? () => {
          const previous = { ...next, ...notesForFile() };
          adoptNotesFile(next);
          next = previous;
        } : undefined);
        toast(`Loaded ${count} markups, ${notes.comments.length} comments and ${notes.bookmarks.length} bookmarks from ${file.name}`);
        continue;
      }
      const [pdfio, xfdf] = await lib();
      if (!/\.xfdf$/i.test(file.name)) {
        await importPdf(file, pdfio);
        continue;
      }
      const text = await file.text();
      const source = xfdf.xfdfSource(text);
      for (const page of source.pages) {
        const sheet = sheetForName(file.name, source.href, page) ?? (await chooseSheet(file.name, page));
        if (!sheet) continue;
        const ctx = ctxOf(sheet);
        const found = xfdf.readXfdf(text, ctx, await pdfio.pageGeomOf(await sheetBytes(sheet), ctx.page));
        const chosen = await chooseAuthors(file.name, [sheet], found);
        if (chosen?.length) applyComments(pdfio, file.name, found, chosen);
      }
    } catch (err: any) {
      console.error(err);
      toast(`Could not import ${file.name}: ${err?.message ?? err}`);
    }
  }
}
