// Issue register as an Excel workbook: one row per issue with a link back to its
// location in the viewer and an embedded thumbnail of the cropped snapshot, plus
// a Summary sheet (counts by level × status and by owner).
// Written by hand (SpreadsheetML + DrawingML), zipped with fflate.
import { APP_TITLE } from '../appName.ts';
import { strToU8, zipSync } from 'fflate';
import { colName } from '../xlsx.ts';

export interface IssueRow {
  id: string;
  level: string;
  sheet: string;
  set: string;
  discipline: string;
  title: string;
  status: string;
  priority: string;
  category: string;
  owner: string;
  /** YYYY-MM-DD or '' */
  due: string;
  overdue: boolean;
  /** ISO date the issue was raised */
  raised: string;
  author: string;
  markupType: string;
  text: string;
  replies: { author: string; date: string; text: string }[];
  /** review state of the markup */
  state: string;
  /** URL back to the location (viewer URL with #issue=ID) */
  link: string;
  /** stack px centre */
  x: number;
  y: number;
  /** cropped snapshot: PNG bytes (and optionally the same image as JPEG for the PDF) */
  thumb?: { png: Uint8Array; width: number; height: number; jpeg?: Uint8Array };
}

const THUMB_MAX_W = 200;
const THUMB_MAX_H = 120;
const EMU = 9525; // per pixel

const esc = (s: string) =>
  String(s)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

// cellXfs indices (see stylesXml)
const S_DEFAULT = 0;
const S_HEADER = 1;
const S_WRAP = 2;
const S_DATE = 3;
const S_LINK = 4;
const S_OVERDUE = 5;
const S_TOP = 6;
const S_DATETIME = 7;
const S_TITLE = 8;
const S_NUM = 9;

function stylesXml(): string {
  return (
    HEAD +
    `<styleSheet xmlns="${NS_MAIN}">` +
    '<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm"/></numFmts>' +
    '<fonts count="5">' +
    '<font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>' +
    '<font><b/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>' +
    '<font><u/><sz val="11"/><color rgb="FF0563C1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF9C0006"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>' +
    '<font><b/><sz val="14"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>' +
    '</fonts>' +
    '<fills count="4">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFDDE3EA"/><bgColor indexed="64"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFFFC7CE"/><bgColor indexed="64"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="2">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border><left/><right/><top/><bottom style="thin"><color rgb="FF8C96A0"/></bottom><diagonal/></border>' +
    '</borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="10">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>' +
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left" vertical="top"/></xf>' +
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top"/></xf>' +
    '<xf numFmtId="0" fontId="3" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top"/></xf>' +
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left" vertical="top"/></xf>' +
    '<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="top"/></xf>' +
    '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '<dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>' +
    '</styleSheet>'
  );
}

type Cell = { s: number; v: string | number | null; t?: 'str' | 'num' };
const str = (v: string, s = S_TOP): Cell => ({ s, v, t: 'str' });
const num = (v: number | null, s = S_NUM): Cell => ({ s, v, t: 'num' });

function cellXml(c: Cell, ref: string): string {
  if (c.v == null || c.v === '') return c.s ? `<c r="${ref}" s="${c.s}"/>` : '';
  if (c.t === 'num' && typeof c.v === 'number' && Number.isFinite(c.v)) return `<c r="${ref}" s="${c.s}"><v>${c.v}</v></c>`;
  return `<c r="${ref}" s="${c.s}" t="inlineStr"><is><t xml:space="preserve">${esc(String(c.v))}</t></is></c>`;
}

/** Excel serial date (1900 system) of a YYYY-MM-DD string, or null. */
export function excelDate(ymd: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 + 25569;
}

/** Excel serial date-time of an ISO timestamp, in local time, or null. */
export function excelDateTime(iso: string): number | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  const local = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds());
  return Math.round((local / 86400000 + 25569) * 1e6) / 1e6;
}

function fmtWhen(iso: string): string {
  const d = new Date(iso);
  if (!iso || !Number.isFinite(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Natural level order: basements (B2, B1) first, then L1, L2 ... */
export function levelOrder(a: string, b: string): number {
  const key = (s: string): [number, number, string] => {
    const m = /^([A-Za-z]*)\s*0*(\d+)/.exec(s);
    if (!m) return [2, 0, s];
    const pre = m[1].toUpperCase();
    const n = +m[2];
    if (pre === 'B') return [0, -n, s];
    return [1, n, s];
  };
  const ka = key(a);
  const kb = key(b);
  return ka[0] - kb[0] || ka[1] - kb[1] || ka[2].localeCompare(kb[2]);
}

function sheetName(s: string): string {
  return s.replace(/[\[\]:*?/\\]/g, ' ').slice(0, 31).trim() || 'Issues';
}

function fitThumb(w: number, h: number): [number, number] {
  if (!(w > 0) || !(h > 0)) return [THUMB_MAX_W, THUMB_MAX_H];
  const k = Math.min(THUMB_MAX_W / w, THUMB_MAX_H / h);
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

const COLS: { name: string; width: number }[] = [
  { name: 'ID', width: 16 },
  { name: 'Level', width: 7 },
  { name: 'Sheet', width: 12 },
  { name: 'Discipline', width: 10 },
  { name: 'Title', width: 34 },
  { name: 'Status', width: 11 },
  { name: 'Priority', width: 9 },
  { name: 'Category', width: 13 },
  { name: 'Owner', width: 14 },
  { name: 'Due', width: 11 },
  { name: 'Overdue', width: 9 },
  { name: 'Raised', width: 16 },
  { name: 'Raised by', width: 12 },
  { name: 'Type', width: 11 },
  { name: 'Description', width: 40 },
  { name: 'Replies', width: 44 },
  { name: 'Location (X, Y)', width: 14 },
  { name: 'Thumbnail', width: 0 }, // set from the image width
];

export function writeIssuesXlsx(rows: IssueRow[], opts: { project: string; generated: Date; sheetName?: string }): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const name1 = sheetName(opts.sheetName ?? 'Issues');
  const thumbCol = COLS.length - 1;
  const anyThumb = rows.some((r) => r.thumb?.png?.length);
  const thumbW = anyThumb ? Math.max(...rows.map((r) => (r.thumb ? fitThumb(r.thumb.width, r.thumb.height)[0] : 0))) : 0;
  const cols = COLS.map((c, i) => (i === thumbCol ? { ...c, width: anyThumb ? Math.ceil((thumbW + 12) / 7) : 12 } : c));

  // ---- sheet 1: issues
  const xmlRows: string[] = [];
  const header = cols.map((c, i) => cellXml(str(c.name, S_HEADER), colName(i) + 1)).join('');
  xmlRows.push(`<row r="1" ht="20" customHeight="1">${header}</row>`);
  const links: { ref: string; target: string }[] = [];
  const images: { row: number; png: Uint8Array; w: number; h: number }[] = [];
  rows.forEach((r, k) => {
    const rn = k + 2;
    const replies = r.replies.map((p) => `${p.author || 'Unknown'} (${fmtWhen(p.date)}): ${p.text}`).join('\n');
    const loc = Number.isFinite(r.x) && Number.isFinite(r.y) ? `${Math.round(r.x)}, ${Math.round(r.y)}` : '';
    const due = excelDate(r.due);
    const raised = excelDateTime(r.raised);
    const cells: Cell[] = [
      str(r.id, r.link ? S_LINK : S_TOP),
      str(r.level),
      str(r.sheet),
      str(r.discipline),
      str(r.title, S_WRAP),
      str(r.status),
      str(r.priority),
      str(r.category),
      str(r.owner),
      due != null ? num(due, S_DATE) : str(r.due),
      r.overdue ? str('Y', S_OVERDUE) : str('', S_TOP),
      raised != null ? num(raised, S_DATETIME) : str(r.raised),
      str(r.author),
      str(r.markupType),
      str(r.text, S_WRAP),
      str(replies, S_WRAP),
      str(loc),
      str(''),
    ];
    let ht = '';
    if (r.thumb?.png?.length) {
      const [w, h] = fitThumb(r.thumb.width, r.thumb.height);
      images.push({ row: k + 1, png: r.thumb.png, w, h });
      ht = ` ht="${((h + 10) * 0.75).toFixed(2)}" customHeight="1"`;
    }
    xmlRows.push(`<row r="${rn}"${ht}>${cells.map((c, i) => cellXml(c, colName(i) + rn)).join('')}</row>`);
    if (r.link) links.push({ ref: `A${rn}`, target: r.link });
  });
  const lastCol = colName(cols.length - 1);
  const lastRow = Math.max(1, rows.length + 1);
  const colsXml = '<cols>' + cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"/>`).join('') + '</cols>';
  const sheetRels: string[] = [];
  let rid = 1;
  let drawingRid = '';
  if (images.length) {
    drawingRid = `rId${rid++}`;
    sheetRels.push(`<Relationship Id="${drawingRid}" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/>`);
  }
  const linkXml = links.map((l) => {
    const id = `rId${rid++}`;
    sheetRels.push(`<Relationship Id="${id}" Type="${REL}/hyperlink" Target="${esc(l.target)}" TargetMode="External"/>`);
    return `<hyperlink ref="${l.ref}" r:id="${id}"/>`;
  });
  const sheet1 =
    HEAD +
    `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_R}">` +
    '<sheetPr filterMode="0"><pageSetUpPr fitToPage="1"/></sheetPr>' +
    `<dimension ref="A1:${lastCol}${lastRow}"/>` +
    '<sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    colsXml +
    `<sheetData>${xmlRows.join('')}</sheetData>` +
    `<autoFilter ref="A1:${colName(cols.length - 2)}${lastRow}"/>` +
    (linkXml.length ? `<hyperlinks>${linkXml.join('')}</hyperlinks>` : '') +
    '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>' +
    '<pageSetup paperSize="8" orientation="landscape" fitToWidth="1" fitToHeight="0"/>' +
    (drawingRid ? `<drawing r:id="${drawingRid}"/>` : '') +
    '</worksheet>';
  files['xl/worksheets/sheet1.xml'] = strToU8(sheet1);
  if (sheetRels.length) files['xl/worksheets/_rels/sheet1.xml.rels'] = strToU8(HEAD + `<Relationships xmlns="${NS_PKG_REL}">${sheetRels.join('')}</Relationships>`);

  // ---- drawing with the thumbnails
  if (images.length) {
    const drawRels: string[] = [];
    const anchors = images.map((im, i) => {
      const n = i + 1;
      files[`xl/media/image${n}.png`] = im.png;
      drawRels.push(`<Relationship Id="rId${n}" Type="${REL}/image" Target="../media/image${n}.png"/>`);
      return (
        '<xdr:oneCellAnchor>' +
        `<xdr:from><xdr:col>${thumbCol}</xdr:col><xdr:colOff>${4 * EMU}</xdr:colOff><xdr:row>${im.row}</xdr:row><xdr:rowOff>${4 * EMU}</xdr:rowOff></xdr:from>` +
        `<xdr:ext cx="${im.w * EMU}" cy="${im.h * EMU}"/>` +
        '<xdr:pic>' +
        `<xdr:nvPicPr><xdr:cNvPr id="${n + 1}" name="Thumbnail ${n}" descr="${esc(rows[im.row - 1].id)}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
        `<xdr:blipFill><a:blip r:embed="rId${n}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
        `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${im.w * EMU}" cy="${im.h * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>` +
        '</xdr:pic>' +
        '<xdr:clientData/>' +
        '</xdr:oneCellAnchor>'
      );
    });
    files['xl/drawings/drawing1.xml'] = strToU8(
      HEAD +
        '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="' +
        NS_R +
        '">' +
        anchors.join('') +
        '</xdr:wsDr>',
    );
    files['xl/drawings/_rels/drawing1.xml.rels'] = strToU8(HEAD + `<Relationships xmlns="${NS_PKG_REL}">${drawRels.join('')}</Relationships>`);
  }

  // ---- sheet 2: summary
  const statuses = ['Open', 'In progress', 'Closed', 'Rejected'];
  for (const r of rows) if (r.status && !statuses.includes(r.status)) statuses.push(r.status);
  const levels = [...new Set(rows.map((r) => r.level))].sort(levelOrder);
  const sRows: Cell[][] = [];
  const sHeights: Record<number, number> = {};
  sRows.push([str(`${opts.project} – issue summary`, S_TITLE)]);
  sHeights[0] = 20;
  sRows.push([str(`Generated ${fmtWhen(opts.generated.toISOString())} · ${rows.length} issue${rows.length === 1 ? '' : 's'}`)]);
  sRows.push([]);
  sRows.push([str('Level', S_HEADER), ...statuses.map((s) => str(s, S_HEADER)), str('Overdue', S_HEADER), str('Total', S_HEADER)]);
  for (const lv of levels) {
    const of = rows.filter((r) => r.level === lv);
    sRows.push([str(lv), ...statuses.map((s) => num(of.filter((r) => r.status === s).length)), num(of.filter((r) => r.overdue).length), num(of.length)]);
  }
  sRows.push([str('Total', S_HEADER), ...statuses.map((s) => num(rows.filter((r) => r.status === s).length)), num(rows.filter((r) => r.overdue).length), num(rows.length)]);
  sRows.push([]);
  sRows.push([str('Owner', S_HEADER), ...statuses.map((s) => str(s, S_HEADER)), str('Overdue', S_HEADER), str('Total', S_HEADER)]);
  const owners = [...new Set(rows.map((r) => r.owner || ''))].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
  for (const ow of owners) {
    const of = rows.filter((r) => (r.owner || '') === ow);
    sRows.push([str(ow || '(unassigned)'), ...statuses.map((s) => num(of.filter((r) => r.status === s).length)), num(of.filter((r) => r.overdue).length), num(of.length)]);
  }
  const sWidth = statuses.length + 3;
  const sheet2 =
    HEAD +
    `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_R}">` +
    `<dimension ref="A1:${colName(sWidth - 1)}${sRows.length}"/>` +
    '<sheetViews><sheetView workbookViewId="0"/></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    `<cols><col min="1" max="1" width="22" customWidth="1"/><col min="2" max="${sWidth}" width="12" customWidth="1"/></cols>` +
    '<sheetData>' +
    sRows.map((cells, i) => `<row r="${i + 1}"${sHeights[i] ? ` ht="${sHeights[i]}" customHeight="1"` : ''}>${cells.map((c, j) => cellXml(c, colName(j) + (i + 1))).join('')}</row>`).join('') +
    '</sheetData>' +
    '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>' +
    '</worksheet>';
  files['xl/worksheets/sheet2.xml'] = strToU8(sheet2);

  // ---- package
  files['[Content_Types].xml'] = strToU8(
    HEAD +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Default Extension="png" ContentType="image/png"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      (images.length ? '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' : '') +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
      '</Types>',
  );
  files['_rels/.rels'] = strToU8(
    HEAD +
      `<Relationships xmlns="${NS_PKG_REL}">` +
      `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/>` +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      `<Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/>` +
      '</Relationships>',
  );
  const iso = opts.generated.toISOString().replace(/\.\d{3}Z$/, 'Z');
  files['docProps/core.xml'] = strToU8(
    HEAD +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      `<dc:title>${esc(`${opts.project} issue register`)}</dc:title><dc:creator>${APP_TITLE}</dc:creator>` +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified>` +
      '</cp:coreProperties>',
  );
  files['docProps/app.xml'] = strToU8(
    HEAD +
      '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>' + APP_TITLE + '</Application></Properties>',
  );
  files['xl/workbook.xml'] = strToU8(
    HEAD +
      `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_R}">` +
      '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="15000" activeTab="0"/></bookViews>' +
      `<sheets><sheet name="${esc(name1)}" sheetId="1" r:id="rId1"/><sheet name="Summary" sheetId="2" r:id="rId2"/></sheets>` +
      `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${esc(name1.replace(/'/g, "''"))}'!$A$1:$${colName(cols.length - 2)}$${lastRow}</definedName></definedNames>` +
      '</workbook>',
  );
  files['xl/_rels/workbook.xml.rels'] = strToU8(
    HEAD +
      `<Relationships xmlns="${NS_PKG_REL}">` +
      `<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Type="${REL}/worksheet" Target="worksheets/sheet2.xml"/>` +
      `<Relationship Id="rId3" Type="${REL}/styles" Target="styles.xml"/>` +
      '</Relationships>',
  );
  files['xl/styles.xml'] = strToU8(stylesXml());
  void S_DEFAULT;
  // images are already compressed: store them
  const zipped: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  for (const [k, v] of Object.entries(files)) zipped[k] = k.endsWith('.png') ? [v, { level: 0 }] : v;
  return zipSync(zipped, { level: 6 });
}
