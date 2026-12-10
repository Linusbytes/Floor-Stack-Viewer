// The right pane's header: one tab per view (the active one is marked), a close button,
// and a grip on the pane's left edge to drag its width. Each view keeps its own width.
import { on, store } from '../state.ts';
import { currentTab, showTab, type Tab } from '../sideTabs.ts';
import { el } from './kit.ts';
import { icon, type Fam } from './icons.ts';
import { openFind, paneOn } from './shell.ts';

const VIEWS: { tab: Tab; label: string; ic: string; fam: Fam; tip: string }[] = [
  { tab: 'stack', label: 'Layers', ic: 'layers', fam: 'nav', tip: 'Levels, services, risers, bookmarks, alignment' },
  { tab: 'comments', label: 'Comments', ic: 'message-square-text', fam: 'manage', tip: 'Comment list (Shift+C)' },
  { tab: 'issues', label: 'Issues', ic: 'clipboard-list', fam: 'manage', tip: 'Issue register (Shift+I)' },
  { tab: 'search', label: 'Find', ic: 'search', fam: 'nav', tip: 'Find on all floors (Ctrl+F)' },
  { tab: 'props', label: 'Properties', ic: 'sliders-horizontal', fam: 'k', tip: 'Properties of the selected markup (Shift+P)' },
];
const MIN = 240;
const maxW = () => Math.max(MIN, Math.min(900, Math.round(window.innerWidth * 0.7)));

type Widths = Partial<Record<Tab, number>>;
let widths: Widths = {};

function applyWidth(): void {
  const w = widths[currentTab()];
  // closed: the stylesheet's 0 px must win, so the inline value goes
  if (document.body.dataset.side === 'closed' || !w) document.body.style.removeProperty('--side-w');
  else document.body.style.setProperty('--side-w', `${Math.min(w, maxW())}px`);
}

export function initPaneHead(): void {
  const side = document.getElementById('side')!;
  widths = store.get<Widths>('paneWidths') ?? {};

  const tabs = VIEWS.map((v) => {
    const b = el('button', { class: 'ptab', title: v.tip, 'aria-label': v.label, role: 'tab' }) as HTMLButtonElement;
    b.innerHTML = icon(v.ic, v.fam);
    b.append(el('span', null, v.label));
    b.onclick = () => {
      if (paneOn(v.tab)) return;
      if (v.tab === 'search') openFind();
      else showTab(v.tab);
    };
    return b;
  });
  const close = el('button', { class: 'ptab pclose', title: 'Close the pane (the same ribbon button opens it again)', 'aria-label': 'Close pane' }) as HTMLButtonElement;
  close.innerHTML = icon('x', 'k');
  close.onclick = () => showTab(currentTab(), true);
  side.prepend(el('div', { id: 'side-head', role: 'tablist' }, ...tabs, el('span', { class: 'grow' }), close));

  // the grip sits outside the scrolling panes, on the pane's left edge
  const grip = el('div', { id: 'side-grip', title: 'Drag to resize · double-click for the default width' });
  side.append(grip);
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    document.body.dataset.resizing = '1';
    const move = (ev: PointerEvent) => {
      widths[currentTab()] = Math.max(MIN, Math.min(maxW(), Math.round(window.innerWidth - ev.clientX)));
      applyWidth();
    };
    const up = () => {
      grip.removeEventListener('pointermove', move);
      delete document.body.dataset.resizing;
      store.set('paneWidths', widths);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up, { once: true });
    grip.addEventListener('pointercancel', up, { once: true });
  });
  grip.addEventListener('dblclick', () => {
    delete widths[currentTab()];
    store.set('paneWidths', widths);
    applyWidth();
  });

  const sync = () => {
    const cur = currentTab();
    VIEWS.forEach((v, i) => {
      tabs[i].classList.toggle('on', v.tab === cur);
      tabs[i].setAttribute('aria-selected', String(v.tab === cur));
    });
    applyWidth();
  };
  on('panels', sync);
  window.addEventListener('resize', applyWidth);
  sync();
}
