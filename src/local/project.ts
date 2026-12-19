// Drawings added in this browser as part of the open project: kept in IndexedDB (file + sheet record),
// merged into the project at start-up and added / replaced / removed while the app runs, including the
// levels and sheet sets they bring. Nothing is uploaded anywhere.
import { forgetLinework } from '../align/vector.ts';
import { forgetSnap } from '../markup/snap.ts';
import { forgetMinimapPreview } from '../minimap.ts';
import { resetSearchIndex } from '../search/searchUi.ts';
import { S, defaultTint, emit, onAlignSaved, rebuildRisers, saveAlignmentLocal, saveSettings, toast } from '../state.ts';
import type { Project, SheetAlign, SheetInfo, SheetSet } from '../types.ts';
import { forgetView3dPreview } from '../view3d.ts';
import { drawingTransaction, idb, persist } from './db.ts';
import { insertAt, matchKnown } from './guess.ts';
import { MK, markupsMoved } from '../markup/store.ts';
import { N, notesChanged, saveNotesLocal } from '../notes.ts';
import type { FileOrigin } from './pathText.ts';
import { dropLocal, registerLocal, setLocalProject } from './localsheets.ts';

export interface LocalRecord {
  project: string;
  sheet: SheetInfo;
  fileKey: string;
  kind: 'pdf' | 'image';
  /** it stands in for the project's own sheet of the same id (a newer revision) */
  replaces?: boolean;
  /** the sheet set, when the upload created it */
  set?: SheetSet;
  /** its alignment, kept with the file (the project's alignment.json does not know this sheet) */
  align?: SheetAlign;
  /** key (in 'files') of the file as it was given, whose comments are still to be read as markups (comments.ts) */
  comments?: string;
  /** the file on the user's computer (paths.ts) */
  file?: FileOrigin;
  added: number;
}

export interface NewSheet {
  sheet: SheetInfo;
  blob: Blob;
  kind: 'pdf' | 'image';
  fileKey: string;
  fileName: string;
  set?: SheetSet;
  /** the file as it was given, when `blob` is a copy without its comments: they are read from this as markups */
  comments?: Blob;
  origin?: FileOrigin;
}

const records = new Map<string, LocalRecord>();
/** the project's own sheets that an upload stands in for */
const replaced = new Map<string, SheetInfo>();
/** levels and sets that exist only because of uploads */
const ownLevels = new Set<string>();
const ownSets = new Set<string>();
let pictures: { forgetSheet(id: string): void } | null = null;

const keyOf = (project: string, id: string) => `${encodeURIComponent(project)}/${id}`;

export function bindPictures(r: { forgetSheet(id: string): void }): void {
  pictures = r;
}

export function localRecords(): LocalRecord[] {
  return [...records.values()];
}
export function isLocalSheet(id: string): boolean {
  return records.has(id);
}

function place(project: Project, rec: LocalRecord, blob: Blob): SheetInfo {
  const sheet: SheetInfo = { ...rec.sheet };
  if (!project.levels.includes(sheet.level)) {
    project.levels.splice(insertAt(project.levels, sheet.level), 0, sheet.level);
    ownLevels.add(sheet.level);
  }
  if (!project.sets.some((s) => s.id === sheet.set)) {
    project.sets.push(rec.set ?? { id: sheet.set, name: sheet.set });
    ownSets.add(sheet.set);
  }
  const at = project.sheets.findIndex((s) => s.id === sheet.id);
  if (at >= 0) {
    if (!project.sheets[at].local) replaced.set(sheet.id, project.sheets[at]);
    project.sheets.splice(at, 1);
  }
  registerLocal(sheet, blob, rec.kind, rec.fileKey);
  project.sheets.push(sheet);
  records.set(sheet.id, rec);
  return sheet;
}

/** Start-up: adds this browser's drawings to the project just read (before settings and alignment are set up). */
export async function mergeLocal(project: Project): Promise<number> {
  setLocalProject(project.name);
  if (!idb.available) return 0;
  let recs: LocalRecord[];
  try {
    recs = await idb.all<LocalRecord>('sheets', keyOf(project.name, ''));
  } catch {
    return 0;
  }
  recs.sort((a, b) => a.added - b.added);
  let n = 0;
  const blobs = new Map<string, Blob | undefined>(); // one Blob per file: its pages then share one parsed document
  const keys = [...new Set(recs.map((r) => r.fileKey))];
  const got = await Promise.all(keys.map((k) => idb.get<{ blob: Blob }>('files', k).catch(() => undefined))); // together, not one after another
  keys.forEach((k, i) => blobs.set(k, got[i]?.blob));
  for (const rec of recs) {
    const blob = blobs.get(rec.fileKey);
    if (!blob) continue; // the file is gone (storage cleared): the sheet cannot be drawn
    // added before locations were kept. Its size is left out: the copy stored may have had its comments taken out
    if (!rec.file && blob instanceof File) rec.file = { name: blob.name, modified: blob.lastModified };
    place(project, rec, blob);
    n++;
  }
  if (!project.defaultSets.length) project.defaultSets = project.sets.slice(0, 1).map((s) => s.id);
  return n;
}

/** Start-up, after the alignment is loaded: uploaded sheets get the alignment kept with their file. */
export function restoreLocalAlign(): void {
  for (const rec of records.values()) {
    if (!S.alignment.sheets[rec.sheet.id] && rec.align) S.alignment.sheets[rec.sheet.id] = { ...rec.align };
  }
  let timer = 0;
  onAlignSaved(() => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      const changed = new Map<string, LocalRecord>();
      for (const rec of records.values()) {
        const al = S.alignment.sheets[rec.sheet.id];
        if (JSON.stringify(al ?? null) === JSON.stringify(rec.align ?? null)) continue;
        changed.set(rec.sheet.id, { ...rec, align: al ? structuredClone(al) : undefined });
      }
      if (!changed.size) return;
      void drawingTransaction((all, sheets) => {
        for (const r of all) {
          const next = changed.get(r.sheet.id);
          if (!next || r.project !== next.project || r.fileKey !== next.fileKey) continue;
          sheets.put({ ...r, align: next.align }, keyOf(r.project, r.sheet.id));
        }
      }).then(() => {
        for (const [id, next] of changed) {
          const rec = records.get(id);
          if (rec?.fileKey === next.fileKey) rec.align = next.align;
        }
      }).catch(() => toast('Could not save sheet alignment. Export alignment.json before closing.'));
    }, 400);
  });
}

/** The record as kept: without the session's blob: URL. */
function stored(rec: LocalRecord): LocalRecord {
  const sheet = { ...rec.sheet };
  delete sheet.pdf;
  return { ...rec, sheet };
}

// ---------------------------------------------------------------- levels (index-based state follows the names)
function withLevelNames(change: () => void): void {
  const st = S.settings;
  const name = (i: number | null | undefined) => (i == null ? null : S.levels[i]);
  const focus = name(S.focus);
  const picked = st.pickedLevels?.map((i) => S.levels[i]) ?? null;
  const diffWith = name(st.diffWith);
  change();
  const idx = (n: string | null | undefined) => (n == null ? -1 : S.levels.indexOf(n));
  S.focus = Math.max(0, idx(focus));
  S.focusPos = S.focus;
  S.anim = null;
  st.pickedLevels = picked ? picked.map(idx).filter((i) => i >= 0) : null;
  st.diffWith = diffWith != null && idx(diffWith) >= 0 ? idx(diffWith) : null;
  S.levels.forEach((l, i) => (st.levels[l] ??= { visible: true, opacity: 1, tint: defaultTint(i), locked: false }));
  const n = S.levels.length;
  st.depthAbove = Math.min(st.depthAbove, Math.max(0, n - 1));
  st.depthBelow = Math.min(st.depthBelow, Math.max(0, n - 1));
  rebuildRisers();
}

function forgetPictures(id: string): void {
  pictures?.forgetSheet(id);
  forgetLinework(id);
  forgetSnap(id);
  forgetMinimapPreview(id);
  forgetView3dPreview(id);
}

// ---------------------------------------------------------------- add / remove while running
/**
 * Adds drawings to the open project (a sheet whose id already exists is replaced by the new file and keeps
 * its alignment, markups and register entries). Returns the sheets as they are now in the project.
 */
export async function addLocalSheets(list: NewSheet[]): Promise<SheetInfo[]> {
  const project = S.project;
  const out: SheetInfo[] = [];
  const saved = await storeDrawings(project.name, list, false);
  withLevelNames(() => {
    for (const [i, n] of list.entries()) {
      const id = n.sheet.id;
      const had = project.sheets.find((s) => s.id === id);
      if (had) {
        forgetPictures(id);
        if (had.local) dropLocal(id, false);
      }
      const sheet = place(project, saved[i], n.blob);
      if (!S.settings.activeSets.includes(sheet.set)) S.settings.activeSets = project.sets.map((s) => s.id).filter((s) => s === sheet.set || S.settings.activeSets.includes(s));
      out.push(sheet);
    }
  });
  resetSearchIndex();
  saveSettings();
  emit('panels', 'rail', 'render', 'status', 'align');
  return out;
}

/** Stores drawings for another stack (opened afterwards with ?local=name) without touching the open project. */
export async function storeForProject(name: string, list: NewSheet[]): Promise<void> {
  if (S.project.sheets.length && name === S.project.name) throw new Error('This project name is already in use. Pick another name.');
  await storeDrawings(name, list, true);
}

function removeUnused(files: IDBObjectStore, removed: LocalRecord[], kept: LocalRecord[]): void {
  const keys = (rows: LocalRecord[]) => new Set(rows.flatMap((r) => r.comments ? [r.fileKey, r.comments] : [r.fileKey]));
  const used = keys(kept);
  for (const key of keys(removed)) if (!used.has(key)) files.delete(key);
}

function invalidate(tiles: IDBObjectStore, r: LocalRecord): void {
  const prefix = keyOf(r.project, r.sheet.id) + '/';
  tiles.delete(IDBKeyRange.bound(prefix, prefix + '\uffff'));
}

async function storeDrawings(name: string, list: NewSheet[], fresh: boolean): Promise<LocalRecord[]> {
  persist();
  const ids = new Set(list.map((n) => n.sheet.id));
  if (ids.size !== list.length) throw new Error('Multiple drawings would replace the same sheet. Choose one revision.');
  const now = Date.now();
  const rows = list.map((n, i): LocalRecord => {
    const had = fresh ? undefined : S.project.sheets.find((s) => s.id === n.sheet.id);
    return {
      project: name, sheet: { ...n.sheet }, fileKey: n.fileKey, kind: n.kind, set: n.set, file: n.origin, added: now + i,
      comments: n.comments ? n.fileKey + '|comments' : undefined,
      replaces: !fresh && (replaced.has(n.sheet.id) || (!!had && !had.local)) || undefined,
      align: fresh ? undefined : S.alignment.sheets[n.sheet.id],
    };
  });
  await drawingTransaction((all, sheets, files, tiles) => {
    if (fresh && all.some((r) => r.project === name)) throw new Error('That stack already exists. Choose a different name.');
    const changing = (r: LocalRecord) => r.project === name && ids.has(r.sheet.id);
    const old = all.filter(changing);
    if (!fresh) for (const id of ids) {
      if (records.get(id)?.fileKey !== old.find((r) => r.sheet.id === id)?.fileKey)
        throw new Error('A drawing changed in another tab. Reload before adding or replacing it.');
    }
    removeUnused(files, old, [...all.filter((r) => !changing(r)), ...rows]);
    const written = new Set<string>();
    for (const [i, rec] of rows.entries()) {
      const n = list[i];
      for (const [key, blob] of [[rec.fileKey, n.blob], [rec.comments, n.comments]] as const) {
        if (!key || !blob || written.has(key)) continue;
        files.put({ name: n.fileName, blob }, key);
        written.add(key);
      }
      invalidate(tiles, rec);
      sheets.put(stored(rec), keyOf(name, rec.sheet.id));
    }
  });
  return rows;
}

/** Keeps where files are on this computer, by file key: every page of a file shares it. */
export async function saveOrigins(changes: Map<string, Partial<FileOrigin>>): Promise<void> {
  const next = new Map<string, FileOrigin>();
  for (const r of records.values()) {
    const change = changes.get(r.fileKey);
    if (change && r.file) next.set(r.fileKey, { ...r.file, ...change });
  }
  await drawingTransaction((all, sheets) => {
    for (const r of all) {
      const file = next.get(r.fileKey);
      if (file) sheets.put({ ...r, file }, keyOf(r.project, r.sheet.id));
    }
  });
  for (const r of records.values()) if (next.has(r.fileKey)) r.file = next.get(r.fileKey);
}

/** Called only after the imported comments are durable. Shared originals stay until the last page succeeds. */
export async function clearPendingComments(rec: LocalRecord): Promise<void> {
  await drawingTransaction((all, sheets, files) => {
    const current = all.find((r) => r.project === rec.project && r.sheet.id === rec.sheet.id);
    if (!current || current.fileKey !== rec.fileKey || !current.comments) return;
    const key = current.comments;
    delete current.comments;
    sheets.put(current, keyOf(current.project, current.sheet.id));
    if (!all.some((r) => r.comments === key)) files.delete(key);
  });
  delete rec.comments;
}

/**
 * Puts an added drawing on another floor (it was given the wrong one when it was added). Its alignment stays,
 * and its markups and the comments pinned on it go with it. A name that is not a floor yet adds that floor; a
 * floor only this drawing was on goes. Returns the floor's name as it now is, or null when nothing changed.
 */
export async function moveLocalSheet(id: string, wanted: string): Promise<string | null> {
  const project = S.project;
  const rec = records.get(id);
  if (!rec || !wanted.trim()) return null;
  if (rec.replaces) throw new Error('This file stands in for a sheet of the project and stays on that sheet’s floor.');
  const level = matchKnown(wanted, S.levels);
  const old = rec.sheet.level;
  if (level === old) return null;
  await drawingTransaction((all, sheets) => {
    const cur = all.find((r) => r.project === project.name && r.sheet.id === id);
    if (!cur || cur.fileKey !== rec.fileKey) throw new Error('This drawing changed in another tab. Reload before changing its floor.');
    sheets.put({ ...cur, sheet: { ...cur.sheet, level } }, keyOf(project.name, id));
  });
  const here = S.levels[S.focus] === old;
  withLevelNames(() => {
    rec.sheet = { ...rec.sheet, level };
    const sheet = project.sheets.find((s) => s.id === id);
    if (sheet) sheet.level = level;
    if (!project.levels.includes(level)) {
      project.levels.splice(insertAt(project.levels, level), 0, level);
      ownLevels.add(level);
    }
    if (ownLevels.has(old) && !project.sheets.some((s) => s.level === old) && project.levels.length > 1) {
      project.levels.splice(project.levels.indexOf(old), 1);
      ownLevels.delete(old);
    }
  });
  // the view follows the drawing when it was being looked at
  if (here && S.levels.includes(level)) S.focus = S.focusPos = S.levels.indexOf(level);
  const mine = MK.list.filter((m) => m.sheet === id && m.level !== level);
  for (const m of mine) m.level = level;
  if (mine.length) markupsMoved(mine.map((m) => m.id));
  let pins = 0;
  for (const c of N.comments) if (c.sheet === id && c.level !== level) {
    c.level = level;
    pins++;
  }
  if (pins) {
    N.dirty = true;
    saveNotesLocal();
    notesChanged();
  }
  forgetMinimapPreview(id);
  forgetView3dPreview(id);
  resetSearchIndex();
  saveSettings();
  emit('panels', 'rail', 'render', 'status', 'align');
  const twin = project.sheets.filter((s) => s.level === level && s.set === rec.sheet.set).length > 1;
  toast(`${id} is now on ${level}` + (mine.length + pins ? ` with its ${mine.length + pins} comment${mine.length + pins > 1 ? 's' : ''}` : '')
    + (twin ? `. ${level} now has two drawings of this stack: move the other one if they were swapped.` : ''));
  return level;
}

/** Removes an uploaded drawing; the project's own sheet it stood in for comes back. */
export function removeLocalSheet(id: string): void {
  void removeLocalSheets([id]).catch(() => alert('Could not remove the drawing. Please retry.'));
}

/**
 * Removes uploaded drawings, any number at once: the panes and the plan are redrawn once, and the promise is
 * kept when the browser's store has let go of them (so the page can be reloaded straight after).
 */
export async function removeLocalSheets(ids: string[]): Promise<number> {
  const project = S.project;
  const gone: LocalRecord[] = [];
  const want = new Set(ids.filter((id) => records.has(id)));
  await drawingTransaction((all, sheets, files, tiles) => {
    const removing = (r: LocalRecord) => r.project === project.name && want.has(r.sheet.id);
    const removed = all.filter(removing);
    for (const r of removed) {
      if (records.get(r.sheet.id)?.fileKey !== r.fileKey) throw new Error('This sheet changed in another tab. Reload before discarding.');
      sheets.delete(keyOf(project.name, r.sheet.id));
      invalidate(tiles, r);
    }
    removeUnused(files, removed, all.filter((r) => !removing(r)));
  });
  withLevelNames(() => {
    for (const id of ids) {
      const rec = records.get(id);
      if (!rec) continue;
      gone.push(rec);
      forgetPictures(id);
      dropLocal(id, false);
      records.delete(id);
      const at = project.sheets.findIndex((s) => s.id === id);
      if (at >= 0) project.sheets.splice(at, 1);
      const orig = replaced.get(id);
      if (orig) {
        project.sheets.push(orig);
        replaced.delete(id);
      } else {
        delete S.alignment.sheets[id];
        if (S.alignment.reference === id) S.alignment.reference = null;
        if (S.alignCompare === id) S.alignCompare = null;
      }
      // a set or level that only uploads used goes with its last sheet (never the last one of the project)
      const set = rec.sheet.set;
      if (ownSets.has(set) && !project.sheets.some((s) => s.set === set) && project.sets.length > 1) {
        project.sets.splice(project.sets.findIndex((s) => s.id === set), 1);
        ownSets.delete(set);
        S.settings.activeSets = S.settings.activeSets.filter((s) => s !== set);
        if (!S.settings.activeSets.length) S.settings.activeSets = [project.sets[0].id];
      }
      const lv = rec.sheet.level;
      if (ownLevels.has(lv) && !project.sheets.some((s) => s.level === lv) && project.levels.length > 1) {
        project.levels.splice(project.levels.indexOf(lv), 1);
        ownLevels.delete(lv);
      }
      if (S.alignSheet === id) S.alignSheet = null;
    }
  });
  if (!gone.length) return 0;
  saveAlignmentLocal();
  resetSearchIndex();
  saveSettings();
  emit('panels', 'rail', 'render', 'status', 'align');
  return gone.length;
}
