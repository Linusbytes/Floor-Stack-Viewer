import { apply, invert, mul, type Mat } from './affine.ts';
import { diffWeights } from './aidmath.ts';
import { drawCrosshair } from './crosshair.ts';
import { DIFF_FOCUS, DIFF_OTHER, diffActive, diffInkFilter, diffLayerBudget, diffOther, drawDiff, preloadDiff, type LayerFn } from './diff.ts';
import { GLSheets, type Clip, type SheetStyle } from './glsheets.ts';
import { drawLensOverlay, lensClip, lensLevel, lensSkip } from './lens.ts';
import { stackPair, wheelPool, wheelStacks } from './stacks.ts';
import { drawPins } from './notes.ts';
import { drawMarkups } from './markup/draw.ts';
import { drawSnap } from './markup/snap.ts';
import { drawToolOverlay } from './markup/tools.ts';
import { drawSearchHits } from './search/searchUi.ts';
import { SHARP_FROM, SharpPass, type SharpWant } from './sharp.ts';
import { onThinLines, thinLines } from './lineWeights.ts';
import { holdWarmWhile, pdfKeep, pdfQuiet, pdfUserBusy, warmSheets } from './pdfdocs.ts';
import {
  S,
  alignMat,
  compareId,
  depthReach,
  emit,
  focusAmount,
  highlightedStack,
  isGhost,
  levelOpacity,
  levelSettings,
  levelTint,
  on,
  pointsOf,
  referenceId,
  riserVisible,
  serviceStyle,
  sheetById,
  setOpacity,
  sheetsAt,
  targets,
  type Riser,
  type Shape,
} from './state.ts';
import { TileCache, baseLevel, levelFor, tilesInRect, type TileRect } from './tiles.ts';
import type { Pt, SheetInfo } from './types.ts';
import { drawView3d, view3dOn } from './view3d.ts';

export const TRANSITION_MS = 150;
const easeOut = (p: number) => 1 - Math.pow(1 - p, 3);

export function shapePath(ctx: CanvasRenderingContext2D, shape: Shape, x: number, y: number, r: number): void {
  ctx.beginPath();
  if (shape === 'circle') ctx.arc(x, y, r, 0, Math.PI * 2);
  else if (shape === 'square') ctx.rect(x - r * 0.9, y - r * 0.9, r * 1.8, r * 1.8);
  else {
    const n = shape === 'diamond' ? 4 : shape === 'triangle' ? 3 : 6;
    const rr = shape === 'triangle' ? r * 1.25 : r * 1.12;
    const a0 = shape === 'hexagon' ? 0 : -Math.PI / 2;
    for (let i = 0; i < n; i++) {
      const a = a0 + (i * 2 * Math.PI) / n;
      const px = x + rr * Math.cos(a);
      const py = y + rr * Math.sin(a) + (shape === 'triangle' ? r * 0.2 : 0);
      if (i) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    }
  }
  ctx.closePath();
}

function arrowPath(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, head = 4.5): void {
  const a = Math.atan2(y1 - y0, x1 - x0);
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.moveTo(x1 - head * Math.cos(a - 0.6), y1 - head * Math.sin(a - 0.6));
  ctx.lineTo(x1, y1);
  ctx.lineTo(x1 - head * Math.cos(a + 0.6), y1 - head * Math.sin(a + 0.6));
}

interface Layer {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  sig: string;
  complete: boolean;
  gen: number;
  used: number;
}

interface Hit {
  key: number;
  x: number;
  y: number;
  focus: boolean;
}

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private layers = new Map<string, Layer>();
  private cache: TileCache;
  private gl: GLSheets | null = null;
  private sharp: SharpPass | null = null;
  private sharpTimer = 0;
  private sharpSig = '';
  private warmTimer = 0;
  private warmKey = '';
  private viewSig = '';
  private drawn: (SharpWant & { alpha: number })[] = [];
  private complete = true;
  private raf = 0;
  private preloadTimer = 0;
  private dpr = 1;
  private boost = 1;
  private hold = false;
  private hits: Hit[] = [];
  private canFilter = 'filter' in CanvasRenderingContext2D.prototype;
  frames = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.cache = new TileCache(S.base, () => this.request());
    const gl = new GLSheets(S.base, () => this.request());
    if (gl.ok) {
      this.gl = gl;
      this.sharp = new SharpPass(gl, S.base, S.project.dpi, () => this.request());
    }
    on('render', () => this.request());
    // background PDF warm-up only while what is on screen is complete and sharp
    holdWarmWhile(() => !this.complete || (this.sharp?.busy ?? 0) > 0 || (this.sharp?.aheadBusy ?? 0) > 0 || this.hold);
    onThinLines(() => {
      this.sharp?.reset();
      this.request();
    });
    // A GPU reset also wipes this (GPU-backed, opaque) canvas, which then shows black until it is drawn again:
    // redraw as soon as it is back, and whenever the tab is shown again.
    canvas.addEventListener('contextrestored', () => this.request());
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && this.request());
    const ro = new ResizeObserver((entries) => {
      // the exact device pixels the canvas covers: rounding CSS px x devicePixelRatio can miss by one at
      // 125 % / 150 % display scaling, and the browser then stretches the whole picture (soft everywhere)
      const box = entries[entries.length - 1]?.devicePixelContentBoxSize?.[0];
      this.devBox = box ? { w: box.inlineSize, h: box.blockSize, dpr: window.devicePixelRatio || 1 } : null;
      this.cssW = -1;
      this.request();
    });
    try {
      ro.observe(canvas, { box: 'device-pixel-content-box' });
    } catch {
      ro.observe(canvas);
    }
  }
  private devBox: { w: number; h: number; dpr: number } | null = null;

  request(): void {
    if (!this.raf) {
      this.raf = requestAnimationFrame((t) => {
        this.raf = 0;
        this.frame(t);
      });
    }
  }

  // The canvas's CSS size is read many times a frame; asking the element each time makes the browser lay the
  // page out again whenever anything changed (the status bar's text, a ribbon button). It is kept until the
  // ResizeObserver says the canvas changed size.
  private cssW = -1;
  private cssH = -1;
  get width(): number {
    if (this.cssW < 0) this.readCssSize();
    return this.cssW;
  }
  get height(): number {
    if (this.cssW < 0) this.readCssSize();
    return this.cssH;
  }
  private readCssSize(): void {
    this.cssW = this.canvas.clientWidth;
    this.cssH = this.canvas.clientHeight;
  }

  toBuilding(sx: number, sy: number): Pt {
    return [(sx - S.view.x) / S.view.zoom, (sy - S.view.y) / S.view.zoom];
  }
  toScreen(p: Pt): Pt {
    return [p[0] * S.view.zoom + S.view.x, p[1] * S.view.zoom + S.view.y];
  }

  hit(sx: number, sy: number, radius = 13, focusOnly = false): { key: number; focus: boolean } | null {
    let best: Hit | null = null;
    let bestD = Infinity;
    for (const h of this.hits) {
      if (focusOnly && !h.focus) continue;
      const d = Math.hypot(h.x - sx, h.y - sy) + (h.focus ? 0 : 4);
      if (d < radius && d < bestD) {
        best = h;
        bestD = d;
      }
    }
    return best && { key: best.key, focus: best.focus };
  }

  /** A picture is being taken: everything is drawn in full, now (no ready-made markup picture that may be catching up). */
  private exact = false;

  toBlob(): Promise<Blob | null> {
    this.exact = true;
    try {
      this.draw();
    } finally {
      this.exact = false;
    }
    return new Promise((res) => this.canvas.toBlob(res, 'image/png'));
  }

  async snapshot(boost: number, timeoutMs = 8000): Promise<{ canvas: HTMLCanvasElement; boost: number }> {
    const settle = async (ms: number): Promise<boolean> => {
      const t0 = performance.now();
      for (;;) {
        this.frames++;
        this.draw();
        if (this.gl?.ok ? this.complete : ![...this.layers.values()].some((L) => L.used === this.frames && !L.complete)) return true;
        if (performance.now() - t0 > ms) return false;
        const src = this.gl?.ok ? this.gl : this.cache;
        const gen = src.gen;
        do await new Promise((r) => setTimeout(r, 60));
        while (src.pending > 0 && performance.now() - t0 <= ms);
        if (src.pending === 0 && src.gen === gen) return false;
      }
    };
    if (S.anim) {
      S.focusPos = S.anim.to;
      S.anim = null;
    }
    try {
      this.hold = true;
      clearTimeout(this.preloadTimer);
      clearTimeout(this.sharpTimer);
      this.sharpTimer = 0;
      this.sharp?.cancel();
      this.boost = Math.max(1, boost);
      if (!(await settle(timeoutMs)) && this.boost > 1) {
        this.boost = 1;
        await settle(1500);
      }
      if (this.sharp && this.gl?.ok) {
        // the capture is drawn from the PDFs at its own resolution: the focus floor always (crisp like the
        // screen), every floor with line weights off (the tiles carry the PDF's line weights)
        const t0 = performance.now();
        const thin = thinLines();
        const list: SharpWant[] = this.drawn
          .filter((d) => d.alpha > 0.03 && (thin || d.alpha >= 0.5))
          .slice(0, 8)
          .map((d) => ({ sheet: d.sheet, m: d.m, always: true }));
        const W = this.canvas.width, H = this.canvas.height;
        this.sharp.want(list, W, H, { margin: 0, maxPx: W * H * 1.05, hair: this.boost });
        while (this.sharp.busy > 0 && performance.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 80));
        this.frames++;
        this.draw();
      }
      const canvas = document.createElement('canvas');
      canvas.width = this.canvas.width;
      canvas.height = this.canvas.height;
      canvas.getContext('2d')!.drawImage(this.canvas, 0, 0);
      return { canvas, boost: this.boost };
    } finally {
      this.hold = false;
      this.boost = 1;
      this.draw();
      this.request();
    }
  }

  private seenFocus = -1;
  private stepAt = 0;
  private stepGap = Infinity;

  private frame(now: number): void {
    if (this.hold) return;
    if (S.focus !== this.seenFocus) {
      // The level changed. pdf.js draws on this thread, so what it is still drawing for the level just left
      // would take time from this step's frames: only work for the level arrived at carries on.
      this.seenFocus = S.focus;
      this.stepGap = now - this.stepAt;
      this.stepAt = now;
      const here = S.levels[S.focus];
      this.sharp?.keepOnly((sheet) => sheet.level === here);
    }
    const a = S.anim;
    if (a) {
      const p = Math.max(0, Math.min(1, (now - a.start) / TRANSITION_MS));
      S.focusPos = a.from + (a.to - a.from) * easeOut(p);
      if (p >= 1) {
        S.focusPos = a.to;
        S.anim = null;
      } else this.request();
    }
    this.draw();
    this.frames++;
    if (!S.anim) {
      clearTimeout(this.preloadTimer);
      this.preloadTimer = window.setTimeout(() => this.preload(), 120);
      // re-render from the PDFs once the view has been still for a moment; frames that only bring in
      // tiles (view unchanged) do not push that moment back
      if (this.viewSig !== this.sharpSig) {
        this.sharpSig = this.viewSig;
        clearTimeout(this.sharpTimer);
        this.sharpTimer = window.setTimeout(() => this.runSharpen(), 130);
      } else if (!this.sharpTimer) {
        // stepping through levels quickly (less than half a second apart): the user is passing through, so the
        // re-render waits a little longer for the stop instead of starting and being thrown away at every floor
        const passing = this.stepGap < 500 && now - this.stepAt < 1200;
        this.sharpTimer = window.setTimeout(() => this.runSharpen(), passing ? 340 : 60);
      }
      this.warmTimer ||= window.setTimeout(() => this.warm(), 400);
    }
  }

  private resize(): void {
    this.dpr = (window.devicePixelRatio || 1) * this.boost;
    // used only when it agrees with CSS px x devicePixelRatio to within a pixel (some browsers / emulation report it in CSS px)
    const b = this.devBox;
    const exact = this.boost === 1 && b && b.dpr === this.dpr && Math.abs(b.w - this.width * this.dpr) <= 1.5 && Math.abs(b.h - this.height * this.dpr) <= 1.5 ? b : null;
    const w = exact ? Math.max(1, exact.w) : Math.max(1, Math.round(this.width * this.dpr));
    const h = exact ? Math.max(1, exact.h) : Math.max(1, Math.round(this.height * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  private viewMat(): Mat {
    const z = S.view.zoom * this.dpr;
    // whole device px: a pan then moves the picture by whole pixels, so a sharp patch made on the pixel grid
    // stays on it (and stays crisp) instead of being resampled half a pixel off
    return [z, 0, 0, z, Math.round(S.view.x * this.dpr), Math.round(S.view.y * this.dpr)];
  }

  private draw(): void {
    this.resize();
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    if (view3dOn()) {
      this.hits = [];
      drawView3d(ctx, this.width, this.height, this.dpr);
      return;
    }

    const viaGL = !!this.gl?.alive();
    if (viaGL) {
      this.drawGL();
    } else if (S.mode === 'align') {
      const active = sheetById(S.alignSheet);
      const ref = sheetById(compareId());
      if (ref && ref !== active) {
        const li = S.levels.indexOf(ref.level);
        this.drawSheet(ref, S.alignColours ? 0.9 : 0.55, S.alignColours ? DIFF_OTHER : levelTint(Math.max(0, li)), 1);
      }
      if (active) this.drawSheet(active, 1, S.alignColours && ref && ref !== active ? DIFF_FOCUS : null, S.alignColours && ref && ref !== active ? 1 : 0);
    } else if (diffActive()) {
      drawDiff(ctx, this.diffLayer);
    } else {
      const outside = lensSkip().outside; // two stacks against each other: left of the divider, the first alone
      const order = S.levels.map((_, i) => i).sort((a, b) => focusAmount(a) - focusAmount(b) || Math.abs(b - S.focusPos) - Math.abs(a - S.focusPos));
      for (const i of order) {
        const alpha = levelOpacity(i);
        if (alpha < 0.004) continue;
        for (const sheet of sheetsAt(i)) if (!outside.includes(sheet.set)) this.drawSheet(sheet, alpha * setOpacity(sheet.set), null, 0);
      }
    }
    if (!viaGL && S.mode !== 'align') this.drawLens2d();

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    this.hits = [];
    if (S.mode === 'align') this.drawAlignPoints();
    else this.drawRisers();
    ctx.globalAlpha = 1;
    if (S.mode !== 'align') drawPins(ctx, this);
    if (S.mode !== 'align') {
      ctx.globalAlpha = 1;
      drawMarkups(ctx, this, this.hold || this.exact); // comments, shapes, stamps, measurements (markup/draw.ts)
      drawSearchHits(ctx, this, S.levels[Math.round(S.focusPos)]);
      drawToolOverlay(ctx, this); // the markup being drawn, snap marker
    }
    drawLensOverlay(ctx, this.width, this.height); // circle / divider and labels (both drawing paths)
    ctx.globalAlpha = 1;
    drawCrosshair(ctx, this.width, this.height, (p) => this.toScreen(p));
    this.trimLayers();
  }

  private drawGL(): void {
    const gl = this.gl!;
    const st = S.settings;
    const vm = this.viewMat();
    const sig = vm.join(',');
    if (sig !== this.viewSig) {
      this.viewSig = sig;
      this.sharp?.cancel();
      pdfUserBusy(900); // the view is moving: background PDF warm-up waits
    }
    gl.begin(this.canvas.width, this.canvas.height);
    // line weights off: while zooming in, a hairline patch enlarged up to 2x stands in until the new one is
    // ready (the tiles would bring the line weights back for that moment)
    gl.minPatchRatio = thinLines() ? 0.5 : 0.985;
    this.drawn = [];
    let complete = true;
    const put = (sheet: SheetInfo, style: SheetStyle, clip: Clip = null) => {
      const m = mul(vm, alignMat(sheet.id));
      complete = gl.draw(sheet, m, style, clip) && complete;
      const have = this.drawn.find((d) => d.sheet === sheet);
      if (have) have.alpha = Math.max(have.alpha, style.alpha);
      else this.drawn.push({ sheet, m, alpha: style.alpha });
    };

    if (S.mode === 'align') {
      const active = sheetById(S.alignSheet);
      const ref = sheetById(compareId());
      const two = !!ref && ref !== active;
      // contrasting colours: the sheet underneath blue, the one being aligned red; where they agree the lines are dark
      if (ref && two) {
        const li = Math.max(0, S.levels.indexOf(ref.level));
        put(ref, S.alignColours ? { alpha: 0.9, tint: DIFF_OTHER, tintAmt: 1, filter: 2, halftone: 0 } : { alpha: 0.55, tint: levelTint(li), tintAmt: 1, filter: 2, halftone: 0 });
      }
      if (active) put(active, S.alignColours && two ? { alpha: 1, tint: DIFF_FOCUS, tintAmt: 1, filter: 2, halftone: 0 } : { alpha: 1, tint: null, tintAmt: 0, filter: 0, halftone: 0 });
    }
    /** The plan as it is shown (compare view or floors with ghosts), optionally in a clip and without some layers. */
    const compose = (clip: Clip, skip: string[]) => {
      const shown = (i: number) => (skip.length ? sheetsAt(i).filter((s) => !skip.includes(s.set)) : sheetsAt(i));
      const pair = diffActive() ? stackPair() : null;
      if (pair) {
        // two stacks of the same floor: the first red, the second blue; what both have turns dark
        for (let i = 0; i < S.levels.length; i++) {
          const a = Math.max(0, 1 - Math.abs(i - S.focusPos));
          if (a <= 0.004) continue;
          for (const sheet of sheetsAt(i)) {
            // a stack on both sides is drawn in both colours, so it reads dark
            for (const side of [0, 1]) if (pair[side].includes(sheet.set)) put(sheet, { alpha: a, tint: side ? DIFF_OTHER : DIFF_FOCUS, tintAmt: 1, filter: 2, halftone: 0 }, clip);
          }
        }
        return;
      }
      if (diffActive()) {
        const other = diffOther(Math.round(S.focusPos));
        const fixed = st.diffWith != null;
        for (let i = 0; i < S.levels.length; i++) {
          const a = Math.max(0, 1 - Math.abs(i - S.focusPos));
          const b = fixed ? (i === other ? 1 : 0) : (diffWeights(S.focusPos, st.diffDir, S.levels.length).find((w) => w.level === i)?.b ?? 0);
          for (const sheet of shown(i)) {
            if (a > 0.004) put(sheet, { alpha: a, tint: DIFF_FOCUS, tintAmt: 1, filter: 2, halftone: 0 }, clip);
            if (b > 0.004) put(sheet, { alpha: b, tint: DIFF_OTHER, tintAmt: 1, filter: 2, halftone: 0 }, clip);
          }
        }
        return;
      }
      const order = S.levels.map((_, i) => i).sort((a, b) => focusAmount(a) - focusAmount(b) || Math.abs(b - S.focusPos) - Math.abs(a - S.focusPos));
      for (const i of order) {
        const alpha = levelOpacity(i);
        if (alpha < 0.004) continue;
        // the layers of a floor, bottom first: the lowest is multiplied onto the floors under it as before,
        // each layer above it covers the ones below where it has ink (so the order shows once opacities differ)
        let n = 0;
        for (const sheet of shown(i)) {
          const a = alpha * setOpacity(sheet.set);
          if (a < 0.004) continue;
          put(sheet, { alpha: a, tint: null, tintAmt: 0, filter: 0, halftone: 0, over: n++ > 0 }, clip);
        }
      }
    };

    if (S.mode !== 'align') {
      // Compare (D) on two stacks colours the whole plan: the lens and the divider stand back for it
      const diffPair = diffActive() && !!stackPair();
      const sk = diffPair ? { pair: false, outside: [], inside: [] } : lensSkip();
      compose(null, sk.outside);
      const clip = diffPair ? null : lensClip(this.width, this.height, this.dpr);
      const li = lensLevel();
      const out = sk.inside;
      if (clip && (sk.pair || out.length)) {
        // comparing layers: the same picture again inside the lens, without the layers left out
        gl.blank(clip);
        compose(clip, out);
      } else if (clip && li >= 0) {
        gl.blank(clip);
        for (const sheet of sheetsAt(li)) put(sheet, { alpha: 1, tint: null, tintAmt: 0, filter: 0, halftone: 0 }, clip);
      }
    }
    gl.end();
    this.complete = complete;
    this.drawn.sort((a, b) => b.alpha - a.alpha);
    this.ctx.drawImage(gl.canvas, 0, 0);
  }

  /** the view (viewSig) whose neighbouring floors are being made sharp ahead */
  private aheadFor = '';
  private aheadTimer = 0;

  private runSharpen(): void {
    this.sharpTimer = 0;
    this.sharpen();
  }

  /** In idle time, opens the PDFs of the focus level and its ghosts, so the first zoom-in sharpens quickly. */
  private warm(): void {
    this.warmTimer = 0;
    if (!this.sharp || view3dOn()) return;
    const key = `${S.focus}|${S.settings.activeSets.join()}|${depthReach()}`;
    if (key === this.warmKey) return;
    this.warmKey = key;
    const order = S.levels.map((_, i) => i).filter((i) => i === S.focus || isGhost(i)).sort((a, b) => Math.abs(a - S.focus) - Math.abs(b - S.focus));
    const sheets = order.flatMap((i) => sheetsAt(i));
    // room for what is in view plus the floor above and below it (pre-sharpened, see sharpen)
    pdfKeep(sheets.length + 2 * S.settings.activeSets.length);
    warmSheets(S.base, sheets);
  }

  private sharpen(): void {
    if (!this.sharp || !this.gl?.ok || this.hold || S.anim || view3dOn() || this.boost !== 1) return;
    // the focus floor (drawn at half strength or more) is re-rendered from its PDF at every zoom, as a vector
    // viewer does; fainter ghost floors only beyond the tiles' resolution
    const prioritize = S.mode !== 'align' && !diffActive() && !lensClip(this.width, this.height, this.dpr);
    const focus = S.levels[S.focus];
    const visible = this.drawn.filter((d) => d.alpha > 0.03);
    if (prioritize) visible.sort((a, b) => Number(b.sheet.level === focus) - Number(a.sheet.level === focus));
    const list: SharpWant[] = visible.slice(0, 6).map((d) => ({
      sheet: d.sheet, m: d.m, always: d.alpha >= 0.5, later: prioritize && d.sheet.level !== focus,
    }));
    if (!thinLines() && !list.some((w) => w.always || Math.hypot(w.m[0], w.m[1]) > SHARP_FROM)) {
      this.sharp.want([], this.canvas.width, this.canvas.height);
      return;
    }
    const vm = this.viewMat();
    // The floor above and the floor below are made sharp ahead of a level step, at any zoom (like the focus
    // floor), so the step shows crisp linework at once instead of tiles first. They wait for the view's own
    // sheets (`later`) and for a quiet moment; once begun for a view they are finished.
    if (this.aheadFor !== this.viewSig) this.aheadFor = pdfQuiet() ? this.viewSig : '';
    const ahead = this.aheadFor === this.viewSig;
    for (const i of [S.focus + 1, S.focus - 1]) {
      if (i < 0 || i >= S.levels.length || !levelSettings(i).visible) continue;
      for (const sheet of sheetsAt(i)) {
        // (a neighbouring floor that shows as a ghost is in the list already, to be sharpened only when zoomed in)
        const have = list.find((w) => w.sheet === sheet);
        if (!have) list.push({ sheet, m: mul(vm, alignMat(sheet.id)), always: ahead, later: true });
        else if (!have.always && ahead && Math.hypot(have.m[0], have.m[1]) <= SHARP_FROM) Object.assign(have, { always: true, later: true });
      }
    }
    this.sharp.want(list, this.canvas.width, this.canvas.height);
    if (!ahead) {
      clearTimeout(this.aheadTimer);
      this.aheadTimer = window.setTimeout(() => !this.sharpTimer && this.runSharpen(), 800);
    }
    emit('status');
  }

  /** Drops every picture of a sheet (an uploaded file was replaced or removed) and redraws. */
  forgetSheet(id: string): void {
    this.gl?.forgetSheet(id);
    this.cache.forgetSheet(id);
    for (const [k, L] of [...this.layers]) {
      if (!k.startsWith(id + '|')) continue;
      L.canvas.width = L.canvas.height = 0;
      this.layers.delete(k);
    }
    this.sharp?.forget(id);
    this.request();
  }

  info(): { gl: boolean; sharpBusy: number; sharpLog: string[]; tiles: number; patches: number; patchMB: number } {
    return { gl: !!this.gl?.ok, sharpBusy: this.sharp?.busy ?? 0, sharpLog: this.sharp?.log ?? [], ...(this.gl?.stats() ?? { tiles: 0, patches: 0, patchMB: 0 }) };
  }

  private visibleTiles(sheet: SheetInfo): { m: Mat; level: number; rect: [number, number, number, number] } | null {
    const m = mul(this.viewMat(), alignMat(sheet.id));
    const inv = invert(m);
    const W = this.canvas.width;
    const H = this.canvas.height;
    const cs = [apply(inv, [0, 0]), apply(inv, [W, 0]), apply(inv, [0, H]), apply(inv, [W, H])];
    const x0 = Math.max(0, Math.min(...cs.map((c) => c[0])));
    const y0 = Math.max(0, Math.min(...cs.map((c) => c[1])));
    const x1 = Math.min(sheet.width - 1e-6, Math.max(...cs.map((c) => c[0])));
    const y1 = Math.min(sheet.height - 1e-6, Math.max(...cs.map((c) => c[1])));
    if (x1 <= x0 || y1 <= y0) return null;
    return { m, level: levelFor(sheet, Math.hypot(m[0], m[1])), rect: [x0, y0, x1, y1] };
  }

  private layer(sheet: SheetInfo, tint: string | null, tag = ''): Layer | null {
    const vis = this.visibleTiles(sheet);
    if (!vis) return null;
    const { m, level, rect } = vis;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const cut = !!tint && !!tag && this.canFilter;
    const key = sheet.id + (tint ? '|tint' : '|plain') + tag;
    const sig = [W, H, ...m, tint ?? '', cut].join(',');
    let L = this.layers.get(key);
    if (L && L.sig === sig && (L.complete || L.gen === this.cache.gen)) {
      L.used = this.frames;
      return L;
    }
    if (!L) {
      const canvas = document.createElement('canvas');
      L = { canvas, ctx: canvas.getContext('2d')!, sig: '', complete: false, gen: 0, used: 0 };
      this.layers.set(key, L);
    }
    if (L.canvas.width !== W || L.canvas.height !== H) {
      L.canvas.width = W;
      L.canvas.height = H;
    }
    const sc = L.ctx;
    sc.setTransform(1, 0, 0, 1, 0, 0);
    sc.globalCompositeOperation = 'source-over';
    sc.clearRect(0, 0, W, H);
    sc.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    sc.fillStyle = '#ffffff';
    sc.fillRect(0, 0, sheet.width, sheet.height);
    sc.imageSmoothingEnabled = true;
    sc.imageSmoothingQuality = 'high';

    const base = baseLevel(sheet);
    const ready: [HTMLImageElement | ImageBitmap, TileRect][] = [];
    let complete = true;
    for (const t of tilesInRect(sheet, level, ...rect)) {
      const img = this.cache.get(sheet, level, t.c, t.r, level === base);
      if (img) ready.push([img, t]);
      else complete = false;
    }
    if (!complete && level !== base) {
      for (const t of tilesInRect(sheet, base, ...rect)) {
        const img = this.cache.get(sheet, base, t.c, t.r, true);
        if (img) sc.drawImage(img, t.x, t.y, t.w, t.h);
      }
    }
    for (const [img, t] of ready) sc.drawImage(img, t.x, t.y, t.w, t.h);

    if (tint) {
      if (cut) {
        sc.setTransform(1, 0, 0, 1, 0, 0);
        sc.globalCompositeOperation = 'copy';
        sc.filter = tag ? diffInkFilter() : 'brightness(1.22)';
        sc.drawImage(L.canvas, 0, 0);
        sc.filter = 'none';
        sc.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
      }
      sc.globalCompositeOperation = 'screen';
      sc.fillStyle = tint;
      sc.fillRect(0, 0, sheet.width, sheet.height);
    }
    L.sig = sig;
    L.complete = complete;
    L.gen = this.cache.gen;
    L.used = this.frames;
    return L;
  }

  private diffLayer: LayerFn = (sheet, tint, tag) => this.layer(sheet, tint, tag)?.canvas ?? null;

  /**
   * Lens / swipe without WebGL (none on this machine, or the GPU dropped it): the lens level alone and as
   * drawn, on white, inside the circle or right of the divider; the same picture the WebGL path makes.
   */
  private drawLens2d(): void {
    const clip = lensClip(this.width, this.height, this.dpr);
    const li = lensLevel();
    const out = lensSkip().inside;
    if (!clip || (diffActive() && stackPair()) || (li < 0 && !out.length)) return;
    const ctx = this.ctx;
    const W = this.canvas.width, H = this.canvas.height;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    if (clip.kind === 'circle') ctx.arc(clip.x, clip.y, clip.r, 0, Math.PI * 2);
    else if (clip.kind === 'right') ctx.rect(clip.x, 0, Math.max(0, W - clip.x), H);
    else ctx.rect(0, 0, clip.x, H);
    ctx.clip();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    if (out.length) {
      // comparing layers: the floors as shown, without the layers left out
      const order = S.levels.map((_, i) => i).sort((a, b) => focusAmount(a) - focusAmount(b) || Math.abs(b - S.focusPos) - Math.abs(a - S.focusPos));
      for (const i of order) {
        const alpha = levelOpacity(i);
        if (alpha < 0.004) continue;
        for (const sheet of sheetsAt(i)) if (!out.includes(sheet.set)) this.drawSheet(sheet, alpha * setOpacity(sheet.set), null, 0);
      }
    } else for (const sheet of sheetsAt(li)) this.drawSheet(sheet, 1, null, 0);
    ctx.restore();
  }

  private drawSheet(sheet: SheetInfo, alpha: number, tint: string | null, tintAmt: number): void {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'multiply';
    const t = tint ? Math.max(0, Math.min(1, tintAmt)) : 0;
    for (const [a, col] of [
      [alpha * (1 - t), null],
      [alpha * t, tint],
    ] as const) {
      if (a < 0.004) continue;
      const L = this.layer(sheet, col);
      if (!L) return;
      ctx.globalAlpha = a;
      ctx.drawImage(L.canvas, 0, 0);
    }
  }

  private trimLayers(): void {
    const budget = Math.max(14, 2 * S.settings.activeSets.length * (S.settings.depthAbove + S.settings.depthBelow + 3)) + diffLayerBudget();
    if (this.layers.size <= budget) return;
    const old = [...this.layers.entries()].sort((a, b) => a[1].used - b[1].used);
    for (const [key, L] of old.slice(0, this.layers.size - budget)) {
      L.canvas.width = L.canvas.height = 0;
      this.layers.delete(key);
    }
  }

  /** what the last GL preload pass was made for (see preload) */
  private preloadSig = '';

  private preload(): void {
    this.resize();
    if (this.gl?.ok) {
      const vm = this.viewMat();
      const span = depthReach() + 2;
      // Once per view. preload() runs 120 ms after every frame that ends still; when what it asks for is more
      // than the tile budget, eviction drops some of it, and each run fetched those again, which brought more
      // frames, more uploads and more evictions: with three stacks shown the plan never went idle (about 40
      // frames and 50 tile uploads a second with nothing moving). A pass for the same view does nothing new.
      const ghosts = S.levels.map((_, i) => (isGhost(i) ? 1 : 0)).join('');
      const sig = [vm.join(), S.focus, span, ghosts, S.settings.activeSets.join(), wheelStacks() ? wheelPool().join() : '', S.project.sheets.length, this.gl.epoch, this.gl.memScale].join('|');
      if (sig === this.preloadSig) return;
      this.preloadSig = sig;
      this.gl.preloadBegin();
      for (let i = 0; i < S.levels.length; i++)
        for (const sheet of sheetsAt(i)) {
          const near = Math.abs(i - S.focus) <= span || isGhost(i);
          if (near) this.gl.preload(sheet, mul(vm, alignMat(sheet.id)), true, i === S.focus);
        }
      if (wheelStacks()) {
        // the wheel flips between stacks: the other stacks of this floor are fetched for this view, so a flip shows at once
        const pool = wheelPool().filter((id) => !S.settings.activeSets.includes(id));
        for (const sheet of S.project.sheets) if (sheet.level === S.levels[S.focus] && pool.includes(sheet.set)) this.gl.preload(sheet, mul(vm, alignMat(sheet.id)), true, true);
      }
      return;
    }
    const span = depthReach() + 2;
    this.cache.preloadBegin();
    for (let i = 0; i < S.levels.length; i++) {
      if (Math.abs(i - S.focus) > span && !isGhost(i)) continue;
      for (const sheet of sheetsAt(i)) {
        const base = baseLevel(sheet);
        for (const t of tilesInRect(sheet, base, 0, 0, sheet.width - 1, sheet.height - 1)) {
          this.cache.get(sheet, base, t.c, t.r, true);
        }
        const vis = this.visibleTiles(sheet);
        if (!vis) continue;
        for (const t of tilesInRect(sheet, vis.level, ...vis.rect)) this.cache.get(sheet, vis.level, t.c, t.r);
      }
    }
    if (S.mode === 'align') return;
    if (diffActive()) {
      preloadDiff(this.diffLayer);
      return;
    }
    const d = S.settings.ghostsOn ? depthReach() : 0;
    for (let i = 0; i < S.levels.length; i++) {
      if ((Math.abs(i - S.focus) > d + 1 && !isGhost(i)) || !levelSettings(i).visible) continue;
      for (const sheet of sheetsAt(i)) this.layer(sheet, null);
    }
  }

  private drawRisers(): void {
    const ctx = this.ctx;
    const hl = highlightedStack();
    const focus = Math.round(S.focusPos);
    type Item = { r: Riser; p: Pt; onFocus: boolean; inHl: boolean; alpha: number };
    const items: Item[] = [];
    for (const r of S.risers) {
      if (!riserVisible(r)) continue;
      const onFocus = r.level === focus;
      const inHl = !!hl && r.stack === hl.id;
      let alpha = 0;
      if (onFocus) alpha = levelSettings(r.level).visible ? 1 : 0;
      else if (inHl) alpha = 0.9;
      else if (S.settings.ghostRisers) alpha = Math.min(0.6, levelOpacity(r.level) * 1.3);
      if (alpha < 0.04) continue;
      items.push({ r, p: this.toScreen([r.x, r.y]), onFocus, inHl, alpha });
    }
    const rank = (it: Item) => (it.r.key === S.selected ? 3 : it.onFocus ? 2 : it.inHl ? 1 : 0);
    items.sort((a, b) => rank(a) - rank(b));

    if (hl) {
      const chain = items.filter((it) => it.inHl).sort((a, b) => a.r.level - b.r.level);
      if (chain.length > 1) {
        ctx.lineJoin = 'round';
        for (const [w, col] of [
          [5, '#ffffff'],
          [1.6, '#111111'],
        ] as const) {
          ctx.beginPath();
          chain.forEach((it, i) => (i ? ctx.lineTo(it.p[0], it.p[1]) : ctx.moveTo(it.p[0], it.p[1])));
          ctx.lineWidth = w;
          ctx.strokeStyle = col;
          ctx.stroke();
        }
      }
    }

    for (const it of items) {
      const { r, p } = it;
      const [x, y] = p;
      const selected = r.key === S.selected;
      const R = (it.onFocus ? 8 : 6) + (r.key === S.hover ? 1.5 : 0);
      const { color, shape } = serviceStyle(r.service);
      const stroke = r.include ? color : '#868e96';
      ctx.globalAlpha = it.alpha * (r.include ? 1 : 0.75);

      if (selected) {
        ctx.beginPath();
        ctx.arc(x, y, R + 7, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 212, 59, 0.45)';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#111111';
        ctx.stroke();
      } else if (it.inHl && !it.onFocus) {
        ctx.beginPath();
        ctx.arc(x, y, R + 5, 0, Math.PI * 2);
        ctx.lineWidth = 2;
        ctx.strokeStyle = levelTint(r.level);
        ctx.stroke();
      }

      shapePath(ctx, shape, x, y, R);
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      ctx.fill();
      ctx.lineWidth = 5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      if (!r.include) ctx.setLineDash([3, 3]);
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = stroke;
      ctx.stroke();
      ctx.setLineDash([]);

      const arrows: [number, number, number, number][] = [];
      if (r.dirs.up) arrows.push([x, y - R - 3, x, y - R - 14]);
      if (r.dirs.down) arrows.push([x, y + R + 3, x, y + R + 14]);
      if (r.dirs.in) arrows.push([x - R - 15, y, x - R - 4, y]);
      if (r.dirs.out) arrows.push([x + R + 4, y, x + R + 15, y]);
      ctx.lineCap = 'round';
      for (const a of arrows) {
        arrowPath(ctx, ...a);
        ctx.lineWidth = 4.5;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = stroke;
        ctx.stroke();
      }
      ctx.lineCap = 'butt';

      if (r.stack) {
        const broken = (S.stacks.get(r.stack)?.breaks.length ?? 0) > 0;
        ctx.beginPath();
        ctx.arc(x, y, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = stroke;
        ctx.fill();
        if (broken) {
          ctx.beginPath();
          ctx.arc(x + R, y - R, 3.6, 0, Math.PI * 2);
          ctx.fillStyle = '#e03131';
          ctx.fill();
          ctx.lineWidth = 1.2;
          ctx.strokeStyle = '#ffffff';
          ctx.stroke();
        }
      }
      this.hits.push({ key: r.key, x, y, focus: it.onFocus });
    }

    if (hl && hl.breaks.includes(focus)) {
      const chain = items.filter((it) => it.inHl && it.r.include).sort((a, b) => a.r.level - b.r.level);
      const lower = chain.filter((it) => it.r.level < focus).at(-1);
      const upper = chain.find((it) => it.r.level > focus);
      const near = [lower, upper].filter((v): v is Item => !!v);
      if (near.length) {
        const x = near.reduce((a, it) => a + it.p[0], 0) / near.length;
        const y = near.reduce((a, it) => a + it.p[1], 0) / near.length;
        ctx.globalAlpha = 1;
        for (const [w, col, dash] of [
          [6, '#ffffff', []],
          [3, '#e03131', [7, 5]],
        ] as [number, string, number[]][]) {
          ctx.setLineDash(dash);
          ctx.lineWidth = w;
          ctx.strokeStyle = col;
          ctx.beginPath();
          ctx.arc(x, y, 24, 0, Math.PI * 2);
          for (const sgn of [-1, 1]) {
            ctx.moveTo(x + sgn * 17, y - 17);
            ctx.lineTo(x + sgn * 30, y - 30);
            ctx.moveTo(x + sgn * 17, y + 17);
            ctx.lineTo(x + sgn * 30, y + 30);
          }
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }
    }
  }

  private drawAlignPoints(): void {
    const ctx = this.ctx;
    const active = sheetById(S.alignSheet);
    if (!active) return;
    const tgts = targets();
    const m = alignMat(active.id);
    const pts = pointsOf(active.id).map((p) => (p ? this.toScreen(apply(m, p)) : null));
    const dsts = tgts.map((p) => (p ? this.toScreen(p) : null));
    ctx.font = '600 12px system-ui, sans-serif';
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const d = dsts[i];
      if (p && d && active.id !== referenceId()) {
        ctx.beginPath();
        ctx.moveTo(p[0], p[1]);
        ctx.lineTo(d[0], d[1]);
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#e03131';
        ctx.stroke();
      }
      if (d && active.id !== referenceId()) {
        ctx.beginPath();
        ctx.arc(d[0], d[1], 9, 0, Math.PI * 2);
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#1971c2';
        ctx.stroke();
        ctx.fillStyle = '#1971c2';
        ctx.fillText(String(i + 1), d[0] + 12, d[1] + 16);
      }
      if (p) {
        ctx.beginPath();
        ctx.moveTo(p[0] - 13, p[1]);
        ctx.lineTo(p[0] + 13, p[1]);
        ctx.moveTo(p[0], p[1] - 13);
        ctx.lineTo(p[0], p[1] + 13);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#c2255c';
        ctx.stroke();
        ctx.fillStyle = '#c2255c';
        ctx.fillText(String(i + 1), p[0] + 6, p[1] - 6);
      }
    }
    // the linework point the next click lands on (square = endpoint, triangle = midpoint, X = intersection)
    if (S.alignHover) drawSnap(ctx, S.alignHover, this.toScreen(S.alignHover.p));
    emit('status');
  }
}
