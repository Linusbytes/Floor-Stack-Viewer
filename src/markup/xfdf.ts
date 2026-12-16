// XFDF (Adobe XML Forms Data Format, annotations part) per sheet: export and
// import. Coordinates are PDF page space, so the page geometry of the sheet is
// needed (pdfio.pageGeomOf). Our full markup JSON rides along in an attribute
// of our own namespace, which other readers ignore.
import { buildSpecs, importSpecs, type ImportedAnnot, type SheetCtx, type Spec } from './annotspec.ts';
import type { Markup } from './model.ts';
import type { PageGeom } from './pagemap.ts';

const EWC_NS = 'urn:ewc:floor-stack-viewer';

const ELEMENT: Record<string, string> = {
  Text: 'text', FreeText: 'freetext', Line: 'line', Square: 'square', Circle: 'circle',
  Polygon: 'polygon', PolyLine: 'polyline', Ink: 'ink', Stamp: 'stamp',
};
const SUBTYPE: Record<string, string> = Object.fromEntries(Object.entries(ELEMENT).map(([k, v]) => [v, k]));

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r?\n/g, '&#xA;').replace(/\r/g, '&#xD;');
const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const n = (v: number) => String(Math.round(v * 1000) / 1000);
const hexOf = (c: number[]) => '#' + c.slice(0, 3).map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0').toUpperCase()).join('');
const rgbOf = (h: string): number[] | undefined => {
  const m = /^#?([0-9a-f]{6})$/i.exec(h.trim());
  if (!m) return undefined;
  const v = parseInt(m[1], 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
};

function xfdfDate(d: Date | undefined): string | undefined {
  if (!d) return undefined;
  const p = (x: number, l = 2) => String(x).padStart(l, '0');
  return `D:${p(d.getUTCFullYear(), 4)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

export function parsePdfDate(s: string | undefined): Date | undefined {
  if (!s) return undefined;
  const m = /^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?'?/.exec(s.trim());
  if (!m) return undefined;
  const [, Y, Mo = '01', D = '01', h = '00', mi = '00', se = '00', z, oh = '00', om = '00'] = m;
  let t = Date.UTC(+Y, +Mo - 1, +D, +h, +mi, +se);
  if (z === '+' || z === '-') t -= (z === '+' ? 1 : -1) * (+oh * 60 + +om) * 60000;
  const d = new Date(t);
  return Number.isFinite(d.getTime()) ? d : undefined;
}

function flags(f: number): string {
  const out: string[] = [];
  if (f & 1) out.push('invisible');
  if (f & 2) out.push('hidden');
  if (f & 4) out.push('print');
  if (f & 8) out.push('nozoom');
  if (f & 16) out.push('norotate');
  if (f & 32) out.push('noview');
  if (f & 64) out.push('readonly');
  if (f & 128) out.push('locked');
  return out.join(',');
}
function flagsOf(s: string | undefined): number {
  const bits: Record<string, number> = { invisible: 1, hidden: 2, print: 4, nozoom: 8, norotate: 16, noview: 32, readonly: 64, locked: 128 };
  return (s ?? '').split(',').reduce((a, k) => a | (bits[k.trim().toLowerCase()] ?? 0), 0);
}

const pairsStr = (a: number[]) => {
  const out: string[] = [];
  for (let i = 0; i + 1 < a.length; i += 2) out.push(`${n(a[i])},${n(a[i + 1])}`);
  return out.join(';');
};

/** One sheet's markups as an XFDF document. */
export function writeXfdf(sheet: SheetCtx, geom: PageGeom, markups: Markup[], pdfFileName: string, label?: (m: Markup) => string | undefined): string {
  const specs = buildSpecs(sheet, geom, markups, label);
  const out: string[] = [];
  for (const s of specs) {
    const el = ELEMENT[s.subtype];
    if (!el) continue;
    const at: [string, string | undefined][] = [
      ['page', String((sheet.page ?? 1) - 1)],
      ['rect', s.rect.map(n).join(',')],
      ['name', s.nm],
      ['title', s.t],
      ['subject', s.subj],
      ['date', xfdfDate(s.m)],
      ['creationdate', xfdfDate(s.creation)],
      ['flags', flags(s.f)],
      ['color', s.c ? hexOf(s.c) : undefined],
      ['interior-color', s.ic ? hexOf(s.ic) : undefined],
      ['opacity', s.ca !== undefined ? n(s.ca) : undefined],
      ['width', s.bs ? n(s.bs.w) : undefined],
      ['style', s.be?.s === 'C' ? 'cloudy' : s.bs?.s === 'D' ? 'dash' : s.bs ? 'solid' : undefined],
      ['intensity', s.be?.s === 'C' ? n(s.be.i) : undefined],
      ['dashes', s.bs?.d ? s.bs.d.map(n).join(',') : undefined],
      ['intent', s.it],
      ['fringe', s.rd ? s.rd.map(n).join(',') : undefined],
      ['icon', s.name],
      ['inreplyto', s.irtNm],
      ['replyType', s.irtNm ? 'reply' : undefined],
      ['statemodel', s.stateModel],
      ['state', s.state],
    ];
    if (s.subtype === 'Line' && s.l) {
      at.push(['start', `${n(s.l[0])},${n(s.l[1])}`], ['end', `${n(s.l[2])},${n(s.l[3])}`]);
    }
    if (s.le && s.subtype !== 'FreeText') at.push(['head', s.le[0]], ['tail', s.le[1]]);
    if (s.le && s.subtype === 'FreeText') at.push(['head', s.le[0]]);
    if (s.cl) at.push(['callout', s.cl.map(n).join(',')]);
    if (s.ewc) at.push(['ewc:markup', s.ewc]);
    if (s.ewcIssue) at.push(['ewc:issue', s.ewcIssue]);
    const attrs = at.filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => ` ${k}="${esc(v!)}"`).join('');
    const kids: string[] = [];
    if (s.contents) kids.push(`<contents>${escText(s.contents)}</contents>`);
    if (s.rc) kids.push(`<contents-richtext>${s.rc.replace(/<\?xml[^>]*\?>/, '')}</contents-richtext>`);
    if (s.da) kids.push(`<defaultappearance>${escText(s.da)}</defaultappearance>`);
    if (s.ds) kids.push(`<defaultstyle>${escText(s.ds)}</defaultstyle>`);
    if (s.vertices) kids.push(`<vertices>${pairsStr(s.vertices)}</vertices>`);
    if (s.inkList) kids.push(`<inklist>${s.inkList.map((g) => `<gesture>${pairsStr(g)}</gesture>`).join('')}</inklist>`);
    if (s.measure) kids.push(`<measure rateValue="${esc(s.measure.r)}"><distance d="100" f="D" u="mm" c="${n(s.measure.mmPerPt)}"/><area d="100" f="D" u="sq m" c="0.000001"/></measure>`);
    out.push(`<${el}${attrs}>${kids.join('')}</${el}>`);
  }
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<xfdf xmlns="http://ns.adobe.com/xfdf/" xmlns:ewc="${EWC_NS}" xml:space="preserve">\n<annots>\n${out.join('\n')}\n</annots>\n` +
    `<f href="${esc(pdfFileName)}"/>\n</xfdf>\n`
  );
}

// ---------------------------------------------------------------- a small XML reader
interface XNode {
  name: string;
  attrs: Record<string, string>;
  kids: XNode[];
  text: string;
  /** raw source of the element's content */
  inner: string;
}

const unesc = (s: string) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

export function parseXml(src: string): XNode {
  const root: XNode = { name: '#root', attrs: {}, kids: [], text: '', inner: src };
  const stack: { node: XNode; start: number }[] = [{ node: root, start: 0 }];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1].node;
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2] !== undefined) {
      const fr = stack.pop()!;
      fr.node.inner = src.slice(fr.start, m.index);
    } else if (m[3] !== undefined) {
      const attrs: Record<string, string> = {};
      for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = unesc(a[2] ?? a[3] ?? '');
      const node: XNode = { name: m[3].replace(/^.*:/, (p) => (p === 'ewc:' ? p : '')), attrs, kids: [], text: '', inner: '' };
      top.kids.push(node);
      if (!m[5]) stack.push({ node, start: re.lastIndex });
    } else if (m[6] !== undefined) top.text += unesc(m[6]);
  }
  return root;
}

function find(n: XNode, name: string): XNode | undefined {
  for (const k of n.kids) {
    if (k.name === name) return k;
    const f = find(k, name);
    if (f) return f;
  }
  return undefined;
}

const numsOf = (s: string | undefined) => (s ?? '').split(/[,;\s]+/).filter(Boolean).map(Number).filter(Number.isFinite);

export function xfdfSource(text: string): { href?: string; pages: number[] } {
  const root = parseXml(text);
  const pages = new Set((find(root, 'annots')?.kids ?? []).map((e) => Number(e.attrs.page ?? 0) + 1));
  if ([...pages].some((p) => !Number.isSafeInteger(p) || p < 1)) throw new Error('Invalid XFDF page number');
  return { href: find(root, 'f')?.attrs.href, pages: [...pages] };
}

/** XFDF page numbers are zero-based. */
export function readXfdf(text: string, sheet: SheetCtx, geom: PageGeom): ImportedAnnot[] {
  const root = parseXml(text);
  const annots = find(root, 'annots');
  const specs: Spec[] = [];
  for (const e of annots?.kids ?? []) {
    if (Number(e.attrs.page ?? 0) !== (sheet.page ?? 1) - 1) continue;
    const subtype = SUBTYPE[e.name];
    if (!subtype) continue;
    const a = e.attrs;
    const kid = (name: string) => e.kids.find((k) => k.name === name);
    const style = a.style;
    const s: Spec = {
      subtype,
      rect: numsOf(a.rect),
      nm: a.name ?? '',
      f: flagsOf(a.flags),
      t: a.title,
      subj: a.subject,
      contents: kid('contents')?.text,
      rc: kid('contents-richtext')?.inner?.trim() || undefined,
      da: kid('defaultappearance')?.text,
      ds: kid('defaultstyle')?.text,
      c: a.color ? rgbOf(a.color) : undefined,
      ic: a['interior-color'] ? rgbOf(a['interior-color']) : undefined,
      ca: a.opacity !== undefined ? Number(a.opacity) : undefined,
      bs: a.width !== undefined || style ? { w: a.width !== undefined ? Number(a.width) : 1, s: style === 'dash' ? 'D' : 'S', d: a.dashes ? numsOf(a.dashes) : undefined } : undefined,
      be: style === 'cloudy' ? { s: 'C', i: Number(a.intensity ?? 1) } : undefined,
      it: a.intent,
      rd: a.fringe ? numsOf(a.fringe) : undefined,
      name: a.icon,
      irtNm: a.inreplyto,
      stateModel: a.statemodel,
      state: a.state,
      m: parsePdfDate(a.date),
      creation: parsePdfDate(a.creationdate),
      ewc: a['ewc:markup'],
      ewcIssue: a['ewc:issue'],
    };
    if (s.rect.length === 4) {
      const [x0, y0, x1, y1] = s.rect;
      s.rect = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
    }
    if (subtype === 'Line') s.l = [...numsOf(a.start), ...numsOf(a.end)];
    if (a.head !== undefined || a.tail !== undefined) s.le = subtype === 'FreeText' ? [a.head ?? 'None'] : [a.head ?? 'None', a.tail ?? 'None'];
    if (a.callout) s.cl = numsOf(a.callout);
    const v = kid('vertices');
    if (v) s.vertices = numsOf(v.text);
    const ink = kid('inklist');
    if (ink) s.inkList = ink.kids.filter((g) => g.name === 'gesture').map((g) => numsOf(g.text));
    if (kid('measure')) s.measure = { r: kid('measure')!.attrs.rateValue ?? '', mmPerPt: 0 };
    specs.push(s);
  }
  return importSpecs(specs, sheet, geom);
}
