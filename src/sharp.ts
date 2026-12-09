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
import type { GLSheets } from './glsheets.ts';
import type { SheetInfo } from './types.ts';

type PdfJs = typeof import('pdfjs-dist');
type PdfDoc = Awaited<ReturnType<PdfJs['getDocument']>['promise']>;

export interface SharpWant {
  sheet: SheetInfo;
  /** sheet px -> device px for the current view */
  m: Mat;
}

interface Job {
  id: number;
  sheet: SheetInfo;
  m: Mat;
  cancelled: boolean;
  task: { cancel(): void } | null;
}

interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
  scale: number;
  pw: number;
  ph: number;
}

/** Margin rendered around the viewport (fraction of its size) so small pans stay sharp. */
const MARGIN = 0.3;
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

  private lib: Promise<PdfJs> | null = null;
  private docs = new Map<string, { doc: Promise<PdfDoc>; used: number }>();
  private tick = 0;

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
  want(list: SharpWant[], W: number, H: number): void {
    this.W = W;
    this.H = H;
    const usable = list.filter((w) => w.sheet.pdf && !this.failed.has(w.sheet.id) && Math.hypot(w.m[0], w.m[1]) > SHARP_FROM && !this.gl.hasPatch(w.sheet, w.m));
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

  private drop(job: Job): void {
    job.cancelled = true;
    job.task?.cancel();
    this.jobs.delete(job.id);
  }

  private region(sheet: SheetInfo, m: Mat): Region | null {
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
    const mx = (x1 - x0) * MARGIN, my = (y1 - y0) * MARGIN;
    x0 = Math.max(0, Math.floor(x0 - mx));
    y0 = Math.max(0, Math.floor(y0 - my));
    x1 = Math.min(sheet.width, Math.ceil(x1 + mx));
    y1 = Math.min(sheet.height, Math.ceil(y1 + my));
    if (x1 <= x0 || y1 <= y0) return null;
    // resolution: that of the screen, less only if the patch would be too large for the GPU
    const cap = this.gl.maxTexture;
    const scale = Math.min(scale0, cap / (x1 - x0), cap / (y1 - y0), Math.sqrt(MAX_PATCH_PX / ((x1 - x0) * (y1 - y0))));
    if (scale < SHARP_FROM) return null;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, scale, pw: Math.max(1, Math.round((x1 - x0) * scale)), ph: Math.max(1, Math.round((y1 - y0) * scale)) };
  }

  private pump(): void {
    while (this.queue.length && this.jobs.size < CONCURRENT) {
      const w = this.queue.shift()!;
      const reg = this.region(w.sheet, w.m);
      if (!reg) continue;
      const job: Job = { id: ++this.seq, sheet: w.sheet, m: w.m, cancelled: false, task: null };
      this.jobs.set(job.id, job);
      const t0 = performance.now();
      this.render(job, reg)
        .then((canvas) => {
          if (canvas && !job.cancelled) this.done(job, reg, canvas, performance.now() - t0);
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
    this.gl.setPatch(job.sheet.id, source, reg.x, reg.y, reg.w, reg.h, reg.scale, reg.pw, reg.ph);
    this.log.push(`${job.sheet.id} ${reg.pw}x${reg.ph} ${Math.round(ms)}ms`);
    if (this.log.length > 40) this.log.shift();
  }

  private pdfjs(): Promise<PdfJs> {
    this.lib ??= import('pdfjs-dist').then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;
      return lib;
    });
    return this.lib;
  }

  private doc(url: string): Promise<PdfDoc> {
    let d = this.docs.get(url);
    if (!d) {
      d = { doc: this.pdfjs().then((lib) => lib.getDocument({ url, verbosity: 0 }).promise), used: 0 };
      this.docs.set(url, d);
    }
    d.used = ++this.tick;
    if (this.docs.size > 6) {
      const old = [...this.docs.entries()].sort((a, b) => a[1].used - b[1].used)[0];
      this.docs.delete(old[0]);
      void old[1].doc.then((x) => x.destroy()).catch(() => {});
    }
    return d.doc;
  }

  private async render(job: Job, reg: Region): Promise<HTMLCanvasElement | null> {
    const doc = await this.doc(this.base + job.sheet.pdf);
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
