// The application shell around the plan (design-spec.md §1, §4): title bar with the quick-access
// buttons, the ribbon (tab strip and one fixed-height body), the sheet-set tabs over the plan and
// the status bar under it. It only calls what the rest of the app already exports; the plan, the
// level rail and the panes are untouched.
//
// The ribbon body has one height on every tab and contextual tabs only add a label to the strip,
// so the plan never changes size when the ribbon changes (docs/core-inventory.md, 7 and 8).
import { APP_TITLE } from '../appName.ts';
import './shell.css';
import * as A from '../actions.ts';
import { exportMarkups, importMarkups } from '../markup/io.ts';
import { MK, onMarkups, redoMarkup, scaleText, sheetAt, undoMarkup } from '../markup/store.ts';
import { addedIds, addedIdsOf, clearPickedStacks, discardDrawings, pickedStacks, togglePickedStack } from '../local/discard.ts';
import { showFileLocations } from '../local/paths.ts';
import { showSavedStacks } from '../local/savedStacks.ts';
import { addDrawings } from '../local/upload.ts';
import { openSearch } from '../search/searchUi.ts';
import { currentTab, showTab, type Tab } from '../sideTabs.ts';
import { snapshot } from '../snapshot.ts';
import { poolToggle, setTabOrder, tabSets, wheelPool, wheelStacks } from '../stacks.ts';
import { S, emit, on, saveSettings, store } from '../state.ts';
import { icon } from './icons.ts';
import { inTutorial, openTutorial } from '../tutorial/entry.ts';
import { closeMenu, collect, combo, el, live, menu, mini, type MenuItem } from './kit.ts';

// ---------------------------------------------------------------- shared commands
export const addDwg = () => void addDrawings(undefined, { asComments: (fs) => void importMarkups(fs) });
export const openFind = () => {
  showTab('search');
  openSearch();
};
export const paneOn = (t: Tab) => document.body.dataset.side !== 'closed' && currentTab() === t;
export const togglePane = (t: Tab) => {
  if (t === 'search' && !paneOn(t)) openFind();
  else showTab(t, true);
};
export const showHelp = () => document.getElementById('help')!.classList.toggle('show');

/** Undo / redo of whatever the current mode edits (the same split as Ctrl+Z / Ctrl+Y). */
const undoList = (redo: boolean) => (S.mode === 'align' ? (redo ? S.alignRedo : S.alignUndo) : S.mode === 'edit' ? (redo ? S.redo : S.undo) : redo ? MK.redo : MK.undo);
export function undoSmart(redo = false): void {
  if (S.mode === 'align') A.alignUndoStep(redo);
  else if (S.mode === 'edit') (redo ? A.redo : A.undo)();
  else (redo ? redoMarkup : undoMarkup)();
}

export function toggleSet(id: string): void {
  if (wheelStacks()) return poolToggle(id); // the wheel flips between stacks: a tab joins / leaves them, or is gone to
  const st = S.settings;
  const on = !st.activeSets.includes(id);
  st.activeSets = S.project.sets.map((s) => s.id).filter((x) => (x === id ? on : st.activeSets.includes(x)));
  if (S.mode === 'align') A.pickAlignSheet();
  saveSettings();
  emit('render', 'panels', 'rail');
}

// ---------------------------------------------------------------- theme
const THEME_KEY = 'floor-stack-viewer/theme';
export const darkTheme = () => document.documentElement.dataset.theme === 'dark';
export function setTheme(dark: boolean): void {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  try {
    localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
  } catch { /* the session still works */ }
  schedule();
}
/** Called before anything is drawn, so the page never flashes the other theme. */
export function applySavedTheme(): void {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(THEME_KEY);
  } catch { /* ignore */ }
  document.documentElement.dataset.theme = saved === 'dark' ? 'dark' : 'light';
}

// ---------------------------------------------------------------- ribbon
export interface RibbonTab {
  id: string;
  label: string;
  /** contextual tab set this tab belongs to ("Commenting Tools"); shown only while shown() is true */
  ctx?: string;
  shown?: () => boolean;
  build: () => Node[];
}

const tabs: RibbonTab[] = [];
const built = new Map<string, { body: HTMLElement; update: () => void }>();
const tabBtns = new Map<string, HTMLButtonElement>();
let active = '';
let lastPlain = 'home';
let collapsed = false;
let bodyHost: HTMLElement;
let chromeUpdate: () => void = () => {};

export function addTab(t: RibbonTab): void {
  tabs.push(t);
}
export const activeRibbonTab = () => active;

/** The body of a tab, built the first time it is wanted (hidden until it is shown). */
function buildTab(t: RibbonTab): { body: HTMLElement; update: () => void } {
  let b = built.get(t.id);
  if (!b) {
    const c = collect(() => t.build());
    const body = el('div', { class: 'rbody', role: 'tabpanel', 'aria-label': t.label, hidden: true }, ...c.made);
    bodyHost.append(body);
    b = { body, update: c.update };
    built.set(t.id, b);
  }
  return b;
}

/** Builds the tabs not opened yet in idle time, one per idle period, so the first click on a tab only shows it. */
function prebuildTabs(): void {
  const ric = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  const next = () => {
    const t = tabs.find((x) => !built.has(x.id));
    if (!t) return;
    buildTab(t);
    later();
  };
  const later = () => (ric ? ric(next, { timeout: 3000 }) : window.setTimeout(next, 300));
  window.setTimeout(later, 1500);
}

export function showRibbonTab(id: string, byUser = false): void {
  const t = tabs.find((x) => x.id === id);
  if (!t || (t.shown && !t.shown())) return;
  active = id;
  if (!t.ctx) {
    lastPlain = id;
    store.set('ribbonTab', id);
  }
  const b = buildTab(t);
  for (const [k, v] of built) v.body.hidden = k !== id;
  for (const [k, btn] of tabBtns) {
    btn.classList.toggle('on', k === id);
    btn.setAttribute('aria-selected', String(k === id));
  }
  b.update();
  syncOverflow();
  if (byUser && collapsed) setPeek(true);
}

/** Collapsed: only the tab strip shows; a click on a tab drops the body over the plan until the next click elsewhere. */
export const ribbonCollapsed = () => collapsed;
export function setCollapsed(v: boolean): void {
  collapsed = v;
  setPeek(false);
  document.body.dataset.ribbon = v ? 'collapsed' : 'open';
  store.set('ribbonCollapsed', v);
  emit('render');
  schedule();
}
function setPeek(v: boolean): void {
  document.body.toggleAttribute('data-ribbon-peek', v);
}

let queued = false;
/** Refresh at most once per frame: contextual tabs, then the controls of the tab that is showing. */
export function schedule(): void {
  if (queued) return;
  queued = true;
  requestAnimationFrame(refreshNow);
}
/** The refresh itself (also callable directly, to time it from the console: fsv.refreshShell). */
export function refreshNow(): void {
  {
    queued = false;
    for (const t of tabs) {
      if (!t.shown) continue;
      const btn = tabBtns.get(t.id)!;
      const vis = t.shown();
      if (btn.hidden === vis) btn.hidden = !vis;
    }
    const cur = tabs.find((t) => t.id === active);
    if (cur?.shown && !cur.shown()) showRibbonTab(lastPlain);
    else built.get(active)?.update();
    if (cur?.ctx) syncOverflow(); // only the contextual tabs change their content
    chromeUpdate();
  }
}

function fileMenu(): MenuItem[] {
  const st = S.settings;
  return [
    { head: 'Stacks' },
    { label: 'Saved stacks…', icon: 'stack', fam: 'nav', run: () => showSavedStacks(() => void addDrawings(undefined, { standalone: true })) },
    null,
    { head: 'Drawings' },
    { label: 'Add drawings…', key: 'Ctrl+O', icon: 'folder-open', fam: 'nav', run: addDwg },
    { label: 'File locations…  (open folder, copy path)', run: showFileLocations },
    { label: addedIds().length ? `Discard all added drawings (${addedIds().length})…` : 'Discard all added drawings', disabled: !addedIds().length, run: () => void discardDrawings(addedIds(), 'every drawing added in this browser') },
    null,
    { head: 'Comments' },
    { label: 'Import comments…  (PDF, XFDF, markups.json)', icon: 'file-down', fam: 'manage', run: () => void importMarkups() },
    { label: 'Export annotated PDF – pages and bundles…', icon: 'file-up', fam: 'manage', run: () => void exportMarkups('pdf') },
    { label: 'Export XFDF…', run: () => void exportMarkups('xfdf') },
    { label: 'Export flattened PDF – pages and bundles…', run: () => void exportMarkups('flat') },
    { label: 'Save markups.json', icon: 'save', fam: 'nav', run: () => void exportMarkups('json') },
    null,
    { head: 'Snapshot of the view' },
    { label: 'Copy to clipboard', key: 'S', icon: 'camera', fam: 'nav', run: () => void snapshot('clip') },
    { label: 'Save PNG', run: () => void snapshot('png') },
    { label: 'Save PDF', key: 'P', run: () => void snapshot('pdf') },
    null,
    { head: 'Riser register' },
    { label: 'Import register…  (CSV, XLSX)', icon: 'upload', fam: 'manage', run: () => void A.importRegister() },
    { label: 'Export CSV', run: () => void A.exportCsv() },
    { label: 'Export XLSX', run: () => void A.exportXlsx() },
    null,
    { head: 'Settings' },
    { label: 'Wheel up moves up the building', checked: st.wheelInverted, run: () => { st.wheelInverted = !st.wheelInverted; saveSettings(); } },
    { label: 'Dark theme', checked: darkTheme(), run: () => setTheme(!darkTheme()) },
  ];
}

/** Right end of the tab strip: collapses an open ribbon; a collapsed one it pins open again (the icon says which). */
function pinToggle(): HTMLElement {
  const b: HTMLButtonElement = el('button', { type: 'button', class: 'rb mini', onclick: () => setCollapsed(!collapsed) });
  let was: boolean | null = null;
  live(() => {
    if (was === collapsed) return;
    was = collapsed;
    const label = collapsed ? 'Pin the ribbon open' : 'Collapse the ribbon';
    b.innerHTML = icon(collapsed ? 'pin' : 'chevron-up', collapsed ? 'nav' : 'k');
    b.title = `${label} (Ctrl+F1)${collapsed ? '. Unpinned, a click on a tab drops the ribbon over the plan until the next click elsewhere' : ''}`;
    b.setAttribute('aria-label', label);
  });
  return b;
}

function buildTabStrip(host: HTMLElement): void {
  const file: HTMLButtonElement = el('button', { type: 'button', class: 'rfile', 'aria-haspopup': 'menu', title: 'Open, import, export, settings', onclick: () => menu(file, fileMenu(), 'wide') }, 'File');
  const kids: Node[] = [file];
  for (const t of tabs) {
    const b = el('button', { type: 'button', class: 'rtab' + (t.ctx ? ' ctx' : ''), role: 'tab', 'data-id': t.id, 'data-ctx': t.ctx, hidden: !!t.shown && !t.shown(), title: t.ctx ? `${t.ctx}: ${t.label}` : null,
      onclick: () => showRibbonTab(t.id, true), ondblclick: () => setCollapsed(!collapsed) }, t.label);
    tabBtns.set(t.id, b);
    if (!t.ctx) kids.push(b);
    else {
      // a contextual set: its tabs sit under one tinted header that reaches up into the title bar
      let set = kids.find((k) => (k as HTMLElement).dataset?.set === t.ctx) as HTMLElement | undefined;
      if (!set) kids.push((set = el('span', { class: 'rctx', 'data-set': t.ctx }, el('span', { class: 'rctxh' }, t.ctx))));
      set.append(b);
    }
  }
  const c = collect(() => [
    el('span', { class: 'grow' }),
    mini('search', 'Find on all floors', () => togglePane('search'), { key: 'Ctrl+F', fam: 'nav', on: () => paneOn('search'), cls: 'strong' }),
    mini('keyboard', 'Keyboard and mouse shortcuts', showHelp, { key: '?' }),
    // the side pane, opened and closed from here whatever it last showed
    mini('panel-right', 'Side pane: open or close it', () => showTab(currentTab(), true), { fam: 'nav', on: () => document.body.dataset.side !== 'closed' }),
    mini('graduation-cap', inTutorial() ? 'Start the tutorial again' : 'Tutorial: a guided tour on a sample building (your drawings stay as they are)', openTutorial),
    pinToggle(),
  ]);
  host.replaceChildren(...kids, ...c.made);
  const prev = chromeUpdate;
  chromeUpdate = () => { prev(); c.update(); };
}

// ---------------------------------------------------------------- title bar
function buildTitleBar(host: HTMLElement): void {
  const c = collect(() => [
    el('span', { class: 'mark', title: APP_TITLE, html: icon('mark', 'brand') }),
    mini('folder-open', 'Add drawings', addDwg, { key: 'Ctrl+O', fam: 'nav' }),
    mini('save', 'Save markups.json', () => void exportMarkups('json'), { fam: 'nav' }),
    mini('camera', 'Snapshot of the view to the clipboard', () => void snapshot('clip'), { key: 'S', fam: 'nav' }),
    el('span', { class: 'qsep' }),
    mini('undo-2', 'Undo', () => undoSmart(), { key: 'Ctrl+Z', fam: 'nav', disabled: () => !undoList(false).length }),
    mini('redo-2', 'Redo', () => undoSmart(true), { key: 'Ctrl+Y', fam: 'nav', disabled: () => !undoList(true).length }),
    el('span', { class: 'qsep' }),
    // the tutorial, one click away beside the everyday buttons (it is also under the cap at the top right)
    mini('graduation-cap', inTutorial() ? 'Start the tutorial again' : 'Tutorial: a guided tour on a sample building (your drawings stay as they are)', openTutorial, { fam: 'nav', cls: 'strong' }),
    el('span', { class: 'ttl' }, `${S.project.name} – ${APP_TITLE}`),
  ]);
  host.replaceChildren(...c.made);
  const prev = chromeUpdate;
  chromeUpdate = () => { prev(); c.update(); };
}

// ---------------------------------------------------------------- sheet-set tabs over the plan
function buildDocTabs(host: HTMLElement): void {
  let sig = '';
  let sorting = false; // a tab is being dragged: the row is not rebuilt under it
  let wasDragged = false; // the click that ends a drag does not toggle the stack
  const GAP = 1; // CSS gap of #doctabs

  /**
   * Dragging a tab along the row: the tab follows the pointer, the tabs it passes slide out of its way, and on
   * release it slides into the gap. Only transforms move, so nothing is laid out again until the order is saved.
   */
  const startDrag = (down: PointerEvent, tab: HTMLElement) => {
    if (down.button !== 0) return;
    const tabs = [...host.querySelectorAll<HTMLElement>('.dtab[data-set]')];
    const i = tabs.indexOf(tab);
    if (i < 0 || tabs.length < 2) return;
    let rects: DOMRect[] | null = null;
    let to = i;
    const move = (e: PointerEvent) => {
      let dx = e.clientX - down.clientX;
      if (!rects) {
        if (Math.abs(dx) < 5) return; // still a click
        rects = tabs.map((t) => t.getBoundingClientRect());
        sorting = true;
        tab.setPointerCapture(down.pointerId);
        host.classList.add('sorting');
        tab.classList.add('drag');
      }
      const me = rects[i];
      dx = Math.max(rects[0].left - me.left, Math.min(rects[rects.length - 1].right - me.right, dx));
      tab.style.transform = `translateX(${dx}px)`;
      to = i;
      tabs.forEach((t, j) => {
        if (j === i) return;
        const mid = rects![j].left + rects![j].width / 2;
        const shift = j < i ? (me.left + dx < mid ? 1 : 0) : me.right + dx > mid ? -1 : 0;
        to -= shift;
        t.style.transform = shift ? `translateX(${shift * (me.width + GAP)}px)` : '';
      });
    };
    const up = () => {
      tab.removeEventListener('pointermove', move);
      tab.removeEventListener('pointerup', up);
      tab.removeEventListener('pointercancel', up);
      if (!rects) return;
      wasDragged = true;
      setTimeout(() => (wasDragged = false), 60);
      const order = tabs.filter((_, j) => j !== i);
      order.splice(to, 0, tab);
      // where its slot begins: the widths of the tabs now before it
      const left = order.slice(0, to).reduce((x, t) => x + rects![tabs.indexOf(t)].width + GAP, rects[0].left);
      tab.classList.add('settle');
      tab.style.transform = `translateX(${left - rects[i].left}px)`;
      const done = () => {
        if (!sorting) return;
        sorting = false;
        host.classList.remove('sorting');
        sig = '';
        setTabOrder(order.map((t) => t.dataset.set!)); // rebuilds the row in the new order, without transforms
        render();
      };
      tab.addEventListener('transitionend', done, { once: true });
      setTimeout(done, 260);
    };
    tab.addEventListener('pointermove', move);
    tab.addEventListener('pointerup', up);
    tab.addEventListener('pointercancel', up);
  };

  /** Right-click on a stack tab: discard the drawings added in this browser, of this stack, of the picked stacks, or all. */
  const tabMenu = (tab: HTMLElement, id: string, name: string) => {
    const picks = pickedStacks();
    const own = addedIdsOf([id]).length, ofPicked = addedIdsOf(picks).length, all = addedIds().length;
    menu(tab, [
      { head: 'Discard drawings added in this browser' },
      { label: own ? `Discard the drawings of ${name} (${own})…` : `${name}: no added drawings to discard`, disabled: !own, run: () => void discardDrawings(addedIdsOf([id]), name) },
      { label: picks.length ? `Discard the drawings of the ${picks.length} picked stack${picks.length === 1 ? '' : 's'} (${ofPicked})…` : 'Discard the drawings of the picked stacks (Ctrl+click tabs to pick)', disabled: !ofPicked, run: () => void discardDrawings(addedIdsOf(picks), `${picks.length} picked stacks`) },
      { label: all ? `Discard all added drawings (${all})…` : 'Discard all added drawings', disabled: !all, run: () => void discardDrawings(addedIds(), 'every drawing added in this browser') },
      null,
      { label: picks.includes(id) ? `Unpick ${name}` : `Pick ${name}`, key: 'Ctrl+click', run: () => togglePickedStack(id) },
      { label: 'Pick every stack', disabled: picks.length === S.project.sets.length, run: () => { for (const s of S.project.sets) if (!pickedStacks().includes(s.id)) togglePickedStack(s.id); } },
      { label: 'Unpick all', disabled: !picks.length, run: clearPickedStacks },
    ]);
  };

  const render = () => {
    if (sorting) return;
    const st = S.settings;
    const sets = tabSets();
    const pool = wheelStacks() ? wheelPool() : null;
    const picks = pickedStacks();
    const now = sets.map((s) => `${s.id}:${s.name}:${st.activeSets.includes(s.id)}:${pool?.includes(s.id) ?? ''}:${picks.includes(s.id)}`).join('|');
    if (now === sig) return;
    sig = now;
    host.replaceChildren(
      ...sets.map((set) => {
        const shown = st.activeSets.includes(set.id);
        const waiting = !!pool?.includes(set.id) && !shown;
        const tip = pool
          ? `${set.name}: ${shown ? 'shown' : waiting ? 'one of the stacks the wheel flips through – click to go to it' : 'not one of the stacks the wheel flips through – click to add it'}`
          : `${set.name}: ${shown ? 'shown – click to hide' : 'hidden – click to show'}`;
        const tab = el('button', { type: 'button', class: 'dtab' + (shown ? ' on' : '') + (waiting ? ' pool' : '') + (picks.includes(set.id) ? ' sel' : ''), 'data-set': set.id, 'aria-pressed': String(shown), title: `${tip}. Drag to change the order of the tabs. Ctrl+click picks stacks, right-click discards their drawings.`,
          onclick: (e: MouseEvent) => {
            if (wasDragged) return;
            if (e.ctrlKey || e.metaKey || e.shiftKey) togglePickedStack(set.id); // picked for the right-click menu
            else toggleSet(set.id);
          },
          oncontextmenu: (e: MouseEvent) => {
            e.preventDefault();
            tabMenu(tab, set.id, set.name);
          } },
          el('span', { class: 'dot' }), set.name);
        tab.addEventListener('pointerdown', (e) => startDrag(e, tab));
        return tab;
      }),
      el('button', { type: 'button', class: 'dtab add', title: 'Add drawings: PDFs or pictures (Ctrl+O), or drop them on the plan', 'aria-label': 'Add drawings', onclick: addDwg }, '+'),
    );
  };
  render();
  const prev = chromeUpdate;
  chromeUpdate = () => { prev(); render(); };
}

// ---------------------------------------------------------------- status bar
const ZOOMS = [0.25, 0.5, 1, 2, 4, 8, 16];
function buildStatusBar(host: HTMLElement, canvas: HTMLCanvasElement): void {
  const centre = () => [canvas.clientWidth / 2, canvas.clientHeight / 2] as const;
  const zoomTo = (z: number) => A.zoomAt(...centre(), z / S.view.zoom);
  const pct = () => `${Math.round(S.view.zoom * 100)}%`;
  const scale = el('span', { class: 'sscale', title: 'Drawing scale of the sheet in focus (Calibrate on the Comment tools changes it)' });
  const range: HTMLInputElement = el('input', { type: 'range', class: 'szoom', min: -564, max: 400, title: 'Zoom', 'aria-label': 'Zoom',
    oninput: () => zoomTo(2 ** (Number(range.value) / 100)), onchange: () => range.blur() });
  // the zoom box: its options are fixed, only the text of the first one (the zoom now) changes while zooming
  const zoomNow = el('option', { value: 'cur' }, pct());
  const zoomBox: HTMLSelectElement = el('select', { class: 'rcombo', title: 'Zoom', 'aria-label': 'Zoom', style: 'width:68px',
    onchange: () => {
      const v = zoomBox.value;
      zoomBox.value = 'cur';
      zoomBox.blur();
      if (v === 'fit') A.fitView();
      else if (v !== 'cur') zoomTo(Number(v));
    } }, zoomNow, el('option', { value: 'fit' }, 'Fit'), ...ZOOMS.map((z) => el('option', { value: String(z) }, `${z * 100}%`)));
  const c = collect(() => {
    live(() => {
      const sh = sheetAt(S.levels[S.focus], [0, 0]);
      const t = scaleText(sh?.id);
      if (scale.textContent !== t) scale.textContent = t;
      const z = pct();
      if (zoomNow.textContent !== z) zoomNow.textContent = z;
      const v = String(Math.round(Math.log2(S.view.zoom) * 100));
      if (document.activeElement !== range && range.value !== v) range.value = v;
    });
    return [
      el('span', { id: 'st-size', class: 'scell', title: 'Size of the sheet in focus, on paper; with markups selected: their size and position' }, ''),
      el('span', { id: 'st-xy', class: 'scell xy', title: 'Cursor position on the sheet, from its top-left corner' }, ''),
      el('span', { class: 'snav' },
        mini('chevron-down', 'Level down', () => A.stepLevel(-1), { key: 'PgDn', fam: 'nav', disabled: () => S.focus <= 0 }),
        combo('Level', { options: () => S.levels.map((l, i) => [String(i), l] as [string, string]).reverse(), get: () => String(S.focus), set: (v) => A.setFocus(Number(v)), width: 64 }),
        mini('chevron-up', 'Level up', () => A.stepLevel(1), { key: 'PgUp', fam: 'nav', disabled: () => S.focus >= S.levels.length - 1 })),
      scale,
      el('span', { class: 'snav' },
        zoomBox,
        mini('zoom-out', 'Zoom out', () => A.zoomAt(...centre(), 0.8), { key: '-', fam: 'nav' }),
        range,
        mini('zoom-in', 'Zoom in', () => A.zoomAt(...centre(), 1.25), { key: '+', fam: 'nav' })),
    ];
  });
  host.append(...c.made);
  const prev = chromeUpdate;
  chromeUpdate = () => { prev(); c.update(); };
}

/**
 * No project and no drawings yet: only the title bar and one large drop target. The ribbon, rail and panes
 * have nothing to act on, so they are left out until there is a stack (adding drawings reloads the page).
 */
export function initStartShell(note: string): void {
  document.body.dataset.start = '1';
  document.getElementById('titlebar')!.replaceChildren(
    el('span', { class: 'mark', title: APP_TITLE, html: icon('mark', 'brand') }),
    mini('graduation-cap', 'Tutorial: a guided tour on a sample building', openTutorial, { fam: 'nav', cls: 'strong' }),
    el('span', { class: 'ttl' }, APP_TITLE));
  document.getElementById('stage')!.append(
    el('div', { class: 'start-hint' },
      el('span', { html: icon('folder-open', 'nav') }),
      el('b', null, 'Drop PDF drawings here, or click to choose them'),
      note ? el('span', { class: 'dim' }, note) : null));
}
// A window too narrow for a tab: arrows at the ribbon's edges scroll it (the wheel stays the plan's).
let scrollL: HTMLButtonElement | null = null;
let scrollR: HTMLButtonElement | null = null;
function syncOverflow(): void {
  const body = built.get(active)?.body;
  if (!body || !scrollL || !scrollR) return;
  const over = body.scrollWidth - body.clientWidth;
  if (over <= 1 && body.scrollLeft) body.scrollLeft = 0;
  scrollL.hidden = body.scrollLeft <= 0;
  scrollR.hidden = body.scrollLeft >= over - 1;
}
function buildOverflow(): void {
  const mk = (dir: -1 | 1) => {
    const b = el('button', { type: 'button', class: `rscroll ${dir < 0 ? 'l' : 'r'}`, hidden: true, title: dir < 0 ? 'Earlier groups' : 'More groups', 'aria-label': dir < 0 ? 'Scroll ribbon left' : 'Scroll ribbon right' }) as HTMLButtonElement;
    b.innerHTML = icon(dir < 0 ? 'chevron-left' : 'chevron-right', 'k');
    b.onclick = () => {
      const body = built.get(active)?.body;
      if (!body) return;
      body.scrollLeft += dir * Math.max(160, Math.round(body.clientWidth * 0.6));
      syncOverflow();
    };
    return b;
  };
  // shown only on a ribbon dropped over the plan (collapsed, opened by a tab): keeps it open
  const pin = el('button', { type: 'button', class: 'rpin', title: 'Keep the ribbon open (Ctrl+F1)', onclick: () => setCollapsed(false) }, 'Pin');
  pin.insertAdjacentHTML('afterbegin', icon('pin', 'nav'));
  bodyHost.append((scrollL = mk(-1)), (scrollR = mk(1)), pin);
  window.addEventListener('resize', syncOverflow);
}

// ---------------------------------------------------------------- start
export function initShell(canvas: HTMLCanvasElement): void {
  bodyHost = document.getElementById('ribbon-body')!;
  buildOverflow();
  buildTitleBar(document.getElementById('titlebar')!);
  buildTabStrip(document.getElementById('tabstrip')!);
  buildDocTabs(document.getElementById('doctabs')!);
  buildStatusBar(document.getElementById('statusbar')!, canvas);
  collapsed = store.get<boolean>('ribbonCollapsed') === true;
  document.body.dataset.ribbon = collapsed ? 'collapsed' : 'open';
  const saved = store.get<string>('ribbonTab');
  showRibbonTab(tabs.some((t) => t.id === saved && !t.ctx) ? saved! : tabs[0].id);

  for (const ev of ['panels', 'rail', 'status'] as const) on(ev, schedule);
  onMarkups(schedule);
  // state changed by a key that announces nothing (M, H, Ctrl+5 ...): one cheap check after the key
  window.addEventListener('keyup', schedule);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F1' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      setCollapsed(!collapsed);
    }
  });
  // a peeked ribbon (collapsed, opened by a tab click) closes on the next click outside it
  document.addEventListener('pointerdown', (e) => {
    if (!document.body.hasAttribute('data-ribbon-peek')) return;
    const t = e.target as HTMLElement;
    if (!t.closest('#ribbon-body, #tabstrip, .smenu, .cpop')) setPeek(false);
  }, true);
  window.addEventListener('blur', closeMenu);
  prebuildTabs();
}
