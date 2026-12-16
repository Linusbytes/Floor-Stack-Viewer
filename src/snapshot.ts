// One-click snapshot of the view (S): the aligned stack as on screen, with the
// current ghosts, opacity and visible markups, re-rendered at 2–4x rather than
// screen-captured, plus a stamp strip (project, levels, sheets + revisions,
// date/time, user, north arrow, scale bar). To the clipboard (pastes into
// Outlook / Word / PowerPoint), PNG or PDF; Shift+S drags a region first.
// Also renders the location crops of the issue export.
import { APP_TITLE } from './appName.ts';
import * as A from './actions.ts';
import { bbox, type Markup } from './markup/model.ts';
import { MK, mmPerStackPx } from './markup/store.ts';
import { buildPdf, flateImage, type PdfImage } from './pdf.ts';
import type { Renderer } from './renderer.ts';
import { S, emit, flushSettings, isGhost, sheetsAt, toast } from './state.ts';
import { V } from './view3d.ts';

let renderer: Renderer;
let busy = false;

export function bindSnapshot(r: Renderer): void {
  renderer = r;
}

/** pngFloor / pdfFloor: the floor in view only, its ghost floors left out of the picture */
type Kind = 'clip' | 'png' | 'pdf' | 'region' | 'pngFloor' | 'pdfFloor';

const pad2 = (n: number) => String(n).padStart(2, '0');
function stampDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** The stamp text lines, also used for the PDF title. */
export function stampLines(date = new Date()): { title: string; levels: string; sheets: string; meta: string } {
  const st = S.settings;
  const ghosts = S.levels.filter((_, i) => isGhost(i));
  const levels = `${S.levels[S.focus]}` + (ghosts.length ? `  (+ ${ghosts.join(', ')} at ${Math.round(st.ghostOpacity * 100)}%)` : '');
  const shown = [S.focus, ...S.levels.map((_, i) => i).filter((i) => isGhost(i))];
  const sheets = shown
    .flatMap((i) => sheetsAt(i))
    .map((s) => `${s.id} rev ${(s as { rev?: string }).rev || '–'}`)
    .join(', ');
  return {
    title: S.project.name,
    levels,
    sheets,
    meta: `${stampDate(date)}  ·  ${MK.prefs.author || 'EWC'}  ·  ${APP_TITLE}`,
  };
}

/** Draws the stamp strip into ctx at (0, y), width w, height h (device px). */
function drawStrip(ctx: CanvasRenderingContext2D, y: number, w: number, h: number, k: number, imgPxPerStackPx: number): void {
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, y, w, h);
  ctx.fillStyle = '#1d2127';
  ctx.fillRect(0, y, w, Math.max(1, 1.5 * k));
  const L = stampLines();
  const pad = 10 * k;
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#111';
  ctx.font = `bold ${13 * k}px system-ui, Segoe UI, sans-serif`;
  ctx.fillText(`${L.title}  ·  ${L.levels}`, pad, y + pad);
  ctx.font = `${11 * k}px system-ui, Segoe UI, sans-serif`;
  ctx.fillStyle = '#333';
  const maxW = w - 260 * k;
  let sheets = L.sheets;
  while (sheets.length > 10 && ctx.measureText(sheets).width > maxW) sheets = sheets.slice(0, -12) + '…';
  ctx.fillText(sheets, pad, y + pad + 18 * k);
  ctx.fillStyle = '#555';
  ctx.fillText(L.meta, pad, y + pad + 34 * k);

  // north arrow
  const north = ((S.project as { north?: number }).north ?? 0) * (Math.PI / 180);
  const nx = w - 40 * k, ny = y + h / 2;
  ctx.save();
  ctx.translate(nx, ny);
  ctx.rotate(north);
  ctx.beginPath();
  ctx.moveTo(0, -18 * k);
  ctx.lineTo(8 * k, 12 * k);
  ctx.lineTo(0, 6 * k);
  ctx.closePath();
  ctx.fillStyle = '#111';
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(0, -18 * k);
  ctx.lineTo(-8 * k, 12 * k);
  ctx.lineTo(0, 6 * k);
  ctx.closePath();
  ctx.lineWidth = 1.2 * k;
  ctx.strokeStyle = '#111';
  ctx.stroke();
  ctx.font = `bold ${11 * k}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText('N', 0, -19 * k);
  ctx.restore();

  // scale bar: from the focus sheet's scale (or calibration)
  const mmPer = mmPerStackPx(sheetsAt(S.focus)[0]?.id);
  if (mmPer > 0) {
    const pxPerM = (1000 / mmPer) * imgPxPerStackPx; // image px per metre on site
    const max = (150 * k) / pxPerM;
    const p10 = Math.pow(10, Math.floor(Math.log10(max)));
    const len = [5, 2, 1].map((f) => f * p10).find((v) => v <= max) ?? p10;
    const bw = len * pxPerM;
    const bx = w - 80 * k - bw, by = y + h / 2 + 4 * k;
    ctx.fillStyle = '#111';
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = i % 2 ? '#fff' : '#111';
      ctx.fillRect(bx + (bw / 4) * i, by, bw / 4, 5 * k);
    }
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 1 * k;
    ctx.strokeRect(bx, by, bw, 5 * k);
    ctx.fillStyle = '#111';
    ctx.font = `${10 * k}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('0', bx, by - 2 * k);
    ctx.fillText(len >= 1 ? `${len} m` : `${Math.round(len * 1000)} mm`, bx + bw, by - 2 * k);
  }
  ctx.restore();
}

/** Renders the current view at `boost` and returns it with the stamp strip, optionally cropped to a region (CSS px). */
async function compose(boost: number, region: [number, number, number, number] | null, strip = true): Promise<HTMLCanvasElement> {
  // selection handles and hover outlines are working marks, not part of the picture
  const keepSel = MK.selected, keepHover = MK.hover;
  MK.selected = [];
  MK.hover = null;
  let shot: HTMLCanvasElement, got: number;
  try {
    ({ canvas: shot, boost: got } = await renderer.snapshot(boost, 2500));
  } finally {
    MK.selected = keepSel;
    MK.hover = keepHover;
  }
  const dpr = shot.width / Math.max(1, renderer.width);
  let sx = 0, sy = 0, sw = shot.width, sh = shot.height;
  if (region) {
    sx = Math.round(region[0] * dpr);
    sy = Math.round(region[1] * dpr);
    sw = Math.max(1, Math.round((region[2] - region[0]) * dpr));
    sh = Math.max(1, Math.round((region[3] - region[1]) * dpr));
  }
  const k = Math.max(1, (sw / 1200) * 1.0, dpr * 0.75);
  const stripH = strip ? Math.round(60 * k) : 0;
  const out = document.createElement('canvas');
  out.width = sw;
  out.height = sh + stripH;
  const ctx = out.getContext('2d')!;
  ctx.drawImage(shot, sx, sy, sw, sh, 0, 0, sw, sh);
  shot.width = shot.height = 0;
  if (strip) drawStrip(ctx, sh, sw, stripH, k, S.view.zoom * dpr);
  void got;
  return out;
}

function blobOf(c: HTMLCanvasElement, type = 'image/png', q?: number): Promise<Blob> {
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('encode failed'))), type, q));
}

const fileBase = () => `${S.project.name} ${S.levels[S.focus]} ${stampDate(new Date()).replace(/[: ]/g, '')}`.replace(/[\\/:*?"<>|]/g, '_');

export async function snapshot(kind: Kind, region: [number, number, number, number] | null = null): Promise<void> {
  if (kind === 'region') {
    pickRegion((r) => void snapshot('clip', r));
    return;
  }
  if (kind === 'pngFloor' || kind === 'pdfFloor') {
    // ghosts off for the capture only (the stamp then names just this floor and its sheets), then as before
    if (busy) return;
    const st = S.settings;
    const was = st.ghostsOn;
    st.ghostsOn = false;
    try {
      await snapshot(kind === 'pngFloor' ? 'png' : 'pdf', region);
    } finally {
      st.ghostsOn = was;
      emit('render');
    }
    return;
  }
  if (busy) return;
  busy = true;
  const t0 = performance.now();
  try {
    // clipboard: fast (2x); files: finer (up to 3x)
    const boost = kind === 'clip' ? 2 : 3;
    // the clipboard write must start inside the user gesture: hand it a promise of the blob
    if (kind === 'clip') {
      const canvasP = compose(boost, region);
      const blobP = canvasP.then((c) => blobOf(c));
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobP })]);
        const c = await canvasP;
        toast(`View copied (${c.width}×${c.height}, ${Math.round(performance.now() - t0)} ms) – paste with Ctrl+V`);
      } catch {
        // clipboard refused (permissions / insecure origin): save a PNG instead
        await A.saveFile(`${fileBase()}.png`, await blobP, 'image/png');
      }
      return;
    }
    const c = await compose(boost, region);
    if (kind === 'png') await A.saveFile(`${fileBase()}.png`, await blobOf(c), 'image/png');
    else {
      const ctx = c.getContext('2d')!;
      let image: PdfImage = flateImage(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height, 4, 4);
      if (image.data.length > 12 * 1024 * 1024) {
        const b = await blobOf(c, 'image/jpeg', 0.92);
        image = { width: c.width, height: c.height, filter: 'DCTDecode', data: new Uint8Array(await b.arrayBuffer()) };
      }
      const L = stampLines();
      const bytes = buildPdf({ image, footer: `${L.title} · ${L.levels} · ${L.meta}`, title: `${L.title} ${S.levels[S.focus]}` });
      await A.saveFile(`${fileBase()}.pdf`, bytes as BlobPart, 'application/pdf');
    }
    c.width = c.height = 0;
  } catch (err: any) {
    toast(`Snapshot failed: ${err?.message ?? err}`);
  } finally {
    busy = false;
  }
}

/** Drag a rectangle on the plan, then call back with it (CSS px). Esc cancels. */
function pickRegion(done: (r: [number, number, number, number]) => void): void {
  const canvas = renderer.canvas;
  const stage = canvas.parentElement!;
  const veil = document.createElement('div');
  veil.className = 'snap-veil';
  const box = document.createElement('div');
  box.className = 'snap-box';
  veil.append(box);
  stage.append(veil);
  toast('Drag the region to copy · Esc cancels');
  let a: [number, number] | null = null;
  const pos = (e: PointerEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [Math.max(0, Math.min(r.width, e.clientX - r.left)), Math.max(0, Math.min(r.height, e.clientY - r.top))];
  };
  const end = () => {
    veil.remove();
    window.removeEventListener('keydown', key, true);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      end();
    }
  };
  window.addEventListener('keydown', key, true);
  veil.addEventListener('pointerdown', (e) => {
    veil.setPointerCapture(e.pointerId);
    a = pos(e);
  });
  veil.addEventListener('pointermove', (e) => {
    if (!a) return;
    const b = pos(e);
    Object.assign(box.style, { left: `${Math.min(a[0], b[0]) + canvas.offsetLeft}px`, top: `${Math.min(a[1], b[1]) + canvas.offsetTop}px`, width: `${Math.abs(b[0] - a[0])}px`, height: `${Math.abs(b[1] - a[1])}px`, display: 'block' });
  });
  veil.addEventListener('pointerup', (e) => {
    if (!a) return;
    const b = pos(e);
    end();
    if (Math.abs(b[0] - a[0]) < 8 || Math.abs(b[1] - a[1]) < 8) return;
    done([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]);
  });
}

let captures = Promise.resolve();

/** Serialise issue crops. Each one uses the issue's own floor and drawing. */
export function captureMarkup(m: Markup, maxPx: number) {
  const next = captures.then(() => captureOne(m, maxPx));
  captures = next.then(() => {}, () => {});
  return next;
}

async function captureOne(m: Markup, maxPx: number) {
  const li = S.levels.indexOf(m.level);
  const sheet = S.project.sheets.find((s) => s.id === m.sheet);
  if (li < 0 || (m.sheet && (!sheet || sheet.level !== m.level))) return null;
  const keep = {
    view: S.view, focus: S.focus, focusPos: S.focusPos, anim: S.anim, mode: S.mode, settings: S.settings,
    sel: MK.selected, flash: MK.flash, three: V.on,
  };
  flushSettings();
  S.capturingIssue = true;
  try {
    const st = keep.settings;
    S.settings = {
      ...st, diff: false, lens: 'off', ghostsOn: false, pickedLevels: null,
      activeSets: sheet ? [sheet.set] : st.activeSets,
      setOpacity: sheet ? { ...st.setOpacity, [sheet.set]: 1 } : st.setOpacity,
      levels: { ...st.levels, [m.level]: { ...st.levels[m.level], visible: true, opacity: 1 } },
    };
    S.mode = 'view';
    V.on = false;
    S.focus = S.focusPos = li;
    S.anim = null;
    const b = bbox(m);
    if (m.type === 'note') {
      b[2] = b[0] + 30;
      b[3] = b[1] + 30;
    }
    const W = renderer.width, H = renderer.height;
    const bw = Math.max(b[2] - b[0], 200), bh = Math.max(b[3] - b[1], 150);
    // the markup in the middle third, with context around it
    const z = Math.min(A.MAX_ZOOM, Math.min((W * 0.4) / bw, (H * 0.4) / bh));
    S.view = { zoom: z, x: W / 2 - ((b[0] + b[2]) / 2) * z, y: H / 2 - ((b[1] + b[3]) / 2) * z };
    MK.selected = [];
    MK.flash = null;
    const cw = Math.min(W, (bw * z) / 0.4), ch = Math.min(H, (bh * z) / 0.4);
    const region: [number, number, number, number] = [(W - cw) / 2, (H - ch) / 2, (W + cw) / 2, (H + ch) / 2];
    const boost = Math.max(1, Math.min(2, maxPx / cw));
    const c = await compose(boost, region, false);
    // highlight ring around the markup
    const ctx = c.getContext('2d')!;
    const k = c.width / cw;
    const p0 = [(b[0] * z + S.view.x - region[0]) * k, (b[1] * z + S.view.y - region[1]) * k];
    const p1 = [(b[2] * z + S.view.x - region[0]) * k, (b[3] * z + S.view.y - region[1]) * k];
    ctx.strokeStyle = 'rgba(255, 146, 43, 0.9)';
    ctx.lineWidth = 3 * k;
    ctx.setLineDash([8 * k, 5 * k]);
    ctx.strokeRect(p0[0] - 10 * k, p0[1] - 10 * k, p1[0] - p0[0] + 20 * k, p1[1] - p0[1] + 20 * k);
    let out = c;
    if (c.width > maxPx) {
      out = document.createElement('canvas');
      out.width = maxPx;
      out.height = Math.round((c.height * maxPx) / c.width);
      const o = out.getContext('2d')!;
      o.imageSmoothingQuality = 'high';
      o.drawImage(c, 0, 0, out.width, out.height);
      c.width = c.height = 0;
    }
    const png = new Uint8Array(await (await blobOf(out)).arrayBuffer());
    const jpeg = new Uint8Array(await (await blobOf(out, 'image/jpeg', 0.88)).arrayBuffer());
    const res = { png, jpeg, width: out.width, height: out.height };
    out.width = out.height = 0;
    return res;
  } catch (err) {
    console.warn('capture failed', err);
    return null;
  } finally {
    S.view = keep.view;
    S.focus = keep.focus;
    S.focusPos = keep.focusPos;
    S.anim = keep.anim;
    S.settings = keep.settings;
    S.mode = keep.mode;
    V.on = keep.three;
    S.capturingIssue = false;
    MK.selected = keep.sel;
    MK.flash = keep.flash;
    emit('render', 'status', 'rail');
  }
}
