import { APP_TITLE } from './appName.ts';
import { zlibSync } from 'fflate';

export const A3_LANDSCAPE: [number, number] = [1190.55, 841.89];

export interface PdfImage {
  width: number;
  height: number;
  filter: 'FlateDecode' | 'DCTDecode';
  data: Uint8Array;
}

export interface PdfOptions {
  image: PdfImage;
  footer: string;
  title?: string;
  date?: Date;
  page?: [number, number];
  margin?: number;
  fontSize?: number;
}

/** Compress an RGB/RGBA pixel buffer with PNG Up predictor (Predictor 15) and zlib. */
export function flateImage(pixels: Uint8Array | Uint8ClampedArray, width: number, height: number, stride = 4, level = 6): PdfImage {
  if (pixels.length < width * height * stride) throw new Error('pixel buffer is smaller than width x height');
  const rowBytes = width * 3 + 1;
  const raw = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    let o = y * rowBytes;
    raw[o++] = 2; // PNG Up filter
    let p = y * width * stride;
    let up = p - width * stride;
    for (let x = 0; x < width; x++, p += stride, up += stride) {
      if (y === 0) {
        raw[o++] = pixels[p];
        raw[o++] = pixels[p + 1];
        raw[o++] = pixels[p + 2];
      } else {
        raw[o++] = pixels[p] - pixels[up];
        raw[o++] = pixels[p + 1] - pixels[up + 1];
        raw[o++] = pixels[p + 2] - pixels[up + 2];
      }
    }
  }
  return { width, height, filter: 'FlateDecode', data: zlibSync(raw, { level: level as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 }) };
}

export function fitInBox(iw: number, ih: number, bx: number, by: number, bw: number, bh: number): [number, number, number, number] {
  const k = Math.min(bw / iw, bh / ih);
  const w = iw * k;
  const h = ih * k;
  return [bx + (bw - w) / 2, by + (bh - h) / 2, w, h];
}

const WIN_ANSI: Record<string, number> = {
  '€': 128, '‚': 130, 'ƒ': 131, '„': 132, '…': 133, '†': 134, '‡': 135, 'ˆ': 136,
  '‰': 137, 'Š': 138, '‹': 139, 'Œ': 140, 'Ž': 142, '‘': 145, '’': 146, '“': 147,
  '”': 148, '•': 149, '–': 150, '—': 151, '˜': 152, '™': 153, 'š': 154, '›': 155,
  'œ': 156, 'ž': 158, 'Ÿ': 159,
};

export function pdfText(s: string): string {
  let out = '(';
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    const b = WIN_ANSI[ch] ?? ((cp >= 32 && cp < 127) || (cp >= 160 && cp <= 255) ? cp : cp === 9 || cp === 10 || cp === 13 ? 32 : 63);
    if (b === 40 || b === 41 || b === 92) out += '\\';
    out += String.fromCharCode(b);
  }
  return out + ')';
}

export function pdfUtf16(s: string): string {
  let out = '<FEFF';
  for (let i = 0; i < s.length; i++) out += s.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return out + '>';
}

export function pdfDate(d: Date): string {
  const p = (n: number, len = 2) => String(n).padStart(len, '0');
  return `(D:${p(d.getFullYear(), 4)}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())})`;
}

const fmt = (v: number) => String(Number(v.toFixed(3)));

export function truncateFooter(s: string, fontSize: number, maxWidth: number): string {
  const maxChars = Math.floor(maxWidth / (fontSize * 0.52));
  return s.length <= maxChars ? s : s.slice(0, Math.max(0, maxChars - 3)) + '...';
}

export function buildPdf(opts: PdfOptions): Uint8Array {
  const [pw, ph] = opts.page ?? A3_LANDSCAPE;
  const margin = opts.margin ?? 24;
  const fontSize = opts.fontSize ?? 8;
  const footH = fontSize + 8;
  const [ix, iy, iw, ih] = fitInBox(opts.image.width, opts.image.height, margin, margin + footH, pw - 2 * margin, ph - 2 * margin - footH);
  const foot = truncateFooter(opts.footer.replace(/\s+/g, ' ').trim(), fontSize, pw - 2 * margin);
  const content =
    `q ${fmt(iw)} 0 0 ${fmt(ih)} ${fmt(ix)} ${fmt(iy)} cm /Im0 Do Q\n` +
    `0.55 G 0.5 w ${fmt(ix)} ${fmt(iy)} ${fmt(iw)} ${fmt(ih)} re S\n` +
    `BT /F1 ${fmt(fontSize)} Tf 0.2 g ${fmt(margin)} ${fmt(margin + 2)} Td ${pdfText(foot)} Tj ET\n`;

  const img = opts.image;
  const imgDict =
    `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 ` +
    (img.filter === 'FlateDecode'
      ? `/Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns ${img.width} >> `
      : '/Filter /DCTDecode ') +
    `/Length ${img.data.length} >>`;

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
  const obj = (id: number, dict: string, stream?: string | Uint8Array) => {
    offsets[id] = offset;
    push(`${id} 0 obj\n${dict}\n`);
    if (stream != null) {
      push('stream\n');
      push(stream);
      push('\nendstream\n');
    }
    push('endobj\n');
  };

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(pw)} ${fmt(ph)}] /Resources << /XObject << /Im0 5 0 R >> /Font << /F1 6 0 R >> >> /Contents 4 0 R >>`);
  obj(4, `<< /Length ${content.length} >>`, content);
  obj(5, imgDict, img.data);
  obj(6, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  obj(7, `<< /Title ${pdfUtf16(opts.title ?? '')} /Producer (${APP_TITLE}) /CreationDate ${pdfDate(opts.date ?? new Date())} >>`);

  const xrefPos = offset;
  const count = offsets.length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let i = 1; i < count; i++) push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

  const out = new Uint8Array(offset);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}
