// The right panel holds four views: the stack panels (layers, register, alignment),
// the comment list, the issue register and tag search. One is shown at a time;
// the ribbon buttons and Shift+C / Shift+I / Ctrl+F switch, and the choice is remembered.
import { emit, store } from './state.ts';

export type Tab = 'stack' | 'comments' | 'issues' | 'search' | 'props';
const TABS: Tab[] = ['stack', 'comments', 'issues', 'search', 'props'];
let current: Tab = 'stack';
const renderers: Partial<Record<Tab, () => void>> = {};

export function onTabShown(tab: Tab, fn: () => void): void {
  renderers[tab] = fn;
}

export function currentTab(): Tab {
  return current;
}

export function showTab(tab: Tab, toggle = false): void {
  if (toggle && current === tab && document.body.dataset.side !== 'closed') {
    // the same button again collapses the panel, giving the plan the room
    document.body.dataset.side = 'closed';
    emit('render');
    window.dispatchEvent(new Event('resize'));
    store.set('sideClosed', true);
    emit('panels');
    return;
  }
  current = tab;
  document.body.dataset.side = 'open';
  store.set('sideClosed', false);
  store.set('tab', tab);
  for (const t of TABS) {
    const pane = document.getElementById(`side-${t}`);
    if (pane) pane.hidden = t !== tab;
  }
  document.body.dataset.tab = tab;
  renderers[tab]?.();
  emit('render', 'panels');
}

export function initTabs(): void {
  const saved = store.get<Tab>('tab');
  current = saved && TABS.includes(saved) ? saved : 'stack';
  for (const t of TABS) {
    const pane = document.getElementById(`side-${t}`);
    if (pane) pane.hidden = t !== current;
  }
  document.body.dataset.tab = current;
  document.body.dataset.side = store.get<boolean>('sideClosed') ? 'closed' : 'open';
}
