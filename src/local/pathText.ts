// File paths as text: what a paste from File Explorer means, and which copy of a file was the one added.

/** An added file as it was on disk. `batch` is shared by files picked or dropped together. */
export interface FileOrigin {
  name: string;
  /** bytes; unknown for drawings added before locations were kept */
  size?: number;
  /** last changed, ms */
  modified: number;
  batch?: number;
  path?: string;
  /** exact copies found on this computer when there is more than one */
  found?: string[];
}

const DRAWING = /\.(pdf|png|jpe?g|webp|bmp|gif|tiff?)$/i;
const absolute = (p: string) => /^[a-z]:[\\/]/i.test(p) || /^\\\\[^\\]/.test(p) || /^\/[^/]/.test(p);
const separator = (p: string) => (p.includes('\\') || /^[a-z]:/i.test(p) ? '\\' : '/');
const lastSlash = (p: string) => Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));

export function folderOf(path: string): string {
  const cut = path.slice(0, Math.max(0, lastSlash(path)));
  return /^[a-z]:$/i.test(cut) ? cut + '\\' : cut || '/';
}
export const nameOf = (path: string): string => path.slice(lastSlash(path) + 1);
export const joinPath = (folder: string, name: string): string => folder.replace(/[\\/]+$/, '') + separator(folder) + name;
export const sameText = (a: string, b: string): boolean => a.normalize().toLowerCase() === b.normalize().toLowerCase();

/** The paths in a paste: Explorer's "Copy as path" gives one quoted path per line, for any number of files. */
export function readPaths(text: string): { files: string[]; folders: string[]; bad: string[] } {
  const out = { files: [] as string[], folders: [] as string[], bad: [] as string[] };
  // a paste can also arrive as "C:\a.pdf" "C:\b.pdf" on one line
  for (const raw of text.replace(/"\s+"/g, '"\n"').split(/\r?\n/)) {
    let p = raw.trim().replace(/^["“”]+|["“”]+$/g, '').trim();
    if (!p) continue;
    if (/^file:\/\//i.test(p)) {
      try {
        p = decodeURIComponent(p.replace(/^file:\/\/\/(?=[a-z]:)/i, '').replace(/^file:\/\/(?=[^/])/i, '\\\\').replace(/^file:\/\//i, ''));
      } catch {
        /* as it is */
      }
      if (/^[a-z]:|^\\\\/i.test(p)) p = p.replace(/\//g, '\\');
    }
    if (!absolute(p)) out.bad.push(raw.trim());
    else if (DRAWING.test(p)) out.files.push(p);
    else out.folders.push(p.length > 3 ? p.replace(/[\\/]+$/, '') : p);
  }
  return out;
}

/**
 * Where each file was added from, given every exact copy found. One copy: that one. Several: files chosen together
 * come from one folder, so the only folder that holds all of them is the one. Otherwise undefined (the user chooses).
 */
export function settle(files: { batch?: number; found: string[] }[]): (string | undefined)[] {
  const together = new Map<number, string[][]>();
  for (const f of files) {
    if (!f.batch || !f.found.length) continue;
    const dirs = f.found.map((p) => folderOf(p).toLowerCase());
    together.set(f.batch, [...(together.get(f.batch) ?? []), dirs]);
  }
  return files.map((f) => {
    if (f.found.length < 2) return f.found[0];
    const all = f.batch ? together.get(f.batch)! : [];
    if (all.length < 2) return undefined;
    const common = new Set(all[0].filter((d) => all.every((dirs) => dirs.includes(d))));
    const hits = f.found.filter((p) => common.has(folderOf(p).toLowerCase()));
    return hits.length === 1 ? hits[0] : undefined;
  });
}
