// PDF export of the current view: the composed canvas (ghosts, risers, comment pins)
// on one landscape A3 page with a footer line. The PDF itself is written by pdf.ts.
import { APP_TITLE } from './appName.ts';
import { diffActive } from './diff.ts';
import { buildPdf, flateImage, type PdfImage } from './pdf.ts';
import { view3dOn } from './view3d.ts';
import type { Renderer } from './renderer.ts';
import { S, isGhost, referenceId, toast } from './state.ts';

/** Long edge of the exported image, device px: A3 at about 240 dpi. */
const TARGET_PX = 4000;
const MAX_BOOST = 3;
/** How long to wait for the finer tiles before settling for the screen resolution. */
const TILE_WAIT_MS = 15000;
/** Above this the lossless image is swapped for a JPEG. */
const MAX_LOSSLESS_BYTES = 12 * 1024 * 1024;

let busy = false;

/** The footer line: project, focus level, ghost levels, sheet sets, date. */
export function pdfFooter(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const when = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}`;
  const st = S.settings;
  const parts = [S.project.name];
  if (S.mode === 'align') {
    parts.push(`Alignment check: ${S.alignSheet ?? 'no sheet'} over reference ${referenceId()}`);
  } else {
    const flat = !view3dOn();
    parts.push(`Focus level ${S.levels[S.focus]}`);
    const ghosts = S.levels.filter((_, i) => isGhost(i));
    if (!flat) parts.push('3D exploded view of all levels');
    else if (diffActive()) parts.push('Diff view');
    else parts.push(ghosts.length ? `Ghost levels ${ghosts.join(', ')} at ${Math.round(st.ghostOpacity * 100)}%` : 'No ghost levels');
    const sets = S.project.sets.filter((s) => st.activeSets.includes(s.id)).map((s) => s.name);
    parts.push(`Sheet sets: ${sets.join(', ') || 'none'}`);
    if (flat) parts.push(`Zoom ${Math.round(S.view.zoom * 100)}%`);
  }
  if (S.mode === 'align') parts.push(`Zoom ${Math.round(S.view.zoom * 100)}%`);
  parts.push(when, APP_TITLE);
  return parts.join('  ·  ');
}

export async function viewPdf(renderer: Renderer): Promise<{ name: string; bytes: Uint8Array; image: PdfImage; boost: number } | null> {
  if (busy) return null;
  busy = true;
  try {
    toast('Rendering the view for PDF…');
    await new Promise((r) => setTimeout(r, 30)); // let the message paint
    const dpr = window.devicePixelRatio || 1;
    const long = Math.max(renderer.width, renderer.height) * dpr;
    // no point rendering finer than the sheets themselves (1 sheet px), bar a little for the markers
    const useful = 1.5 / (S.view.zoom * dpr);
    const want = Math.max(1, Math.min(MAX_BOOST, TARGET_PX / long, useful));
    const date = new Date();
    const footer = pdfFooter(date);
    const { canvas, boost } = await renderer.snapshot(want, TILE_WAIT_MS);
    if (boost < want) toast('Finer tiles did not load in time: PDF exported at screen resolution');

    const { width, height } = canvas;
    const ctx = canvas.getContext('2d')!;
    // deflate level 4: level 6 takes half as long again for 1% less
    let image: PdfImage = flateImage(ctx.getImageData(0, 0, width, height).data, width, height, 4, 4);
    if (image.data.length > MAX_LOSSLESS_BYTES) {
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.92));
      if (blob) image = { width, height, filter: 'DCTDecode', data: new Uint8Array(await blob.arrayBuffer()) };
    }
    canvas.width = canvas.height = 0;
    const title = `${S.project.name} ${S.levels[S.focus]}`;
    const bytes = buildPdf({ image, footer, title, date });
    return { name: `${title}.pdf`.replace(/[\\/:*?"<>|]/g, '_'), bytes, image, boost };
  } catch (err: any) {
    toast(`PDF export failed: ${err?.message ?? err}`);
    return null;
  } finally {
    busy = false;
  }
}
