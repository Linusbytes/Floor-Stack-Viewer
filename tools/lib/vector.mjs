// Vector linework and text extractor for CAD PDF pages using pdfjs-dist.
// Coordinates are returned in PDF points (1/72 in) with origin at top-left, Y down,
// matching page.getViewport({ scale: 1 }).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { OPS, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const pdfjsDir = path.join(root, 'node_modules', 'pdfjs-dist');
const asDirUrl = (p) => pathToFileURL(p).href + '/';

function mul(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

const xform = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

function hexByte(v) {
  return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
}

function rgbToHex(args) {
  if (!args || !args.length) return '#000000';
  if (typeof args[0] === 'string' && args[0].startsWith('#')) return args[0].toLowerCase();
  const arr = ArrayBuffer.isView(args[0]) || Array.isArray(args[0]) ? args[0] : args;
  let [r, g, b] = [Number(arr[0] ?? 0), Number(arr[1] ?? 0), Number(arr[2] ?? 0)];
  if (r <= 1 && g <= 1 && b <= 1 && (!Number.isInteger(r) || !Number.isInteger(g) || !Number.isInteger(b))) {
    r *= 255;
    g *= 255;
    b *= 255;
  }
  return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`;
}

function cmykToHex(args) {
  const [c, m, y, k] = [Number(args[0] ?? 0), Number(args[1] ?? 0), Number(args[2] ?? 0), Number(args[3] ?? 0)];
  return `#${hexByte(255 * (1 - c) * (1 - k))}${hexByte(255 * (1 - m) * (1 - k))}${hexByte(255 * (1 - y) * (1 - k))}`;
}

export async function openPdf(file) {
  let target = file;
  if (!fs.existsSync(target)) {
    const fallback = path.join(root, 'public', 'project', 'pdf', path.basename(file));
    if (fs.existsSync(fallback)) target = fallback;
  }
  const data = new Uint8Array(fs.readFileSync(target));
  return getDocument({
    data,
    verbosity: 0,
    standardFontDataUrl: asDirUrl(path.join(pdfjsDir, 'standard_fonts')),
    cMapUrl: asDirUrl(path.join(pdfjsDir, 'cmaps')),
    cMapPacked: true,
  }).promise;
}

const STROKE_OPS = new Set(
  [OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].filter(
    (v) => typeof v === 'number',
  ),
);
const CLEAR_OPS = new Set([OPS.fill, OPS.eoFill, OPS.endPath].filter((v) => typeof v === 'number'));

export async function readPage(doc, pageNumber = 1, { withText = false } = {}) {
  const page = await doc.getPage(pageNumber);
  const vp = page.getViewport({ scale: 1 });
  const ops = await page.getOperatorList();

  let ctm = [...vp.transform];
  const stack = [];
  let strokeColor = '#000000';

  const colors = [];
  const colorMap = new Map();
  const colorOf = (hex) => {
    let idx = colorMap.get(hex);
    if (idx === undefined) {
      idx = colors.length;
      colors.push(hex);
      colorMap.set(hex, idx);
    }
    return idx;
  };

  const segList = [];
  const idxList = [];
  let pending = [];
  let sx = 0,
    sy = 0,
    cx = 0,
    cy = 0,
    hasSub = false;

  const move = (x, y) => {
    sx = cx = x;
    sy = cy = y;
    hasSub = true;
  };
  const line = (x, y) => {
    if (!hasSub) {
      move(x, y);
      return;
    }
    const [x1, y1] = xform(ctm, cx, cy);
    const [x2, y2] = xform(ctm, x, y);
    if (x1 !== x2 || y1 !== y2) pending.push(x1, y1, x2, y2);
    cx = x;
    cy = y;
  };
  const close = () => {
    if (hasSub && (cx !== sx || cy !== sy)) line(sx, sy);
  };
  const rect = (x, y, w, h) => {
    move(x, y);
    line(x + w, y);
    line(x + w, y + h);
    line(x, y + h);
    close();
  };
  const flushStroke = () => {
    if (pending.length) {
      const ci = colorOf(strokeColor);
      for (let i = 0; i < pending.length; i += 4) {
        segList.push(pending[i], pending[i + 1], pending[i + 2], pending[i + 3]);
        idxList.push(ci);
      }
      pending = [];
    }
    hasSub = false;
  };
  const clearPath = () => {
    pending = [];
    hasSub = false;
  };

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const a = ops.argsArray[i];
    if (fn === OPS.save) {
      stack.push({ ctm: [...ctm], strokeColor });
    } else if (fn === OPS.restore) {
      const prev = stack.pop();
      if (prev) {
        ctm = prev.ctm;
        strokeColor = prev.strokeColor;
      }
    } else if (fn === OPS.transform) {
      ctm = mul(ctm, a);
    } else if (fn === OPS.setStrokeRGBColor) {
      strokeColor = rgbToHex(a);
    } else if (fn === OPS.setStrokeGray) {
      const g = hexByte(Number(a[0] ?? 0) * 255);
      strokeColor = `#${g}${g}${g}`;
    } else if (fn === OPS.setStrokeCMYKColor) {
      strokeColor = cmykToHex(a);
    } else if (fn === OPS.moveTo) {
      move(a[0], a[1]);
    } else if (fn === OPS.lineTo) {
      line(a[0], a[1]);
    } else if (fn === OPS.rectangle) {
      rect(a[0], a[1], a[2], a[3]);
    } else if (fn === OPS.closePath) {
      close();
    } else if (fn === OPS.constructPath) {
      if (Array.isArray(a[0])) {
        // pdfjs-dist v4: [opsArray, coordsArray, minMax]
        const subOps = a[0];
        const coords = a[1];
        let p = 0;
        for (let k = 0; k < subOps.length; k++) {
          const op = subOps[k];
          if (op === OPS.moveTo) {
            move(coords[p++], coords[p++]);
          } else if (op === OPS.lineTo) {
            line(coords[p++], coords[p++]);
          } else if (op === OPS.rectangle) {
            rect(coords[p++], coords[p++], coords[p++], coords[p++]);
          } else if (op === OPS.curveTo) {
            p += 4;
            cx = coords[p++];
            cy = coords[p++];
          } else if (op === OPS.curveTo2 || op === OPS.curveTo3) {
            p += 2;
            cx = coords[p++];
            cy = coords[p++];
          } else if (op === OPS.closePath) {
            close();
          }
        }
      } else if (typeof a[0] === 'number' && a[1]?.[0]) {
        // pdfjs-dist v5: [drawOp, [Float32Array], minMax]
        const drawOp = a[0];
        const buf = a[1][0];
        for (let p = 0; p < buf.length; ) {
          const cmd = buf[p++];
          if (cmd === 0) move(buf[p++], buf[p++]);
          else if (cmd === 1) line(buf[p++], buf[p++]);
          else if (cmd === 2) {
            p += 4;
            cx = buf[p++];
            cy = buf[p++];
          } else if (cmd === 3) close();
          else break;
        }
        if (STROKE_OPS.has(drawOp)) {
          if (drawOp === OPS.closeStroke || drawOp === OPS.closeFillStroke || drawOp === OPS.closeEOFillStroke) close();
          flushStroke();
        } else {
          clearPath();
        }
      }
    } else if (STROKE_OPS.has(fn)) {
      if (fn === OPS.closeStroke || fn === OPS.closeFillStroke || fn === OPS.closeEOFillStroke) close();
      flushStroke();
    } else if (CLEAR_OPS.has(fn)) {
      clearPath();
    }
  }

  let texts = [];
  if (withText) {
    const tc = await page.getTextContent();
    texts = tc.items
      .filter((it) => typeof it.str === 'string' && it.str.trim())
      .map((it) => {
        const [x, y] = it.transform ? xform(vp.transform, it.transform[4], it.transform[5]) : [0, 0];
        return { str: it.str.trim(), x, y };
      });
  }
  page.cleanup();
  return {
    width: vp.width,
    height: vp.height,
    segs: new Float64Array(segList),
    colors,
    colorIdx: new Uint32Array(idxList),
    texts,
  };
}
