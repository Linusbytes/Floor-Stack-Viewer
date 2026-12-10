// WebGL compositor for the sheets.
//
// Every tile of the Deep Zoom pyramid is a texture. A frame draws the visible
// tiles of every visible level straight from those textures with one small
// shader that does the tint, the "linework only" filters and the opacity, and
// multiplies the result onto white. Nothing is cached per view, so panning,
// zooming, changing opacity, tint, depth or level costs the same handful of
// draw calls and never rebuilds anything.
//
// Beyond the pyramid's own resolution a sheet may have a "patch": the visible
// part of the page re-rendered from the PDF at screen resolution (sharp.ts).
import { apply, invert, type Mat } from './affine.ts';
import { isDropped, localTile, onLocalRefined } from './local/localsheets.ts';
import { baseLevel, levelFor } from './tiles.ts';
import type { SheetInfo } from './types.ts';

export interface SheetStyle {
  /** 0..1 strength the sheet is multiplied onto the picture with */
  alpha: number;
  /** tint colour (#rrggbb) for dark linework, or null */
  tint: string | null;
  /** 0 = sheet as drawn, 1 = fully tinted; in between cross-fades */
  tintAmt: number;
  /** what happens to the sheet before tinting: 0 nothing, 1 pale fills to white, 2 any linework to black ("ink") */
  filter: 0 | 1 | 2;
  /** 0..1: how far the (filtered) linework is lightened towards white before tinting — a halftone underlay */
  halftone: number;
}

/** Restricts a draw to part of the canvas (device px, origin top-left). */
export type Clip =
  | null
  | { kind: 'circle'; x: number; y: number; r: number }
  | { kind: 'right'; x: number }
  | { kind: 'left'; x: number };

/** A region of a sheet re-rendered sharper than the tiles. */
export interface Patch {
  tex: WebGLTexture;
  /** sheet px covered */
  x: number;
  y: number;
  w: number;
  h: number;
  /** patch px per sheet px */
  scale: number;
  bytes: number;
  used: number;
  /** rendered on the device pixel grid: each texel lands on one screen pixel (no resampling blur) */
  grid: boolean;
}

interface Tile {
  tex: WebGLTexture | null;
  img: HTMLImageElement | null;
  /** an uploaded drawing's tile, made in the browser */
  bmp: ImageBitmap | null;
  /** 0 loading, 1 decoded and waiting for upload, 2 on the GPU, 3 failed */
  state: 0 | 1 | 2 | 3;
  pinned: boolean;
  w: number;
  h: number;
  used: number;
  key: string;
}

/** Frames a tile may stay unwanted while still downloading before its request is dropped (fast pans). */
const STALE_FRAMES = 45;
/** Lowest memScale: below this the sharp pass gives up on a sheet whose patch still does not fit. */
export const MEM_FLOOR = 0.2;
/** GPU memory of one tile texture (512 x 512 RGBA + mipmaps), MB */
const TILE_MB = 1.4;
/** most GPU memory the tiles may hold, MB (before memScale) */
const TILE_BUDGET_MB = 420;

const VS = `
attribute vec2 aPos;
uniform vec4 uRect;      // x, y, w, h in sheet px
uniform vec4 uUv;        // u0, v0, du, dv
uniform vec3 uM0;        // sheet px -> device px, row 0: a c e
uniform vec3 uM1;        // row 1: b d f
uniform vec2 uView;      // canvas size, device px
varying vec2 vUv;
varying vec2 vSheet;
void main() {
  vec2 p = uRect.xy + aPos * uRect.zw;
  vSheet = p;
  vec2 d = vec2(dot(uM0, vec3(p, 1.0)), dot(uM1, vec3(p, 1.0)));
  vUv = uUv.xy + aPos * uUv.zw;
  gl_Position = vec4(d.x / uView.x * 2.0 - 1.0, 1.0 - d.y / uView.y * 2.0, 0.0, 1.0);
}`;

const FS = `
precision highp float;
uniform sampler2D uTex;
uniform vec3 uTint;
uniform float uAlpha;
uniform float uTintAmt;
uniform float uFilter;
uniform float uHalf;
uniform float uSolid;     // 1: plain white (used to blank a region)
uniform vec4 uClip;       // mode, x, y, r   (device px, origin top-left)
uniform vec2 uView;
uniform vec4 uHole;       // x0, y0, x1, y1 sheet px: left out (a sharp patch covers it); x1 <= x0 = none
varying vec2 vUv;
varying vec2 vSheet;
void main() {
  if (uHole.z > uHole.x && vSheet.x >= uHole.x && vSheet.x < uHole.z && vSheet.y >= uHole.y && vSheet.y < uHole.w) discard;
  if (uClip.x > 0.5) {
    vec2 f = vec2(gl_FragCoord.x, uView.y - gl_FragCoord.y);
    if (uClip.x < 1.5) { if (distance(f, uClip.yz) > uClip.w) discard; }
    else if (uClip.x < 2.5) { if (f.x < uClip.y) discard; }
    else { if (f.x >= uClip.y) discard; }
  }
  if (uSolid > 0.5) { gl_FragColor = vec4(1.0); return; }
  vec3 c = texture2D(uTex, vUv).rgb;
  vec3 g = c;
  if (uFilter > 1.5) g = vec3(clamp(2.0 * (c.r + c.g + c.b) - 4.6, 0.0, 1.0));
  else if (uFilter > 0.5) g = min(vec3(1.0), c * 1.22);
  g = mix(g, vec3(1.0), uHalf);
  vec3 tinted = g + uTint - g * uTint;                 // "screen": dark ink takes the tint, paper stays white
  vec3 plain = mix(vec3(1.0), c, uAlpha * (1.0 - uTintAmt));
  vec3 tin = mix(vec3(1.0), tinted, uAlpha * uTintAmt);
  gl_FragColor = vec4(plain * tin, 1.0);
}`;

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export class GLSheets {
  /** the WebGL canvas (replaced by a new one if a lost context is not handed back) */
  canvas: HTMLCanvasElement;
  /** false when WebGL is not available (the renderer then uses its 2D path) */
  ok = false;
  /** increases whenever a tile or patch becomes drawable */
  gen = 0;
  /** tiles requested that have neither arrived nor failed */
  pending = 0;
  /** largest texture side the GPU takes */
  maxTexture = 4096;
  /** 1 normally; lowered each time the GPU refuses memory, to keep fewer and smaller textures */
  memScale = 1;

  private gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  private gl2 = false;
  private prog: WebGLProgram | null = null;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private tiles = new Map<string, Tile>();
  private uploads: Tile[] = [];
  private patches = new Map<string, Patch>();
  private frame = 0;
  private onGpu = 0;
  private usedThisFrame = 0;
  private baseUrl: string;
  private onLoad: () => void;
  private W = 1;
  private H = 1;

  private retryTimer = 0;
  private retries = 0;

  constructor(baseUrl: string, onLoad: () => void) {
    this.baseUrl = baseUrl;
    this.onLoad = onLoad;
    this.canvas = this.newCanvas();
    this.init();
    onLocalRefined((id, level, c, r) => this.refine(id, level, c, r));
  }

  private newCanvas(): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.addEventListener('webglcontextlost', (e) => {
      if (c !== this.canvas) return;
      // The GPU dropped the context (out of memory, driver reset). Ask for it back, draw with the 2D path
      // meanwhile (at once: a lost context's picture is black), and keep less on the GPU from now on.
      e.preventDefault();
      this.ok = false;
      this.forget();
      this.memScale = Math.max(MEM_FLOOR, this.memScale * 0.6);
      console.warn(`WebGL compositor: context lost; drawing without it until it is back, then keeping less in GPU memory (x${this.memScale.toFixed(2)})`);
      // the browser does not always hand the context back: then a fresh one is opened on a new canvas
      clearTimeout(this.retryTimer);
      this.retryTimer = window.setTimeout(() => this.reopen(), 2500);
      this.onLoad();
    });
    c.addEventListener('webglcontextrestored', () => {
      if (c !== this.canvas) return;
      clearTimeout(this.retryTimer);
      this.init();
      this.gen++;
      this.onLoad();
    });
    return c;
  }

  /** The lost context did not come back: a new canvas and context (a few tries; the 2D path draws meanwhile). */
  private reopen(): void {
    if (this.ok || this.retries >= 3) return;
    this.retries++;
    this.gl = null;
    this.prog = null;
    this.canvas = this.newCanvas();
    this.init();
    if (this.ok) {
      console.warn('WebGL compositor: reopened on a new canvas');
      this.gen++;
      this.onLoad();
    } else this.retryTimer = window.setTimeout(() => this.reopen(), 5000);
  }

  private init(): void {
    const opts: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    };
    const gl2 = this.canvas.getContext('webgl2', opts);
    this.gl2 = !!gl2;
    const gl = gl2 ?? this.canvas.getContext('webgl', opts);
    if (!gl) return;
    this.gl = gl;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? 'shader');
      return sh;
    };
    try {
      const p = gl.createProgram()!;
      gl.attachShader(p, compile(gl.VERTEX_SHADER, VS));
      gl.attachShader(p, compile(gl.FRAGMENT_SHADER, FS));
      gl.bindAttribLocation(p, 0, 'aPos');
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
      this.prog = p;
    } catch (err) {
      console.warn('WebGL compositor unavailable:', err);
      return;
    }
    gl.useProgram(this.prog);
    for (const name of ['uRect', 'uUv', 'uM0', 'uM1', 'uView', 'uTex', 'uTint', 'uAlpha', 'uTintAmt', 'uFilter', 'uHalf', 'uSolid', 'uClip', 'uHole']) {
      this.u[name] = gl.getUniformLocation(this.prog, name);
    }
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1i(this.u.uTex, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.disable(gl.DEPTH_TEST);
    this.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.ok = true;
  }

  /**
   * Usable for this frame. The context can be lost before the 'webglcontextlost' event arrives; a frame drawn
   * then would copy a black picture onto the plan, so the renderer asks this, not `ok`.
   */
  alive(): boolean {
    if (!this.ok || !this.gl) return false;
    if (this.gl.isContextLost()) {
      this.ok = false;
      return false;
    }
    return true;
  }

  private forget(): void {
    for (const t of this.tiles.values()) t.tex = null;
    this.tiles.clear();
    this.uploads = [];
    this.patches.clear();
    this.onGpu = 0;
  }

  private tile(sheet: SheetInfo, level: number, c: number, r: number, fetch: boolean, pin = false, ahead = false): Tile | null {
    const key = `${sheet.id}/${level}/${c}_${r}`;
    let t = this.tiles.get(key);
    if (t) {
      t.used = this.frame;
      if (pin) t.pinned = true;
      if (!ahead && t.state === 0 && t.img && t.img.fetchPriority !== 'high') t.img.fetchPriority = 'high';
      return t;
    }
    if (!fetch) return null;
    if (sheet.local) {
      // an uploaded drawing: the tile is made from the file (local/localsheets.ts), not downloaded
      this.localSheets.set(sheet.id, sheet);
      const lt: Tile = { tex: null, img: null, bmp: null, state: 0, pinned: pin, w: 0, h: 0, used: this.frame, key };
      this.tiles.set(key, lt);
      this.pending++;
      localTile(sheet, level, c, r)
        .then((bmp) => {
          if (this.tiles.get(key) !== lt) return bmp.close();
          lt.bmp = bmp;
          lt.state = 1;
          lt.w = bmp.width;
          lt.h = bmp.height;
          this.uploads.push(lt);
          this.onLoad();
        })
        .catch((err) => {
          // pushed out by newer requests: forgotten, so it is asked for again if it is still on screen
          if (isDropped(err)) {
            if (this.tiles.get(key) === lt) this.tiles.delete(key);
            this.onLoad();
          } else lt.state = 3;
        })
        .finally(() => this.pending--);
      return lt;
    }
    const img = new Image();
    t = { tex: null, img, bmp: null, state: 0, pinned: pin, w: 0, h: 0, used: this.frame, key };
    this.tiles.set(key, t);
    const entry = t;
    this.pending++;
    img.decoding = 'async';
    // what is on screen now first; tiles fetched ahead (other levels, base pyramid) behind it
    img.fetchPriority = ahead ? 'low' : 'high';
    img.src = `${this.baseUrl}${sheet.tiles}/${level}/${c}_${r}.${sheet.format}`;
    img
      .decode()
      .then(() => {
        entry.state = 1;
        entry.w = img.naturalWidth;
        entry.h = img.naturalHeight;
        this.uploads.push(entry);
        this.onLoad();
      })
      .catch(() => {
        entry.state = 3;
        entry.img = null;
      })
      .finally(() => {
        this.pending--;
      });
    return t;
  }

  /** Cancels downloads of tiles nobody has asked for in a while (the view moved on), so new ones are not queued behind them. */
  private dropStale(): void {
    for (const t of [...this.tiles.values()]) {
      if (t.state !== 0 || t.pinned || !t.img || this.frame - t.used < STALE_FRAMES) continue;
      const img = t.img;
      t.img = null;
      t.state = 3;
      this.tiles.delete(t.key); // asked for again later, it starts afresh
      img.removeAttribute('src'); // aborts the request; decode() rejects, which settles `pending`
    }
  }

  private upload(budgetMs: number): void {
    const t0 = performance.now();
    let n = 0;
    while (this.uploads.length && (n < 2 || performance.now() - t0 < budgetMs)) {
      const t = this.uploads.shift()!;
      const src = t.img ?? t.bmp;
      if (t.state === 2 && t.bmp) {
        // a tile first shown enlarged, now rendered from the file: the new picture takes the old one's place
        const tex = this.texture(t.bmp);
        t.bmp.close();
        t.bmp = null;
        if (tex) {
          this.gl!.deleteTexture(t.tex);
          t.tex = tex;
          this.gen++;
          n++;
        }
        continue;
      }
      if (t.state === 1 && src) {
        const tex = this.texture(src);
        t.img = null;
        t.bmp?.close();
        t.bmp = null;
        if (!tex) {
          // the GPU had no room: forget the tile, it is fetched (from the browser cache) and tried again later
          t.state = 3;
          this.tiles.delete(t.key);
          continue;
        }
        t.tex = tex;
        t.state = 2;
        this.onGpu++;
        this.gen++;
        n++;
      }
    }
    if (this.uploads.length) this.onLoad();
  }

  /**
   * Uploads a picture as a texture, or returns null if the GPU did not take it (out of memory, lost
   * context). WebGL reports such a failure only through getError(); the texture is then "incomplete"
   * and samples as black, which the multiply blend spreads over the whole sheet. So it is checked here
   * and a failed texture is never kept.
   */
  private texture(src: TexImageSource): WebGLTexture | null {
    const gl = this.gl!;
    for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++); // clear older errors: only this upload counts
    const tex = gl.createTexture();
    if (!tex) return null;
    this.fill(gl, tex, src);
    const err = gl.getError();
    if (err === gl.NO_ERROR && !gl.isContextLost()) return tex;
    gl.deleteTexture(tex);
    this.lowMemory(err === gl.OUT_OF_MEMORY ? 'GPU out of memory' : `WebGL error ${err}`);
    return null;
  }

  /** The GPU refused memory: shrink what is kept (tiles, sharp patches) so the next uploads fit. */
  private lowMemory(why: string): void {
    const was = this.memScale;
    this.memScale = Math.max(MEM_FLOOR, this.memScale * 0.6);
    if (this.memScale !== was) console.warn(`WebGL compositor: ${why}; keeping less in GPU memory (x${this.memScale.toFixed(2)})`);
    this.dropAllPatches();
    this.evict();
  }

  private fill(gl: WebGLRenderingContext | WebGL2RenderingContext, tex: WebGLTexture, src: TexImageSource): void {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, src);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (this.gl2) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
  }

  private evict(): void {
    // A tile on the GPU is ~1.4 MB (512 px RGBA with its mipmaps). Up to 2.5x what is on screen is kept (the
    // neighbouring floors and zooms switch without a reload), within TILE_BUDGET_MB: integrated GPUs share a
    // few hundred MB and drop the whole context (a black plan) when pushed further.
    const cap = Math.round(TILE_BUDGET_MB / TILE_MB);
    const full = Math.max(Math.min(260, cap), Math.min(cap, Math.round(this.usedThisFrame * 2.5)), this.usedThisFrame + 8);
    // memScale is 1 unless the GPU has refused memory; tiles on screen this frame are never evicted
    const budget = this.memScale < 1 ? Math.max(this.usedThisFrame + 8, Math.round(full * this.memScale)) : full;
    if (this.onGpu <= budget) return;
    const gl = this.gl!;
    const old = [...this.tiles.entries()]
      .filter(([, t]) => t.state === 2 && !t.pinned && t.used < this.frame - 1)
      .sort((a, b) => a[1].used - b[1].used);
    for (const [k, t] of old) {
      if (this.onGpu <= budget * 0.85) break;
      gl.deleteTexture(t.tex);
      this.tiles.delete(k);
      this.onGpu--;
    }
    if (this.tiles.size > budget * 3) {
      for (const [k, t] of this.tiles) if (t.state === 3 && t.used < this.frame - 600) this.tiles.delete(k);
    }
  }

  preload(sheet: SheetInfo, m: Mat, pinBase = true): void {
    if (!this.ok) return;
    const base = baseLevel(sheet);
    if (pinBase) this.eachCell(sheet, base, 0, 0, sheet.width, sheet.height, (c, r) => void this.tile(sheet, base, c, r, true, true, true));
    const vis = this.visible(sheet, m);
    if (!vis) return;
    const lv = levelFor(sheet, Math.hypot(m[0], m[1]));
    if (lv !== base) this.eachCell(sheet, lv, ...vis, (c, r) => void this.tile(sheet, lv, c, r, true, false, true));
  }

  private visible(sheet: SheetInfo, m: Mat): [number, number, number, number] | null {
    const inv = invert(m);
    const cs = [apply(inv, [0, 0]), apply(inv, [this.W, 0]), apply(inv, [0, this.H]), apply(inv, [this.W, this.H])];
    const x0 = Math.max(0, Math.min(...cs.map((c) => c[0])));
    const y0 = Math.max(0, Math.min(...cs.map((c) => c[1])));
    const x1 = Math.min(sheet.width, Math.max(...cs.map((c) => c[0])));
    const y1 = Math.min(sheet.height, Math.max(...cs.map((c) => c[1])));
    return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null;
  }

  private eachCell(
    sheet: SheetInfo,
    level: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    fn: (c: number, r: number) => void,
  ): void {
    const s = 2 ** (sheet.maxLevel - level);
    const ts = sheet.tileSize;
    const cols = Math.ceil(Math.ceil(sheet.width / s) / ts);
    const rows = Math.ceil(Math.ceil(sheet.height / s) / ts);
    const c0 = Math.max(0, Math.floor(x0 / s / ts));
    const c1 = Math.min(cols - 1, Math.floor((x1 - 1e-6) / s / ts));
    const r0 = Math.max(0, Math.floor(y0 / s / ts));
    const r1 = Math.min(rows - 1, Math.floor((y1 - 1e-6) / s / ts));
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) fn(c, r);
  }

  /**
   * Lowest patch resolution, as a fraction of the screen's, still drawn while a better one is made. Normally a
   * patch is only shown at full resolution (tiles are as good otherwise); with line weights off the tiles show
   * the line weights, so a slightly enlarged hairline patch is the better stand-in (renderer sets this).
   */
  minPatchRatio = 0.985;

  /** The sheet's patch if its resolution suits `scale` (whether or not it covers the whole view). */
  private patchAt(sheet: SheetInfo, scale: number): Patch | null {
    const p = this.patches.get(sheet.id);
    if (!p || p.scale < scale * this.minPatchRatio || (!this.gl2 && p.scale > scale * 2.2)) return null;
    return p;
  }

  private patchFor(sheet: SheetInfo, vis: [number, number, number, number], scale: number): Patch | null {
    const p = this.patchAt(sheet, scale);
    if (!p) return null;
    const eps = 0.5 / scale;
    return vis[0] < p.x - eps || vis[1] < p.y - eps || vis[2] > p.x + p.w + eps || vis[3] > p.y + p.h + eps ? null : p;
  }

  hasPatch(sheet: SheetInfo, m: Mat): boolean {
    const vis = this.visible(sheet, m);
    return !vis || !!this.patchFor(sheet, vis, Math.hypot(m[0], m[1]));
  }

  /**
   * True when the sheet's patch is exactly right for this view: it covers what is visible, it was rendered at
   * `scale` (the resolution a new one would get), and, if it was made on the pixel grid, it is still on it.
   * Otherwise the patch may still be drawn (better than tiles) but a new one is worth rendering.
   */
  exactPatch(sheet: SheetInfo, m: Mat, scale: number): boolean {
    const vis = this.visible(sheet, m);
    if (!vis) return true;
    const p = this.patches.get(sheet.id);
    if (!p || Math.abs(p.scale / scale - 1) > 1e-4) return false;
    const eps = 0.5 / scale;
    if (vis[0] < p.x - eps || vis[1] < p.y - eps || vis[2] > p.x + p.w + eps || vis[3] > p.y + p.h + eps) return false;
    if (!p.grid) return true;
    const dx = m[0] * p.x + m[2] * p.y + m[4];
    const dy = m[1] * p.x + m[3] * p.y + m[5];
    return Math.abs(dx - Math.round(dx)) < 0.02 && Math.abs(dy - Math.round(dy)) < 0.02;
  }

  /** Keeps a sharp patch; false if the GPU did not take it (the tiles then stay on screen). */
  setPatch(id: string, src: TexImageSource, x: number, y: number, w: number, h: number, scale: number, pw: number, ph: number, grid = false): boolean {
    if (!this.ok) return false;
    this.dropPatch(id);
    const tex = this.texture(src);
    if (!tex) return false;
    this.patches.set(id, { tex, x, y, w, h, scale, bytes: pw * ph * 4, used: this.frame, grid });
    this.gen++;
    return true;
  }

  dropPatch(id: string): void {
    const p = this.patches.get(id);
    if (p) {
      this.gl?.deleteTexture(p.tex);
      this.patches.delete(id);
    }
  }

  dropAllPatches(): void {
    for (const id of [...this.patches.keys()]) this.dropPatch(id);
    this.gen++;
  }

  private localSheets = new Map<string, SheetInfo>();

  /** A tile of an uploaded drawing that was shown enlarged now exists rendered from the file: swap it in. */
  private refine(sheetId: string, level: number, c: number, r: number): void {
    const key = `${sheetId}/${level}/${c}_${r}`;
    const t = this.tiles.get(key);
    const sheet = this.localSheets.get(sheetId);
    if (!t || !sheet || !this.ok) return;
    if (t.state !== 2) return; // still on its way: it arrives as it is, and is asked for again when evicted
    localTile(sheet, level, c, r)
      .then((bmp) => {
        if (this.tiles.get(key) !== t || t.state !== 2 || t.bmp) return bmp.close();
        t.bmp = bmp;
        this.uploads.push(t);
        this.onLoad();
      })
      .catch(() => {});
  }

  /** Forgets every picture of a sheet (its file was replaced or removed). */
  forgetSheet(id: string): void {
    this.dropPatch(id);
    for (const [k, t] of [...this.tiles]) {
      if (!k.startsWith(id + '/')) continue;
      if (t.tex) {
        this.gl?.deleteTexture(t.tex);
        this.onGpu--;
      }
      t.bmp?.close();
      this.tiles.delete(k);
    }
    this.gen++;
  }

  trimPatches(keep: Set<string>, budgetBytes: number): void {
    budgetBytes *= this.memScale;
    let total = 0;
    for (const p of this.patches.values()) total += p.bytes;
    if (total <= budgetBytes) return;
    const old = [...this.patches.entries()].filter(([id]) => !keep.has(id)).sort((a, b) => a[1].used - b[1].used);
    for (const [id, p] of old) {
      if (total <= budgetBytes) break;
      total -= p.bytes;
      this.dropPatch(id);
    }
  }

  begin(W: number, H: number): void {
    const gl = this.gl!;
    this.frame++;
    this.usedThisFrame = 0;
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }
    this.W = W;
    this.H = H;
    if ((this.frame & 15) === 0) this.dropStale();
    this.upload(5);
    gl.viewport(0, 0, W, H);
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);
    gl.uniform2f(this.u.uView, W, H);
    gl.activeTexture(gl.TEXTURE0);
  }

  end(): void {
    this.evict();
  }

  private setClip(clip: Clip): void {
    const gl = this.gl!;
    if (!clip) gl.uniform4f(this.u.uClip, 0, 0, 0, 0);
    else if (clip.kind === 'circle') gl.uniform4f(this.u.uClip, 1, clip.x, clip.y, clip.r);
    else gl.uniform4f(this.u.uClip, clip.kind === 'right' ? 2 : 3, clip.x, 0, 0);
  }

  blank(clip: Clip): void {
    const gl = this.gl!;
    gl.disable(gl.BLEND);
    this.setClip(clip);
    gl.uniform4f(this.u.uHole, 0, 0, 0, 0);
    gl.uniform1f(this.u.uSolid, 1);
    gl.uniform3f(this.u.uM0, 1, 0, 0);
    gl.uniform3f(this.u.uM1, 0, 1, 0);
    gl.uniform4f(this.u.uRect, 0, 0, this.W, this.H);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.uniform1f(this.u.uSolid, 0);
  }

  draw(sheet: SheetInfo, m: Mat, style: SheetStyle, clip: Clip = null): boolean {
    const vis = this.visible(sheet, m);
    if (!vis) return true;
    const gl = this.gl!;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.DST_COLOR, gl.ZERO);
    this.setClip(clip);
    const ta = style.tint ? Math.max(0, Math.min(1, style.tintAmt)) : 0;
    const [tr, tg, tb] = style.tint ? rgb(style.tint) : [0, 0, 0];
    gl.uniform3f(this.u.uTint, tr, tg, tb);
    gl.uniform1f(this.u.uAlpha, style.alpha);
    gl.uniform1f(this.u.uTintAmt, ta);
    gl.uniform1f(this.u.uFilter, style.filter);
    gl.uniform1f(this.u.uHalf, style.halftone);
    gl.uniform3f(this.u.uM0, m[0], m[2], m[4]);
    gl.uniform3f(this.u.uM1, m[1], m[3], m[5]);

    const scale = Math.hypot(m[0], m[1]);
    gl.uniform4f(this.u.uHole, 0, 0, 0, 0);
    const drawPatch = (p: Patch) => {
      p.used = this.frame;
      gl.uniform4f(this.u.uHole, 0, 0, 0, 0);
      gl.bindTexture(gl.TEXTURE_2D, p.tex);
      gl.uniform4f(this.u.uRect, p.x, p.y, p.w, p.h);
      gl.uniform4f(this.u.uUv, 0, 0, 1, 1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    const patch = this.patchFor(sheet, vis, scale);
    if (patch) {
      drawPatch(patch);
      return true;
    }
    // A patch that covers only part of the view (the view was panned past it): it keeps its part, and the
    // tiles fill in only the rest, instead of the whole sheet falling back to the tiles until a new patch is made.
    let part = this.patchAt(sheet, scale);
    if (part && (part.x >= vis[2] || part.y >= vis[3] || part.x + part.w <= vis[0] || part.y + part.h <= vis[1])) part = null;
    const hole = part ? [part.x, part.y, part.x + part.w, part.y + part.h] : null;
    if (hole) gl.uniform4f(this.u.uHole, hole[0], hole[1], hole[2], hole[3]);

    const lv = levelFor(sheet, scale);
    const base = baseLevel(sheet);
    const ts = sheet.tileSize;
    const ov = sheet.overlap;
    const s = 2 ** (sheet.maxLevel - lv);
    const lw = Math.ceil(sheet.width / s);
    const lh = Math.ceil(sheet.height / s);
    let complete = true;
    this.eachCell(sheet, lv, ...vis, (c, r) => {
      // a tile wholly under the patch is not needed
      if (hole && c * ts * s >= hole[0] && r * ts * s >= hole[1] && Math.min((c + 1) * ts, lw) * s <= hole[2] && Math.min((r + 1) * ts, lh) * s <= hole[3]) return;
      this.usedThisFrame++;
      let t = this.tile(sheet, lv, c, r, true, lv === base);
      let ulv = lv;
      let uc = c;
      let ur = r;
      if (!t || t.state !== 2) {
        complete = false;
        t = null;
        for (let k = lv - 1; k >= base; k--) {
          const sh = lv - k;
          const fb = this.tile(sheet, k, c >> sh, r >> sh, k === base, k === base);
          if (fb && fb.state === 2) {
            t = fb;
            ulv = k;
            uc = c >> sh;
            ur = r >> sh;
            break;
          }
        }
        if (!t) return;
      }
      const x0 = c * ts * s;
      const y0 = r * ts * s;
      const x1 = Math.min((c + 1) * ts, lw) * s;
      const y1 = Math.min((r + 1) * ts, lh) * s;
      const us = 2 ** (sheet.maxLevel - ulv);
      const ox = uc * ts - (uc > 0 ? ov : 0);
      const oy = ur * ts - (ur > 0 ? ov : 0);
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.uniform4f(this.u.uRect, x0, y0, x1 - x0, y1 - y0);
      gl.uniform4f(this.u.uUv, (x0 / us - ox) / t.w, (y0 / us - oy) / t.h, (x1 - x0) / us / t.w, (y1 - y0) / us / t.h);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    });
    if (part) drawPatch(part);
    return complete;
  }

  stats(): { tiles: number; patches: number; patchMB: number } {
    let bytes = 0;
    for (const p of this.patches.values()) bytes += p.bytes;
    return { tiles: this.onGpu, patches: this.patches.size, patchMB: Math.round(bytes / 1e6) };
  }
}
