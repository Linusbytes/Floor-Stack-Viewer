import './style.css';
import './search/search.css';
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
  rebuildRisers,
  riserByKey,
  saveSettings,
  store,
  toast,
  type Settings,
} from './state.ts';
import type { Project } from './types.ts';
import { initUI, updateStatus } from './ui.ts';
import { gotoIssueId, initIssues, makeIssue, renderIssues, showIssue } from './issues/issuesUi.ts';
import { initComments, renderComments } from './markup/commentsUi.ts';
import { bbox } from './markup/model.ts';
import { exportMarkups, importMarkups } from './markup/io.ts';
import { bindNav, gotoBox, gotoMarkup } from './markup/nav.ts';
import { initRibbon, refresh as refreshRibbon } from './markup/ribbon.ts';
import { MK, byId, loadMarkups, onMarkups, selectedMarkups } from './markup/store.ts';
import * as Mk from './markup/tools.ts';
import { clearSearch, initSearch, openSearch, prefetchSearch, refreshSearch } from './search/searchUi.ts';
import { currentTab, initTabs, onTabShown, showTab } from './sideTabs.ts';
import { bindSnapshot, captureMarkup, snapshot } from './snapshot.ts';
import { alignMat } from './state.ts';
import { initLineWeights, lineWeightsKey } from './lineWeights.ts';

interface Local {
  base: string;
  data: string;
  dirty: boolean;
}

async function boot(): Promise<void> {
  const q = new URLSearchParams(location.search);
  const base = q.get('project') ?? './project/';
  S.base = base.endsWith('/') ? base : base + '/';
  A.prefetchText(['project.json', 'alignment.json', 'register.csv', 'notes.json', 'markups.json']);

  const projText = await A.fetchText('project.json');
  if (!projText) {
    document.getElementById('status')!.textContent =
      `No project found at ${S.base}project.json. Run build-tiles.bat (npm run tiles) first.`;
    return;
  }
  const project = JSON.parse(projText) as Project;
  S.project = project;
  S.levels = project.levels;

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

  // alignment and register: the project file, or newer local edits made on top of that same file
  const alignText = await A.fetchText('alignment.json');
  S.alignBase = hash(alignText ?? '');
  const localAlign = store.get<Local>('alignment');
  let stale = false;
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

  const regText = await A.fetchText('register.csv');
  S.regBase = hash(regText ?? '');
  const localReg = store.get<Local>('register');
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

  const canvas = document.getElementById('view') as HTMLCanvasElement;
  const renderer = new Renderer(canvas);
  A.bindRenderer(renderer);
  document.title = `${project.name} – Floor Stack Viewer`;
  initUI();
  if (S.settings.view) S.view = { ...S.settings.view };
  else A.fitView();
  bindInput(canvas, renderer);
  initNotes(renderer, canvas); // bookmark and comment panels, pin hover
  initAids(canvas, () => renderer.request()); // crosshair, diff view, 3D view
  initLens(canvas, () => renderer.request()); // spyglass lens, swipe
  initOrient(canvas); // floor badge and colour legend, locator, scale bar
  initMarkupUi(renderer, canvas); // markup tools, comment list, issues, search, snapshot
  initLineWeights(document.getElementById('side')); // Ctrl+5 hairlines, small toggle at the foot of the side bar
  renderer.request();
  if (stale) toast('The project files changed on disk, so they replaced older unsaved local edits.');
  (window as any).fsv = { S, A, renderer, Notes, MK }; // for debugging from the console
  // a link from the issue export: #issue=L5-ACMV-012
  const fromHash = () => {
    const m = /issue=([^&]+)/.exec(location.hash);
    if (m && gotoIssueId(decodeURIComponent(m[1]))) showTab('issues');
  };
  window.addEventListener('hashchange', fromHash);
  setTimeout(fromHash, 50);
  // the search index (about 0.3 MB) is read once the plan is up and the browser is idle
  const ric = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  setTimeout(() => (ric ? ric(prefetchSearch, { timeout: 4000 }) : prefetchSearch()), 2500);
}

function initMarkupUi(renderer: Renderer, canvas: HTMLCanvasElement): void {
  bindSnapshot(renderer);
  bindNav(() => ({ w: renderer.width, h: renderer.height }));
  Mk.initTools(renderer);
  initTabs();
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
  initRibbon(document.getElementById('ribbon')!, {
    snapshot: (k) => void snapshot(k),
    openTab: (t) => {
      showTab(t, true);
      if (t === 'search') openSearch();
    },
    currentTab: () => (document.body.dataset.side === 'closed' ? '' : currentTab()),
    importFiles: () => void importMarkups(),
    exportMenu: (k) => void exportMarkups(k),
    makeIssue: () => {
      const m = selectedMarkups()[0];
      if (m) openIssue(m);
    },
  });
  onMarkups(() => {
    refreshSearch();
    refreshRibbon();
  });
  if (document.body.dataset.side !== 'closed') showTab(currentTab());
  void canvas;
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
      if (Math.abs(dy) >= 50) {
        // a mouse wheel notch: exactly one level
        acc = 0;
        A.stepLevel(Math.sign(dy) * sign);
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
        A.stepLevel(s * sign);
      }
    },
    { passive: false },
  );

  // ---- pointer: pan, pinch, select, add, drag
  const ptrs = new Map<number, { x: number; y: number }>();
  let drag: null | { kind: 'pan' | 'marker' | 'box'; x0: number; y0: number; moved: boolean; key?: number; before?: string; off?: [number, number]; add?: boolean } = null;
  let pinch: null | { d: number; cx: number; cy: number } = null;
  const pos = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    const p = pos(e);
    ptrs.set(e.pointerId, p);
    (document.activeElement as HTMLElement | null)?.blur?.();
    if (ptrs.size === 2) {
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
      } else {
        A.panBy(p.x - prev.x, p.y - prev.y);
        canvas.style.cursor = 'grabbing';
      }
      return;
    }
    // hover
    const hit = S.mode === 'align' ? null : renderer.hit(p.x, p.y);
    const key = hit?.key ?? null;
    if (key !== S.hover) {
      S.hover = key;
      emit('render', 'riser');
    }
    canvas.style.cursor = S.mode === 'align' ? 'crosshair' : key != null ? 'pointer' : S.mode === 'edit' ? 'copy' : 'grab';
  });

  const end = (e: PointerEvent) => {
    const p = pos(e);
    const had = ptrs.delete(e.pointerId);
    if (pinch) {
      if (ptrs.size < 2) pinch = null;
      drag = null;
      return;
    }
    const d = drag;
    drag = null;
    canvas.style.cursor = '';
    if (d?.kind === 'box' && d.moved) {
      Mk.pointerUp(p.x, p.y, e); // ends a pending "click on paper deselects" (moved: it keeps the selection)
      if (e.type === 'pointercancel') Mk.boxPreview(null);
      else {
        const n = Mk.boxSelect([d.x0, d.y0, p.x, p.y], !!d.add);
        if (!n && !d.add) toast('No markups in the box');
      }
      return;
    }
    if (had && e.type !== 'pointercancel' && Mk.pointerUp(p.x, p.y, e)) return;
    if (!d || !had || e.type === 'pointercancel') return;
    if (d.kind === 'marker' && d.moved) {
      A.commitMove(d.before!);
      return;
    }
    if (d.moved || e.button !== 0) return;
    if (Notes.planClick(p.x, p.y, e.shiftKey)) return; // drop a comment pin (C), or select one
    if (aidClick(renderer.toBuilding(p.x, p.y), e.shiftKey)) return; // Shift+click pins the crosshair
    // a plain click
    if (S.mode === 'align') {
      A.setAlignPoint(renderer.toBuilding(p.x, p.y));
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
  canvas.addEventListener('pointerleave', () => {
    S.cursor = null;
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
    else if (files.some((x) => /\.(pdf|xfdf|json)$/i.test(x.name))) void importMarkups(files.filter((x) => /\.(pdf|xfdf|json)$/i.test(x.name)));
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
      if (e.shiftKey && (k === 'c' || k === 'i')) {
        showTab(k === 'c' ? 'comments' : 'issues', true);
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

  window.addEventListener('beforeunload', () => saveSettings());
  document.getElementById('help')!.addEventListener('click', (e) => (e.currentTarget as HTMLElement).classList.remove('show'));
}

boot().catch((err) => {
  console.error(err);
  document.getElementById('status')!.textContent = `Failed to start: ${err.message}`;
});
