// Sharp pass: beyond the resolution of the tile pyramid, the visible part of a
// sheet is re-rendered from its PDF (vector) at exactly the screen resolution,
// once the view has stopped moving. The tiles stay on screen until the sharp
// patch is ready, so there is never a blank or a wait.
//
// pdf.js parses each PDF in its own worker thread and paints in short slices
// between frames, so the interface stays responsive; up to three sheets are
// re-rendered at a time. A parsed page is kept, so after the first time a sheet
// sharpens in a fraction of a second.
import type { Mat } from './affine.ts';
import { MEM_FLOOR, type GLSheets } from './glsheets.ts';
import { thinLines } from './lineWeights.ts';
import { pdfDoc, sheetPdfUrl } from './pdfdocs.ts';
import type { SheetInfo } from './types.ts';

export interface SharpWant {
  sheet: SheetInfo;
  /** sheet px -> device px for the current view */
  m: Mat;
  /**
   * Re-render from the PDF at any zoom, not only beyond the tiles' resolution (the focus floor). Tiles shrunk
   * below their resolution lose the thin lines to grey; a vector render keeps every line a crisp, dark pixel.
   */
  always?: boolean;
}

interface Job {
  id: number;
  sheet: SheetInfo;
  m: Mat;
  cancelled: boolean;
  task: { cancel(): void } | null;
  /** rendered with line weights off: strokes this many device px wide (0 = as in the PDF) */
  hair: number;
}

/** Options of a request (snapshots): no margin, a larger patch, thicker hairlines for the higher resolution. */
export interface SharpOpts {
  margin?: number;
  maxPx?: number;
  hair?: number;
}

/** Below this scale no patch is made; with line weights off the sheets are re-drawn at every zoom. */
const sharpFrom = (): number => (thinLines() ? 0 : SHARP_FROM);

/**
 * Makes every stroke of a pdf.js render a hairline of `hair` device px: the width is set just
 * before each stroke from the transform in force, so it holds whatever pdf.js scales by.
 */
function hairlines(ctx: CanvasRenderingContext2D, hair: number): void {
  const proto = CanvasRenderingContext2D.prototype;
  const width = (c: CanvasRenderingContext2D) => {
    const t = c.getTransform();
    const s = Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) || 1;
    return hair / s;
  };
  const wrap = <A extends unknown[]>(fn: (this: CanvasRenderingContext2D, ...a: A) => void) =>
    function (this: CanvasRenderingContext2D, ...a: A): void {
      const lw = this.lineWidth;
      this.lineWidth = width(this);
      fn.apply(this, a);
      this.lineWidth = lw;
    };
  ctx.stroke = wrap(proto.stroke as (this: CanvasRenderingContext2D, ...a: unknown[]) => void) as CanvasRenderingContext2D['stroke'];
  ctx.strokeRect = wrap(proto.strokeRect);
  ctx.strokeText = wrap(proto.strokeText as (this: CanvasRenderingContext2D, ...a: unknown[]) => void) as CanvasRenderingContext2D['strokeText'];
}

interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
  scale: number;
  pw: number;
  ph: number;
  /** on the device pixel grid (see region()) */
  grid: boolean;
}

/** Margin rendered around the viewport (fraction of its size) so small pans stay sharp. */
const MARGIN = 0.3;
/** ... for the focus floor */
const MARGIN_WIDE = 0.6;
/** Above this many device px per sheet px the tiles are being enlarged and a patch is worth making. */
export const SHARP_FROM = 1.02;
const PATCH_BUDGET = 220e6; // bytes of patch textures kept
const MAX_PATCH_PX = 14e6; // pixels in one patch
const CONCURRENT = 2;

export class SharpPass {
  /** sheets being re-rendered or waiting to be, for the status readout */
  busy = 0;
  /** render times of the finished patches, newest last (for the performance readout) */
  log: string[] = [];
  private gl: GLSheets;
  private base: string;
  private dpi: number;
  private onReady: () => void;
  private queue: SharpWant[] = [];
  private jobs = new Map<number, Job>();
  private seq = 0;
  private W = 1;
  private H = 1;
  private failed = new Set<string>();
  private opts: SharpOpts = {};

  constructor(gl: GLSheets, base: string, dpi: number, onReady: () => void) {
    this.gl = gl;
    this.base = new URL(base, location.href).href;
    this.dpi = dpi;
    this.onReady = onReady;
  }

  /**
   * Says which sheets should be sharp for the settled view, most important first.
   * Anything queued or running for an older view is dropped.
   */
  want(list: SharpWant[], W: number, H: number, opts: SharpOpts = {}): void {
    this.W = W;
    this.H = H;
    this.opts = opts;
    const usable = list.filter((w) => {
      if (!w.sheet.pdf || this.failed.has(w.sheet.id) || !(w.always || Math.hypot(w.m[0], w.m[1]) > sharpFrom())) return false;
      const reg = this.region(w.sheet, w.m, w.always);
      return !!reg && !this.gl.exactPatch(w.sheet, w.m, reg.scale);
    });
    this.gl.trimPatches(new Set(list.map((w) => w.sheet.id)), PATCH_BUDGET);
    for (const job of [...this.jobs.values()]) if (!job.cancelled && !usable.some((w) => w.sheet.id === job.sheet.id && same(w.m, job.m))) this.drop(job);
    this.queue = usable.filter((w) => ![...this.jobs.values()].some((j) => !j.cancelled && j.sheet.id === w.sheet.id));
    this.pump();
  }

  /** The view moved: stop working for the old one. */
  cancel(): void {
    this.queue = [];
    for (const job of [...this.jobs.values()]) this.drop(job);
    this.busy = 0;
  }

  /** Line weights were switched: everything rendered so far is the wrong kind. */
  reset(): void {
    this.cancel();
    this.gl.dropAllPatches();
    this.failed.clear();
  }

  /** A sheet's file was replaced or removed: what was rendered of it is void. */
  forget(sheetId: string): void {
    for (const job of [...this.jobs.values()]) if (job.sheet.id === sheetId) this.drop(job);
    this.queue = this.queue.filter((w) => w.sheet.id !== sheetId);
    this.failed.delete(sheetId);
    this.gl.dropPatch(sheetId);
  }

  private drop(job: Job): void {
    job.cancelled = true;
    job.task?.cancel();
    this.jobs.delete(job.id);
  }

  private region(sheet: SheetInfo, m: Mat, always = false): Region | null {
    const scale0 = Math.hypot(m[0], m[1]);
    // visible part of the sheet (the view is a similarity; with rotation the bounding box is used)
    const inv = 1 / (m[0] * m[3] - m[1] * m[2]);
    const toSheet = (x: number, y: number): [number, number] => [
      (m[3] * (x - m[4]) - m[2] * (y - m[5])) * inv,
      (-m[1] * (x - m[4]) + m[0] * (y - m[5])) * inv,
    ];
    const cs = [toSheet(0, 0), toSheet(this.W, 0), toSheet(0, this.H), toSheet(this.W, this.H)];
    let x0 = Math.min(...cs.map((c) => c[0])), x1 = Math.max(...cs.map((c) => c[0]));
    let y0 = Math.min(...cs.map((c) => c[1])), y1 = Math.max(...cs.map((c) => c[1]));
    // what is around the view is rendered too, so a pan stays sharp; for the focus floor more of it. Rendering
    // time hardly grows with the area (pdf.js walks the whole page either way); the margin shrinks, never the
    // resolution, to fit maxPx (a patch below screen resolution would not be shown at all).
    let margin = this.opts.margin ?? (always ? MARGIN_WIDE : MARGIN);
    {
      const full = (x1 - x0) * (y1 - y0) * scale0 * scale0;
      const fit = (Math.sqrt(((this.opts.maxPx ?? MAX_PATCH_PX) * this.gl.memScale) / Math.max(1, full)) - 1) / 2;
      margin = Math.max(0, Math.min(margin, fit));
    }
    const mx = (x1 - x0) * margin, my = (y1 - y0) * margin;
    x0 = Math.max(0, Math.floor(x0 - mx));
    y0 = Math.max(0, Math.floor(y0 - my));
    x1 = Math.min(sheet.width, Math.ceil(x1 + mx));
    y1 = Math.min(sheet.height, Math.ceil(y1 + my));
    if (x1 <= x0 || y1 <= y0) return null;
    // resolution: that of the screen, less only if the patch would be too large for the GPU
    const cap = this.gl.maxTexture;
    // (memScale is 1 unless the GPU has refused memory; then patches are made smaller)
    const maxPx = (this.opts.maxPx ?? MAX_PATCH_PX) * this.gl.memScale;
    const scale = Math.min(scale0, cap / (x1 - x0), cap / (y1 - y0), Math.sqrt(maxPx / ((x1 - x0) * (y1 - y0))));
    if (scale < sharpFrom() && !always) return null;
    // Unrotated and at full screen resolution: put the patch on the device pixel grid, so each of its pixels
    // lands exactly on one screen pixel. Otherwise the GPU blends neighbouring pixels and every line goes soft.
    if (scale === scale0 && Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9 && m[0] > 0 && Math.abs(m[3] - m[0]) < 1e-9 * m[0]) {
      const dx0 = Math.floor(m[4] + x0 * scale), dy0 = Math.floor(m[5] + y0 * scale);
      const dx1 = Math.ceil(m[4] + x1 * scale), dy1 = Math.ceil(m[5] + y1 * scale);
      const pw = Math.max(1, dx1 - dx0), ph = Math.max(1, dy1 - dy0);
      if (pw <= cap && ph <= cap) return { x: (dx0 - m[4]) / scale, y: (dy0 - m[5]) / scale, w: pw / scale, h: ph / scale, scale, pw, ph, grid: true };
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, scale, pw: Math.max(1, Math.round((x1 - x0) * scale)), ph: Math.max(1, Math.round((y1 - y0) * scale)), grid: false };
  }

  private pump(): void {
    while (this.queue.length && this.jobs.size < CONCURRENT) {
      const w = this.queue.shift()!;
      const reg = this.region(w.sheet, w.m, w.always);
      if (!reg) continue;
      const job: Job = { id: ++this.seq, sheet: w.sheet, m: w.m, cancelled: false, task: null, hair: thinLines() ? (this.opts.hair ?? 1) : 0 };
      this.jobs.set(job.id, job);
      const t0 = performance.now();
      this.render(job, reg)
        .then((canvas) => {
          if (canvas && !job.cancelled && (job.hair > 0) === thinLines()) this.done(job, reg, canvas, performance.now() - t0);
          if (canvas) canvas.width = canvas.height = 0;
        })
        .catch((err) => {
          if (!job.cancelled) {
            console.warn(`sharp pass failed for ${job.sheet.id}:`, err);
            this.failed.add(job.sheet.id);
          }
        })
        .finally(() => {
          this.jobs.delete(job.id);
          this.pump();
          this.onReady();
        });
    }
    this.busy = this.queue.length + this.jobs.size;
  }

  private done(job: Job, reg: Region, source: TexImageSource, ms: number): void {
    if (!this.gl.setPatch(job.sheet.id, source, reg.x, reg.y, reg.w, reg.h, reg.scale, reg.pw, reg.ph, reg.grid)) {
      // the GPU had no room: it now keeps less and the next try is smaller; at the smallest, this sheet stays on its tiles
      if (this.gl.memScale <= MEM_FLOOR) this.failed.add(job.sheet.id);
      this.log.push(`${job.sheet.id} ${reg.pw}x${reg.ph} not kept (GPU memory)`);
      return;
    }
    this.log.push(`${job.sheet.id} ${reg.pw}x${reg.ph} ${Math.round(ms)}ms`);
    if (this.log.length > 40) this.log.shift();
  }

  private async render(job: Job, reg: Region): Promise<HTMLCanvasElement | null> {
    const doc = await pdfDoc(sheetPdfUrl(this.base, job.sheet));
    if (job.cancelled) return null;
    const page = await doc.getPage(job.sheet.page ?? 1);
    if (job.cancelled) return null;
    // sheet px = PDF points * dpi / 72 (that is how the tiles were rendered)
    const viewport = page.getViewport({ scale: (reg.scale * this.dpi) / 72, offsetX: -reg.x * reg.scale, offsetY: -reg.y * reg.scale });
    const canvas = document.createElement('canvas');
    canvas.width = reg.pw;
    canvas.height = reg.ph;
    const ctx = canvas.getContext('2d', { alpha: false })!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, reg.pw, reg.ph);
    if (job.hair > 0) hairlines(ctx, job.hair);
    const task = page.render({ canvasContext: ctx, viewport, intent: 'display' });
    job.task = task;
    try {
      await task.promise;
    } catch (err) {
      if (job.cancelled) return null;
      throw err;
    }
    return job.cancelled ? null : canvas;
  }
}

function same(a: Mat, b: Mat): boolean {
  for (let i = 0; i < 6; i++) if (Math.abs(a[i] - b[i]) > 1e-6) return false;
  return true;
}
