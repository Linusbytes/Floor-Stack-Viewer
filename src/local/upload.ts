// Adding drawings from the user's own files (PDF pages, scans, photos or pictures of drawings), at any time
// and to a stack already being worked on: pick or drop them, check the level / sheet set read from each
// file, choose how they are placed (found automatically, like another sheet, by two clicked points, or left
// as they are), and they are on the stack, drawn from the file in this browser.
// See localsheets.ts (pictures), project.ts (storage), align/auto.ts and align/raster.ts (placing).
import * as A from '../actions.ts';
import { autoAlign, sayReports } from '../align/auto.ts';
import { el } from '../markup/commentsUi.ts';
import { asWindow } from '../markup/io.ts';
import { acquirePdf } from '../pdfdocs.ts';
import { S, emit, getAlign, pushAlignUndo, referenceId, saveAlignmentLocal, setAlign, sheetById, toast } from '../state.ts';
import type { SheetInfo, SheetSet } from '../types.ts';
import { guessLevel, guessScale, guessSet, matchKnown, setNameFor, sheetIdFor } from './guess.ts';
import { TILE, dropPrewarm, maxLevelFor, prewarm, releaseUrl, retainUrl, warmLocal } from './localsheets.ts';
import { addLocalSheets, storeForProject, type NewSheet } from './project.ts';
import { findNew } from './paths.ts';
import { bringPending, cleanCopy, countEditable, trackSheet } from './comments.ts';

const ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.bmp,.gif,.tif,.tiff';
const IMAGE = /\.(png|jpe?g|webp|bmp|gif)$/i;
const MAX_PAGES = 80;
const MAX_IMAGE = 8192;
/** pages rendered ahead while the dialog is open */
const PREWARM = 6;

export const isDrawingFile = (f: File): boolean => /\.pdf$/i.test(f.name) || IMAGE.test(f.name) || f.type === 'application/pdf' || f.type.startsWith('image/');

interface Row {
  /** the file the drawing is drawn from (a copy without its comments when `orig` is set) */
  file: File;
  /** the file as it was given, when it carries comments that can become markups */
  orig?: File;
  /** comments on this page that can become markups */
  notes: number;
  kind: 'pdf' | 'image';
  page: number;
  pages: number;
  /** sheet px */
  width: number;
  height: number;
  texts: string[];
  stem: string;
  level: string;
  set: string; // set id, or 'new:<name>'
  scale: number | null;
  on: boolean;
  replace: boolean;
  touched: { level: boolean; set: boolean; replace: boolean };
}

function pickFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = ACCEPT;
    input.multiple = true;
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}

const stemOf = (name: string): string => guessLevel(name, [], S.levels)?.stem ?? name.replace(/\.[a-z0-9]{2,4}$/i, '');

/** The project's sets with the name patterns of their sheets (to recognise which set a new file belongs to). */
function knownSets(): { id: string; stems: string[] }[] {
  return S.project.sets.map((s) => ({ id: s.id, stems: S.project.sheets.filter((sh) => sh.set === s.id).map((sh) => stemOf(sh.source)) }));
}

function guessRow(r: Row): void {
  const g = guessLevel(r.pages > 1 ? '' : r.file.name, r.texts, S.levels) ?? (r.pages > 1 ? null : guessLevel(r.file.name, [], S.levels));
  r.stem = stemOf(r.file.name);
  if (!r.touched.level && g) r.level = g.level;
  if (!r.touched.set) {
    // the set its file name belongs to; else the project's only set when that has no drawing on this level yet; else a new set
    const only = S.project.sets.length === 1 && !S.project.sheets.some((s) => s.set === S.project.sets[0].id && s.level === r.level) ? S.project.sets[0].id : null;
    r.set = guessSet(r.stem, knownSets()) ?? only ?? `new:${setNameFor(r.stem)}`;
  }
  r.scale = guessScale(r.texts) ?? r.scale;
}

/** Opens each file far enough to know its pages and their sizes; the text (level, scale) follows in the background. */
async function readFiles(files: File[], onText: () => void, opened: File[]): Promise<Row[]> {
  const dpi = S.project.dpi || 200;
  const rows: Row[] = [];
  const blank = (file: File, kind: 'pdf' | 'image'): Row => ({ file, notes: 0, kind, page: 1, pages: 1, width: 0, height: 0, texts: [], stem: '', level: '', set: '', scale: null, on: true, replace: false, touched: { level: false, set: false, replace: false } });
  const unreadable: string[] = [];
  let next = 0;
  // Bound the number of PDF workers and full-size image decodes started together.
  const inspect = async (file: File) => {
    let lease: ReturnType<typeof acquirePdf> | undefined;
    try {
      if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
        // the one parsed copy of this file: the same one draws it afterwards (no second parse)
        lease = acquirePdf(retainUrl(file));
        opened.push(file);
        let doc = await lease.doc;
        const n = Math.min(doc.numPages, MAX_PAGES);
        // comments saved in the file (PDF-XChange, Acrobat, this viewer): the drawing is drawn from a copy
        // without them, and they become markups, so they are not baked into its picture (comments.ts)
        const notes: number[] = [];
        for (let p = 1; p <= n; p++) notes.push(countEditable(await (await doc.getPage(p)).getAnnotations().catch(() => [])));
        let use = file;
        if (notes.some(Boolean)) {
          const clean = await cleanCopy(file);
          if (clean) {
            use = clean;
            lease.release();
            lease = acquirePdf(retainUrl(clean));
            opened.push(clean);
            doc = await lease.doc;
          }
        }
        const mine: Row[] = [];
        for (let p = 1; p <= n; p++) {
          const page = await doc.getPage(p);
          const vp = page.getViewport({ scale: dpi / 72 });
          const r = blank(use, 'pdf');
          if (use !== file) {
            r.orig = file;
            r.notes = notes[p - 1];
          }
          r.page = p;
          r.pages = doc.numPages;
          r.width = Math.round(vp.width);
          r.height = Math.round(vp.height);
          mine.push(r);
        }
        rows.push(...mine);
        // The counts and dimensions are ready. Keep the document while guesses finish.
        const textLease = lease;
        lease = undefined;
        void (async () => {
          for (const r of mine) {
            try {
              const tc = await (await doc.getPage(r.page)).getTextContent();
              r.texts = (tc.items as any[]).map((it) => (typeof it.str === 'string' ? it.str.trim() : '')).filter(Boolean);
              guessRow(r);
              onText();
            } catch {
              /* no text layer */
            }
          }
        })().finally(textLease.release);
        if (doc.numPages > MAX_PAGES) toast(`${file.name}: the first ${MAX_PAGES} of ${doc.numPages} pages are offered`);
      } else {
        const bmp = await createImageBitmap(file);
        const k = Math.min(1, MAX_IMAGE / Math.max(bmp.width, bmp.height));
        const r = blank(file, 'image');
        r.width = Math.max(1, Math.round(bmp.width * k));
        r.height = Math.max(1, Math.round(bmp.height * k));
        bmp.close();
        rows.push(r);
      }
    } catch (err) {
      console.warn('upload:', file.name, err);
      unreadable.push(file.name);
    } finally {
      lease?.release();
    }
  };
  await Promise.all(Array.from({ length: Math.min(files.length, 3) }, async () => {
    while (next < files.length) await inspect(files[next++]);
  }));
  if (unreadable.length) alert('These drawings could not be read. Check the files and try again.\n' + unreadable.join('\n'));
  const order = new Map(files.map((file, i) => [file, i]));
  rows.sort((a, b) => order.get(a.orig ?? a.file)! - order.get(b.orig ?? b.file)! || a.page - b.page);
  rows.forEach(guessRow);
  return rows;
}

function existingAt(level: string, set: string): SheetInfo | undefined {
  return S.project.sheets.find((s) => s.level === level && s.set === set);
}

/**
 * How new drawings are put in place:
 *  auto    found from the drawing itself (linework; scans and photos by picture)
 *  copy    the same scale, rotation and offset as a sheet already in place (a revision, a sheet of the same series)
 *  points  the user clicks two points on the new sheet and on the one underneath
 *  none    left as it is, paper on paper
 */
export type Place = 'auto' | 'copy' | 'points' | 'none';
/** '' = the usual choice; '@level' = the placed sheet of the new drawing's own level; else a sheet id */
export interface Placing {
  place: Place;
  target: string;
}

interface Choice extends Placing {
  /** comments found in the PDFs become markups (else they stay part of the picture) */
  comments: boolean;
  rows: Row[];
  /** null = the open project */
  stack: string | null;
}

const PLACE_KEY = 'fsv.addPlace';
function lastPlacing(): Placing {
  try {
    const v = JSON.parse(localStorage.getItem(PLACE_KEY) ?? 'null') as Placing | null;
    if (v && ['auto', 'copy', 'points', 'none'].includes(v.place)) return { place: v.place, target: '' }; // the method is remembered, the sheet is not (it belongs to one stack)
  } catch {
    /* default */
  }
  return { place: 'auto', target: '' };
}

/** Sheets that are in place: the reference, and every sheet aligned automatically or by hand. */
function placedSheets(): SheetInfo[] {
  const ref = referenceId();
  return S.project.sheets.filter((s) => {
    const al = S.alignment.sheets[s.id];
    return s.id === ref || (!!al && (!!al.auto || al.scale !== 1 || al.rotation !== 0 || al.tx !== 0 || al.ty !== 0 || !!al.points?.some(Boolean)));
  });
}

function dialog(rows: Row[], standalone: boolean, asComments: (() => void) | null): { done: Promise<Choice | null>; refresh: () => void } {
  let resolve!: (c: Choice | null) => void;
  const done = new Promise<Choice | null>((r) => (resolve = r));
  const box = el('div', { class: 'imp-pop up-dlg', role: 'dialog' });
  const levelsList = el('datalist', { id: 'up-levels' });
  const body = el('div', { class: 'up-rows' });
  const stackName = el('input', { class: 'up-in', value: defaultStackName(rows), placeholder: 'Name of the new stack' });
  const dest = el('select', { class: 'up-in' },
    el('option', { value: '' }, `Add to ${S.project.name}`),
    el('option', { value: 'new' }, 'Start a new stack…'));
  if (standalone) dest.value = 'new';
  stackName.hidden = dest.value !== 'new';
  // how the new drawings are placed, and against / like which sheet
  const last = lastPlacing();
  const placeSel = el('select', { class: 'up-in', title: 'How the new drawings are put in place on the stack' },
    el('option', { value: 'auto' }, 'Place automatically'),
    el('option', { value: 'copy' }, 'Place like another sheet'),
    el('option', { value: 'points' }, 'Place by two points'),
    el('option', { value: 'none' }, 'Leave as it is')) as HTMLSelectElement;
  placeSel.value = last.place;
  const targetSel = el('select', { class: 'up-in' }) as HTMLSelectElement;
  const placeHint = el('div', { class: 'dim up-hint' });
  const HINTS: Record<Place, string> = {
    auto: 'Scale, turn and position are found from the drawing: from its linework, or from the picture for scans and photos (any resolution, askew, upside down).',
    copy: 'Each new drawing takes the scale, rotation and offset of the chosen sheet: for a revision, or a sheet of a series that sits the same way on its paper.',
    points: 'After adding, click the same two points on the new drawing and on the sheet underneath.',
    none: 'Nothing is moved: paper on paper. Align later with A.',
  };
  const syncPlace = () => {
    const standaloneNow = dest.value === 'new';
    const place = placeSel.value as Place;
    // a new stack has no sheets yet to place against
    for (const o of [...placeSel.options]) o.hidden = standaloneNow && (o.value === 'copy' || o.value === 'points');
    if (standaloneNow && (place === 'copy' || place === 'points')) placeSel.value = 'auto';
    const p = placeSel.value as Place;
    const keep = targetSel.value;
    // with no drawings yet (start screen) there is no reference sheet to name
    const ref = S.project.sheets.length ? referenceId() : '';
    const sheets = standaloneNow ? [] : placedSheets();
    const label = (s: SheetInfo) => `${s.level} · ${s.id}` + (s.id === ref ? ' (reference)' : '');
    const first = p === 'copy'
      ? [el('option', { value: '@level' }, 'the sheet of its own level')]
      : [el('option', { value: '' }, p === 'points' ? `under it: the reference` : 'against: best match')];
    targetSel.replaceChildren(...first, ...sheets.map((s) => el('option', { value: s.id }, (p === 'copy' ? 'like ' : p === 'points' ? 'under it: ' : 'against ') + label(s))));
    if ([...targetSel.options].some((o) => o.value === keep)) targetSel.value = keep;
    targetSel.hidden = p === 'none' || standaloneNow;
    targetSel.title = p === 'copy' ? 'The sheet whose placement the new drawings take' : p === 'points' ? 'The sheet shown underneath while you click the points' : 'The sheet the new drawings are matched to. Best match: the reference sheet, and for scans a placed sheet of the same level first.';
    placeHint.textContent = HINTS[p];
  };
  placeSel.onchange = syncPlace;
  const noteCount = rows.reduce((n, r) => n + r.notes, 0);
  const notesBox = el('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const notesLine = noteCount
    ? el('label', { class: 'check up-notes', title: 'Ticked: the comments and shapes saved in the PDF are taken out of the drawing and become markups: they can be selected, changed and deleted, and are written back when you export. Unticked: they stay part of the picture of the drawing.' },
        notesBox, `Comments and shapes in the PDF (${noteCount}) become markups you can edit and delete`)
    : null;
  const go = el('button', { class: 'pb on' }, 'Add');
  let over = false;
  const finish = (ok: boolean) => {
    if (over) return;
    over = true;
    box.remove();
    const placing: Placing = { place: placeSel.value as Place, target: targetSel.hidden ? '' : targetSel.value };
    if (ok) {
      try {
        localStorage.setItem(PLACE_KEY, JSON.stringify(placing));
      } catch {
        /* not kept */
      }
    }
    resolve(ok ? { rows: rows.filter(valid), stack: dest.value === 'new' ? stackName.value.trim() || 'My drawings' : null, comments: !!noteCount && notesBox.checked, ...placing } : null);
  };
  const valid = (r: Row) => r.on && !!r.level.trim() && !!r.set;

  const setOptions = (r: Row): HTMLOptionElement[] => {
    const news = [...new Set(rows.map((x) => x.set).filter((s) => s.startsWith('new:')))];
    const mk = (v: string, label: string) => el('option', { value: v, selected: v === r.set }, label);
    return [
      ...(dest.value === 'new' ? [] : S.project.sets.map((s) => mk(s.id, s.name))),
      ...news.map((s) => mk(s, `${s.slice(4)} (new)`)),
      mk('?', 'New set…'),
    ];
  };

  const refresh = () => {
    if (over) return;
    const levels = [...new Set([...S.levels, ...rows.map((r) => r.level).filter(Boolean)])];
    levelsList.replaceChildren(...levels.map((l) => el('option', { value: l })));
    body.replaceChildren(
      el('div', { class: 'up-row up-head' }, el('span'), el('span', null, 'Drawing'), el('span', null, 'Level'), el('span', null, 'Sheet set'), el('span')),
      ...rows.map((r) => {
        const here = dest.value === 'new' ? undefined : existingAt(matchKnown(r.level || '?', S.levels), r.set);
        if (!r.touched.replace) r.replace = !!here && (stemOf(here.source) === r.stem || here.id === sheetIdFor(r.file.name, r.page, r.pages, () => false));
        const on = el('input', { type: 'checkbox', checked: r.on, onchange: () => { r.on = on.checked; sync(); } });
        const level = el('input', {
          class: 'up-in' + (r.level.trim() ? '' : ' bad'), value: r.level, placeholder: 'e.g. L3', title: 'Level of this drawing (a new name adds a level)',
          oninput: () => { r.level = level.value.trim(); r.touched.level = true; level.classList.toggle('bad', !r.level); sync(); },
          onchange: () => refresh(),
        });
        level.setAttribute('list', 'up-levels');
        const set = el('select', {
          class: 'up-in', title: 'Sheet set (a discipline or drawing series that can be switched on and off)',
          onchange: () => {
            if (set.value === '?') {
              const name = prompt('Name of the new sheet set', setNameFor(r.stem))?.trim();
              if (name) r.set = `new:${name}`;
            } else r.set = set.value;
            r.touched.set = true;
            refresh();
          },
        }, ...setOptions(r));
        const rep = here
          ? el('label', { class: 'check up-rep', title: `Ticked: this file takes the place of ${here.id} (alignment, markups and risers stay). Unticked: it is added beside it.` },
              el('input', { type: 'checkbox', checked: r.replace, onchange: (e: Event) => { r.replace = (e.target as HTMLInputElement).checked; r.touched.replace = true; } }), `replaces ${here.id}`)
          : el('span', { class: 'dim' }, r.scale ? `1:${r.scale}` : '');
        return el('div', { class: 'up-row' + (r.on ? '' : ' off') }, on,
          el('span', { class: 'up-name', title: r.file.name + (r.pages > 1 ? ` · page ${r.page} of ${r.pages}` : '') + (r.notes ? ` · ${r.notes} comment${r.notes > 1 ? 's' : ''}` : '') }, r.file.name.replace(/\.[a-z0-9]{2,4}$/i, ''), r.pages > 1 ? el('span', { class: 'dim' }, ` p${r.page}`) : null),
          level, set, rep);
      }),
    );
    sync();
  };
  const sync = () => {
    const n = rows.filter(valid).length;
    go.disabled = !n || (dest.value === 'new' && !stackName.value.trim());
    go.textContent = n ? `Add ${n}` : 'Add';
  };
  go.onclick = () => finish(true);
  dest.onchange = () => {
    stackName.hidden = dest.value !== 'new';
    for (const r of rows) if (!r.touched.set) guessRow(r);
    syncPlace();
    refresh();
  };
  stackName.oninput = sync;

  box.append(
    el('div', null, el('b', null, 'Add drawings'), el('div', { class: 'dim' }, 'Check the level of each drawing. They stay in this browser.')),
    levelsList, body,
    el('div', { class: 'up-opts' },
      standalone ? stackName : el('span', { class: 'up-dest' }, dest, stackName)),
    el('div', { class: 'up-opts' }, el('span', { class: 'up-dest' }, placeSel, targetSel)),
    placeHint,
    notesLine ?? '',
    el('div', { class: 'buttons' },
      asComments ? el('button', { class: 'pb', title: 'These PDFs carry comments for sheets already in the project', onclick: () => { finish(false); asComments(); } }, 'Import as comments instead') : null,
      go, el('button', { class: 'pb', onclick: () => finish(false) }, 'Cancel')),
  );
  box.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') finish(false);
    if (e.key === 'Enter' && !go.disabled && (e.target as HTMLElement).tagName !== 'BUTTON') finish(true);
  });
  document.getElementById('stage')!.append(box);
  asWindow(box, 'add');
  syncPlace();
  refresh();
  go.focus();
  return { done, refresh };
}

function defaultStackName(rows: Row[]): string {
  const names = rows.map((r) => r.file.name.replace(/\.[a-z0-9]{2,4}$/i, ''));
  if (!names.length) return 'My drawings';
  let p = names[0];
  for (const n of names) while (p && !n.startsWith(p)) p = p.slice(0, -1);
  p = p.replace(/[\s_\-.(]+$/, '').replace(/[A-Za-z]{1,6}(?:B?\d{0,2})$/, (m) => (names.length > 1 ? m.replace(/B?\d+$/, '') : m)).replace(/[\s_\-.(]+$/, '');
  return (p.length >= 3 ? p : names.length === 1 ? names[0] : 'My drawings').replace(/_/g, ' ').slice(0, 40);
}

const setId = (name: string, taken: (id: string) => boolean): string => {
  const base = name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 16) || 'SET';
  let id = base;
  for (let k = 2; taken(id); k++) id = `${base}_${k}`;
  return id;
};

function build(choice: Choice): NewSheet[] {
  const live = choice.stack == null;
  const takenIds = new Set(live ? S.project.sheets.map((s) => s.id) : []);
  const levels = live ? S.levels : [];
  const sets = new Map<string, SheetSet>(); // 'new:<name>' -> the set made for it
  const allSets = new Set(live ? S.project.sets.map((s) => s.id) : []);
  const out: NewSheet[] = [];
  const fileKeys = new Map<File, string>();
  const batch = Date.now();
  for (const r of choice.rows) {
    const level = matchKnown(r.level, [...levels, ...out.map((o) => o.sheet.level)]);
    let set: SheetSet | undefined;
    let setIdv = r.set;
    if (r.set.startsWith('new:') || !allSets.has(r.set)) {
      const name = r.set.startsWith('new:') ? r.set.slice(4) : r.set;
      set = sets.get(name);
      if (!set) {
        set = { id: setId(name, (id) => allSets.has(id)), name, ...(r.scale ? { scale: r.scale } : {}) };
        sets.set(name, set);
        allSets.add(set.id);
      }
      setIdv = set.id;
    }
    const here = live ? existingAt(level, setIdv) : undefined;
    const id = here && r.replace ? here.id : sheetIdFor(r.file.name, r.page, r.pages, (x) => takenIds.has(x));
    takenIds.add(id);
    const sheet: SheetInfo = {
      id, level, set: setIdv, source: r.file.name, width: r.width, height: r.height,
      tileSize: TILE, overlap: 1, format: 'local', maxLevel: maxLevelFor(r.width, r.height), tiles: `local/${id}`,
      page: r.page, local: r.kind, ...(r.scale ? { drawingScale: r.scale } : {}),
    };
    // comments left in the picture: the file as it was given is the drawing
    const file = r.orig && !choice.comments ? r.orig : r.file;
    const given = r.orig ?? r.file; // as it is on the user's disk
    let fileKey = fileKeys.get(file);
    if (!fileKey) {
      fileKey = 'upload-' + Array.from(crypto.getRandomValues(new Uint32Array(4)), (v) => v.toString(16).padStart(8, '0')).join('');
      fileKeys.set(file, fileKey);
    }
    out.push({ sheet, blob: file, kind: r.kind, fileKey, fileName: file.name, set, origin: { name: given.name, size: given.size, modified: given.lastModified, batch }, ...(r.orig && choice.comments && r.notes ? { comments: r.orig } : {}) });
  }
  return out;
}

let open = false;

/**
 * The whole flow: pick (or take the dropped) files, confirm, add. `standalone`: there is no project open
 * (start screen), so the drawings become a new stack.
 */
export async function addDrawings(given?: File[], opts: { standalone?: boolean; asComments?: (files: File[]) => void } = {}): Promise<void> {
  if (open) return;
  open = true;
  const opened: File[] = [];
  try {
    const files = (given ?? (await pickFiles())).filter(isDrawingFile);
    if (!files.length) return;
    if (files.length > 2) toast(`Reading ${files.length} files…`);
    let refresh = () => {};
    let scheduled = false;
    const rows = await readFiles(files, () => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        const field = document.activeElement;
        if (field instanceof HTMLElement && field.closest('.up-rows')) field.addEventListener('blur', () => requestAnimationFrame(refresh), { once: true });
        else refresh();
      });
    }, opened);
    if (!rows.length) return;
    // while the user checks the list, the first drawings are already being rendered: adding them is then instant
    for (const r of rows.filter((x) => x.kind === 'pdf').slice(0, PREWARM)) prewarm(r.file, r.page, r.width, r.height);
    const pdfs = files.filter((f) => /\.pdf$/i.test(f.name));
    const dlg = dialog(rows, !!opts.standalone, opts.asComments && pdfs.length && !opts.standalone ? () => opts.asComments!(pdfs) : null);
    refresh = dlg.refresh;
    const choice = await dlg.done;
    if (!choice || !choice.rows.length) return;
    const list = build(choice);
    if (choice.stack != null) {
      await storeForProject(choice.stack, list);
      const u = new URL(location.href);
      u.search = '';
      u.searchParams.set('local', choice.stack);
      if (choice.place === 'auto') u.searchParams.set('autoalign', '1');
      u.hash = '';
      location.href = u.href;
      return;
    }
    const had = new Set(S.project.sheets.map((s) => s.id));
    const sheets = await addLocalSheets(list);
    for (const s of sheets) trackSheet(s.id); // their markups stay on them when they are placed
    if (list.some((n) => n.comments)) void bringPending();

    const shown = (s: SheetInfo) => Math.abs(S.levels.indexOf(s.level) - S.focus);
    for (const s of [...sheets].sort((a, b) => shown(a) - shown(b))) void warmLocal(s);
    if (!sheets.some((s) => s.level === S.levels[S.focus])) A.setFocus(S.levels.indexOf(sheets[0].level), false);
    if (S.mode === 'align') A.pickAlignSheet();
    emit('render', 'rail', 'panels');
    const n = sheets.length;
    toast(`Added ${n} drawing${n > 1 ? 's' : ''}` + (choice.place === 'auto' ? ' · placing…' : ''));
    void placeAdded(sheets, had, choice).finally(() => void findNew());
  } catch (err) {
    console.warn('Add drawings failed', err);
    alert('Could not add drawings. Keep your original files and try again.\n' + (err instanceof Error ? err.message : String(err)));
  } finally {
    open = false;
    for (const f of opened) {
      dropPrewarm(f);
      releaseUrl(f);
    }
  }
}

/** Opens the alignment window on a sheet, over the sheet it is to be compared with. */
function alignByHand(sheet: SheetInfo, under: string | null): void {
  A.setFocus(S.levels.indexOf(sheet.level), false);
  if (S.mode !== 'align') A.setMode('align');
  S.alignSheet = sheet.id;
  A.pickAlignSheet();
  A.setAlignCompare(under && under !== sheet.id ? under : null);
  emit('render', 'align', 'rail', 'panels');
}

/** Puts the drawings just added in place, the way chosen in the dialog; says what is left for the user. */
export async function placeAdded(sheets: SheetInfo[], had: Set<string>, how: Placing): Promise<void> {
  const fresh = sheets.filter((s) => !had.has(s.id)); // a replaced sheet keeps the placement it had
  if (how.place === 'none' || !sheets.length) return;
  if (how.place === 'copy') {
    if (!fresh.length) return;
    const ref = referenceId();
    pushAlignUndo();
    const from = new Set<string>();
    for (const s of fresh) {
      const src = how.target && how.target !== '@level' ? sheetById(how.target) : placedSheets().find((x) => x.level === s.level && x.id !== s.id && !fresh.includes(x));
      if (!src || s.id === ref) continue;
      const { scale, rotation, tx, ty } = getAlign(src.id);
      setAlign(s.id, { scale, rotation, tx, ty });
      from.add(src.id);
    }
    S.alignDirty = true;
    saveAlignmentLocal();
    emit('render', 'align', 'status', 'panels');
    toast(from.size ? `Placed like ${[...from].join(', ')} · adjust with A if needed` : 'No placed sheet to copy from: align with A');
    return;
  }
  if (how.place === 'points') {
    const s = fresh[0] ?? sheets[0];
    alignByHand(s, how.target || null);
    toast(`Click the same point on ${s.id} and on the sheet underneath, then a second one` + (fresh.length > 1 ? ` · ${fresh.length - 1} more to do after it` : ''));
    return;
  }
  const reports = await autoAlign(sheets.map((s) => s.id), false, how.target ? { against: how.target } : {});
  // a replaced sheet that did not match keeps the alignment it had: nothing to report
  const mine = reports.filter((r) => r.ok || !had.has(r.id));
  if (!mine.length) return;
  toast(sayReports(mine));
  // what could not be placed, or should be looked over, is opened for the user: one drag or two clicks away
  const open = mine.find((r) => !r.ok) ?? mine.find((r) => r.check);
  const sh = open ? sheetById(open.id) : undefined;
  if (sh) alignByHand(sh, open!.against ?? (how.target || null));
}

/** Auto-aligns what was just added and says what is left to do by hand. */
export async function alignAdded(sheets: SheetInfo[], had: Set<string> = new Set()): Promise<void> {
  await placeAdded(sheets, had, { place: 'auto', target: '' });
}