// Where the plan canvas sits on the page. Every pointer move needs it to turn the mouse position into
// a position on the plan, and asking the browser each time (getBoundingClientRect) makes it lay the
// page out again whenever anything changed since the last frame, the status bar's text for one. So it
// is read once and kept until the canvas changes size, the window changes, or the mouse button goes
// down (a click always works from a fresh reading).
let watched: HTMLCanvasElement | null = null;
let box: DOMRect | null = null;

function watch(canvas: HTMLCanvasElement): void {
  watched = canvas;
  const drop = () => {
    box = null;
  };
  new ResizeObserver(drop).observe(canvas);
  window.addEventListener('resize', drop);
  window.addEventListener('scroll', drop, true);
  window.addEventListener('pointerdown', drop, true);
}

export function canvasBox(canvas: HTMLCanvasElement): DOMRect {
  if (canvas !== watched) {
    if (watched) return canvas.getBoundingClientRect(); // some other canvas: not kept
    watch(canvas);
  }
  return (box ??= canvas.getBoundingClientRect());
}
