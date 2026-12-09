// Cross-floor crosshair (X): full-canvas hairs at the cursor or pinned to a
// building coordinate (Shift+click), so the same spot can be checked across
// floors while scrolling.
import { S, emit, saveSettings, toast } from './state.ts';
import type { Pt } from './types.ts';

export const X: { pin: Pt | null; cursor: Pt | null } = {
  pin: null,
  cursor: null,
};

export function toggleCrosshair(): void {
  S.settings.crosshair = !S.settings.crosshair;
  X.pin = null;
  saveSettings();
  emit('render', 'status');
  toast(S.settings.crosshair ? 'Crosshair on – Shift+click pins it to a point' : 'Crosshair off');
}

export function pinCrosshair(p: Pt): void {
  S.settings.crosshair = true;
  X.pin = [p[0], p[1]];
  saveSettings();
  emit('render', 'status');
}

export function unpinCrosshair(): void {
  X.pin = null;
  emit('render', 'status');
}

export function escapeCrosshair(): boolean {
  if (!S.settings.crosshair) return false;
  if (X.pin) unpinCrosshair();
  else toggleCrosshair();
  return true;
}

export function crosshairStatus(): string | null {
  if (!S.settings.crosshair) return null;
  if (!X.pin) return 'CROSSHAIR: Shift+click pins it';
  let s = `CROSSHAIR pinned at X ${X.pin[0].toFixed(1)}  Y ${X.pin[1].toFixed(1)}`;
  if (S.cursor) {
    const fmt = (d: number) => (d < 0 ? '−' : '+') + Math.abs(d).toFixed(0);
    s += `  (cursor ${fmt(S.cursor[0] - X.pin[0])}, ${fmt(S.cursor[1] - X.pin[1])})`;
  }
  return s;
}

export function drawCrosshair(ctx: CanvasRenderingContext2D, W: number, H: number, toScreen: (p: Pt) => Pt): void {
  if (!S.settings.crosshair) return;
  const p = X.pin ? toScreen(X.pin) : X.cursor;
  if (!p) return;
  const x = Math.round(p[0]) + 0.5;
  const y = Math.round(p[1]) + 0.5;
  const gap = X.pin ? 0 : 7;
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.setLineDash([]);
  ctx.lineCap = 'butt';
  for (const [w, col] of [
    [X.pin ? 5 : 3, 'rgba(255,255,255,0.8)'],
    [X.pin ? 1.5 : 1, '#000000'],
  ] as const) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(x - gap, y);
    ctx.moveTo(x + gap, y);
    ctx.lineTo(W, y);
    ctx.moveTo(x, 0);
    ctx.lineTo(x, y - gap);
    ctx.moveTo(x, y + gap);
    ctx.lineTo(x, H);
    ctx.lineWidth = w;
    ctx.strokeStyle = col;
    ctx.stroke();
  }
  if (X.pin) {
    for (const [w, col] of [
      [5, '#ffffff'],
      [2.2, '#e03131'],
    ] as const) {
      ctx.beginPath();
      ctx.arc(x, y, 10, 0, Math.PI * 2);
      ctx.lineWidth = w;
      ctx.strokeStyle = col;
      ctx.stroke();
    }
  }
  ctx.restore();
}
