// Drawings added in this browser as part of the open project: kept in IndexedDB (file + sheet record),
// merged into the project at start-up and added / replaced / removed while the app runs, including the
// levels and sheet sets they bring. Nothing is uploaded anywhere.
import { forgetLinework } from '../align/vector.ts';
import { forgetSnap } from '../markup/snap.ts';
import { forgetMinimapPreview } from '../minimap.ts';
import { resetSearchIndex } from '../search/searchUi.ts';
import { S, defaultTint, emit, onAlignSaved, rebuildRisers, saveAlignmentLocal, saveSettings } from '../state.ts';
import type { Project, SheetAlign, SheetInfo, SheetSet } from '../types.ts';
import { forgetView3dPreview } from '../view3d.ts';
import { idb, persist } from './db.ts';
import { insertAt } from './guess.ts';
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

/** Names of the stacks made only of uploaded drawings (and of projects that have uploads). */
export async function localProjectNames(): Promise<string[]> {
  if (!idb.available) return [];
  try {
    const keys = await idb.keys('sheets', '');
    return [...new Set(keys.map((k) => decodeURIComponent(k.slice(0, k.indexOf('/')))))];
  } catch {
    return [];
  }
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
  registerLocal(sheet, blob, rec.kind);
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
      for (const rec of records.values()) {
        const al = S.alignment.sheets[rec.sheet.id];
        if (JSON.stringify(al ?? null) === JSON.stringify(rec.align ?? null)) continue;
        rec.align = al ? (JSON.parse(JSON.stringify(al)) as SheetAlign) : undefined;
        void idb.put('sheets', keyOf(rec.project, rec.sheet.id), stored(rec)).catch(() => {});
      }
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
export function addLocalSheets(list: NewSheet[]): SheetInfo[] {
  const project = S.project;
  const out: SheetInfo[] = [];
  persist();
  withLevelNames(() => {
    for (const n of list) {
      const id = n.sheet.id;
      const had = project.sheets.find((s) => s.id === id);
      if (had) {
        forgetPictures(id);
        if (had.local) dropLocal(id);
      }
      const rec: LocalRecord = {
        project: project.name,
        sheet: { ...n.sheet },
        fileKey: n.fileKey,
        kind: n.kind,
        replaces: replaced.has(id) || (!!had && !had.local) || undefined,
        set: n.set,
        align: S.alignment.sheets[id],
        added: Date.now(),
      };
      const sheet = place(project, rec, n.blob);
      if (!S.settings.activeSets.includes(sheet.set)) S.settings.activeSets = project.sets.map((s) => s.id).filter((s) => s === sheet.set || S.settings.activeSets.includes(s));
      out.push(sheet);
      void idb
        .put('files', n.fileKey, { name: n.fileName, blob: n.blob })
        .then(() => idb.put('sheets', keyOf(project.name, id), stored(rec)))
        .catch((err) => console.warn('could not keep the drawing in this browser:', err));
    }
  });
  resetSearchIndex();
  saveSettings();
  emit('panels', 'rail', 'render', 'status', 'align');
  return out;
}

/** Stores drawings for another stack (opened afterwards with ?local=name) without touching the open project. */
export async function storeForProject(name: string, list: NewSheet[]): Promise<void> {
  persist();
  let t = Date.now();
  for (const n of list) {
    const rec: LocalRecord = { project: name, sheet: { ...n.sheet }, fileKey: n.fileKey, kind: n.kind, set: n.set, added: t++ };
    if (n.comments) {
      // read as markups when the stack opens (the markups of that stack are not loaded here)
      rec.comments = `${n.fileKey}|comments`;
      await idb.put('files', rec.comments, { name: n.fileName, blob: n.comments });
    }
    await idb.put('files', n.fileKey, { name: n.fileName, blob: n.blob });
    await idb.put('sheets', keyOf(name, n.sheet.id), stored(rec));
  }
}

/** The comments of an added drawing have been read (or cannot be): the note on its record goes. */
export function clearPendingComments(id: string): void {
  const rec = records.get(id);
  if (!rec?.comments) return;
  delete rec.comments;
  void idb.put('sheets', keyOf(rec.project, id), stored(rec)).catch(() => {});
}

/** Removes an uploaded drawing; the project's own sheet it stood in for comes back. */
export function removeLocalSheet(id: string): void {
  void removeLocalSheets([id]);
}

/**
 * Removes uploaded drawings, any number at once: the panes and the plan are redrawn once, and the promise is
 * kept when the browser's store has let go of them (so the page can be reloaded straight after).
 */
export async function removeLocalSheets(ids: string[]): Promise<number> {
  const project = S.project;
  const gone: LocalRecord[] = [];
  withLevelNames(() => {
    for (const id of ids) {
      const rec = records.get(id);
      if (!rec) continue;
      gone.push(rec);
      forgetPictures(id);
      dropLocal(id);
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
  try {
    await Promise.all(gone.map((rec) => idb.del('sheets', keyOf(project.name, rec.sheet.id))));
    // a file itself goes when no other sheet (any stack) uses it
    const left = new Set((await idb.all<LocalRecord>('sheets', '')).map((r) => r.fileKey));
    await Promise.all([...new Set(gone.map((r) => r.fileKey))].filter((k) => !left.has(k)).map((k) => idb.del('files', k)));
  } catch {
    /* the store is unavailable: the drawings are gone from this session all the same */
  }
  return gone.length;
}
