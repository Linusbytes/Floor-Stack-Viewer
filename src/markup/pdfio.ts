// Markups <-> PDF annotations (pdf-lib). Writes an annotated (or flattened) copy
// of a sheet PDF with appearance streams so every viewer draws them the same, and
// reads annotations back from PDFs saved by PDF-XChange Editor or Acrobat.
// The source bytes are never changed: every export returns new bytes.
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
  type PDFObject,
  type PDFPage,
} from 'pdf-lib';
import type { Markup } from './model.ts';
import type { PageGeom } from './pagemap.ts';
import { buildSpecs, importSpecs, type ImportedAnnot, type SheetCtx, type Spec } from './annotspec.ts';
import { addBookmarks, discardUnreferenced, signedDocument, subsetPages } from './pdfpages.ts';

export { mergeImport, type ImportedAnnot, type MergeResult, type SheetCtx } from './annotspec.ts';

async function load(bytes: Uint8Array): Promise<PDFDocument> {
  return PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
}

function geomOf(page: PDFPage): PageGeom {
  const mb = page.getMediaBox();
  const cb = page.getCropBox();
  const view: [number, number, number, number] = [
    Math.max(mb.x, cb.x),
    Math.max(mb.y, cb.y),
    Math.min(mb.x + mb.width, cb.x + cb.width),
    Math.min(mb.y + mb.height, cb.y + cb.height),
  ];
  const unit = page.node.lookupMaybe(PDFName.of('UserUnit'), PDFNumber)?.asNumber();
  return { view, rotate: page.getRotation().angle, ...(unit && unit > 0 && unit !== 1 ? { userUnit: unit } : {}) };
}

/** The page's view box (CropBox ∩ MediaBox, inherited attributes included) and /Rotate. */
export async function pageGeomOf(bytes: Uint8Array, page = 1): Promise<PageGeom> {
  const doc = await load(bytes);
  return geomOf(doc.getPage(page - 1));
}

export interface BinderSource { id: string; page: number; source: string; fingerprint?: string }
export interface Binder {
  readonly pageCount: number;
  readonly fingerprint?: string;
  pageGeom(page: number): PageGeom;
  readAnnotations(sheet: SheetCtx, page: number): ReturnType<typeof readPageAnnotations>;
  sourceMap(): (BinderSource | null)[];
}
export interface BinderPage { source: Binder; page: number; sheet: SheetCtx; markups: Markup[]; /** bookmark text in a combined PDF */ title?: string }

const binders = new WeakMap<Binder, PDFDocument>();
const sourceKey = PDFName.of('FSVSource');
const nonempty = (val: unknown): val is string => typeof val === 'string' && !!val.trim();
function sourceRecord(page: PDFPage, index: number): BinderSource | null {
  const value = page.node.get(sourceKey, true);
  if (value === undefined) return null;
  const text = page.doc.context.lookup(value);
  if (text instanceof PDFHexString || text instanceof PDFString) {
    try {
      const row = JSON.parse(text.decodeText());
      if (nonempty(row?.id) && nonempty(row.source) && Number.isSafeInteger(row.page) && row.page >= 1 &&
          (row.fingerprint === undefined || (typeof row.fingerprint === 'string' && /^[a-f\d]{64}$/i.test(row.fingerprint))))
        return { id: row.id, page: row.page, source: row.source, ...(row.fingerprint ? { fingerprint: row.fingerprint.toLowerCase() } : {}) };
    } catch { /* report the actual page below */ }
  }
  throw new Error('Invalid /FSVSource mapping on PDF page ' + (index + 1));
}

export async function fingerprintOf(bytes: Uint8Array): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return undefined;
  const view = bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length) : bytes.slice();
  const digest = await subtle.digest('SHA-256', view);
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
}

/** Parse once. The document is held privately and never edited, including during concurrent exports. */
export async function openBinder(bytes: Uint8Array): Promise<Binder> {
  const [doc, fingerprint] = await Promise.all([load(bytes), fingerprintOf(bytes)]);
  if (doc.isEncrypted || doc.context.trailerInfo.Encrypt) throw new Error('Encrypted PDFs require an unprotected source copy.');
  const pageCount = doc.getPageCount();
  if (!pageCount) throw new Error('The source PDF has no pages.');
  const checked = (page: number) => {
    if (!Number.isInteger(page) || page < 1 || page > pageCount) throw new Error('Invalid source PDF page ' + page);
    return page;
  };
  const source: Binder = {
    pageCount, fingerprint,
    pageGeom: page => geomOf(doc.getPage(checked(page) - 1)),
    readAnnotations: (sheet, page) => readPageAnnotations(doc, sheet, checked(page)),
    sourceMap: () => doc.getPages().map(sourceRecord),
  };
  binders.set(source, doc);
  return source;
}

interface WriteOptions { flatten?: boolean; label?: (m: Markup) => string | undefined }
const saveOptions = { useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false };

/** Export an ordered subset. The supplied page numbers always refer to the original source PDF. */
export async function exportBinder(pages: BinderPage[], opts: WriteOptions = {}): Promise<Uint8Array> {
  const doc = await subsetPages(pages.map(({ source, page, sheet }) => {
    const doc = binders.get(source);
    if (!doc) throw new Error('Reopen the source PDF before exporting.');
    if (!nonempty(sheet.id) || !nonempty(sheet.fileName)) throw new Error('Missing PDF sheet ID or source name.');
    return { doc, page };
  }));
  pages.forEach(({ source, page, sheet, markups }, i) => {
    const target = doc.getPage(i);
    target.node.set(sourceKey, PDFHexString.fromText(JSON.stringify({ id: sheet.id, page, source: sheet.fileName, fingerprint: source.fingerprint })));
    if (markups.length) writePage(doc, target, sheet, markups, opts);
  });
  if (pages.length > 1) addBookmarks(doc, pages.map(({ title, sheet }) => title ?? sheet.level));
  discardUnreferenced(doc);
  return doc.save(saveOptions);
}

// ---------------------------------------------------------------- writing
const txt = (s: string) => PDFHexString.fromText(s);
const nums = (doc: PDFDocument, a: number[]) => doc.context.obj(a.map((v) => (Number.isFinite(v) ? v : 0)));

function annotDict(doc: PDFDocument, s: Spec, apRef: PDFRef | undefined, irt: PDFRef | undefined, pageRef: PDFRef): PDFDict {
  const ctx = doc.context;
  const d = ctx.obj({ Type: 'Annot', Subtype: s.subtype }) as PDFDict;
  const set = (k: string, v: PDFObject | undefined) => v !== undefined && d.set(PDFName.of(k), v);
  set('Rect', nums(doc, s.rect));
  set('NM', txt(s.nm));
  set('P', pageRef);
  set('F', PDFNumber.of(s.f));
  if (s.t !== undefined) set('T', txt(s.t));
  if (s.subj !== undefined) set('Subj', txt(s.subj));
  if (s.contents !== undefined) set('Contents', txt(s.contents));
  if (s.m) set('M', PDFString.fromDate(s.m));
  if (s.creation) set('CreationDate', PDFString.fromDate(s.creation));
  if (s.c) set('C', nums(doc, s.c));
  if (s.ic) set('IC', nums(doc, s.ic));
  if (typeof s.ca === 'number') set('CA', PDFNumber.of(s.ca));
  if (s.bs) {
    const bs = ctx.obj({ Type: 'Border', W: s.bs.w, S: s.bs.s }) as PDFDict;
    if (s.bs.d) bs.set(PDFName.of('D'), nums(doc, s.bs.d));
    set('BS', bs);
  }
  if (s.be) set('BE', ctx.obj({ S: s.be.s, I: s.be.i }));
  if (s.le) set('LE', s.subtype === 'FreeText' ? PDFName.of(s.le[0]) : ctx.obj(s.le.map((n) => PDFName.of(n))));
  if (s.l) set('L', nums(doc, s.l));
  if (s.vertices) set('Vertices', nums(doc, s.vertices));
  if (s.inkList) set('InkList', ctx.obj(s.inkList.map((a) => nums(doc, a))));
  if (s.cl) set('CL', nums(doc, s.cl));
  if (s.rd) set('RD', nums(doc, s.rd));
  if (s.it) set('IT', PDFName.of(s.it));
  if (s.name) set('Name', PDFName.of(s.name));
  if (s.da) set('DA', PDFString.of(s.da));
  if (s.rotate) set('Rotate', PDFNumber.of(s.rotate));
  if (s.ds) set('DS', txt(s.ds));
  if (s.rc) {
    // Some readers parse /RC as raw XML bytes, without decoding a PDF UTF-16 text string.
    // Numeric XML entities keep the stream ASCII while preserving all Unicode code points.
    const xml = s.rc.replace(/[^\x00-\x7f]/gu, c => '&#' + c.codePointAt(0) + ';');
    set('RC', PDFHexString.of(Array.from(xml, c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')));
  }
  if (s.measure) {
    const nf = (u: string, c: number) => ctx.obj({ Type: 'NumberFormat', U: PDFHexString.fromText(u), C: c, D: 100, F: 'D' });
    const md = ctx.obj({ Type: 'Measure', Subtype: 'RL' }) as PDFDict;
    md.set(PDFName.of('R'), txt(s.measure.r));
    md.set(PDFName.of('X'), ctx.obj([nf('mm', s.measure.mmPerPt)]));
    md.set(PDFName.of('D'), ctx.obj([nf('mm', 1)]));
    md.set(PDFName.of('A'), ctx.obj([nf('sq m', 1e-6)]));
    set('Measure', md);
  }
  if (irt) set('IRT', irt);
  if (s.rt) set('RT', PDFName.of(s.rt));
  if (s.stateModel) set('StateModel', txt(s.stateModel));
  if (s.state) set('State', txt(s.state));
  if (s.ewc) set('EWC_Markup', txt(s.ewc));
  if (s.ewcIssue) set('EWC_Issue', txt(s.ewcIssue));
  if (apRef) set('AP', ctx.obj({ N: apRef }));
  return d;
}

interface Fonts {
  helv?: PDFRef;
  bold?: PDFRef;
}

function apStream(doc: PDFDocument, s: Spec, fonts: Fonts): PDFRef | undefined {
  if (!s.ap) return undefined;
  const ctx = doc.context;
  const res: Record<string, unknown> = {
    ExtGState: {
      GS0: { Type: 'ExtGState', CA: s.ap.ca, ca: s.ap.ca, ...(s.ap.bm ? { BM: s.ap.bm } : {}) },
      GSf: { Type: 'ExtGState', CA: s.ap.ca, ca: s.ap.fillCa, ...(s.ap.bm ? { BM: s.ap.bm } : {}) },
    },
  };
  if (s.ap.font || s.ap.bold) {
    fonts.helv ??= ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }));
    fonts.bold ??= ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica-Bold', Encoding: 'WinAnsiEncoding' }));
    res.Font = { Helv: fonts.helv, HelvB: fonts.bold };
  }
  const stream = ctx.flateStream(s.ap.ops, {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: s.ap.bbox,
    Matrix: [1, 0, 0, 1, 0, 0],
    Resources: res as never,
  });
  return ctx.register(stream);
}

function textOf(d: PDFDict, key: string): string | undefined {
  const v = d.lookup(PDFName.of(key));
  if (v instanceof PDFString || v instanceof PDFHexString) return v.decodeText();
  if (v instanceof PDFName) return v.decodeText();
  return undefined;
}

function refKey(r: PDFRef): string {
  return `${r.objectNumber} ${r.generationNumber}`;
}

/**
 * An annotated copy of a sheet PDF: the markups as standard annotations with
 * appearance streams, replies (IRT) and review states. Annotations of earlier
 * exports with the same /NM are replaced; everything else (the drawing's
 * AutoCAD SHX text annotations included) is kept. With `flatten`, the
 * appearances are drawn into the page content instead and no annotations are added.
 */
export async function exportAnnotatedPdf(
  bytes: Uint8Array,
  sheet: SheetCtx,
  markups: Markup[],
  opts: { flatten?: boolean; label?: (m: Markup) => string | undefined; page?: number } = {},
): Promise<Uint8Array> {
  const doc = await load(bytes);
  const page = doc.getPage((opts.page ?? 1) - 1);
  writePage(doc, page, sheet, markups, opts);
  return doc.save(saveOptions);
}

function writePage(doc: PDFDocument, page: PDFPage, sheet: SheetCtx, markups: Markup[], opts: WriteOptions): void {
  const ctx = doc.context;
  const geom = geomOf(page);
  const specs = buildSpecs(sheet, geom, markups, opts.label);
  const writing = new Set(specs.map((s) => s.nm));

  // existing annotations: drop earlier versions of what is written now, and their replies/popups
  const old = page.node.Annots();
  const entries: { obj: PDFObject; dict: PDFDict | undefined; ref?: PDFRef }[] = [];
  if (old) {
    for (let i = 0; i < old.size(); i++) {
      const raw = old.get(i);
      const dict = raw instanceof PDFRef ? ctx.lookupMaybe(raw, PDFDict) : raw instanceof PDFDict ? raw : undefined;
      entries.push({ obj: raw, dict, ref: raw instanceof PDFRef ? raw : undefined });
    }
  }
  const removed = new Set<string>();
  for (const e of entries) {
    const nm = e.dict ? textOf(e.dict, 'NM') : undefined;
    if (nm && writing.has(nm) && e.ref && !/^autocad shx text$/i.test(textOf(e.dict!, 'T')?.trim() ?? '')) removed.add(refKey(e.ref));
  }
  // replies / popups of removed annotations (repeat for reply chains)
  for (let pass = 0; pass < 4; pass++) {
    let more = false;
    for (const e of entries) {
      if (!e.dict || !e.ref || removed.has(refKey(e.ref))) continue;
      for (const k of ['IRT', 'Parent']) {
        const p = e.dict.get(PDFName.of(k));
        if (p instanceof PDFRef && removed.has(refKey(p))) {
          removed.add(refKey(e.ref));
          more = true;
        }
      }
    }
    if (!more) break;
  }
  const keep = entries.filter((e) => !(e.ref && removed.has(refKey(e.ref)))).map((e) => e.obj);
  const fonts: Fonts = {};

  if (opts.flatten) {
    // Different pages may share a resource dictionary or content array. Appending
    // one page's appearance must never put it on any other page.
    const resources = page.node.Resources()?.clone(ctx);
    if (resources) {
      const xobjects = resources.lookupMaybe(PDFName.of('XObject'), PDFDict);
      if (xobjects) resources.set(PDFName.of('XObject'), xobjects.clone(ctx));
      page.node.set(PDFName.of('Resources'), resources);
    }
    const contents = page.node.Contents();
    if (contents instanceof PDFArray) page.node.set(PDFName.of('Contents'), contents.clone(ctx));
    page.node.normalize();
    let content = '';
    for (const s of specs) {
      if (!s.ap || !s.ap.ops || s.f & 2) continue;
      const ref = apStream(doc, s, fonts)!;
      const name = page.node.newXObject('FsvAp', ref);
      content += `q ${name.asString()} Do Q\n`;
    }
    if (content) {
      page.node.wrapContentStreams(ctx.getPushGraphicsStateContentStream(), ctx.getPopGraphicsStateContentStream());
      page.node.addContentStream(ctx.register(ctx.flateStream(content)));
    }
    page.node.set(PDFName.of('Annots'), ctx.obj(keep));
  } else {
    const pageRef = page.ref;
    const refs = new Map<string, PDFRef>();
    const out: PDFObject[] = [...keep];
    // parents first, so replies can point at them
    for (const s of [...specs.filter((x) => !x.irtNm), ...specs.filter((x) => x.irtNm)]) {
      const ap = apStream(doc, s, fonts);
      const ref = ctx.nextRef();
      refs.set(s.nm, ref);
      const d = annotDict(doc, s, ap, s.irtNm ? refs.get(s.irtNm) : undefined, pageRef);
      ctx.assign(ref, d);
      out.push(ref);
    }
    page.node.set(PDFName.of('Annots'), ctx.obj(out));
  }
}

// ---------------------------------------------------------------- reading
function numArr(d: PDFDict, key: string): number[] | undefined {
  const a = d.lookup(PDFName.of(key));
  if (!(a instanceof PDFArray)) return undefined;
  const out: number[] = [];
  for (let i = 0; i < a.size(); i++) {
    const v = a.lookup(i);
    if (v instanceof PDFNumber) out.push(v.asNumber());
  }
  return out;
}

function num(d: PDFDict | undefined, key: string): number | undefined {
  const v = d?.lookup(PDFName.of(key));
  return v instanceof PDFNumber ? v.asNumber() : undefined;
}

function nameOf(d: PDFDict | undefined, key: string): string | undefined {
  const v = d?.lookup(PDFName.of(key));
  if (v instanceof PDFName) return v.decodeText();
  if (v instanceof PDFString || v instanceof PDFHexString) return v.decodeText();
  return undefined;
}

function dateOf(d: PDFDict, key: string): Date | undefined {
  const v = d.lookup(PDFName.of(key));
  if (v instanceof PDFString || v instanceof PDFHexString) {
    try {
      const t = v.decodeDate();
      if (Number.isFinite(t.getTime())) return t;
    } catch {
      /* not a date */
    }
  }
  return undefined;
}

/** Colour array (gray, RGB or CMYK) as RGB 0..1. */
function colourOf(d: PDFDict, key: string): number[] | undefined {
  const a = numArr(d, key);
  if (!a || !a.length) return undefined;
  if (a.length === 1) return [a[0], a[0], a[0]];
  if (a.length === 4) return [(1 - a[0]) * (1 - a[3]), (1 - a[1]) * (1 - a[3]), (1 - a[2]) * (1 - a[3])];
  return a.slice(0, 3);
}

function specOf(ctx: PDFDocument['context'], d: PDFDict, nmOfRef: Map<string, string>): Spec {
  const subtype = nameOf(d, 'Subtype') ?? '';
  const s: Spec = { subtype, rect: numArr(d, 'Rect') ?? [0, 0, 0, 0], nm: textOf(d, 'NM') ?? '', f: num(d, 'F') ?? 0 };
  // normalise Rect
  const [a, b, c, e] = s.rect;
  s.rect = [Math.min(a, c), Math.min(b, e), Math.max(a, c), Math.max(b, e)];
  s.t = textOf(d, 'T');
  s.subj = textOf(d, 'Subj');
  s.contents = textOf(d, 'Contents');
  s.rc = textOf(d, 'RC');
  s.da = textOf(d, 'DA');
  s.ds = textOf(d, 'DS');
  s.c = colourOf(d, 'C');
  s.ic = colourOf(d, 'IC');
  s.ca = num(d, 'CA');
  const bs = d.lookup(PDFName.of('BS'));
  if (bs instanceof PDFDict) s.bs = { w: num(bs, 'W') ?? 1, s: nameOf(bs, 'S') ?? 'S', d: numArr(bs, 'D') };
  else {
    const border = numArr(d, 'Border');
    if (border && border.length >= 3) s.bs = { w: border[2], s: border.length > 3 ? 'D' : 'S' };
  }
  const be = d.lookup(PDFName.of('BE'));
  if (be instanceof PDFDict) s.be = { s: nameOf(be, 'S') ?? 'S', i: num(be, 'I') ?? 0 };
  const le = d.lookup(PDFName.of('LE'));
  if (le instanceof PDFName) s.le = [le.decodeText()];
  else if (le instanceof PDFArray) s.le = le.asArray().map((x) => (x instanceof PDFName ? x.decodeText() : 'None'));
  s.l = numArr(d, 'L');
  s.vertices = numArr(d, 'Vertices');
  const ink = d.lookup(PDFName.of('InkList'));
  if (ink instanceof PDFArray) {
    s.inkList = [];
    for (let i = 0; i < ink.size(); i++) {
      const st = ink.lookup(i);
      if (st instanceof PDFArray) s.inkList.push(st.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : 0)));
    }
  }
  s.cl = numArr(d, 'CL');
  s.rd = numArr(d, 'RD');
  s.it = nameOf(d, 'IT');
  s.name = nameOf(d, 'Name');
  if (d.lookup(PDFName.of('Measure')) instanceof PDFDict) s.measure = { r: '', mmPerPt: 0 };
  s.ewc = textOf(d, 'EWC_Markup');
  s.ewcIssue = textOf(d, 'EWC_Issue');
  s.m = dateOf(d, 'M');
  s.creation = dateOf(d, 'CreationDate');
  const irt = d.get(PDFName.of('IRT'));
  if (irt instanceof PDFRef) s.irtNm = nmOfRef.get(refKey(irt)) ?? `pdfobj-${irt.objectNumber}`;
  else if (irt instanceof PDFDict) s.irtNm = textOf(irt, 'NM');
  s.rt = nameOf(d, 'RT');
  s.stateModel = textOf(d, 'StateModel');
  s.state = textOf(d, 'State');
  void ctx;
  return s;
}

/**
 * Reads the annotations of a sheet PDF page as markups (stack coordinates, on the
 * sheet's level). AutoCAD SHX text annotations are reported with isShx and no markup.
 */
export async function readPdfAnnotations(bytes: Uint8Array, sheet: SheetCtx, page = 1): Promise<{ annots: ImportedAnnot[]; geom: PageGeom }> {
  return readPageAnnotations(await load(bytes), sheet, page);
}

/** Parse a binder once, then convert individual pages in the correct sheet frame. */
export async function annotationReader(bytes: Uint8Array) {
  const doc = await load(bytes);
  return (sheet: SheetCtx, page: number) => readPageAnnotations(doc, sheet, page);
}

function readPageAnnotations(doc: PDFDocument, sheet: SheetCtx, page: number) {
  const ctx = doc.context;
  const pg = doc.getPage(page - 1);
  const geom = geomOf(pg);
  const arr = pg.node.Annots();
  const list: { dict: PDFDict; ref?: PDFRef }[] = [];
  if (arr) {
    for (let i = 0; i < arr.size(); i++) {
      const raw = arr.get(i);
      const dict = raw instanceof PDFRef ? ctx.lookupMaybe(raw, PDFDict) : raw instanceof PDFDict ? raw : undefined;
      if (dict) list.push({ dict, ref: raw instanceof PDFRef ? raw : undefined });
    }
  }
  const nmOfRef = new Map<string, string>();
  for (const e of list) if (e.ref) nmOfRef.set(refKey(e.ref), textOf(e.dict, 'NM') || `pdfobj-${e.ref.objectNumber}`);
  const specs: Spec[] = [];
  for (const e of list) {
    const s = specOf(ctx, e.dict, nmOfRef);
    if (s.subtype === 'Popup') continue;
    if (!s.nm && e.ref) s.nm = `pdfobj-${e.ref.objectNumber}`;
    specs.push(s);
  }
  return { annots: importSpecs(specs, sheet, geom), geom };
}

// ---------------------------------------------------------------- a drawing without its comments
/**
 * A copy of a PDF without the comments that can be edited here (shapes, text boxes, notes, stamps,
 * measurements made in PDF-XChange Editor, Acrobat or this viewer), with their replies and pop-ups. The
 * drawing itself, AutoCAD SHX text and annotations of other kinds (links, form fields, text highlights) stay.
 * Used when such a PDF is added as a drawing: the page is then drawn without them, and they are read from the
 * original file as markups (readPdfAnnotations), so they can be changed and deleted instead of being part of
 * the picture. Returns null when no page has any.
 */
export async function withoutComments(bytes: Uint8Array): Promise<{ bytes: Uint8Array; removed: number } | null> {
  const doc = await load(bytes);
  if (doc.isEncrypted || doc.context.trailerInfo.Encrypt || signedDocument(doc)) return null;
  const ctx = doc.context;
  const nowhere: SheetCtx = { id: '', level: '', dpi: 72, align: [1, 0, 0, 1, 0, 0], fileName: '' };
  let removed = 0;
  for (const pg of doc.getPages()) {
    const arr = pg.node.Annots();
    if (!arr || !arr.size()) continue;
    const entries: { obj: PDFObject; dict?: PDFDict; ref?: PDFRef; spec?: Spec }[] = [];
    for (let i = 0; i < arr.size(); i++) {
      const raw = arr.get(i);
      const dict = raw instanceof PDFRef ? ctx.lookupMaybe(raw, PDFDict) : raw instanceof PDFDict ? raw : undefined;
      entries.push({ obj: raw, dict, ref: raw instanceof PDFRef ? raw : undefined });
    }
    const nmOfRef = new Map<string, string>();
    for (const e of entries) if (e.ref && e.dict) nmOfRef.set(refKey(e.ref), textOf(e.dict, 'NM') || `pdfobj-${e.ref.objectNumber}`);
    const marks = entries.filter((e) => e.dict && nameOf(e.dict, 'Subtype') !== 'Popup');
    for (const e of marks) {
      e.spec = specOf(ctx, e.dict!, nmOfRef);
      if (!e.spec.nm && e.ref) e.spec.nm = `pdfobj-${e.ref.objectNumber}`;
    }
    const read = importSpecs(marks.map((e) => e.spec!), nowhere, geomOf(pg));
    const gone = new Set<string>(); // refs
    const goneNm = new Set<string>();
    marks.forEach((e, i) => {
      if (!read[i].markup || read[i].isShx) return;
      goneNm.add(e.spec!.nm);
      if (e.ref) gone.add(refKey(e.ref));
      e.spec = undefined;
      e.dict = undefined; // marks an entry given as a dictionary in the array itself
    });
    if (!goneNm.size) continue;
    // replies and review states of those, then the pop-up windows of everything taken out
    for (let pass = 0; pass < 4; pass++) {
      let more = false;
      for (const e of marks) {
        if (!e.spec || !read[marks.indexOf(e)].isReplyOrState || !e.spec.irtNm || !goneNm.has(e.spec.irtNm)) continue;
        goneNm.add(e.spec.nm);
        if (e.ref) gone.add(refKey(e.ref));
        e.spec = undefined;
        e.dict = undefined;
        more = true;
      }
      if (!more) break;
    }
    const keep = entries.filter((e) => {
      if (!e.dict) return e.ref ? !gone.has(refKey(e.ref)) && !!ctx.lookupMaybe(e.ref, PDFDict) : false;
      if (nameOf(e.dict, 'Subtype') === 'Popup') {
        const parent = e.dict.get(PDFName.of('Parent'));
        if (parent instanceof PDFRef && gone.has(refKey(parent))) return false;
      }
      return true;
    });
    removed += entries.length - keep.length;
    pg.node.set(PDFName.of('Annots'), ctx.obj(keep.map((e) => e.obj)));
  }
  if (!removed) return null;
  return { bytes: await doc.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false }), removed };
}
