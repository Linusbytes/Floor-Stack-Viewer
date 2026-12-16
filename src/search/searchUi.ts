// Search panel (Ctrl+F): one box over the text layer, SHX/annotation text and
// markup text of every sheet on every level. Enter steps through the hits,
// jumping level and zooming; the hits of the focus level are outlined on the plan.
import type { Mat } from '../affine.ts';
import type { Pt, SheetInfo } from '../types.ts';
import { compileQuery, groupHits, search, type Hit, type HitGroup, type MarkupText } from './searchCore.ts';
import { loadIndex, type TextIndex } from './textIndex.ts';

export interface SearchDeps {
  base: string;
  dpi?: number;
  /** all sheets, not just the active sheet sets */
  sheets(): SheetInfo[];
  levels: string[];
  alignMat(id: string): Mat;
  markups(): MarkupText[];
  goto(hit: Hit): void;
  requestRender(): void;
}

type Kid = Node | string | null | undefined | false;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style' || k.startsWith('data-') || k.startsWith('aria-')) e.setAttribute(k, String(v));
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else (e as any)[k] = v;
  }
  for (const kid of kids) if (kid != null && kid !== false) e.append(kid as Node | string);
  return e;
}

const R = {
  deps: null as SearchDeps | null,
  index: null as TextIndex | null,
  loading: null as Promise<void> | null,
  hits: [] as Hit[],
  cur: -1,
  query: '',
  error: '',
  sources: { text: true, annot: true, markup: true },
  collapsed: new Set<string>(),
  flashUntil: 0,
};

let host: HTMLElement;
let input: HTMLInputElement;
let countEl: HTMLElement;
let list: HTMLElement;
let prog: HTMLElement;
let timer = 0;

export function searchHits(): readonly Hit[] {
  return R.hits;
}

function sheetsByLevel(): SheetInfo[] {
  const d = R.deps!;
  const li = new Map(d.levels.map((l, i) => [l, i]));
  return [...d.sheets()].sort((a, b) => (li.get(a.level) ?? 0) - (li.get(b.level) ?? 0));
}

function ensureIndex(): Promise<void> {
  if (R.index) return Promise.resolve();
  if (!R.loading) {
    const d = R.deps!;
    prog.hidden = false;
    prog.style.setProperty('--p', '0');
    R.loading = loadIndex(d.base, d.sheets(), d.dpi ?? 200, (done, total) => prog.style.setProperty('--p', String(done / total))).then((ix) => {
      R.index = ix;
      prog.hidden = true;
      run();
    });
  }
  return R.loading;
}

/** Sheets were added, replaced or removed: their text is read (again) for the next search. */
export function resetSearchIndex(): void {
  if (!R.deps) return;
  const after = R.loading ?? Promise.resolve();
  void after.catch(() => {}).then(() => {
    R.index = null;
    R.loading = null;
    if (R.query) void ensureIndex();
  });
}

/** Loads the text index in the background (idle time after start-up), so the first Ctrl+F answers at once. */
export function prefetchSearch(): void {
  if (R.deps && !R.index && !R.loading) void ensureIndex();
}

function run(): void {
  const d = R.deps;
  if (!d) return;
  const q = compileQuery(R.query);
  R.error = q?.error ?? '';
  const prevKey = R.cur >= 0 ? key(R.hits[R.cur]) : '';
  R.hits = q && R.index ? search(R.index, d.markups(), q, { levels: d.levels, sheets: sheetsByLevel(), alignMat: d.alignMat, sources: R.sources }) : [];
  R.cur = prevKey ? R.hits.findIndex((h) => key(h) === prevKey) : -1;
  render();
  d.requestRender();
}

const key = (h: Hit | undefined) => (h ? `${h.sheet}|${h.source}|${h.text}|${h.box.map((v) => Math.round(v)).join(',')}` : '');

// Keep a single scrolling list with space reserved for the offscreen rows.
const rowHeight = 24;
const entries: (number | HitGroup)[] = [];
let paintedStart = -1;
let paintedEnd = -1;

function render(reveal = false): void {
  input.classList.toggle('bad', !!R.error);
  input.title = R.error || 'Find tags on every level and sheet (Ctrl+F)\nEnter next · Shift+Enter previous\n* any · ? one char · /regex/';
  countEl.textContent = !R.query.trim() ? '' : !R.index ? '…' : R.hits.length ? `${R.cur >= 0 ? R.cur + 1 + '/' : ''}${R.hits.length}${R.hits.length === 5000 ? '+' : ''}` : '0';
  entries.length = 0;
  for (const g of groupHits(R.hits)) {
    entries.push(g);
    if (!R.collapsed.has(`${g.level}|${g.sheet}`)) {
      for (let i = 0; i < g.count; ++i) entries.push(g.start + i);
    }
  }
  paintedStart = -1;
  paintWindow();
  if (reveal) {
    const y = entries.indexOf(R.cur) * rowHeight;
    if (y < list.scrollTop) list.scrollTop = y;
    else if (y + rowHeight > list.scrollTop + list.clientHeight) list.scrollTop = y + rowHeight - list.clientHeight;
    paintWindow();
  }
}

function paintWindow(): void {
  const height = list.clientHeight || window.innerHeight;
  const top = Math.min(list.scrollTop, Math.max(0, entries.length * rowHeight - height));
  const start = Math.max(0, Math.floor(top / rowHeight) - 10);
  const end = Math.min(entries.length, Math.ceil((top + height) / rowHeight) + 10);
  if (start === paintedStart && end === paintedEnd) return;
  paintedStart = start;
  paintedEnd = end;
  const spacer = (n: number) => el('div', { style: `height:${n * rowHeight}px` });
  const frag = document.createDocumentFragment();
  frag.append(spacer(start));
  for (const g of entries.slice(start, end)) {
    if (typeof g === 'number') {
      const i = g;
      const h = R.hits[i];
      const at = h.text.indexOf(h.match);
      const body = at >= 0 ? [h.text.slice(0, at), el('b', {}, h.match), h.text.slice(at + h.match.length)] : [h.text];
      frag.append(el('button', { class: 'sr-row' + (i === R.cur ? ' cur' : ''), 'data-i': i, title: h.source === 'text' ? 'Text' : h.source === 'annot' ? 'SHX / annotation' : 'Markup', onclick: () => go(i) },
        el('span', { class: 'src ' + h.source }), el('span', { class: 'txt' }, ...body)));
      continue;
    }
    const gk = `${g.level}|${g.sheet}`;
    const shut = R.collapsed.has(gk);
    frag.append(
      el('button', {
        class: 'sr-group' + (shut ? ' shut' : ''),
        title: shut ? 'Show' : 'Hide',
        onclick: () => {
          if (shut) R.collapsed.delete(gk);
          else R.collapsed.add(gk);
          render();
        },
      }, el('span', { class: 'lv' }, g.level), el('span', { class: 'sh' }, g.sheet === 'markups' ? '✎' : g.sheet), el('span', { class: 'n' }, String(g.count))),
    );
  }
  frag.append(spacer(entries.length - end));
  list.replaceChildren(frag);
}

let pulsing = false;
function go(i: number): void {
  if (!R.hits.length) return;
  R.cur = ((i % R.hits.length) + R.hits.length) % R.hits.length;
  const h = R.hits[R.cur];
  R.collapsed.delete(`${h.level}|${h.source === 'markup' ? 'markups' : (h.sheet ?? '')}`);
  R.flashUntil = performance.now() + 1200;
  R.deps!.goto(h);
  render(true);
  if (!pulsing) pulse();
}

function pulse(): void {
  pulsing = performance.now() < R.flashUntil;
  if (pulsing) {
    R.deps?.requestRender();
    requestAnimationFrame(pulse);
  } else R.deps?.requestRender();
}

/** Builds the panel into `host`. */
export function initSearch(h: HTMLElement, deps: SearchDeps): void {
  R.deps = deps;
  host = h;
  host.classList.add('search-panel');
  input = el('input', {
    type: 'search', class: 'sr-input', placeholder: 'Find tag…  * ? /re/', spellcheck: false, autocomplete: 'off',
    oninput: () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        R.query = input.value;
        R.cur = -1;
        list.scrollTop = 0;
        run();
        if (!R.index) void ensureIndex();
      }, 120);
    },
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(timer);
        if (input.value !== R.query) {
          R.query = input.value;
          R.cur = -1;
          run();
        }
        go(R.cur < 0 ? (e.shiftKey ? R.hits.length - 1 : 0) : R.cur + (e.shiftKey ? -1 : 1));
      } else if (e.key === 'Escape') {
        e.preventDefault();
        input.blur();
      }
      e.stopPropagation();
    },
  });
  countEl = el('span', { class: 'sr-count', title: 'Hits' });
  prog = el('div', { class: 'sr-prog', hidden: true, title: 'Reading the sheets' });
  const chip = (k: keyof typeof R.sources, label: string, title: string) => {
    const b = el('button', {
      class: 'sr-chip ' + k + (R.sources[k] ? ' on' : ''), title, 'aria-pressed': String(R.sources[k]),
      onclick: () => {
        R.sources[k] = !R.sources[k];
        b.classList.toggle('on', R.sources[k]);
        b.setAttribute('aria-pressed', String(R.sources[k]));
        run();
      },
    }, label);
    return b;
  };
  const nav = (dir: number, label: string, title: string) => el('button', { class: 'sr-nav', title, onclick: () => go(R.cur < 0 ? (dir > 0 ? 0 : R.hits.length - 1) : R.cur + dir) }, label);
  list = el('div', { class: 'sr-list', onscroll: paintWindow });
  new ResizeObserver(paintWindow).observe(list);
  host.replaceChildren(
    el('div', { class: 'sr-bar' }, el('span', { class: 'sr-icon', 'aria-hidden': 'true' }, '⌕'), input, countEl, nav(-1, '▲', 'Previous (Shift+Enter)'), nav(1, '▼', 'Next (Enter)')),
    el('div', { class: 'sr-chips' }, chip('text', 'T', 'PDF text'), chip('annot', 'SHX', 'SHX / annotation text'), chip('markup', '✎', 'Markups')),
    prog,
    list,
  );
}

/** Ctrl+F: show the box, focus it and select what is in it; loads the index the first time. */
export function openSearch(): void {
  if (!input) return;
  void ensureIndex();
  host.hidden = false;
  input.focus();
  input.select();
}

/** Re-runs the current query (e.g. after markups changed). */
export function refreshSearch(): void {
  if (R.query && R.index) run();
}

/** Clears the outline of the current query (e.g. on Esc on the plan). Returns true if there was one. */
export function clearSearch(): boolean {
  if (!R.query) return false;
  R.query = '';
  input.value = '';
  R.hits = [];
  R.cur = -1;
  render();
  R.deps?.requestRender();
  return true;
}

/** Outlines the hits of the focus level; the current hit pulses after a jump. Context in CSS px. */
export function drawSearchHits(ctx: CanvasRenderingContext2D, view: { toScreen(p: Pt): Pt; width: number; height: number }, focusLevel: string): void {
  if (!R.hits.length) return;
  ctx.save();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  const cur = R.cur >= 0 ? R.hits[R.cur] : null;
  const rect = (h: Hit, pad: number): [number, number, number, number] | null => {
    const a = view.toScreen([h.box[0], h.box[1]]);
    const b = view.toScreen([h.box[2], h.box[3]]);
    const x = Math.min(a[0], b[0]) - pad, y = Math.min(a[1], b[1]) - pad;
    const w = Math.abs(b[0] - a[0]) + 2 * pad, hh = Math.abs(b[1] - a[1]) + 2 * pad;
    if (x > view.width || y > view.height || x + w < 0 || y + hh < 0) return null;
    return [x, y, w, hh];
  };
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#f76707';
  ctx.beginPath();
  for (const h of R.hits) {
    if (h.level !== focusLevel || h === cur) continue;
    const r = rect(h, 2);
    if (r) ctx.rect(...r);
  }
  ctx.stroke();
  if (cur && cur.level === focusLevel) {
    const now = performance.now();
    const left = R.flashUntil - now;
    const k = left > 0 ? 0.5 + 0.5 * Math.cos(((1200 - left) / 300) * Math.PI * 2) : 0;
    const r = rect(cur, 4 + 10 * k);
    if (r) {
      ctx.fillStyle = `rgba(247, 103, 7, ${0.12 + 0.2 * k})`;
      ctx.fillRect(...r);
      ctx.lineWidth = 5;
      ctx.strokeStyle = '#ffffff';
      ctx.strokeRect(...r);
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#f76707';
      ctx.strokeRect(...r);
    }
  }
  ctx.restore();
}
