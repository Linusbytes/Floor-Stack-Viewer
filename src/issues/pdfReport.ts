// Issue register as a PDF for RFIs and meeting minutes (A4 portrait):
//   page 1+  cover: project, who/when, a table of every issue, then the comment
//            summary (all comments grouped by level and sheet, with replies)
//   then     one issue sheet per issue: ID + title, the fields, the cropped
//            snapshot, the description and the reply thread
// Helvetica / Helvetica-Bold (WinAnsi), text wrapped with the standard AFM widths.
// A small self-contained multi-page writer; the image helpers come from pdf.ts.
import { APP_TITLE } from '../appName.ts';
import { unzlibSync, zlibSync } from 'fflate';
import { flateImage, pdfDate, pdfText, pdfUtf16, type PdfImage } from '../pdf.ts';
import { levelOrder, type IssueRow } from './xlsxReport.ts';

export type { IssueRow };

export interface CommentRow {
  level: string;
  sheet: string;
  type: string;
  author: string;
  date: string;
  state: string;
  text: string;
  issueId?: string;
  replies: { author: string; date: string; text: string }[];
}

export interface IssuesPdfOptions {
  project: string;
  generated: Date;
  user: string;
  comments?: CommentRow[];
  /** prefer the thumb's JPEG (smaller) or its PNG (lossless); default: JPEG when given */
  images?: 'jpeg' | 'png';
}

// ---------------------------------------------------------------- fonts
// Helvetica and Helvetica-Bold advance widths (1/1000 em) for codes 32..126 (standard 14 AFM).
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const HELV_B = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];
type Font = 'F1' | 'F2';

export function textWidth(s: string, size: number, font: Font = 'F1'): number {
  const tab = font === 'F2' ? HELV_B : HELV;
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    w += c >= 32 && c <= 126 ? tab[c - 32] : 556;
  }
  return (w * size) / 1000;
}

/** Wraps text to lines no wider than maxW (hard line breaks kept; over-long words split). */
export function wrap(text: string, size: number, maxW: number, font: Font = 'F1'): string[] {
  const out: string[] = [];
  for (const para of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const words = para.split(/ +/);
    let line = '';
    for (let word of words) {
      const cand = line ? line + ' ' + word : word;
      if (textWidth(cand, size, font) <= maxW) {
        line = cand;
        continue;
      }
      if (line) out.push(line);
      line = '';
      while (textWidth(word, size, font) > maxW) {
        let k = word.length;
        while (k > 1 && textWidth(word.slice(0, k), size, font) > maxW) k--;
        out.push(word.slice(0, k));
        word = word.slice(k);
      }
      line = word;
    }
    out.push(line);
  }
  return out;
}

function fit(s: string, size: number, maxW: number, font: Font = 'F1'): string {
  if (textWidth(s, size, font) <= maxW) return s;
  let k = s.length;
  while (k > 0 && textWidth(s.slice(0, k) + '...', size, font) > maxW) k--;
  return s.slice(0, k) + '...';
}

// ---------------------------------------------------------------- PNG decode
/** Decodes an 8-bit, non-interlaced PNG (grey, grey+alpha, RGB, RGBA) to RGB on white. */
export function decodePng(png: Uint8Array): { width: number; height: number; rgb: Uint8Array } {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (png.length < 8 || sig.some((b, i) => png[i] !== b)) throw new Error('not a PNG');
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let p = 8;
  let width = 0, height = 0, depth = 0, ctype = 0, interlace = 0;
  const idat: Uint8Array[] = [];
  let plte: Uint8Array | null = null;
  while (p + 8 <= png.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(png[p + 4], png[p + 5], png[p + 6], png[p + 7]);
    const data = png.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      width = dv.getUint32(p + 8);
      height = dv.getUint32(p + 12);
      depth = png[p + 16];
      ctype = png[p + 17];
      interlace = png[p + 20];
    } else if (type === 'PLTE') plte = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8 || interlace !== 0) throw new Error('only 8-bit non-interlaced PNGs are supported');
  const ch = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[ctype];
  if (!ch) throw new Error(`unsupported PNG colour type ${ctype}`);
  const total = idat.reduce((a, b) => a + b.length, 0);
  const z = new Uint8Array(total);
  let o = 0;
  for (const d of idat) {
    z.set(d, o);
    o += d.length;
  }
  const raw = unzlibSync(z);
  const stride = width * ch;
  const px = new Uint8Array(stride * height);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = px.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0;
      const b = prev[x];
      const c = x >= ch ? prev[x - ch] : 0;
      let v = src[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 255;
    }
    prev = cur;
  }
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < width * height; i++, j += 3) {
    let r: number, g: number, b: number, al = 255;
    const s = i * ch;
    if (ctype === 0) r = g = b = px[s];
    else if (ctype === 4) { r = g = b = px[s]; al = px[s + 1]; }
    else if (ctype === 3) { const k = px[s] * 3; r = plte?.[k] ?? 0; g = plte?.[k + 1] ?? 0; b = plte?.[k + 2] ?? 0; }
    else { r = px[s]; g = px[s + 1]; b = px[s + 2]; if (ctype === 6) al = px[s + 3]; }
    if (al < 255) {
      const t = al / 255;
      r = r * t + 255 * (1 - t);
      g = g * t + 255 * (1 - t);
      b = b * t + 255 * (1 - t);
    }
    rgb[j] = r; rgb[j + 1] = g; rgb[j + 2] = b;
  }
  return { width, height, rgb };
}

// ---------------------------------------------------------------- writer
const A4: [number, number] = [595.28, 841.89];
const M = 40; // margin
const CW = A4[0] - 2 * M; // content width
const TOP = A4[1] - M;
const FOOT = M + 14; // lowest y content may use
const n = (v: number) => String(Math.round(v * 100) / 100);
type RGB = [number, number, number];
const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const rg = (c: RGB) => `${n(c[0])} ${n(c[1])} ${n(c[2])}`;

const INK = hex('#1d2127');
const DIM = hex('#5c6670');
const RULE = hex('#c5ccd3');
const BAND = hex('#e9edf1');
const DARK = hex('#24303c');
const RED = hex('#c92a2a');

const STATUS_COLOUR: Record<string, string> = { Open: '#e03131', 'In progress': '#f08c00', Closed: '#2b8a3e', Rejected: '#868e96' };

interface Page {
  ops: string[];
  images: Set<string>;
}

class Doc {
  pages: Page[] = [];
  images = new Map<string, PdfImage>();
  outline: { title: string; page: number; y: number }[] = [];
  page!: Page;
  y = TOP;

  newPage(): void {
    this.page = { ops: [], images: new Set() };
    this.pages.push(this.page);
    this.y = TOP;
  }
  /** Starts a new page if fewer than h points are left. Returns true if it did. */
  need(h: number): boolean {
    if (this.y - h < FOOT) {
      this.newPage();
      return true;
    }
    return false;
  }
  text(x: number, y: number, s: string, size = 9, font: Font = 'F1', colour: RGB = INK): void {
    if (!s) return;
    this.page.ops.push(`BT /${font} ${n(size)} Tf ${rg(colour)} rg ${n(x)} ${n(y)} Td ${pdfText(s)} Tj ET`);
  }
  textRight(xr: number, y: number, s: string, size = 9, font: Font = 'F1', colour: RGB = INK): void {
    this.text(xr - textWidth(s, size, font), y, s, size, font, colour);
  }
  fill(x: number, y: number, w: number, h: number, colour: RGB): void {
    this.page.ops.push(`${rg(colour)} rg ${n(x)} ${n(y)} ${n(w)} ${n(h)} re f`);
  }
  stroke(x: number, y: number, w: number, h: number, colour: RGB, lw = 0.5): void {
    this.page.ops.push(`${rg(colour)} RG ${n(lw)} w ${n(x)} ${n(y)} ${n(w)} ${n(h)} re S`);
  }
  hline(x0: number, x1: number, y: number, colour: RGB = RULE, lw = 0.5): void {
    this.page.ops.push(`${rg(colour)} RG ${n(lw)} w ${n(x0)} ${n(y)} m ${n(x1)} ${n(y)} l S`);
  }
  image(name: string, x: number, y: number, w: number, h: number): void {
    this.page.images.add(name);
    this.page.ops.push(`q ${n(w)} 0 0 ${n(h)} ${n(x)} ${n(y)} cm /${name} Do Q`);
  }
  /** Wrapped paragraph from the current y, paginating as needed. */
  para(s: string, x: number, w: number, size = 9, font: Font = 'F1', colour: RGB = INK, lead = 1.3, onNewPage?: () => void): void {
    for (const line of wrap(s, size, w, font)) {
      if (this.need(size * lead)) onNewPage?.();
      this.y -= size * lead;
      this.text(x, this.y + size * 0.25, line, size, font, colour);
    }
  }
}

function fmtWhen(iso: string): string {
  if (!iso) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  const p = (v: number) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function imageOf(row: IssueRow, prefer: 'jpeg' | 'png' | undefined): PdfImage | null {
  const t = row.thumb;
  if (!t) return null;
  if (t.jpeg?.length && prefer !== 'png') return { width: t.width, height: t.height, filter: 'DCTDecode', data: t.jpeg };
  if (t.png?.length) {
    try {
      const d = decodePng(t.png);
      return flateImage(d.rgb, d.width, d.height, 3, 6);
    } catch {
      /* fall through to the JPEG */
    }
  }
  if (t.jpeg?.length) return { width: t.width, height: t.height, filter: 'DCTDecode', data: t.jpeg };
  return null;
}

// ---------------------------------------------------------------- cover + issue table
const TABLE: { name: string; w: number; key: (r: IssueRow) => string }[] = [
  { name: 'ID', w: 84, key: (r) => r.id },
  { name: 'Level', w: 34, key: (r) => r.level },
  { name: 'Title', w: 0, key: (r) => r.title },
  { name: 'Status', w: 58, key: (r) => r.status },
  { name: 'Owner', w: 72, key: (r) => r.owner || '-' },
  { name: 'Due', w: 56, key: (r) => r.due || '-' },
  { name: 'Priority', w: 46, key: (r) => r.priority },
];
TABLE[2].w = CW - TABLE.reduce((a, c) => a + c.w, 0);

function tableHeader(d: Doc): void {
  d.need(18);
  d.fill(M, d.y - 16, CW, 16, BAND);
  let x = M;
  for (const c of TABLE) {
    d.text(x + 4, d.y - 11.5, c.name, 8, 'F2', DIM);
    x += c.w;
  }
  d.y -= 16;
}

function issueTable(d: Doc, rows: IssueRow[]): void {
  tableHeader(d);
  for (const r of rows) {
    const titleLines = wrap(r.title || '(no title)', 8.5, TABLE[2].w - 8).slice(0, 3);
    const h = Math.max(1, titleLines.length) * 11 + 6;
    if (d.need(h)) tableHeader(d);
    let x = M;
    for (const [i, c] of TABLE.entries()) {
      const red = r.overdue && c.name === 'Due';
      const font: Font = c.name === 'ID' || red ? 'F2' : 'F1';
      const colour = red ? RED : c.name === 'Status' ? hex(STATUS_COLOUR[r.status] ?? '#1d2127') : INK;
      if (i === 2) titleLines.forEach((l, k) => d.text(x + 4, d.y - 11 - k * 11, l, 8.5, 'F1', INK));
      else d.text(x + 4, d.y - 11, fit(c.key(r), 8.5, c.w - 8, font), 8.5, font, colour);
      x += c.w;
    }
    d.y -= h;
    d.hline(M, M + CW, d.y);
  }
}

// ---------------------------------------------------------------- comment summary
function commentSummary(d: Doc, comments: CommentRow[]): void {
  d.need(60);
  d.y -= 18;
  d.text(M, d.y, 'Comment summary', 13, 'F2');
  d.y -= 6;
  d.hline(M, M + CW, d.y, DARK, 1);
  const groups = new Map<string, CommentRow[]>();
  const sorted = [...comments].sort((a, b) => levelOrder(a.level, b.level) || a.sheet.localeCompare(b.sheet) || a.date.localeCompare(b.date));
  for (const c of sorted) {
    const k = `${c.level}\u0000${c.sheet}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(c);
  }
  if (!groups.size) {
    d.y -= 14;
    d.text(M, d.y, 'No comments.', 9, 'F1', DIM);
    return;
  }
  for (const [k, list] of groups) {
    const [level, sheet] = k.split('\u0000');
    d.need(40);
    d.y -= 16;
    d.fill(M, d.y - 4, CW, 15, BAND);
    d.text(M + 5, d.y, `${level}${sheet ? '  ·  ' + sheet : ''}`, 9.5, 'F2');
    d.textRight(M + CW - 5, d.y, `${list.length} comment${list.length === 1 ? '' : 's'}`, 8.5, 'F1', DIM);
    d.y -= 6;
    for (const c of list) {
      d.need(30);
      d.y -= 12;
      const head = [c.type, c.author || 'Unknown', fmtWhen(c.date), c.state && c.state !== 'None' ? c.state : ''].filter(Boolean).join('  ·  ');
      d.text(M + 5, d.y, fit(head, 8.5, CW - 110, 'F2'), 8.5, 'F2');
      if (c.issueId) d.textRight(M + CW - 5, d.y, c.issueId, 8.5, 'F2', hex('#1c3fd8'));
      if (c.text.trim()) d.para(c.text.trim(), M + 5, CW - 10, 8.5);
      for (const r of c.replies) d.para(`> ${r.author || 'Unknown'} (${fmtWhen(r.date)}): ${r.text}`, M + 18, CW - 23, 8, 'F1', DIM);
      d.y -= 4;
      d.hline(M + 5, M + CW, d.y);
    }
  }
}

// ---------------------------------------------------------------- one issue sheet
function issueSheet(d: Doc, r: IssueRow, img: string | null, im: PdfImage | null): void {
  d.newPage();
  d.outline.push({ title: `${r.id}  ${r.title}`, page: d.pages.length - 1, y: TOP });
  // header bar: ID, status chip, title
  const titleLines = wrap(r.title || '(no title)', 13, CW - 20, 'F2').slice(0, 3);
  const barH = 30 + titleLines.length * 16;
  d.fill(M, d.y - barH, CW, barH, DARK);
  d.text(M + 10, d.y - 18, r.id, 11, 'F2', [1, 1, 1]);
  const chip = r.status || 'Open';
  const cw = textWidth(chip, 9, 'F2') + 14;
  d.fill(M + CW - 10 - cw, d.y - 22, cw, 15, hex(STATUS_COLOUR[chip] ?? '#495057'));
  d.text(M + CW - 3 - cw, d.y - 18, chip, 9, 'F2', [1, 1, 1]);
  if (r.overdue) {
    const ow = textWidth('OVERDUE', 9, 'F2') + 14;
    d.fill(M + CW - 16 - cw - ow, d.y - 22, ow, 15, RED);
    d.text(M + CW - 9 - cw - ow, d.y - 18, 'OVERDUE', 9, 'F2', [1, 1, 1]);
  }
  titleLines.forEach((l, k) => d.text(M + 10, d.y - 38 - k * 16, l, 13, 'F2', [1, 1, 1]));
  d.y -= barH + 8;

  // fields grid: two columns
  const fields: [string, string][] = [
    ['Level', r.level], ['Sheet', [r.sheet, r.set].filter(Boolean).join(' / ')],
    ['Discipline', r.discipline], ['Category', r.category || '-'],
    ['Status', r.status], ['Priority', r.priority],
    ['Owner', r.owner || '-'], ['Due', (r.due || '-') + (r.overdue ? '  (overdue)' : '')],
    ['Raised', fmtWhen(r.raised)], ['Raised by', r.author || '-'],
    ['Markup', [r.markupType, r.state && r.state !== 'None' ? r.state : ''].filter(Boolean).join(' · ')],
    ['Location', Number.isFinite(r.x) ? `X ${Math.round(r.x)}  Y ${Math.round(r.y)} (stack px)` : '-'],
  ];
  const colW = CW / 2;
  for (let i = 0; i < fields.length; i += 2) {
    for (let j = 0; j < 2; j++) {
      const f = fields[i + j];
      if (!f) continue;
      const x = M + j * colW;
      d.text(x, d.y - 11, f[0], 8, 'F1', DIM);
      const red = f[0] === 'Due' && r.overdue;
      d.text(x + 62, d.y - 11, fit(f[1], 9, colW - 70, red ? 'F2' : 'F1'), 9, red ? 'F2' : 'F1', red ? RED : INK);
    }
    d.y -= 15;
    d.hline(M, M + CW, d.y + 1);
  }
  if (r.link) {
    d.y -= 12;
    d.text(M, d.y, fit(`Open in viewer: ${r.link}`, 7.5, CW), 7.5, 'F1', hex('#1c3fd8'));
  }

  // snapshot
  if (img && im) {
    const maxH = Math.min(380, d.y - FOOT - 120);
    const k = Math.min(CW / im.width, Math.max(140, maxH) / im.height);
    const w = im.width * k;
    const h = im.height * k;
    d.need(h + 16);
    d.y -= 10 + h;
    const x = M + (CW - w) / 2;
    d.image(img, x, d.y, w, h);
    d.stroke(x, d.y, w, h, RULE, 0.75);
  }

  const cont = () => {
    d.text(M, d.y - 12, `${r.id} (continued)`, 10, 'F2', DIM);
    d.y -= 20;
  };
  // description
  d.need(40);
  d.y -= 22;
  d.text(M, d.y, 'Description', 10.5, 'F2');
  d.y -= 4;
  d.hline(M, M + CW, d.y, DARK, 0.8);
  d.y -= 2;
  d.para(r.text.trim() || '-', M, CW, 9.5, 'F1', INK, 1.35, cont);

  // replies
  d.need(40);
  d.y -= 20;
  d.text(M, d.y, `Replies (${r.replies.length})`, 10.5, 'F2');
  d.y -= 4;
  d.hline(M, M + CW, d.y, DARK, 0.8);
  if (!r.replies.length) {
    d.y -= 14;
    d.text(M, d.y, 'No replies.', 9, 'F1', DIM);
  }
  for (const p of r.replies) {
    if (d.need(34)) cont();
    d.y -= 14;
    d.text(M, d.y, `${p.author || 'Unknown'}`, 9, 'F2');
    d.text(M + textWidth(`${p.author || 'Unknown'}`, 9, 'F2') + 8, d.y, fmtWhen(p.date), 8.5, 'F1', DIM);
    d.para(p.text, M + 10, CW - 10, 9.5, 'F1', INK, 1.35, cont);
    d.y -= 4;
    d.hline(M + 10, M + CW, d.y);
  }
}

// ---------------------------------------------------------------- assembly
export function writeIssuesPdf(rows: IssueRow[], opts: IssuesPdfOptions): Uint8Array {
  const d = new Doc();
  d.newPage();
  // cover
  d.fill(M, d.y - 27, 5, 26, hex('#e03131'));
  d.text(M + 13, d.y - 21, 'Issue register', 20, 'F2');
  d.y -= 40;
  d.text(M, d.y, opts.project, 12, 'F2', DIM);
  d.y -= 16;
  const open = rows.filter((r) => r.status === 'Open' || r.status === 'In progress').length;
  const overdue = rows.filter((r) => r.overdue).length;
  d.text(M, d.y, `Generated ${fmtWhen(opts.generated.toISOString())}${opts.user ? ' by ' + opts.user : ''}  ·  ${rows.length} issue${rows.length === 1 ? '' : 's'}, ${open} open, ${overdue} overdue`, 9, 'F1', DIM);
  d.y -= 18;
  d.outline.push({ title: 'Issue list', page: 0, y: TOP });
  if (rows.length) issueTable(d, rows);
  else {
    d.y -= 12;
    d.text(M, d.y, 'No issues.', 9, 'F1', DIM);
  }
  if (opts.comments) {
    d.outline.push({ title: 'Comment summary', page: d.pages.length - 1, y: d.y });
    commentSummary(d, opts.comments);
  }
  // issue sheets
  rows.forEach((r, i) => {
    const im = imageOf(r, opts.images);
    const name = im ? `Im${i}` : null;
    if (im && name) d.images.set(name, im);
    issueSheet(d, r, name, im);
  });

  // footers
  const total = d.pages.length;
  d.pages.forEach((p, i) => {
    d.page = p;
    d.hline(M, M + CW, M + 4, RULE, 0.5);
    d.text(M, M - 8, fit(`${opts.project}  ·  Issue register`, 7.5, CW - 160), 7.5, 'F1', DIM);
    d.textRight(M + CW, M - 8, `${fmtWhen(opts.generated.toISOString())}  ·  page ${i + 1}/${total}`, 7.5, 'F1', DIM);
  });
  return serialise(d, opts);
}

function serialise(d: Doc, opts: IssuesPdfOptions): Uint8Array {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const push = (part: string | Uint8Array) => {
    let bytes: Uint8Array;
    if (typeof part === 'string') {
      bytes = new Uint8Array(part.length);
      for (let i = 0; i < part.length; i++) bytes[i] = part.charCodeAt(i) & 255;
    } else bytes = part;
    chunks.push(bytes);
    offset += bytes.length;
  };
  const offsets: number[] = [];
  let next = 1;
  const alloc = () => next++;
  const obj = (id: number, dict: string, stream?: Uint8Array) => {
    offsets[id] = offset;
    push(`${id} 0 obj\n${dict}\n`);
    if (stream) {
      push('stream\n');
      push(stream);
      push('\nendstream\n');
    }
    push('endobj\n');
  };

  const catalog = alloc();
  const pagesId = alloc();
  const f1 = alloc();
  const f2 = alloc();
  const info = alloc();
  const outlinesId = d.outline.length ? alloc() : 0;
  const imageIds = new Map<string, number>();
  for (const name of d.images.keys()) imageIds.set(name, alloc());
  const pageIds = d.pages.map(() => [alloc(), alloc()] as [number, number]);
  const outlineIds = d.outline.map(() => alloc());

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(catalog, `<< /Type /Catalog /Pages ${pagesId} 0 R${outlinesId ? ` /Outlines ${outlinesId} 0 R /PageMode /UseOutlines` : ''} >>`);
  obj(pagesId, `<< /Type /Pages /Kids [${pageIds.map(([p]) => `${p} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  obj(f1, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  obj(f2, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  obj(info, `<< /Title ${pdfUtf16(`${opts.project} issue register`)} /Author ${pdfUtf16(opts.user || '')} /Producer (${APP_TITLE}) /CreationDate ${pdfDate(opts.generated)} >>`);
  for (const [name, id] of imageIds) {
    const img = d.images.get(name)!;
    const dict =
      `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 ` +
      (img.filter === 'FlateDecode'
        ? `/Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns ${img.width} >> `
        : '/Filter /DCTDecode ') +
      `/Length ${img.data.length} >>`;
    obj(id, dict, img.data);
  }
  d.pages.forEach((p, i) => {
    const [pid, cid] = pageIds[i];
    const xo = [...p.images].map((name) => `/${name} ${imageIds.get(name)} 0 R`).join(' ');
    obj(
      pid,
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${n(A4[0])} ${n(A4[1])}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >>${xo ? ` /XObject << ${xo} >>` : ''} >> /Contents ${cid} 0 R >>`,
    );
    const raw = p.ops.join('\n') + '\n';
    const bytes = new Uint8Array(raw.length);
    for (let k = 0; k < raw.length; k++) bytes[k] = raw.charCodeAt(k) & 255;
    const z = zlibSync(bytes, { level: 6 });
    obj(cid, `<< /Length ${z.length} /Filter /FlateDecode >>`, z);
  });
  if (outlinesId) {
    obj(outlinesId, `<< /Type /Outlines /First ${outlineIds[0]} 0 R /Last ${outlineIds[outlineIds.length - 1]} 0 R /Count ${outlineIds.length} >>`);
    d.outline.forEach((o, i) => {
      const prev = i > 0 ? ` /Prev ${outlineIds[i - 1]} 0 R` : '';
      const nx = i < outlineIds.length - 1 ? ` /Next ${outlineIds[i + 1]} 0 R` : '';
      obj(outlineIds[i], `<< /Title ${pdfUtf16(o.title)} /Parent ${outlinesId} 0 R${prev}${nx} /Dest [${pageIds[o.page][0]} 0 R /XYZ 0 ${n(Math.min(A4[1], o.y + 10))} 0] >>`);
    });
  }

  const xrefPos = offset;
  const count = next;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let i = 1; i < count; i++) push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  const out = new Uint8Array(offset);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}
