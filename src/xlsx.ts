import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

const escapeXml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

const unescapeXml = (s: string) =>
  s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

export function colName(col: number): string {
  let s = '';
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  }
  return s;
}

export function colIndex(ref: string): number {
  let col = 0;
  for (const ch of ref) {
    const code = ch.charCodeAt(0);
    if (code < 65 || code > 90) break;
    col = col * 26 + (code - 64);
  }
  return col - 1;
}

function isNum(v: string): boolean {
  return /^-?(0|[1-9]\d*)(\.\d+)?$/.test(v) && v.replace(/[-.]/g, '').length <= 15 && String(Number(v)) === v;
}

export function writeXlsx(rows: string[][], sheetName = 'Register'): Uint8Array {
  const sheetRows = rows
    .map((row, r) => {
      const cells = row
        .map((val, c) => {
          if (val === '') return '';
          const ref = colName(c) + (r + 1);
          return r > 0 && isNum(val)
            ? `<c r="${ref}"><v>${val}</v></c>`
            : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(val)}</t></is></c>`;
        })
        .join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');

  const xmlHead = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  return zipSync(
    {
      '[Content_Types].xml': strToU8(
        xmlHead +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
          '</Types>',
      ),
      '_rels/.rels': strToU8(
        xmlHead +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          '</Relationships>',
      ),
      'xl/workbook.xml': strToU8(
        `${xmlHead}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        xmlHead +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
          '</Relationships>',
      ),
      'xl/worksheets/sheet1.xml': strToU8(
        `${xmlHead}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
      ),
    },
    { level: 6 },
  );
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
  return m ? unescapeXml(m[1]) : undefined;
}

function textRuns(xml: string): string {
  let out = '';
  const re = /<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out += unescapeXml(m[1] ?? '');
  return out;
}

export function readXlsx(bytes: Uint8Array): string[][] {
  const files = unzipSync(bytes);
  const text = (p: string) => (files[p] ? strFromU8(files[p]) : undefined);
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const wb = text('xl/workbook.xml');
  const rels = text('xl/_rels/workbook.xml.rels');
  if (wb && rels) {
    const sh = /<sheet\b[^>]*>/.exec(wb);
    const rid = sh && attr(sh[0], 'r:id');
    if (rid) {
      for (const rel of rels.matchAll(/<Relationship\b[^>]*>/g)) {
        if (attr(rel[0], 'Id') === rid) {
          const target = attr(rel[0], 'Target');
          if (target) sheetPath = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
        }
      }
    }
  }
  const sheetXml = text(sheetPath);
  if (!sheetXml) throw new Error('No worksheet found in this XLSX file');

  const shared: string[] = [];
  const sst = text('xl/sharedStrings.xml');
  if (sst) {
    for (const si of sst.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)) {
      shared.push(textRuns((si[1] ?? '').replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')));
    }
  }

  const rows: string[][] = [];
  let maxCols = 0;
  let nextRow = 0;
  for (const rm of sheetXml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rAttr = attr(rm[1], 'r');
    const rIdx = rAttr ? parseInt(rAttr, 10) - 1 : nextRow;
    nextRow = rIdx + 1;
    const row: string[] = [];
    let nextCol = 0;
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const cRef = attr(cm[1], 'r');
      const cIdx = cRef ? colIndex(cRef) : nextCol;
      nextCol = cIdx + 1;
      const t = attr(cm[1], 't');
      const inner = cm[2] ?? '';
      const vm = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
      let val = '';
      if (t === 'inlineStr') val = textRuns(inner);
      else if (vm) {
        const raw = unescapeXml(vm[1]);
        val =
          t === 's'
            ? (shared[parseInt(raw, 10)] ?? '')
            : t === 'b'
              ? raw === '1'
                ? 'TRUE'
                : 'FALSE'
              : t === 'str' || t === 'e'
                ? raw
                : Number.isFinite(Number(raw)) && raw.trim() !== ''
                  ? String(Number(raw))
                  : raw;
      }
      while (row.length < cIdx) row.push('');
      row[cIdx] = val;
    }
    while (rows.length < rIdx) rows.push([]);
    rows[rIdx] = row;
    maxCols = Math.max(maxCols, row.length);
  }
  return rows
    .filter((r) => r.some((c) => c !== ''))
    .map((r) => {
      while (r.length < maxCols) r.push('');
      return r;
    });
}
