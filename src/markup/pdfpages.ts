// Copy only a page's visual resources. PDFDocument.copyPages also follows /P,
// links, popups and reply references, which can silently copy unselected pages.
import {
  PDFArray, PDFDict, PDFDocument, PDFHexString, PDFInvalidObject, PDFName,
  PDFNull, PDFNumber, PDFRef, PDFStream, PDFString,
  type PDFContext, type PDFObject, type PDFPage,
} from 'pdf-lib';

const key = PDFName.of;
const get = (d: PDFDict, name: string) => d.lookup(key(name));
const name = (v?: PDFObject) => v instanceof PDFName ? v.decodeText() : '';
const string = (v?: PDFObject) =>
  v instanceof PDFString || v instanceof PDFHexString || v instanceof PDFName ? v.decodeText() : undefined;
const checked = new WeakSet<PDFDocument>();

/** Cleaning comments is itself a full rewrite and would invalidate a signature before export. */
export function signedDocument(doc: PDFDocument): boolean {
  if (doc.catalog.has(key('Perms'))) return true;
  const form = get(doc.catalog, 'AcroForm');
  if (form instanceof PDFDict) {
    if (form.has(key('SigFlags'))) return true;
    // Some writers place field dictionaries directly in /Fields or /Kids.
    const pending = [get(form, 'Fields')], seen = new Set<PDFArray>();
    while (pending.length) {
      const fields = pending.pop();
      if (!(fields instanceof PDFArray) || seen.has(fields)) continue;
      seen.add(fields);
      for (let i = 0; i < fields.size(); i++) {
        const field = fields.lookup(i);
        if (!(field instanceof PDFDict)) continue;
        if (name(get(field, 'FT')) === 'Sig') return true;
        pending.push(get(field, 'Kids'));
      }
    }
  }
  return doc.context.enumerateIndirectObjects().some(([, obj]) => obj instanceof PDFDict && (
    ['Sig', 'DocTimeStamp'].includes(name(get(obj, 'Type'))) || name(get(obj, 'FT')) === 'Sig' ||
    (obj.has(key('ByteRange')) && obj.has(key('Contents')))
  ));
}

/** Never strip protection, invalidate signatures, or silently break a form. */
function checkSource(doc: PDFDocument): void {
  if (checked.has(doc)) return;
  const catalog = doc.catalog;
  const form = get(catalog, 'AcroForm');
  const names = get(catalog, 'Names');
  const unsupported = () => new Error('Interactive PDFs with forms, scripts or attachments cannot be exported. Use a static PDF copy.');
  if (signedDocument(doc)) throw new Error('Signed PDFs and signature fields cannot be exported. Use an unsigned copy.');
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    if (name(get(obj, 'S')) === 'JavaScript' || name(get(obj, 'Subtype')) === 'Widget') throw unsupported();
  }
  if (form instanceof PDFDict) {
    const fields = get(form, 'Fields');
    if (form.has(key('XFA')) || (fields && (!(fields instanceof PDFArray) || fields.size())))
      throw unsupported();
  } else if (form) throw unsupported();
  if (catalog.has(key('AA')) || catalog.has(key('Collection')) || catalog.has(key('AF')) ||
      (names instanceof PDFDict && (names.has(key('JavaScript')) || names.has(key('EmbeddedFiles'))))) throw unsupported();
  checked.add(doc);
}

type Donor = {
  doc: PDFDocument;
  output: PDFContext;
  pages: Map<PDFRef, PDFRef>;
  refs: Map<PDFRef, PDFRef>;
  destinations?: Map<string, PDFObject>;
};

// References are local to one input PDF. Reserve before descending (font,
// colour-space and XObject resources can be both shared and cyclic).
const forbiddenTypes = new Set(['Page', 'Pages', 'Catalog', 'Outlines', 'StructTreeRoot', 'StructElem',
  'Annot', 'Action', 'Filespec', 'EmbeddedFile', 'ObjStm', 'XRef', 'Sig']);
function copy(donor: Donor, obj: PDFObject): PDFObject {
  const { doc, output, refs } = donor;
  if (obj instanceof PDFRef) {
    const known = refs.get(obj);
    if (known) return known;
    const original = doc.context.lookup(obj);
    if (!original) return PDFNull;
    const ref = output.nextRef();
    refs.set(obj, ref);
    output.assign(ref, copy(donor, original));
    return ref;
  }
  if (obj instanceof PDFArray) return output.obj(obj.asArray().map(v => copy(donor, v)));
  if (obj instanceof PDFInvalidObject) throw new Error('A selected page contains an unreadable PDF object.');
  if (!(obj instanceof PDFDict || obj instanceof PDFStream)) return obj.clone();

  const dict = obj instanceof PDFStream ? obj.dict : obj;
  if (forbiddenTypes.has(name(get(dict, 'Type'))) || (dict.has(key('Rect')) && dict.has(key('Subtype'))))
    return PDFNull;
  const clone = obj.clone(output);
  const out = clone instanceof PDFStream ? clone.dict : clone;
  for (const [k, v] of dict.entries()) {
    if (k === key('Metadata') || k === key('PieceInfo') || k === key('StructParent') || k === key('StructParents') ||
        (obj instanceof PDFStream && k === key('Length'))) out.delete(k);
    else out.set(k, copy(donor, v));
  }
  return clone;
}

/** Convert both PDF destination dictionaries and name trees to explicit page destinations. */
function namesOf(doc: PDFDocument): Map<string, PDFObject> {
  const found = new Map<string, PDFObject>();
  const old = get(doc.catalog, 'Dests');
  if (old instanceof PDFDict) for (const [k, v] of old.entries()) found.set(k.decodeText(), v);
  const names = get(doc.catalog, 'Names');
  if (!(names instanceof PDFDict)) return found;
  const pending = [get(names, 'Dests')], seen = new Set<PDFDict>();
  while (pending.length) {
    const node = pending.pop();
    if (!(node instanceof PDFDict) || seen.has(node)) continue;
    seen.add(node);
    const pairs = get(node, 'Names');
    if (pairs instanceof PDFArray) for (let i = 0; i + 1 < pairs.size(); i += 2) {
      const text = string(pairs.lookup(i));
      if (text != null) found.set(text, pairs.get(i + 1));
    }
    const kids = get(node, 'Kids');
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) pending.push(kids.lookup(i));
  }
  return found;
}

function destination(donor: Donor, value?: PDFObject): PDFArray | undefined {
  const { doc, pages, output } = donor;
  const named = string(value);
  if (named !== undefined) {
    donor.destinations ??= namesOf(doc);
    value = doc.context.lookup(donor.destinations.get(named));
  }
  if (value instanceof PDFDict) value = get(value, 'D');
  if (!(value instanceof PDFArray) || value.size() < 2 || value.size() > 6) return;
  const first = value.get(0);
  const ref = first instanceof PDFRef ? first :
    first instanceof PDFNumber ? doc.getPages()[first.asNumber()]?.ref : undefined;
  const target = ref && pages.get(ref);
  if (!target) return; // no link to a page outside this output
  const fit = value.lookup(1);
  if (!(fit instanceof PDFName)) return;
  const args: PDFObject[] = [target, fit];
  for (let i = 2; i < value.size(); i++) {
    const v = value.lookup(i);
    if (!(v instanceof PDFNumber || v === PDFNull)) return;
    args.push(v);
  }
  return output.obj(args);
}

const relationKeys = ['IRT', 'Parent', 'Popup'].map(k => key(k));
const replacedKeys = new Set(['P', 'A', 'AA', 'Dest', 'StructParent', 'IRT', 'Parent', 'Popup', 'AF', 'FS'].map(k => key(k)));
const interactive = new Set(['Widget', 'Screen', 'RichMedia', '3D', 'Sound', 'Movie', 'FileAttachment', 'TrapNet', 'Projection']);

function copyAnnotations(donor: Donor, page: PDFPage, result: PDFPage): void {
  const annots = page.node.Annots();
  if (!annots?.size()) return;
  const { output } = donor;
  const refs = new Map<PDFDict, PDFRef>();
  const links = new Map<PDFDict, PDFArray | PDFDict>();
  for (let i = 0; i < annots.size(); i++) {
    const d = annots.lookup(i);
    if (!(d instanceof PDFDict)) throw new Error('A selected page contains an unreadable annotation.');
    const type = name(get(d, 'Subtype'));
    if (interactive.has(type) || d.has(key('AA')) || d.has(key('AF')) || (type !== 'Link' && d.has(key('A'))))
      throw new Error('A selected page contains unsupported interactive annotations. Use a static PDF copy.');
    if (type === 'Link') {
      const action = get(d, 'A');
      let dest = get(d, 'Dest');
      if (action instanceof PDFDict) {
        const kind = name(get(action, 'S'));
        if (action.has(key('Next'))) throw new Error('Chained PDF actions cannot be exported.');
        if (kind === 'GoTo') dest = get(action, 'D');
        else if (kind === 'URI') {
          const uri = get(action, 'URI');
          if (!(uri instanceof PDFString || uri instanceof PDFHexString) || !/^(https?:\/\/|mailto:)/i.test(uri.decodeText()))
            throw new Error('This PDF link uses an unsupported URI. Use a static PDF copy.');
          links.set(d, output.obj({ S: 'URI', URI: uri }));
        } else throw new Error('Unsupported interactive PDF link action. Use a static PDF copy.');
      }
      if (!links.has(d)) {
        const target = destination(donor, dest);
        if (!target) continue;
        links.set(d, target);
      }
    }
    if (!refs.has(d)) refs.set(d, output.nextRef());
  }

  const out = output.obj([]);
  for (const [d, ref] of refs) {
    const a = output.obj({ P: result.ref });
    for (const [k, v] of d.entries()) if (!replacedKeys.has(k)) a.set(k, copy(donor, v));
    // Only preserve relationships between annotations actually present on this page.
    for (const k of relationKeys) {
      const parent = d.lookup(k);
      const mapped = parent instanceof PDFDict && refs.get(parent);
      if (mapped) a.set(k, mapped);
    }
    const link = links.get(d);
    if (link) a.set(key(link instanceof PDFDict ? 'A' : 'Dest'), link);
    output.assign(ref, a);
    out.push(ref);
  }
  result.node.set(key('Annots'), out);
}

// Preserve the initial visibility of CAD layers referenced by the selected resources.
// Document-wide presets and the source's complete layer catalogue stay behind.
function copyLayers(donors: Iterable<Donor>, out: PDFDocument): void {
  const groups: PDFRef[] = [], off: PDFRef[] = [];
  for (const { doc, refs } of donors) {
    const props = get(doc.catalog, 'OCProperties');
    if (!(props instanceof PDFDict)) continue;
    const all = get(props, 'OCGs'), defaults = get(props, 'D');
    if (!(all instanceof PDFArray)) continue;
    const on = defaults instanceof PDFDict && name(get(defaults, 'BaseState')) !== 'OFF';
    const overrides = defaults instanceof PDFDict && get(defaults, on ? 'OFF' : 'ON');
    const flipped = new Set(overrides instanceof PDFArray ? overrides.asArray() : []);
    for (const item of all.asArray()) {
      const ref = item instanceof PDFRef && refs.get(item);
      if (!ref) continue;
      groups.push(ref);
      if (on === flipped.has(item)) off.push(ref);
    }
  }
  if (groups.length) out.catalog.set(key('OCProperties'), out.context.obj({
    OCGs: groups, D: { BaseState: 'ON', OFF: off, Order: groups },
  }));
}

export interface PageRequest { doc: PDFDocument; page: number }

/** Build a fresh document, allocating every output page before resolving cross-page links. */
export async function subsetPages(jobs: PageRequest[]): Promise<PDFDocument> {
  if (!jobs.length) throw new Error('Select at least one PDF page.');
  const output = await PDFDocument.create({ updateMetadata: false });
  const donors = new Map<PDFDocument, Donor>();
  const plan = jobs.map(({ doc, page }) => {
    let donor = donors.get(doc);
    if (!donor) {
      checkSource(doc);
      donor = { doc, output: output.context, pages: new Map(), refs: new Map() };
      donors.set(doc, donor);
    }
    if (!Number.isInteger(page) || page < 1 || page > doc.getPageCount()) throw new Error('Invalid source PDF page ' + page);
    const input = doc.getPage(page - 1);
    if (donor.pages.has(input.ref)) throw new Error('Duplicate PDF page ' + page + ' from the same source.');
    const result = output.addPage();
    donor.pages.set(input.ref, result.ref);
    return { donor, input, result };
  });
  for (const { donor, input, result } of plan) {
    if (input.node.has(key('AA')) || input.node.has(key('AF')) || input.node.has(key('PresSteps')))
      throw new Error('Unsupported interactive PDF page. Use a static PDF copy.');
    for (const field of ['MediaBox', 'CropBox', 'Rotate', 'Resources', 'ArtBox', 'TrimBox', 'BleedBox', 'UserUnit', 'Group', 'Contents', 'VP']) {
      const k = key(field);
      const value = ['MediaBox', 'CropBox', 'Rotate', 'Resources'].includes(field)
        ? input.node.getInheritableAttribute(k) : input.node.get(k);
      if (value) result.node.set(k, copy(donor, value));
    }
    copyAnnotations(donor, input, result);
  }
  copyLayers(donors.values(), output);
  return output;
}

/** One flat bookmark per page. The source's own outline is not copied, as it can point at omitted pages. */
export function addBookmarks(doc: PDFDocument, titles: string[]): void {
  const { context } = doc;
  const root = context.nextRef(), refs = titles.map(() => context.nextRef());
  if (!refs.length) return;
  titles.forEach((title, i) => {
    const item = context.obj({
      Title: PDFHexString.fromText(title), Parent: root,
      Dest: [doc.getPage(i).ref, 'XYZ', PDFNull, PDFNull, PDFNull],
      ...(i ? { Prev: refs[i - 1] } : {}), ...(refs[i + 1] ? { Next: refs[i + 1] } : {}),
    });
    context.assign(refs[i], item);
  });
  context.assign(root, context.obj({ Type: 'Outlines', First: refs[0], Last: refs[refs.length - 1], Count: refs.length }));
  doc.catalog.set(key('Outlines'), root);
  doc.catalog.set(key('PageMode'), key('UseOutlines'));
}

/** pdf-lib writes even unreachable objects. Discard superseded annotations and their appearances. */
export function discardUnreferenced(doc: PDFDocument): void {
  const live = new Set<PDFRef>();
  const pending: PDFObject[] = [doc.context.trailerInfo.Root!];
  while (pending.length) {
    const entry = pending.pop()!;
    if (entry instanceof PDFRef) {
      if (live.has(entry)) continue;
      live.add(entry);
      const child = doc.context.lookup(entry);
      if (!child) throw new Error('The assembled PDF contains an unresolved reference.');
      pending.push(child);
    } else if (entry instanceof PDFDict) {
      for (const v of entry.values()) pending.push(v);
    } else if (entry instanceof PDFArray) {
      for (const v of entry.asArray()) pending.push(v);
    } else if (entry instanceof PDFStream) pending.push(entry.dict);
  }
  for (const [ref] of doc.context.enumerateIndirectObjects()) if (!live.has(ref)) doc.context.delete(ref);
}
