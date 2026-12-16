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
  /**
   * The sheet's ink covers what is under it instead of darkening it (a layer lying on another layer of the
   * same floor): where both have a line, this one shows. Paper stays see-through. Only without a tint.
   */
  over?: boolean;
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
  /** cancels the download while the tile is still on its way */
  abort: AbortController | null;
  /** an uploaded drawing's tile, made in the browser */
  bmp: ImageBitmap | null;
  /** 0 loading, 1 decoded and waiting for upload, 2 on the GPU, 3 failed */
  state: 0 | 1 | 2 | 3;
  pinned: boolean;
  w: number;
  h: number;
  used: number;
  key: string;
  /** the preload pass that fetched it ahead (0: asked for by a frame) */
  ahead: number;
}

/** Uploaded tiles are drawn at once and confirmed with the GPU (getError, which can stall) at most this often, ms. */
const CHECK_MS = 200;
/** Frames a tile may stay unwanted while still downloading before its request is dropped (fast pans). */
const STALE_FRAMES = 45;
/** A tile request with no answer after this long is ended and tried again (generous: Fast 3G queues many tiles). */
const TILE_STALL_MS = 45000;
/** Tries of one failed tile before waiting for the browser to report the connection back. */
const TILE_RETRIES = 6;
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
uniform float uOver;      // 1: ink covers what is under it (premultiplied output), 0: multiplied onto it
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
  if (uOver > 0.5) {
    // how much ink there is: none on white paper, full on any saturated or black line
    float lo = min(c.r, min(c.g, c.b));
    gl_FragColor = vec4((c - lo) * uAlpha, (1.0 - lo) * uAlpha);
    return;
  }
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
  /** increases whenever every texture is forgotten (lost context): look-ahead done before then is gone */
  epoch = 0;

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
    addEventListener('online', () => this.retryFailed());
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
    for (const name of ['uRect', 'uUv', 'uM0', 'uM1', 'uView', 'uTex', 'uTint', 'uAlpha', 'uTintAmt', 'uFilter', 'uHalf', 'uSolid', 'uOver', 'uClip', 'uHole']) {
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
    this.unconfirmed = [];
    this.fence = null;
    clearTimeout(this.checkTimer);
    this.checkTimer = 0;
    this.patches.clear();
    this.shelf.clear();
    this.onGpu = 0;
    this.epoch++;
  }

  private tile(sheet: SheetInfo, level: number, c: number, r: number, fetch: boolean, pin = false, ahead = false): Tile | null {
    const key = `${sheet.id}/${level}/${c}_${r}`;
    let t = this.tiles.get(key);
    if (t) {
      t.used = this.frame;
      if (pin) t.pinned = true;
      if (ahead) t.ahead = this.aheadGen;
      return t;
    }
    if (!fetch) return null;
    if (sheet.local) {
      // an uploaded drawing: the tile is made from the file (local/localsheets.ts), not downloaded
      this.localSheets.set(sheet.id, sheet);
      const lt: Tile = { tex: null, abort: null, bmp: null, state: 0, pinned: pin, w: 0, h: 0, used: this.frame, key, ahead: ahead ? this.aheadGen : 0 };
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
    // Fetched as a blob and decoded straight to an ImageBitmap: the decoding happens off this thread and the
    // bitmap is ready for the GPU. (An <img> handed to texImage2D was converted on this thread at upload time,
    // about 6 ms a tile in a profile of zooming; createImageBitmap(img) only moved that cost.)
    const abort = new AbortController();
    t = { tex: null, abort, bmp: null, state: 0, pinned: pin, w: 0, h: 0, used: this.frame, key, ahead: ahead ? this.aheadGen : 0 };
    this.tiles.set(key, t);
    const entry = t;
    this.pending++;
    // a body that stops arriving (a dropped connection that is never reported) is ended, so it can be tried again.
    // Timed from the response, not the request: on a slow link a request can wait in the browser's queue far longer.
    let stalled = false;
    let watchdog = 0;
    // what is on screen now first; tiles fetched ahead (other levels, base pyramid) behind it
    window.fetch(`${this.baseUrl}${sheet.tiles}/${level}/${c}_${r}.${sheet.format}`, { signal: abort.signal, priority: ahead ? 'low' : 'high' } as RequestInit)
      .then((res) => {
        if (!res.ok) throw Object.assign(new Error(String(res.status)), { status: res.status });
        watchdog = window.setTimeout(() => {
          stalled = true;
          abort.abort();
        }, TILE_STALL_MS);
        return res.blob();
      })
      .then((blob) => createImageBitmap(blob))
      .then((bmp) => {
        entry.abort = null;
        if (this.tiles.get(key) !== entry || entry.state !== 0) return bmp.close();
        entry.bmp = bmp;
        entry.state = 1;
        entry.w = bmp.width;
        entry.h = bmp.height;
        this.uploads.push(entry);
        this.onLoad();
      })
      .catch((err: { status?: number }) => {
        const dropped = entry.abort === null && !stalled; // cancelled by dropStale (the view moved on)
        entry.state = 3;
        entry.abort = null;
        // A network failure, a stall or a server error is tried again after a growing pause (1 s, 2 s, 4 s ... 30 s):
        // the failed tile is forgotten, so the next frame that still shows it asks for it afresh (a coarser tile is
        // drawn meanwhile). A missing file (404) is not asked for again.
        if (dropped || err?.status === 404) return;
        const n = (this.failures.get(key) ?? 0) + 1;
        this.failures.set(key, n);
        if (n > TILE_RETRIES) return; // given up until the connection comes back (see 'online' below)
        window.setTimeout(() => {
          if (this.tiles.get(key) !== entry) return;
          this.tiles.delete(key);
          this.onLoad();
        }, Math.min(30000, 1000 * 2 ** (n - 1)));
      })
      .finally(() => {
        clearTimeout(watchdog);
        if (entry.state !== 3) this.failures.delete(key);
        this.pending--;
      });
    return t;
  }

  /** failed downloads per tile key (for the pause before the next try) */
  private failures = new Map<string, number>();
  /** The connection is back: every tile that failed is asked for again by the next frame that shows it. */
  private retryFailed(): void {
    this.failures.clear();
    for (const [k, t] of [...this.tiles]) if (t.state === 3 && !this.localSheets.has(k.slice(0, k.indexOf('/')))) this.tiles.delete(k);
    this.onLoad();
  }

  /** Cancels downloads of tiles nobody has asked for in a while (the view moved on), so new ones are not queued behind them. */
  private dropStale(): void {
    for (const t of [...this.tiles.values()]) {
      // fetched ahead by the latest preload pass: still wanted, though no frame has drawn it yet. (Before, these
      // were cancelled after 45 frames of anything, a hover or an animation, and the look-ahead came to nothing.)
      if (t.ahead === this.aheadGen) continue;
      if (t.state !== 0 || t.pinned || !t.abort || this.frame - t.used < STALE_FRAMES) continue;
      const abort = t.abort;
      t.abort = null;
      t.state = 3;
      this.tiles.delete(t.key); // asked for again later, it starts afresh
      abort.abort(); // the request stops; its promise rejects, which settles `pending`
    }
  }

  /** uploaded and already drawn, not yet confirmed by the GPU (see upload) */
  private unconfirmed: { t: Tile; tex: WebGLTexture; replaces: boolean }[] = [];
  private oddErrors = 0;
  /** WebGL 2: signals when the GPU has finished the latest uploads, so asking about them does not wait */
  private fence: WebGLSync | null = null;
  private fenceWaits = 0;
  /** when the uploads were last confirmed (getError), and the timer that brings the next confirmation */
  private lastCheck = 0;
  private checkTimer = 0;

  /**
   * Uploads decoded tiles for up to `budgetMs`, and confirms earlier uploads at most every CHECK_MS.
   *
   * WebGL reports a texture the GPU did not take only through getError(), and a failed texture samples as
   * black. But getError() waits for the GPU process to finish what it was sent: even after a fence said the
   * uploads were done, a single call was measured at 249 ms with three stacks shown (stack flips, zoom). So
   * a tile is drawn as soon as it is uploaded, and the uploads since the last check are confirmed together,
   * at most every CHECK_MS and once the latest fence has passed (WebGL 1 has no fences: there it is asked when
   * CHECK_MS is up). If the GPU did not take them, they are dropped and asked for again: a coarser tile shows
   * meanwhile, so a tile may flash dark for a moment, but none stays black.
   */
  private upload(budgetMs: number): void {
    const gl = this.gl!;
    if (this.unconfirmed.length) {
      const now = performance.now();
      let ready = now - this.lastCheck >= CHECK_MS;
      if (ready && this.fence) {
        const g2 = gl as WebGL2RenderingContext;
        // not finished yet: look again next frame (after half a second of that, ask anyway)
        if (g2.clientWaitSync(this.fence, 0, 0) === g2.TIMEOUT_EXPIRED && ++this.fenceWaits < 30) {
          ready = false;
          this.onLoad();
        } else {
          g2.deleteSync(this.fence);
          this.fence = null;
        }
      }
      if (ready) this.confirm(gl, now);
      else if (!this.checkTimer && now - this.lastCheck < CHECK_MS) {
        this.checkTimer = window.setTimeout(() => {
          this.checkTimer = 0;
          this.onLoad();
        }, Math.max(0, CHECK_MS - (now - this.lastCheck)));
      }
    }
    const t0 = performance.now();
    let made = 0;
    while (this.uploads.length && (made < 2 || performance.now() - t0 < budgetMs)) {
      const t = this.uploads.shift()!;
      // state 2 with a bitmap: a tile first shown enlarged, now rendered from the file, takes the old one's place
      const replaces = t.state === 2 && !!t.bmp;
      const src = replaces || t.state === 1 ? t.bmp : null;
      if (!src) continue;
      const tex = this.tiles.get(t.key) === t ? gl.createTexture() : null; // a tile dropped meanwhile is not uploaded
      if (tex) this.fill(gl, tex, src);
      src.close();
      t.bmp = null;
      if (tex) {
        made++;
        if (replaces) {
          // the old picture stays until the new one is confirmed
          this.unconfirmed.push({ t, tex, replaces });
        } else {
          t.tex = tex;
          t.state = 2;
          this.onGpu++;
          this.unconfirmed.push({ t, tex, replaces });
        }
      } else if (!replaces) {
        t.state = 3;
        this.tiles.delete(t.key);
      }
    }
    if (made) {
      this.gen++;
      if (this.gl2) {
        const g2 = gl as WebGL2RenderingContext;
        if (this.fence) g2.deleteSync(this.fence);
        this.fence = g2.fenceSync(g2.SYNC_GPU_COMMANDS_COMPLETE, 0);
        this.fenceWaits = 0;
        gl.flush();
      }
    }
    if (this.uploads.length) this.onLoad();
    else if (made && this.fence) this.onLoad(); // next frame looks at the fence
  }

  /** Asks the GPU whether the uploads since the last check were taken; those it did not take are dropped. */
  private confirm(gl: WebGLRenderingContext | WebGL2RenderingContext, now: number): void {
    const batch = this.unconfirmed;
    this.unconfirmed = [];
    this.lastCheck = now;
    clearTimeout(this.checkTimer);
    this.checkTimer = 0;
    const err = gl.getError();
    const lost = gl.isContextLost();
    if (err !== gl.NO_ERROR || lost) {
      // none of the batch is kept: the tiles are forgotten, fetched again (from the browser cache) and tried later
      for (const { t, tex, replaces } of batch) {
        if (replaces) {
          gl.deleteTexture(tex);
          continue;
        }
        if (this.tiles.get(t.key) === t && t.tex === tex) {
          gl.deleteTexture(tex);
          this.onGpu--;
          t.state = 3;
          this.tiles.delete(t.key);
        } // else evicted or removed meanwhile: its texture is already gone
      }
      this.gen++;
      this.onLoad(); // the next frame asks for the dropped tiles again and draws coarser ones meanwhile
      // out of memory: keep less from now on. Another error may have come from a draw call in between: the
      // batch is simply tried again, and only if that keeps happening is it treated as a lack of memory.
      if (lost || err === gl.OUT_OF_MEMORY || ++this.oddErrors >= 3) {
        this.oddErrors = 0;
        this.lowMemory(err === gl.OUT_OF_MEMORY ? 'GPU out of memory' : `WebGL error ${err}`);
      }
      return;
    }
    this.oddErrors = 0;
    let swapped = false;
    for (const { t, tex, replaces } of batch) {
      if (!replaces) continue;
      if (this.tiles.get(t.key) !== t || t.state !== 2) {
        gl.deleteTexture(tex); // the tile was removed meanwhile
        continue;
      }
      gl.deleteTexture(t.tex);
      t.tex = tex;
      swapped = true;
    }
    if (swapped) this.gen++;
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
    this.dropShelf();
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

  /** counts the preload passes: tiles asked ahead by the latest one are not cancelled as stale */
  private aheadGen = 1;
  /** A new preload pass begins (the view settled somewhere else): what only the pass before wanted may be dropped. */
  preloadBegin(): void {
    this.aheadGen++;
    for (const t of this.tiles.values()) t.pinned = false;
  }

  /**
   * Fetches what a sheet will need next. `zoomToo` (the focus floor): also the next finer tiles around the
   * middle of the view and the next coarser ones, so a zoom step has its tiles before the first frame.
   */
  preload(sheet: SheetInfo, m: Mat, pinBase = true, zoomToo = false): void {
    if (!this.ok) return;
    if (zoomToo) {
      const v = this.visible(sheet, m);
      if (v) {
        const lv0 = levelFor(sheet, Math.hypot(m[0], m[1]));
        const b = baseLevel(sheet);
        if (lv0 + 1 <= sheet.maxLevel) {
          const cx = (v[0] + v[2]) / 2, cy = (v[1] + v[3]) / 2, hw = (v[2] - v[0]) / 4, hh = (v[3] - v[1]) / 4;
          this.eachCell(sheet, lv0 + 1, cx - hw, cy - hh, cx + hw, cy + hh, (c, r) => void this.tile(sheet, lv0 + 1, c, r, true, false, true));
        }
        if (lv0 - 1 > b) this.eachCell(sheet, lv0 - 1, ...v, (c, r) => void this.tile(sheet, lv0 - 1, c, r, true, false, true));
      }
    }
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
  exactPatch(sheet: SheetInfo, m: Mat, scale: number, onShelf = false): boolean {
    const vis = this.visible(sheet, m);
    if (!vis) return true;
    const p = (onShelf ? this.shelf : this.patches).get(sheet.id);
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

  // ---- the shelf: patches of the other line-weight kind (Ctrl+5) ----
  // Switching line weights used to delete every patch, so each switch waited for pdf.js again (seconds).
  // The patches of the kind not on screen are kept here instead, and the sharp pass can prepare them in idle
  // time, so a switch only exchanges the two sets.
  private shelf = new Map<string, Patch>();

  /** Line weights were switched: the shelved kind goes on screen, the shown kind onto the shelf (within `budgetBytes`). */
  swapPatches(budgetBytes: number): void {
    [this.patches, this.shelf] = [this.shelf, this.patches];
    budgetBytes *= this.memScale;
    let total = 0;
    for (const p of this.shelf.values()) total += p.bytes;
    for (const [id, p] of [...this.shelf.entries()].sort((a, b) => a[1].used - b[1].used)) {
      if (total <= budgetBytes) break;
      total -= p.bytes;
      this.dropShelfPatch(id);
    }
    this.gen++;
  }

  /** Keeps a patch of the kind that is not on screen; false if the GPU did not take it. */
  setShelfPatch(id: string, src: TexImageSource, x: number, y: number, w: number, h: number, scale: number, pw: number, ph: number, grid = false): boolean {
    if (!this.ok) return false;
    this.dropShelfPatch(id);
    const tex = this.texture(src);
    if (!tex) return false;
    this.shelf.set(id, { tex, x, y, w, h, scale, bytes: pw * ph * 4, used: this.frame, grid });
    return true;
  }

  dropShelfPatch(id: string): void {
    const p = this.shelf.get(id);
    if (p) {
      this.gl?.deleteTexture(p.tex);
      this.shelf.delete(id);
    }
  }

  private dropShelf(): void {
    for (const id of [...this.shelf.keys()]) this.dropShelfPatch(id);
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
    this.dropShelfPatch(id);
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
    const over = !!style.over && !style.tint;
    if (over) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    else gl.blendFunc(gl.DST_COLOR, gl.ZERO);
    gl.uniform1f(this.u.uOver, over ? 1 : 0);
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
