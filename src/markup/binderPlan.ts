import type { SheetInfo } from '../types.ts';

export interface PdfGroup {
  name: string;
  sheets: SheetInfo[];
}

export interface PdfOutput {
  name: string;
  sheets: SheetInfo[];
}

export type OutputMode = 'combine' | 'individual';
export type RemainderMode = OutputMode | 'omit';

export const originalName = (name: string) => name.replace(/#\d+$/, '');
export const stemOf = (name: string) => originalName(name).replace(/\.[^.]+$/, '');

/** A URL identifies the loaded file in this session. Identically named uploads can be different revisions. */
export function groupPdfs(sheets: SheetInfo[]): PdfGroup[] {
  const groups = new Map<string, PdfGroup>();
  const names = new Map<string, number>();
  for (const sheet of sheets) {
    if (!sheet.pdf) continue;
    let group = groups.get(sheet.pdf);
    if (!group) {
      const name = originalName(sheet.source);
      const n = (names.get(name.toLowerCase()) ?? 0) + 1;
      names.set(name.toLowerCase(), n);
      group = { name: n === 1 ? name : `${name} (${n})`, sheets: [] };
      groups.set(sheet.pdf, group);
    }
    group.sheets.push(sheet);
  }
  for (const g of groups.values()) g.sheets.sort((a, b) => (a.page ?? 1) - (b.page ?? 1));
  return [...groups.values()];
}

/** Floors in building order, so drawings of one floor from different files sit together. File order holds within a floor. */
export function orderByFloor(sheets: SheetInfo[], levels: string[]): SheetInfo[] {
  const rank = new Map(levels.map((level, i) => [level, i]));
  const at = (s: SheetInfo) => rank.get(s.level) ?? levels.length;
  return [...sheets].sort((a, b) => at(a) - at(b));
}

/** Bookmark text for a page of a combined PDF. */
export function pageTitle(s: SheetInfo, set?: string): string {
  return [s.level, set, stemOf(s.source) + ((s.page ?? 1) > 1 ? ' p' + s.page : '')].filter(Boolean).join(' · ');
}

/** Interpret page numbers in the original binder, including stacks with only some of its pages. */
export function parsePageSelection(value: string, sheets: SheetInfo[]): Set<string> {
  const byPage = new Map<number, string | null>();
  for (const s of sheets) {
    const number = s.page ?? 1;
    byPage.set(number, byPage.has(number) ? null : s.id);
  }
  const ids = new Set<string>();
  for (const token of value.split(',')) {
    const match = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(token.trim());
    if (!match) throw new Error('Use page numbers or ranges, for example 1, 3, 5–7.');
    const start = Number(match[1]), end = Number(match[2] ?? start);
    if (!Number.isSafeInteger(end) || start < 1 || end < start || end - start >= byPage.size)
      throw new Error(`Invalid or unavailable page range ${token.trim()}.`);
    for (let n = start; n <= end; n++) {
      const id = byPage.get(n);
      if (id === null) throw new Error(`Page ${n} occurs more than once. Use the checkboxes to choose the sheet.`);
      if (!id) throw new Error(`Page ${n} is missing from this stack.`);
      ids.add(id);
    }
  }
  return ids;
}

function clean(value: string, max: number): string {
  let name = Array.from(value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim()).slice(0, max).join('').replace(/[ .]+$/, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name)) name = '_' + name;
  return name || 'Drawing';
}

/** Leave room for suffixes within a single filesystem path component, including UTF-8 filenames. */
function fit(value: string, maxBytes: number) {
  if (value.length * 3 <= maxBytes) return value;
  const encoder = new TextEncoder();
  let size = 0, result = '';
  for (const letter of value) {
    size += encoder.encode(letter).length;
    if (size > maxBytes) break;
    result += letter;
  }
  return result;
}

export function standaloneStem(s: SheetInfo) {
  const prefix = stemOf(s.source);
  const page = s.page ?? 1;
  // Uploaded sheet IDs often repeat the entire filename and page number.
  const generated = prefix.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  const id = s.id === generated + '_p' + page || s.id === generated ? '' : '__' + clean(s.id, 22);
  return fit(clean(prefix, 44), 132) + '__p' + page + id;
}

export function suggestedStem(scope: SheetInfo[], project: string): string {
  return clean(new Set(scope.map(s => s.pdf)).size === 1 ? stemOf(scope[0].source) : project, 60);
}

/** Partition exactly once, keeping the order of `scope`. */
export function planPdfs(
  scope: SheetInfo[], selected: Set<string>, primary: OutputMode, remaining: RemainderMode,
  stem: string, flat: boolean,
): PdfOutput[] {
  const chosen = scope.filter(s => selected.has(s.id));
  if (!chosen.length || chosen.length !== selected.size) throw new Error('Select at least one available page.');
  const others = scope.filter(s => !selected.has(s.id));
  const jobs: PdfOutput[] = [];
  const suffix = flat ? '_flattened' : '_comments';
  const used = new Set<string>();
  function add(base: string, sheets: SheetInfo[]) {
    const withSuffix = (extra: string) => fit(base, 255 - suffix.length - extra.length - 4) + extra + suffix + '.pdf';
    let name = withSuffix('');
    for (let i = 2; used.has(name.normalize().toLowerCase()); i++) name = withSuffix('_' + i);
    used.add(name.normalize().toLowerCase());
    jobs.push({ name, sheets });
  }
  function assign(sheets: SheetInfo[], mode: RemainderMode, rest: boolean) {
    if (!sheets.length || mode === 'omit') return;
    if (mode === 'combine') {
      const base = clean(stem.replace(/\.pdf$/i, ''), 60);
      add((rest ? fit(base, 228) + '_remaining' : base), sheets);
    } else {
      for (const s of sheets) add(standaloneStem(s), [s]);
    }
  }
  assign(chosen, primary, false);
  assign(others, remaining, true);
  return jobs;
}

/** A page number in an extracted PDF is not its original source-page number. */
export function resolvePageMap(
  entries: ({ id: string; page: number; source: string } | null)[], sheets: SheetInfo[],
): SheetInfo[] | null {
  if (entries.every(e => !e)) return null;
  const seen = new Set<string>();
  const byId = new Map<string, SheetInfo | null>();
  for (const sheet of sheets) byId.set(sheet.id, byId.has(sheet.id) ? null : sheet);
  return entries.map((entry, i) => {
    const sheet = entry && byId.get(entry.id);
    if (!entry || !sheet?.pdf || sheet.source !== entry.source || (sheet.page ?? 1) !== entry.page || seen.has(sheet.id))
      throw new Error(`Cannot match output page ${i + 1} to a unique original sheet. Open the source stack and retry.`);
    seen.add(sheet.id);
    return sheet;
  });
}
