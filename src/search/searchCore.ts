// Tag search over the text index and markups (pure: no DOM).
// Queries: plain text (case-insensitive substring, spaces flexible), wildcards
// * (any run of characters) and ? (one character), unanchored, or /regex/flags.
import { apply, type Mat } from '../affine.ts';
import type { SheetInfo } from '../types.ts';
import type { TextIndex } from './textIndex.ts';

export type Box = [number, number, number, number];

export interface Hit {
  level: string;
  sheet?: string;
  set?: string;
  source: 'text' | 'annot' | 'markup';
  /** the whole string that matched */
  text: string;
  /** the matched part */
  match: string;
  /** stack px */
  box: Box;
  markupId?: string;
}

export interface Query {
  test(s: string): RegExpExecArray | null;
  error?: string;
}

const esc = (s: string) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&');

/** Compiles a query, or null for an empty one. A bad regex gives a query that matches nothing, with `error`. */
export function compileQuery(q: string): Query | null {
  const t = q.trim();
  if (!t) return null;
  let re: RegExp;
  const m = /^\/(.+)\/([a-z]*)$/.exec(t);
  try {
    if (m) {
      const flags = [...new Set((m[2] || 'i').replace(/[gy]/g, ''))].join('');
      re = new RegExp(m[1], flags);
    } else {
      // wildcards and flexible whitespace; everything else literal
      let src = '';
      for (const part of t.split(/(\*+|\?|\s+)/)) {
        if (!part) continue;
        if (part[0] === '*') src += '.*?';
        else if (part === '?') src += '.';
        else if (/^\s+$/.test(part)) src += '\\s*';
        // a space in the drawing that was not typed ("T5/AHU4-OB" finds "T5/AHU 4-OB")
        else src += [...part].map(esc).join('\\s?');
      }
      // a trailing * should take the rest of the token, not nothing
      src = src.replace(/\.\*\?$/, '\\S*');
      re = new RegExp(src, 'i');
    }
  } catch (err: any) {
    return { test: () => null, error: err?.message ?? 'bad pattern' };
  }
  return { test: (s: string) => (re.lastIndex = 0, re.exec(s)) };
}

export interface SearchOpts {
  levels: string[];
  sheets: SheetInfo[];
  alignMat(id: string): Mat;
  sources?: { text: boolean; annot: boolean; markup: boolean };
  /** stop after this many hits (default 5000) */
  limit?: number;
}

export interface MarkupText {
  id: string;
  level: string;
  sheet?: string;
  text: string;
  box: Box;
}

function toStack(m: Mat, b: Box): Box {
  const ps = [apply(m, [b[0], b[1]]), apply(m, [b[2], b[1]]), apply(m, [b[0], b[3]]), apply(m, [b[2], b[3]])];
  const xs = ps.map((p) => p[0]);
  const ys = ps.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function overlap(a: Box, b: Box): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const area = (x: Box) => Math.max(1e-6, (x[2] - x[0]) * (x[3] - x[1]));
  return (w * h) / Math.min(area(a), area(b));
}

const norm = (s: string) => s.replace(/\s+/g, '').toUpperCase();

/** All hits, ordered by level (as in `levels`), sheet, then top-to-bottom, left-to-right. */
export function search(index: TextIndex, markups: MarkupText[], query: string | Query | null, opts: SearchOpts): Hit[] {
  const q = typeof query === 'string' ? compileQuery(query) : query;
  if (!q || (opts.limit ?? 5000) <= 0) return [];
  const src = opts.sources ?? { text: true, annot: true, markup: true };
  const limit = opts.limit ?? 5000;
  const hits: Hit[] = [];
  for (const sh of opts.sheets) {
    const items = index.get(sh.id);
    if (!items) continue;
    const m = opts.alignMat(sh.id);
    const mine: Hit[] = [];
    for (const it of items) {
      if (it.kind === 0 ? !src.text : !src.annot) continue;
      const r = q.test(it.s);
      if (!r) continue;
      mine.push({ level: sh.level, sheet: sh.id, set: sh.set, source: it.kind === 0 ? 'text' : 'annot', text: it.s, match: r[0], box: toStack(m, it.box) });
    }
    // the same string as text layer and as SHX annotation at the same place: keep the text layer
    const texts = new Map<string, Box[]>();
    for (const h of mine) {
      if (h.source !== 'text') continue;
      const key = norm(h.text);
      const boxes = texts.get(key);
      if (boxes) boxes.push(h.box);
      else texts.set(key, [h.box]);
    }
    for (const h of mine) {
      if (h.source === 'annot' && texts.get(norm(h.text))?.some((box) => overlap(box, h.box) > 0.5)) continue;
      hits.push(h);
      if (hits.length >= limit) break;
    }
    if (hits.length >= limit) break;
  }
  if (src.markup) {
    for (const mk of markups) {
      if (hits.length >= limit) break;
      if (!mk.text) continue;
      const r = q.test(mk.text);
      if (r) hits.push({ level: mk.level, sheet: mk.sheet, source: 'markup', text: mk.text.split(/\r?\n/).find((l) => q.test(l)) ?? mk.text, match: r[0], box: mk.box, markupId: mk.id });
    }
  }
  const li = new Map(opts.levels.map((l, i) => [l, i]));
  const si = new Map(opts.sheets.map((s, i) => [s.id, i]));
  hits.sort(
    (a, b) =>
      (li.get(a.level) ?? 1e9) - (li.get(b.level) ?? 1e9) ||
      (si.get(a.sheet ?? '') ?? 1e9) - (si.get(b.sheet ?? '') ?? 1e9) ||
      Number(a.source === 'markup') - Number(b.source === 'markup') ||
      Math.round(a.box[1] / 20) - Math.round(b.box[1] / 20) ||
      a.box[0] - b.box[0],
  );
  return hits;
}

export interface HitGroup {
  level: string;
  /** sheet id, or '' for markups not tied to a sheet */
  sheet: string;
  count: number;
  hits: Hit[];
  /** index of the first hit of this group in the flat list */
  start: number;
}

/** Consecutive hits of the same level and sheet (the list from search() is already ordered). */
export function groupHits(hits: Hit[]): HitGroup[] {
  const out: HitGroup[] = [];
  hits.forEach((h, i) => {
    const sheet = h.source === 'markup' ? 'markups' : (h.sheet ?? '');
    const g = out.at(-1);
    if (g && g.level === h.level && g.sheet === sheet) {
      g.hits.push(h);
      g.count++;
    } else out.push({ level: h.level, sheet, count: 1, hits: [h], start: i });
  });
  return out;
}
