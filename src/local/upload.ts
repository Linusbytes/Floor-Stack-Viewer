// Adding drawings from the user's own files (PDF pages, or pictures of drawings): pick or drop them,
// check the level / sheet set read from each file, and they are on the stack — drawn from the file in this
// browser and aligned automatically. See localsheets.ts (pictures), project.ts (storage), align/auto.ts.
import * as A from '../actions.ts';
import { autoAlign } from '../align/auto.ts';
import { el } from '../markup/commentsUi.ts';
import { pdfDoc } from '../pdfdocs.ts';
import { S, emit, toast } from '../state.ts';
import type { SheetInfo, SheetSet } from '../types.ts';
import { guessLevel, guessScale, guessSet, matchKnown, setNameFor, sheetIdFor } from './guess.ts';
import { TILE, dropPrewarm, maxLevelFor, prewarm, releaseUrl, retainUrl, warmLocal } from './localsheets.ts';
import { addLocalSheets, storeForProject, type NewSheet } from './project.ts';

const ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.bmp,.gif,.tif,.tiff';
const IMAGE = /\.(png|jpe?g|webp|bmp|gif)$/i;
const MAX_PAGES = 80;
const MAX_IMAGE = 8192;
/** pages rendered ahead while the dialog is open */
const PREWARM = 6;

export const isDrawingFile = (f: File): boolean => /\.pdf$/i.test(f.name) || IMAGE.test(f.name) || f.type === 'application/pdf' || f.type.startsWith('image/');

interface Row {
  file: File;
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
  const blank = (file: File, kind: 'pdf' | 'image'): Row => ({ file, kind, page: 1, pages: 1, width: 0, height: 0, texts: [], stem: '', level: '', set: '', scale: null, on: true, replace: false, touched: { level: false, set: false, replace: false } });
  await Promise.all(
    files.map(async (file) => {
      try {
        if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
          // the one parsed copy of this file: the same one draws it afterwards (no second parse)
          const doc = await pdfDoc(retainUrl(file));
          opened.push(file);
          const n = Math.min(doc.numPages, MAX_PAGES);
          const mine: Row[] = [];
          for (let p = 1; p <= n; p++) {
            const page = await doc.getPage(p);
            const vp = page.getViewport({ scale: dpi / 72 });
            const r = blank(file, 'pdf');
            r.page = p;
            r.pages = doc.numPages;
            r.width = Math.round(vp.width);
            r.height = Math.round(vp.height);
            mine.push(r);
          }
          rows.push(...mine);
          // text: after the dialog is up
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
          })();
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
        toast(`${file.name} could not be read as a drawing`);
      }
    }),
  );
  // files in the order given, pages in order
  rows.sort((a, b) => files.indexOf(a.file) - files.indexOf(b.file) || a.page - b.page);
  rows.forEach(guessRow);
  return rows;
}

function existingAt(level: string, set: string): SheetInfo | undefined {
  return S.project.sheets.find((s) => s.level === level && s.set === set);
}

interface Choice {
  rows: Row[];
  /** null = the open project */
  stack: string | null;
  align: boolean;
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
  const alignBox = el('input', { type: 'checkbox', checked: true });
  const go = el('button', { class: 'pb on' }, 'Add');
  let over = false;
  const finish = (ok: boolean) => {
    if (over) return;
    over = true;
    box.remove();
    resolve(ok ? { rows: rows.filter(valid), stack: dest.value === 'new' ? stackName.value.trim() || 'My drawings' : null, align: alignBox.checked } : null);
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
          el('span', { class: 'up-name', title: r.file.name }, r.file.name.replace(/\.[a-z0-9]{2,4}$/i, ''), r.pages > 1 ? el('span', { class: 'dim' }, ` p${r.page}`) : null),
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
    refresh();
  };
  stackName.oninput = sync;

  box.append(
    el('div', null, el('b', null, 'Add drawings'), el('div', { class: 'dim' }, 'Check the level of each drawing. They stay in this browser.')),
    levelsList, body,
    el('div', { class: 'up-opts' },
      standalone ? stackName : el('span', { class: 'up-dest' }, dest, stackName),
      el('label', { class: 'check', title: 'Find where each drawing sits on the reference sheet from its linework' }, alignBox, 'Auto-align')),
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
    out.push({ sheet, blob: r.file, kind: r.kind, fileKey: `${r.file.name}|${r.file.size}|${r.file.lastModified}`, fileName: r.file.name, set });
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
    const rows = await readFiles(files, () => refresh(), opened);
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
      if (choice.align) u.searchParams.set('autoalign', '1');
      u.hash = '';
      location.href = u.href;
      return;
    }
    const had = new Set(S.project.sheets.map((s) => s.id));
    const sheets = addLocalSheets(list);
    // what is on screen asks for its picture first (next frame); then the rest, one at a time
    // (now, not later: this is also what claims the pictures prepared while the dialog was open)
    const shown = (s: SheetInfo) => Math.abs(S.levels.indexOf(s.level) - S.focus);
    for (const s of [...sheets].sort((a, b) => shown(a) - shown(b))) void warmLocal(s);
    if (!sheets.some((s) => s.level === S.levels[S.focus])) A.setFocus(S.levels.indexOf(sheets[0].level), false);
    if (S.mode === 'align') A.pickAlignSheet();
    emit('render', 'rail', 'panels');
    const n = sheets.length;
    toast(`Added ${n} drawing${n > 1 ? 's' : ''}` + (choice.align ? ' · aligning…' : ''));
    if (choice.align) void alignAdded(sheets, had);
  } finally {
    open = false;
    for (const f of opened) {
      dropPrewarm(f);
      releaseUrl(f);
    }
  }
}

/** Auto-aligns what was just added and says what is left to do by hand. */
export async function alignAdded(sheets: SheetInfo[], had: Set<string> = new Set()): Promise<void> {
  const reports = await autoAlign(sheets.map((s) => s.id), false);
  // a replaced sheet that did not match keeps the alignment it had: nothing to report
  const bad = reports.filter((r) => !r.ok && !had.has(r.id));
  const ok = reports.filter((r) => r.ok).length;
  if (!reports.length) return;
  toast(bad.length ? `Aligned ${ok} of ${ok + bad.length} automatically · align by hand (A): ${bad.map((r) => r.id).join(', ')}` : `${ok} drawing${ok === 1 ? '' : 's'} aligned automatically`);
}
