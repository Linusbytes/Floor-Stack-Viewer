import { isDropped, localTile, onLocalRefined } from './local/localsheets.ts';
import type { SheetInfo } from './types.ts';

interface Tile {
  img: HTMLImageElement | ImageBitmap;
  ready: boolean;
  retryAt?: number;
  pinned: boolean;
}

export interface TileRect {
  c: number;
  r: number;
  /** destination rectangle in full-resolution sheet pixels */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Coarsest level kept permanently in memory: the whole sheet in at most 2x2 tiles. */
export function baseLevel(sheet: SheetInfo): number {
  const big = Math.max(sheet.width, sheet.height);
  return sheet.maxLevel - Math.max(0, Math.floor(Math.log2(big / sheet.tileSize)));
}

/** Pyramid level to draw for a given screen-pixels-per-sheet-pixel scale. */
export function levelFor(sheet: SheetInfo, pxScale: number): number {
  const l = sheet.maxLevel + Math.ceil(Math.log2(pxScale) - 0.15);
  return Math.max(baseLevel(sheet), Math.min(sheet.maxLevel, l));
}

/** Tiles of `level` that intersect the sheet-pixel rectangle. */
export function tilesInRect(sheet: SheetInfo, level: number, x0: number, y0: number, x1: number, y1: number): TileRect[] {
  const f = 2 ** (sheet.maxLevel - level);
  const lw = Math.ceil(sheet.width / f);
  const lh = Math.ceil(sheet.height / f);
  const T = sheet.tileSize;
  const ov = sheet.overlap;
  const cols = Math.ceil(lw / T);
  const rows = Math.ceil(lh / T);
  const c0 = Math.max(0, Math.floor(x0 / f / T));
  const c1 = Math.min(cols - 1, Math.floor(x1 / f / T));
  const r0 = Math.max(0, Math.floor(y0 / f / T));
  const r1 = Math.min(rows - 1, Math.floor(y1 / f / T));
  const out: TileRect[] = [];
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const px0 = c * T - (c > 0 ? ov : 0);
      const px1 = Math.min((c + 1) * T + ov, lw);
      const py0 = r * T - (r > 0 ? ov : 0);
      const py1 = Math.min((r + 1) * T + ov, lh);
      out.push({ c, r, x: px0 * f, y: py0 * f, w: (px1 - px0) * f, h: (py1 - py0) * f });
    }
  }
  return out;
}

export class TileCache {
  private map = new Map<string, Tile>();
  private readyCount = 0;
  /** increases every time a tile finishes loading */
  gen = 0;
  /** tiles requested that have neither arrived nor failed yet */
  pending = 0;

  private baseUrl: string;
  private onLoad: () => void;
  private limit: number;

  constructor(baseUrl: string, onLoad: () => void, limit = 420) {
    this.baseUrl = baseUrl;
    this.onLoad = onLoad;
    this.limit = limit;
    // a tile of an uploaded drawing first shown enlarged, now rendered from the file: the new picture replaces it
    onLocalRefined((id, level, c, r) => {
      const key = `${id}/${level}/${c}_${r}`;
      const t = this.map.get(key);
      const sheet = this.localSheets.get(id);
      if (!t || !t.ready || !sheet) return;
      localTile(sheet, level, c, r)
        .then((bmp) => {
          if (this.map.get(key) !== t) return bmp.close();
          if (t.img instanceof ImageBitmap) t.img.close();
          t.img = bmp;
          this.gen++;
          this.onLoad();
        })
        .catch(() => {});
    });
  }
  private localSheets = new Map<string, SheetInfo>();

  preloadBegin(): void {
    for (const tile of this.map.values()) tile.pinned = false;
  }

  /** Returns the decoded image, or null while it is loading (the load is started). */
  get(sheet: SheetInfo, level: number, c: number, r: number, pinned = false): HTMLImageElement | ImageBitmap | null {
    const key = `${sheet.id}/${level}/${c}_${r}`;
    let t = this.map.get(key);
    if (t?.retryAt && performance.now() >= t.retryAt) {
      this.map.delete(key);
      t = undefined;
    }
    if (t) {
      // refresh LRU position
      this.map.delete(key);
      this.map.set(key, t);
      if (pinned) t.pinned = true;
      return t.ready ? t.img : null;
    }
    if (sheet.local) {
      // an uploaded drawing: the tile is made from the file (local/localsheets.ts)
      this.localSheets.set(sheet.id, sheet);
      const lt: Tile = { img: null as unknown as ImageBitmap, ready: false, pinned };
      this.map.set(key, lt);
      this.pending++;
      localTile(sheet, level, c, r)
        .then((bmp) => {
          if (this.map.get(key) !== lt) return bmp.close();
          lt.img = bmp;
          lt.ready = true;
          this.readyCount++;
          this.gen++;
          this.evict();
          this.onLoad();
        })
        .catch((err) => {
          if (isDropped(err) && this.map.get(key) === lt) {
            this.map.delete(key); // asked for again if still on screen
            this.onLoad();
          } else lt.retryAt = performance.now() + 3000;
        })
        .finally(() => this.pending--);
      return null;
    }
    const img = new Image();
    t = { img, ready: false, pinned };
    this.map.set(key, t);
    const tile = t;
    img.decoding = 'async';
    img.src = `${this.baseUrl}${sheet.tiles}/${level}/${c}_${r}.${sheet.format}`;
    img
      .decode()
      .then(() => {
        if (this.map.get(key) !== tile) return;
        tile.ready = true;
        this.readyCount++;
        this.gen++;
        this.evict();
        this.onLoad();
      })
      .catch(() => {
        tile.retryAt = performance.now() + 3000;
      })
      .finally(() => {
        this.pending--;
      });
    this.pending++;
    return null;
  }

  private evict(): void {
    if (this.readyCount <= this.limit) return;
    for (const [key, t] of this.map) {
      if (this.readyCount <= this.limit * 0.85) break;
      if (t.pinned || !t.ready) continue;
      this.map.delete(key);
      this.readyCount--;
      if (t.img instanceof ImageBitmap) t.img.close();
    }
  }

  /** Forgets every tile of a sheet (its file was replaced or removed). */
  forgetSheet(id: string): void {
    this.localSheets.delete(id);
    for (const [k, t] of [...this.map]) {
      if (!k.startsWith(id + '/')) continue;
      this.map.delete(k);
      if (t.ready) this.readyCount--;
      if (t.img instanceof ImageBitmap) t.img.close();
    }
    this.gen++;
  }
}
