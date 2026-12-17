import { APP_TITLE } from './appName.ts';
import { canvasBox } from './canvasBox.ts';
import './style.css';
import './search/search.css';
import './markup/binderDialog.css';
import './local/paths.css';
import * as A from './actions.ts';
import { aidClick, aidEscape3d, aidEscapeCrosshair, aidKey, initAids } from './aids.ts';
import { clampWindow, normalisePicked } from './depth.ts';
import * as Notes from './notes.ts';
import { initNotes } from './notesUi.ts';
import { initOrient, orientKey } from './orient.ts';
import { initLens, lensEscape, lensKey, swipeSwapKey } from './lens.ts';
import { Register } from './register.ts';
import { Renderer } from './renderer.ts';
import {
  S,
  defaultSettings,
  defaultTint,
  emit,
  hash,
  on,
  rebuildRisers,
  riserByKey,
  store,
  toast,
  type Settings,
} from './state.ts';
import type { Project } from './types.ts';
import { initUI, updateStatus } from './ui.ts';
import { gotoIssueId, initIssues, makeIssue, renderIssues, showIssue } from './issues/issuesUi.ts';
import { initComments, renderComments } from './markup/commentsUi.ts';
import { initMeasurePanel } from './markup/measurePanel.ts';
import { bbox } from './markup/model.ts';
import { standaloneStem } from './markup/binderPlan.ts';
import { exportStem, importMarkups } from './markup/io.ts';
import { bindNav, gotoBox, gotoMarkup } from './markup/nav.ts';
import { MK, byId, loadMarkups, onMarkups, selectedMarkups } from './markup/store.ts';
import * as MkStore from './markup/store.ts';
import { markupDraw } from './markup/draw.ts';
import * as Mk from './markup/tools.ts';
import { clearSearch, initSearch, openSearch, prefetchSearch, refreshSearch } from './search/searchUi.ts';
import { currentTab, initTabs, onTabShown, showTab } from './sideTabs.ts';
import { bindSnapshot, captureMarkup, snapshot } from './snapshot.ts';
import { alignMat, sheetsAt } from './state.ts';
import { withPdf, sheetPdfUrl } from './pdfdocs.ts';
import { initLineWeights, lineWeightsKey } from './lineWeights.ts';
import { autoAlign, snapAlign } from './align/auto.ts';
import { bindPictures, mergeLocal, restoreLocalAlign } from './local/project.ts';
import { bringPending, followAlignment } from './local/comments.ts';
import { findNew } from './local/paths.ts';
import { lastLocalStack, offerStacks, trackStack } from './local/savedStacks.ts';
import * as St from './state.ts';
import { addDrawings, alignAdded, isDrawingFile } from './local/upload.ts';
import { localLog } from './local/localsheets.ts';
import { prefetchSheetFrame, snapSheetFrame } from './markup/snap.ts';
import { apply, invert } from './affine.ts';
import { compareId } from './state.ts';
import { cycleStack, showComparison, stackKey, wheelStacks } from './stacks.ts';
import { applySavedTheme, initShell, initStartShell, refreshNow, showRibbonTab } from './shell/shell.ts';
import { registerTabs } from './shell/tabs.ts';
import { registerMarkupTabs } from './shell/markupTabs.ts';
import { initProps, renderProps } from './shell/propsPane.ts';
import { initPaneHead } from './shell/paneHead.ts';
import { TUTORIAL_NAME, sampleBases, appMode, inTutorial, offerPreset, offerTutorial, sampleBase, startTutorial } from './tutorial/entry.ts';

interface Local {
  base: string;
  data: string;
  dirty: boolean;
}

/**
 * A private project kept on this computer only (public/mine, git-ignored and never deployed; README "A private
 * project next to the published one") opens by default when the viewer runs locally. The hosted viewer
 * (appMode) never asks for it. A dev server answers a missing file with index.html, so only JSON counts.
 */
async function privateBase(): Promise<string | null> {
  if (appMode()) return null;
  try {
    const r = await fetch('./mine/project.json', { method: 'HEAD', cache: 'no-cache' });
    return r.ok && (r.headers.get('content-type') ?? '').includes('json') ? './mine/' : null;
  } catch {
    return null;
  }
}

async function boot(): Promise<void> {
  const q = new URLSearchParams(location.search);
  // ?tutorial: the sample building, under its own project name, with the guided card (src/tutorial/entry.ts)
  const tutorial = inTutorial();
  const base = tutorial ? ((await sampleBase()) ?? sampleBases()[0]) : (q.get('project') ?? (await privateBase()) ?? './project/');
  S.base = base.endsWith('/') ? base : base + '/';
  // ?local=<name>: a stack made only of drawings added in this browser (no project folder is read)
  let localName = tutorial ? null : q.get('local');
  // a viewer shipped without a project (appMode) asks the server for none, unless the address names one
  const none = appMode() && !tutorial && !q.get('project');
  if (!localName && !none) A.prefetchText(['project.json', 'alignment.json', 'register.csv', 'notes.json', 'markups.json']);

  const projText = localName || none ? null : await A.fetchText('project.json');
  if (!projText && !localName && !tutorial && !q.has('project')) localName = await lastLocalStack(TUTORIAL_NAME); // the stack worked on last
  const emptyProject = (name: string): Project => ({ name, dpi: 200, levels: [], sets: [], defaultSets: [], sheets: [] });
  const project = projText ? (JSON.parse(projText) as Project) : emptyProject(localName ?? 'My drawings');
  // everything stored is keyed by the project's name: the tutorial keeps its own settings, markups and drawings
  if (tutorial && projText) project.name = TUTORIAL_NAME;
  if (!projText) S.base = './no-project/'; // nothing is read from the server for a local stack
  S.project = project;
  S.levels = project.levels;
  if (projText || localName) await mergeLocal(project); // drawings added in this browser, with the levels and sets they bring
  if (!project.sheets.length) {
    // nothing to show yet: offer to start from the user's own drawings
    startScreen(projText ? '' : tutorial ? 'The tutorial’s sample drawings are not on this server.' : q.get('project') ? `No project found at ${base}project.json.` : q.get('local') ? `“${q.get('local')}” is not in this browser. Open it in the browser where it was made, or add its drawings here.` : '', !tutorial);
    return;
  }

  // settings: stored values on top of defaults, so new options and levels get sane values
  const def = defaultSettings(project);
  const saved = store.get<Settings>('settings');
  S.settings = { ...def, ...(saved ?? {}) };
  // settings saved when the depth window was one number: the same on both sides
  const oldDepth = (saved as { depth?: number } | null)?.depth;
  if (typeof oldDepth === 'number' && saved?.depthAbove == null && saved?.depthBelow == null) S.settings.depthAbove = S.settings.depthBelow = oldDepth;
  delete (S.settings as { depth?: number }).depth;
  ({ above: S.settings.depthAbove, below: S.settings.depthBelow } = clampWindow({ above: S.settings.depthAbove, below: S.settings.depthBelow }, project.levels.length));
  S.settings.pickedLevels = normalisePicked(S.settings.pickedLevels, project.levels.length);
  for (const k of ['tintFocus', 'tintMode', 'ghostFillCut', 'ghostInk', 'ghostHalftone', 'paletteVersion'] as const) {
    delete (S.settings as unknown as Record<string, unknown>)[k];
  }
  if (S.settings.locator?.rectColour === '#009e73') S.settings.locator.rectColour = '#e8590c';
  S.settings.levels = {};
  project.levels.forEach((l, i) => {
    S.settings.levels[l] = { visible: true, opacity: 1, tint: defaultTint(i), locked: false, ...(saved?.levels?.[l] ?? {}) };
  });
  S.settings.activeSets = S.settings.activeSets.filter((id) => project.sets.some((s) => s.id === id));
  if (!S.settings.activeSets.length) S.settings.activeSets = [...def.activeSets];
  S.focus = S.focusPos = Math.max(0, Math.min(project.levels.length - 1, S.settings.focus));
  // the PDFs of the level about to be shown start downloading now: the first sharp picture then waits for
  // drawing only, not for the download to begin after the first frame
  {
    const abs = new URL(S.base, location.href).href;
    for (const s of sheetsAt(S.focus)) if (s.pdf) void withPdf(sheetPdfUrl(abs, s), async () => {}).catch(() => {});
  }

  // alignment and register: the project file, or newer local edits made on top of that same file
  const alignText = await A.fetchText('alignment.json');
  S.alignBase = hash(alignText ?? '');
  const localAlign = store.get<Local>('alignment');
  let stale = false;
  if (alignText == null && localAlign?.dirty) S.alignBase = localAlign.base;
  try {
    if (localAlign && localAlign.base === S.alignBase) {
      S.alignment = A.parseAlignment(localAlign.data);
      S.alignDirty = localAlign.dirty;
    } else {
      S.alignment = A.parseAlignment(alignText);
      if (localAlign?.dirty) {
        store.set('alignment.previous', localAlign);
        stale = true;
      }
    }
  } catch {
    S.alignment = A.parseAlignment(null);
    toast('alignment.json could not be read; starting with no offsets');
  }
  restoreLocalAlign(); // uploaded sheets keep their alignment with the file
  A.loadAlignPrefs();

  const regText = await A.fetchText('register.csv');
  S.regBase = hash(regText ?? '');
  const localReg = store.get<Local>('register');
  if (regText == null && localReg?.dirty) S.regBase = localReg.base;
  if (localReg && localReg.base === S.regBase) {
    S.register = Register.fromCsv(localReg.data);
    S.regDirty = localReg.dirty;
  } else {
    S.register = Register.fromCsv(regText ?? '');
    if (localReg?.dirty) {
      store.set('register.previous', localReg);
      stale = true;
    }
  }
  rebuildRisers();
  if (await Notes.loadNotes()) stale = true; // bookmarks and comments (notes.json may not exist)
  if (await loadMarkups(A.fetchText)) stale = true; // markups and issues (markups.json may not exist)
  followAlignment(); // markups of added drawings move with them when they are aligned
  setTimeout(() => void findNew(), 3000); // a new stack opens by a page load: its files are looked for now
  void bringPending(); // comments inside the PDFs a new stack was made from

  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const renderer = new Renderer(canvas);
  A.bindRenderer(renderer);
  bindPictures(renderer);
  document.title = `${project.name} – ${APP_TITLE}`;
  initUI();
  if (S.settings.view) S.view = { ...S.settings.view };
  else A.fitView();
  bindInput(canvas, renderer);
  initNotes(renderer, canvas); // bookmark and comment panels, pin hover
  initAids(canvas, () => renderer.request()); // crosshair, diff view, 3D view
  initLens(canvas, () => renderer.request()); // spyglass lens, swipe
  initOrient(canvas); // floor badge and colour legend, locator, scale bar
  initMarkupUi(renderer, canvas); // markup tools, comment list, issues, search, snapshot
  initLineWeights(null); // Ctrl+5 hairlines (the toggle is on the View tab)
  trackStack(); // File > Saved stacks
  initShell(canvas); // title bar, ribbon, sheet-set tabs, status bar
  renderer.request();
  if (stale) toast('The project files changed on disk, so they replaced older unsaved local edits.');
  (window as any).fsv = { S, A, renderer, Notes, MK, addDrawings, autoAlign, snapAlign, localLog, refreshShell: refreshNow, showRibbonTab, MkStore, markupDraw, renderComments, renderIssues, showTab, St }; // for debugging from the console
  // a link from the issue export: #issue=L5-ACMV-012
  const fromHash = () => {
    const m = /issue=([^&]+)/.exec(location.hash);
    if (m && gotoIssueId(decodeURIComponent(m[1]))) showTab('issues');
  };
  window.addEventListener('hashchange', fromHash);
  setTimeout(fromHash, 50);
  // a stack just made from uploads: align it once, then drop the flag from the address
  if (q.get('autoalign')) {
    const u = new URL(location.href);
    u.searchParams.delete('autoalign');
    history.replaceState(null, '', u.href);
    void alignAdded(S.project.sheets.filter((s) => s.local));
  }
  // The search index is read ahead, in idle time, only for drawings added in this browser: their text is
  // taken from the PDFs here (seconds of work, nothing downloaded), so the first Ctrl+F should not wait for it.
  // A project on the server has its index as small files (16 requests, about 1 MB here): those are fetched
  // when the Find pane is first opened (openSearch), not in every session (docs/performance-report.md, fix 4).
  if (S.project.sheets.some((s) => s.local)) {
    const ric = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    setTimeout(() => (ric ? ric(prefetchSearch, { timeout: 4000 }) : prefetchSearch()), 2500);
  }
  if (tutorial) startTutorial();
  // ?compare (the tutorial's "Use these drawings"): opens on the first stack against the last one, in Swipe
  else if (q.has('compare')) {
    showComparison((i) => A.setFocus(i, false));
    // once: a reload keeps whatever is on the plan by then
    const u = new URL(location.href);
    u.searchParams.delete('compare');
    history.replaceState(null, '', u.href);
  }
}

function initMarkupUi(renderer: Renderer, canvas: HTMLCanvasElement): void {
  bindSnapshot(renderer);
  bindNav(() => ({ w: renderer.width, h: renderer.height }));
  Mk.initTools(renderer);
  initMeasurePanel(document.getElementById('stage')!);
  initTabs();
  initPaneHead(); // pane tabs, close, drag to resize
  const openIssue = (m: import('./markup/model.ts').Markup) => {
    makeIssue(m);
    showTab('issues');
    showIssue(m.id);
  };
  initComments(document.getElementById('side-comments')!, openIssue);
  initIssues(document.getElementById('side-issues')!, captureMarkup);
  initSearch(document.getElementById('side-search')!, {
    base: S.base,
    dpi: S.project.dpi,
    sheets: () => S.project.sheets,
    levels: S.levels,
    alignMat,
    markups: () => MK.list.filter((m) => m.text || m.stamp || m.issue).map((m) => ({ id: m.id, level: m.level, sheet: m.sheet, text: [m.issue ? `${m.issue.id} ${m.issue.title}` : '', m.stamp ?? '', m.text].filter(Boolean).join(' '), box: bbox(m) })),
    goto: (hit) => {
      const mk = hit.markupId ? byId(hit.markupId) : undefined;
      if (mk) return gotoMarkup(mk);
      const sh = hit.sheet ? S.project.sheets.find((s) => s.id === hit.sheet) : undefined;
      if (sh && !S.settings.activeSets.includes(sh.set)) {
        S.settings.activeSets = S.project.sets.map((s) => s.id).filter((id) => id === sh.set || S.settings.activeSets.includes(id));
        emit('panels', 'rail');
      }
      gotoBox(hit.level, hit.box, 1 / 6);
    },
    requestRender: () => renderer.request(),
  });
  onTabShown('comments', renderComments);
  onTabShown('issues', renderIssues);
  initProps(document.getElementById('side-props')!);
  onTabShown('props', renderProps);
  registerTabs();
  registerMarkupTabs({
    makeIssue: () => {
      const m = selectedMarkups()[0];
      if (m) openIssue(m);
    },
    properties: () => showTab('props'),
  });
  let lastSearchRevision = '';
  onMarkups(() => {
    const revision = `${MK.rev}/${MK.editRev}/${MK.list.length}`;
    if (revision === lastSearchRevision) return;
    lastSearchRevision = revision;
    refreshSearch();
  });
  St.onAlignSaved(refreshSearch);
  if (document.body.dataset.side !== 'closed') showTab(currentTab());
  void canvas;
}

/** Files dropped on the plan: comments for sheets already here (same file name), else new drawings. */
function dropFiles(files: File[]): void {
  const stem = (n: string) => n.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/(?:[ _-]*(?:comments?|flattened|markups?)|\s*\(\d+\))+$/i, '').toLowerCase();
  const known = new Set(S.project.sheets.map((s) => stem(s.source)));
  for (const sheet of S.project.sheets) {
    known.add(exportStem(sheet, S.project.sheets).toLowerCase());
    known.add(standaloneStem(sheet).toLowerCase());
  }
  const comments = files.filter((x) => /\.(xfdf|json)$/i.test(x.name) || (/\.pdf$/i.test(x.name) && known.has(stem(x.name))));
  const drawings = files.filter((x) => !comments.includes(x) && isDrawingFile(x));
  if (comments.length) void importMarkups(comments);
  if (drawings.length) void addDrawings(drawings, { asComments: (fs) => void importMarkups(fs) });
}

/** Alignment mode: the linework point of the sheet being aligned under the cursor (the next click lands on it). */
function alignHover(free: boolean): void {
  const id = S.alignSheet;
  let next: typeof S.alignHover = null;
  if (id && S.alignSnap && !free && S.cursor) {
    prefetchSheetFrame(id);
    const m = alignMat(id);
    const k = Math.hypot(m[0], m[1]) || 1;
    const s = snapSheetFrame(id, apply(invert(m), S.cursor), 12 / (S.view.zoom * k));
    if (s) next = { p: apply(m, s.p), kind: s.kind };
  }
  const a = S.alignHover;
  if ((a?.p[0] ?? NaN) !== (next?.p[0] ?? NaN) || (a?.p[1] ?? NaN) !== (next?.p[1] ?? NaN)) {
    if (a || next) {
      S.alignHover = next;
      emit('render');
    }
  }
}

/** Keys of alignment mode: undo / redo, fine nudges, snap and auto-align. */
function alignKey(e: KeyboardEvent, k: string, mod: boolean): boolean {
  if (mod && !e.altKey) {
    if (k === 'z' && !e.shiftKey) A.alignUndoStep();
    else if (k === 'y' || (k === 'z' && e.shiftKey)) A.alignUndoStep(true);
    else if (k === 'ArrowLeft') A.nudge(-0.1, 0);
    else if (k === 'ArrowRight') A.nudge(0.1, 0);
    else if (k === 'ArrowUp') A.nudge(0, -0.1);
    else if (k === 'ArrowDown') A.nudge(0, 0.1);
    else if (k === ',' || k === '<') A.nudgeRotScale(-0.001, 1);
    else if (k === '.' || k === '>') A.nudgeRotScale(0.001, 1);
    else return false;
    return true;
  }
  if (e.altKey) return false;
  if (k === 'q' && S.alignSheet) {
    if (e.shiftKey) void autoAlign([S.alignSheet]);
    else void snapAlign(S.alignSheet);
    return true;
  }
  if (k === 'k') {
    A.setAlignPref('alignColours', !S.alignColours);
    return true;
  }
  if (k === 't' && S.alignSheet) {
    // T: flip between the sheet and the one underneath (hold the comparison in the eye)
    const other = compareId();
    const sh = S.project.sheets.find((s) => s.id === other);
    if (sh && other !== S.alignSheet) {
      const was = S.alignSheet;
      S.alignSheet = other;
      S.alignCompare = was;
      A.setFocus(S.levels.indexOf(sh.level), false);
      A.pickAlignSheet();
      emit('render', 'align', 'rail', 'status');
    }
    return true;
  }
  return false;
}

/** No drawings at all (no project folder, nothing added yet): start from the user's own files. */
function startScreen(note: string, offer = true): void {
  S.settings = defaultSettings(S.project);
  S.alignment = A.parseAlignment(null); // no sheets yet: the Add drawings dialog reads the reference sheet from it
  initStartShell(note); // title bar and a drop target; there is nothing yet for the ribbon to act on
  const stage = document.getElementById('stage')!;
  if (offer) void offerStacks(stage.querySelector<HTMLElement>('.start-hint')).then(() => offerPreset(stage.querySelector<HTMLElement>('.start-hint'))).then(() => offerTutorial(stage.querySelector<HTMLElement>('.start-hint'))); // a link to the tutorial, when its sample is on this server
  const go = (files?: File[]) => void addDrawings(files, { standalone: true });
  stage.style.cursor = 'pointer';
  stage.addEventListener('click', (e) => {
    if (!(e.target as HTMLElement).closest('.imp-pop')) go();
  });
  stage.addEventListener('dragover', (e) => e.preventDefault());
  stage.addEventListener('drop', (e) => {
    e.preventDefault();
    go([...(e.dataTransfer?.files ?? [])]);
  });
  on('toast', (msg: string) => {
    const el = document.getElementById('toast')!;
    el.textContent = msg;
    el.classList.add('show');
    setTimeout(() => el.classList.remove('show'), 3200);
  });
}

function clearSearchIfShown(): boolean {
  return currentTab() === 'search' && document.body.dataset.side !== 'closed' ? clearSearch() : false;
}

function bindInput(canvas: HTMLCanvasElement, renderer: Renderer): void {
  // ---- wheel: level stepping, Ctrl+wheel / trackpad pinch: zoom
  let acc = 0;
  let last = 0;
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
      const dy = e.deltaY * unit;
      if (e.ctrlKey || e.metaKey) {
        A.zoomAt(e.offsetX, e.offsetY, Math.exp(-dy * (Math.abs(dy) < 50 ? 0.01 : 0.002)));
        return;
      }
      const sign = S.settings.wheelInverted ? -1 : 1;
      // wheel mode "stacks" (stacks.ts): a notch flips to the next stack of this floor (down: the tab to the right)
      const step = (d: number) => (wheelStacks() ? cycleStack(d) : A.stepLevel(d * sign));
      if (Math.abs(dy) >= 50) {
        // a mouse wheel notch: exactly one level
        acc = 0;
        step(Math.sign(dy));
        return;
      }
      // smooth trackpad scrolling: one level per ~60 px of travel
      const now = performance.now();
      if (now - last > 250) acc = 0;
      last = now;
      acc += dy;
      while (Math.abs(acc) >= 60) {
        const s = Math.sign(acc);
        acc -= s * 60;
        step(s);
      }
    },
    { passive: false },
  );

  // ---- pointer: pan, pinch, select, add, drag
  const ptrs = new Map<number, { x: number; y: number }>();
  let drag: null | { kind: 'pan' | 'marker' | 'box' | 'sheet'; x0: number; y0: number; moved: boolean; key?: number; before?: string; off?: [number, number]; add?: boolean } = null;
  let pinch: null | { d: number; cx: number; cy: number } = null;
  const pos = (e: PointerEvent) => {
    const r = canvasBox(canvas);
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  function interruptDrag(): void {
    Mk.interruptPointer();
    if (drag?.moved) {
      if (drag.kind === 'marker') A.commitMove(drag.before!);
      if (drag.kind === 'sheet') A.sheetDragEnd();
      if (drag.kind === 'box') Mk.boxPreview(null);
    }
    drag = null;
    canvas.style.cursor = '';
  }

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    const p = pos(e);
    ptrs.set(e.pointerId, p);
    (document.activeElement as HTMLElement | null)?.blur?.();
    if (ptrs.size === 2) {
      interruptDrag();
      const [a, b] = [...ptrs.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      drag = null;
      return;
    }
    if (ptrs.size === 1 && Mk.pointerDown(p.x, p.y, e)) {
      // a markup tool, or a markup picked to move / resize
      drag = null;
      return;
    }
    drag = { kind: 'pan', x0: p.x, y0: p.y, moved: false };
    // Shift / Ctrl + drag on paper: a selection box across markups (Ctrl adds to the selection).
    // A Shift+click without moving still pins the crosshair (handled on release).
    if (S.mode === 'view' && !MK.tool && !MK.painter && e.button === 0 && (e.shiftKey || e.ctrlKey || e.metaKey)) {
      drag = { kind: 'box', x0: p.x, y0: p.y, moved: false, add: e.ctrlKey || e.metaKey };
    }
    // alignment mode: Alt+drag (or a plain drag with "Drag moves sheet" on) moves the sheet itself; with Shift it turns it
    if (S.mode === 'align' && e.button === 0 && (e.altKey || S.alignDrag)) drag = { kind: 'sheet', x0: p.x, y0: p.y, moved: false };
    if (S.mode === 'edit' && e.button === 0) {
      const hit = renderer.hit(p.x, p.y, 13, true);
      const r = hit ? riserByKey(hit.key) : undefined;
      if (r && A.canEdit(r.key)) {
        const s = renderer.toScreen([r.x, r.y]);
        drag = { kind: 'marker', x0: p.x, y0: p.y, moved: false, key: r.key, before: S.register.snapshot(), off: [s[0] - p.x, s[1] - p.y] };
      }
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = pos(e);
    const prev = ptrs.get(e.pointerId);
    if (prev) ptrs.set(e.pointerId, p);
    S.cursor = renderer.toBuilding(p.x, p.y);
    updateStatus();

    if (pinch && ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      A.panBy(cx - pinch.cx, cy - pinch.cy);
      if (pinch.d > 0) A.zoomAt(cx, cy, d / pinch.d);
      pinch = { d, cx, cy };
      return;
    }
    if (!drag && Mk.pointerMove(p.x, p.y, e)) return;
    if (drag && prev) {
      if (!drag.moved && Math.hypot(p.x - drag.x0, p.y - drag.y0) < 4) return;
      drag.moved = true;
      if (drag.kind === 'marker') {
        A.moveRiser(drag.key!, renderer.toBuilding(p.x + drag.off![0], p.y + drag.off![1]));
        canvas.style.cursor = 'grabbing';
      } else if (drag.kind === 'box') {
        Mk.boxPreview([drag.x0, drag.y0, p.x, p.y]);
        canvas.style.cursor = 'crosshair';
      } else if (drag.kind === 'sheet') {
        if (!drag.add) {
          // first movement: the drag starts where the button went down
          if (!A.sheetDragStart(renderer.toBuilding(drag.x0, drag.y0))) {
            drag = null;
            return;
          }
          drag.add = true;
        }
        A.sheetDragTo(renderer.toBuilding(p.x, p.y), e.shiftKey);
        canvas.style.cursor = e.shiftKey ? 'alias' : 'move';
      } else {
        A.panBy(p.x - prev.x, p.y - prev.y);
        canvas.style.cursor = 'grabbing';
      }
      return;
    }
    // hover
    if (S.mode === 'align') alignHover(e.ctrlKey || e.metaKey);
    const hit = S.mode === 'align' ? null : renderer.hit(p.x, p.y);
    const key = hit?.key ?? null;
    if (key !== S.hover) {
      S.hover = key;
      emit('render', 'riser');
    }
    canvas.style.cursor = S.mode === 'align' ? (e.altKey || S.alignDrag ? 'move' : 'crosshair') : key != null ? 'pointer' : S.mode === 'edit' ? 'copy' : 'grab';
  });

  const end = (e: PointerEvent) => {
    const p = pos(e);
    if (!ptrs.delete(e.pointerId)) return;
    if (pinch) {
      if (ptrs.size < 2) pinch = null;
      drag = null;
      return;
    }
    if (e.type !== 'pointerup') return interruptDrag();
    const d = drag;
    drag = null;
    canvas.style.cursor = '';
    if (d?.kind === 'box' && d.moved) {
      Mk.pointerUp(p.x, p.y, e); // ends a pending "click on paper deselects" (moved: it keeps the selection)
      const n = Mk.boxSelect([d.x0, d.y0, p.x, p.y], !!d.add);
      if (!n && !d.add) toast('No markups in the box');
      return;
    }
    if (Mk.pointerUp(p.x, p.y, e)) return;
    if (!d) return;
    if (d.kind === 'marker' && d.moved) {
      A.commitMove(d.before!);
      return;
    }
    if (d.kind === 'sheet' && d.moved) {
      A.sheetDragEnd();
      return;
    }
    if (d.moved || e.button !== 0) return;
    if (Notes.planClick(p.x, p.y, e.shiftKey)) return; // drop a comment pin (C), or select one
    if (aidClick(renderer.toBuilding(p.x, p.y), e.shiftKey)) return; // Shift+click pins the crosshair
    // a plain click
    if (S.mode === 'align') {
      // on the linework point under the cursor (Ctrl: exactly where clicked)
      alignHover(e.ctrlKey || e.metaKey);
      A.setAlignPoint(S.alignHover?.p ?? renderer.toBuilding(p.x, p.y));
      return;
    }
    if (S.mode === 'edit') {
      const own = renderer.hit(p.x, p.y, 13, true);
      if (own) A.selectRiser(own.key);
      else {
        // clicking a marker that belongs to another level copies that riser onto the focus level
        const other = renderer.hit(p.x, p.y);
        A.addRiser(renderer.toBuilding(p.x, p.y), other ? riserByKey(other.key) : undefined);
      }
      return;
    }
    const hit = renderer.hit(p.x, p.y);
    A.selectRiser(hit && hit.key !== S.selected ? hit.key : null);
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('lostpointercapture', end);
  canvas.addEventListener('pointerleave', () => {
    S.cursor = null;
    if (S.alignHover) {
      S.alignHover = null;
      emit('render');
    }
    if (S.hover != null) {
      S.hover = null;
      emit('render', 'riser');
    }
    updateStatus();
  });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---- drop a register file anywhere on the plan
  canvas.addEventListener('dragover', (e) => e.preventDefault());
  canvas.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = [...(e.dataTransfer?.files ?? [])];
    const f = files[0];
    if (f && /\.(csv|xlsx|txt)$/i.test(f.name)) void A.importRegister(f);
    else dropFiles(files);
  });

  // ---- keyboard
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    const typing = t.tagName === 'INPUT' ? !['checkbox', 'range', 'color'].includes((t as HTMLInputElement).type) : t.tagName === 'SELECT' || t.tagName === 'TEXTAREA';
    if (e.key === 'Escape') {
      document.getElementById('help')!.classList.remove('show');
      if (typing) t.blur();
      else if (Mk.markupEscape()) return; // text editing, drawing, tool, markup selection
      else if (clearSearchIfShown()) return;
      else if (Notes.escape()) return; // comment placement, bookmark naming, comment selection
      else if (aidEscape3d()) return; // 3D view -> flat view
      else if (S.selected != null) A.selectRiser(null);
      else if (lensEscape()) return; // lens / swipe off
      else if (aidEscapeCrosshair()) return; // unpin, then hide, the crosshair
      else if (S.mode !== 'view') A.setMode('view');
      return;
    }
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (mod && k === 'f') {
      showTab('search');
      openSearch();
      e.preventDefault();
      return;
    }
    if (mod && k === 'o' && !e.altKey) {
      // Ctrl+O: add drawings (PDFs or pictures) from this computer
      void addDrawings(undefined, { asComments: (fs) => void importMarkups(fs) });
      e.preventDefault();
      return;
    }
    if (S.mode === 'align' && alignKey(e, k, mod)) {
      e.preventDefault();
      return;
    }
    if (lineWeightsKey(e)) {
      // Ctrl+5: line weights on / off (hairlines), as in PDF-XChange
      e.preventDefault();
      return;
    }
    if (Mk.markupKey(e)) {
      // markup tools, Delete, copy / paste, undo / redo of markups
      e.preventDefault();
      return;
    }
    if (!mod && !e.altKey) {
      if (k === 's') {
        if (swipeSwapKey(k, e)) {
          e.preventDefault();
          return;
        }
        void snapshot(e.shiftKey ? 'region' : 'clip');
        e.preventDefault();
        return;
      }
      if (e.shiftKey && (k === 'c' || k === 'i' || k === 'p')) {
        showTab(k === 'c' ? 'comments' : k === 'i' ? 'issues' : 'props', true);
        e.preventDefault();
        return;
      }
      if (k === 'i' && S.mode === 'view' && MK.selected.length === 1) {
        const m = selectedMarkups()[0];
        makeIssue(m);
        showTab('issues');
        showIssue(m.id);
        e.preventDefault();
        return;
      }
    }
    if (mod) {
      if (k === 'z' && !e.shiftKey) A.undo();
      else if (k === 'y' || (k === 'z' && e.shiftKey)) A.redo();
      else return;
      e.preventDefault();
      return;
    }
    if (e.altKey) return;
    if (lensKey(k, e)) {
      // L spyglass lens, S swipe
      e.preventDefault();
      return;
    }
    if (stackKey(k, e)) {
      // ` : the wheel flips between stacks / changes floor again
      e.preventDefault();
      return;
    }
    if (aidKey(k, e)) {
      // X crosshair, D diff view, V 3D view (which also takes the arrows, F, + and -)
      e.preventDefault();
      return;
    }
    if (orientKey(k, e)) {
      // M locator, N previous level, H badge legend
      e.preventDefault();
      return;
    }
    const step = e.shiftKey ? 10 : 1;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[k]) {
      const [dx, dy] = arrows[k];
      if (S.mode === 'align') A.nudge(dx * step, dy * step);
      else A.panBy(-dx * 60 * step, -dy * 60 * step);
    } else if (k === 'PageUp' || k === ']') A.stepLevel(1);
    else if (k === 'PageDown' || k === '[') A.stepLevel(-1);
    else if (/^[1-9]$/.test(k) && Number(k) <= S.levels.length) A.setFocus(Number(k) - 1);
    else if (k === 'u') A.nudgeDepth('above', e.shiftKey ? -1 : 1); // depth window: one floor more / fewer above
    else if (k === 'j') A.nudgeDepth('below', e.shiftKey ? -1 : 1); // ... below
    else if (k === 'w') A.cycleDepthPreset(e.shiftKey ? -1 : 1); // ±1, above only, below only, all, focus only
    else if (k === '0') A.depthPreset('focus');
    else if (k === 'g') A.toggleGhosts();
    else if (k === 'o') A.cycleOpacity();
    else if (k === 'e') A.setMode('edit');
    else if (k === 'a') A.setMode('align');
    else if (k === 'f') A.fitView();
    else if (k === 'b') Notes.startBookmark();
    else if (k === 'c') Notes.togglePlacing();
    else if (k === 'p') void snapshot('pdf');
    else if (k === '=' || k === '+') A.zoomAt(renderer.width / 2, renderer.height / 2, 1.25);
    else if (k === '-') A.zoomAt(renderer.width / 2, renderer.height / 2, 0.8);
    else if (k === '?') document.getElementById('help')!.classList.toggle('show');
    else if (S.mode === 'align' && (k === ',' || k === '<')) A.nudgeRotScale(-0.01 * step, 1);
    else if (S.mode === 'align' && (k === '.' || k === '>')) A.nudgeRotScale(0.01 * step, 1);
    else if (S.mode === 'edit' && S.selected != null && (k === 'Delete' || k === 'Backspace')) A.deleteRiser(S.selected);
    else if (S.mode === 'edit' && S.selected != null && k === 'i') A.toggleInclude(S.selected);
    else return;
    e.preventDefault();
  });

  // written at once: saveSettings() only starts a 250 ms timer, which never fires on a page that is closing,
  // so the last pan, zoom or level change before a reload used to be lost
  const flushSettings = St.flushSettings;
  window.addEventListener('beforeunload', flushSettings);
  window.addEventListener('pagehide', flushSettings);
  document.getElementById('help')!.addEventListener('click', (e) => (e.currentTarget as HTMLElement).classList.remove('show'));
}

// A part of the app loaded on first use (PDF library, export, tutorial) could not be downloaded: say why, once a
// minute at most, instead of failing silently. On a static host a deploy replaces the hashed files, so a page left
// open across a deploy asks for names that no longer exist.
{
  let said = -Infinity;
  const chunkError = () => {
    if (performance.now() - said < 60000) return;
    said = performance.now();
    toast(navigator.onLine ? 'Part of the viewer could not be loaded: a newer version may have been published. Reload the page (F5).' : 'Offline: part of the viewer could not be loaded. It is tried again when the connection is back.');
  };
  addEventListener('fsv:chunkerror', chunkError);
  addEventListener('vite:preloadError', chunkError);
}

// The service worker (dist/sw.js, written by tools/build-pages.mjs) keeps the app and the last good project files and
// tiles, so the viewer starts when the network is slow or gone and survives a deploy. Registered once the page has
// loaded and the browser is idle; most of what it stores is already in the browser's cache by then (the files not
// yet used, about 200 KB compressed, are downloaded). A build without it (dev server, plain `npm run build`)
// answers 404 and nothing happens.
if (import.meta.env.PROD && 'serviceWorker' in navigator && location.protocol.startsWith('http')) {
  addEventListener('load', () => {
    const go = () => void navigator.serviceWorker.register('./sw.js').catch(() => {});
    const ric = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    setTimeout(() => (ric ? ric(go, { timeout: 10000 }) : go()), 4000);
  });
}

applySavedTheme();
boot().catch((err) => {
  console.error(err);
  document.getElementById('status')!.textContent = `Failed to start: ${err.message}`;
});
