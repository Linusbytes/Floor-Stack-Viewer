// What is on each ribbon tab. Every button calls an action the app already had; nothing here
// holds state of its own.
import * as A from '../actions.ts';
import { toggleCrosshair } from '../crosshair.ts';
import { toggleDiff } from '../diff.ts';
import { toggleLens } from '../lens.ts';
import { thinLines, toggleThinLines } from '../lineWeights.ts';
import { STAMP_PRESETS } from '../markup/model.ts';
import { MK, markupsChanged, savePrefs, type Tool } from '../markup/store.ts';
import { keyOf, toolOn } from '../markup/tools.ts';
import { toggleMinimap } from '../minimap.ts';
import * as Notes from '../notes.ts';
import { flipBack } from '../orient.ts';
import { showTab } from '../sideTabs.ts';
import { snapshot } from '../snapshot.ts';
import { quickPair, stackPair, toggleWheelStacks, wheelStacks } from '../stacks.ts';
import { S, emit, saveSettings } from '../state.ts';
import { V, toggle3d } from '../view3d.ts';
import type { Fam } from './icons.ts';
import { big, col, group, slider, small, type MenuItem } from './kit.ts';
import { addDwg, addTab, darkTheme, openFind, paneOn, ribbonCollapsed, setCollapsed, setTheme, showHelp, togglePane } from './shell.ts';

const st = () => S.settings;
const centre = () => [document.getElementById('view')!.clientWidth / 2, document.getElementById('view')!.clientHeight / 2] as const;

// ---------------------------------------------------------------- shared pieces
/** The Tools group at the left of every tab: the default state (drag pans, a click selects a markup). */
export const toolsGroup = () =>
  group('Tools', big('hand', 'Hand / Select', () => toolOn(null), { on: () => !MK.tool, key: 'Esc', tip: 'Drag pans the plan, the wheel changes level, a click selects a markup or a riser' }));

/** A markup tool button: checked while the tool is armed. */
export function tool(t: Tool, label: string, kind: typeof small = small, ic: string = t): HTMLElement {
  return kind(ic, label, () => toolOn(t), { on: () => MK.tool === t, key: keyOf(t) });
}

export function stampItems(): MenuItem[] {
  const pick = (s: string) => {
    MK.prefs.stamp = s;
    savePrefs();
    if (MK.tool !== 'stamp') toolOn('stamp');
    else markupsChanged();
  };
  const item = (s: string): MenuItem => ({ label: s, checked: MK.prefs.stamp === s, run: () => pick(s) });
  return [
    ...STAMP_PRESETS.map(item),
    ...(MK.prefs.customStamps.length ? [null, ...MK.prefs.customStamps.map(item)] : []),
    null,
    { label: 'Custom text…', run: () => {
      const t = prompt('Stamp text', '')?.trim().toUpperCase();
      if (!t) return;
      if (!MK.prefs.customStamps.includes(t) && !STAMP_PRESETS.includes(t)) MK.prefs.customStamps.push(t);
      pick(t);
    } },
  ];
}
export const stampBtn = () =>
  big('stamp', 'Stamp', () => toolOn('stamp'), { on: () => MK.tool === 'stamp', split: stampItems, tip: 'Stamp: click the plan to place it; ▾ picks the stamp' });

export const snapshotItems = (): MenuItem[] => [
  { label: 'Copy to clipboard', key: 'S', run: () => void snapshot('clip') },
  { label: 'Region to clipboard', key: 'Shift+S', run: () => void snapshot('region') },
  { label: 'Save PNG', run: () => void snapshot('png') },
  { label: 'Save PDF', key: 'P', run: () => void snapshot('pdf') },
  null,
  { label: 'Save PNG – this floor only', run: () => void snapshot('pngFloor') },
  { label: 'Save PDF – this floor only', run: () => void snapshot('pdfFloor') },
];

const nav: { fam: Fam } = { fam: 'nav' };
const levelUp = () => small('arrow-up', 'Level Up', () => A.stepLevel(1), { ...nav, key: 'PgUp', disabled: () => S.focus >= S.levels.length - 1 });
const levelDown = () => small('arrow-down', 'Level Down', () => A.stepLevel(-1), { ...nav, key: 'PgDn', disabled: () => S.focus <= 0 });
const levelBack = () => small('history', 'Previous Level', flipBack, { ...nav, key: 'N', tip: 'Back to the level viewed before this one: flip between two floors in place' });
const ghosts = () => big('ghost', 'Ghost Levels', A.toggleGhosts, { on: () => st().ghostsOn, key: 'G', tip: 'Show the floors above and below through the focus floor' });
const panes = () => [
  small('layers', 'Layers', () => togglePane('stack'), { ...nav, on: () => paneOn('stack'), tip: 'Levels, services, risers, register, bookmarks, drawings' }),
  small('message-square-text', 'Comments', () => togglePane('comments'), { fam: 'manage', on: () => paneOn('comments'), key: 'Shift+C', tip: 'Comment list' }),
  small('clipboard-list', 'Issues', () => togglePane('issues'), { fam: 'manage', on: () => paneOn('issues'), key: 'Shift+I', tip: 'Issue register' }),
];

// ---------------------------------------------------------------- tabs
export function registerTabs(): void {
  addTab({
    id: 'home',
    label: 'Home',
    build: () => [
      toolsGroup(),
      group('View',
        big('camera', 'Snapshot', () => void snapshot('clip'), { ...nav, key: 'S', split: snapshotItems, tip: 'Snapshot of the view to the clipboard, with the stamp strip' }),
        col(
          small('search', 'Find', openFind, { ...nav, key: 'Ctrl+F', tip: 'Find a tag on every floor' }),
          small('maximize', 'Fit', A.fitView, { ...nav, key: 'F', tip: 'Fit the sheet to the window' }),
          small('one', 'Actual Size', A.setZoom100, { ...nav, tip: 'One sheet pixel per screen pixel' }))),
      group('Levels', ghosts(), col(levelUp(), levelDown(), levelBack())),
      group('Comment',
        col(tool('note', 'Sticky Note'), tool('typewriter', 'Typewriter'), tool('textbox', 'Text Box')),
        col(tool('arrow', 'Arrow'), tool('rect', 'Rectangle'), tool('cloud', 'Cloud')),
        col(tool('distance', 'Distance'), tool('area', 'Area'), tool('highlight', 'Highlight Area')),
        stampBtn()),
      group('Panes', col(...panes())),
    ],
  });

  addTab({
    id: 'stack',
    label: 'Stack',
    build: () => [
      toolsGroup(),
      group('Mode',
        big('map-pin-plus', 'Edit Risers', () => A.setMode('edit'), { fam: 'bad', on: () => S.mode === 'edit', key: 'E', tip: 'Add, move and edit register entries on the plan' }),
        big('locate-fixed', 'Align Sheets', () => A.setMode('align'), { fam: 'arrange', on: () => S.mode === 'align', key: 'A', tip: 'Align sheets to the shared grid: opens the alignment window over the plan' })),
      group('Depth Window',
        ghosts(),
        col(
          slider('Opacity', { min: 0, max: 100, attr: 'data-ghost-opacity', ic: 'droplet', fam: 'nav', tip: 'Ghost opacity (O cycles 15 / 35 / 60 / 100 %)',
            get: () => Math.round(st().ghostOpacity * 100), fmt: (v) => `${v}%`,
            set: (v) => { st().ghostOpacity = v / 100; saveSettings(); emit('render', 'rail'); } }),
          slider('Above', { min: 0, max: S.levels.length - 1, ic: 'above', fam: 'measure', tip: 'Floors above the focus floor (U, Shift+U)',
            get: () => st().depthAbove, fmt: String, set: (v) => A.setDepth({ above: v, below: st().depthBelow }) }),
          slider('Below', { min: 0, max: S.levels.length - 1, ic: 'below', fam: 'nav', tip: 'Floors below the focus floor (J, Shift+J)',
            get: () => st().depthBelow, fmt: String, set: (v) => A.setDepth({ above: st().depthAbove, below: v }) })),
        col(
          small('square-stack', 'Cycle Preset', () => A.cycleDepthPreset(1), { key: 'W', tip: '±1, above only, below only, all floors, this floor only' }),
          small('layers', 'Use Range', A.clearPickedLevels, { disabled: () => st().pickedLevels === null,
            text: () => (st().pickedLevels === null ? 'Use Range' : `Picked ${[...new Set([...st().pickedLevels!, S.focus])].sort((a, b) => a - b).map((i) => S.levels[i]).join(' ')}`),
            tip: 'Ctrl+click floors on the level rail to pick non-adjacent floors; this returns to the range above / below' }))),
      group('Compare',
        col(
          small('crosshair', 'Crosshair', toggleCrosshair, { ...nav, on: () => st().crosshair, key: 'X', tip: 'Crosshair at the cursor, to compare a point between floors. Shift+click pins it' }),
          small('git-compare', 'Compare', toggleDiff, { ...nav, on: () => st().diff, key: 'D', tip: 'Focus level red, the other blue, identical linework dark' }),
          small('circle-dashed', 'Lens', () => toggleLens('lens'), { ...nav, on: () => st().lens === 'lens', key: 'L', tip: 'Spyglass at the cursor showing another level alone. Shift+L flips below / above, Alt+wheel resizes' })),
        col(
          small('square-split-horizontal', 'Swipe', () => toggleLens('swipe'), { ...nav, on: () => st().lens === 'swipe', key: 'Y', tip: 'A draggable divider: focus level left, another level right' }),
          small('box', '3D View', toggle3d, { ...nav, on: () => V.on, key: 'V', tip: 'Exploded view of the levels' })),
        col(
          small('columns-2', 'Stack | Stack', quickPair, { ...nav, on: () => !!stackPair(), tip: 'Before and after: the two stacks that are shown are set against each other by Swipe, Lens and Compare, on the same floor. For several stacks on a side, tick Left and Right under Layers. Shift+Y swaps the sides' }),
          small('arrow-left-right', 'Wheel: Stacks', toggleWheelStacks, { ...nav, on: wheelStacks, key: '`', tip: 'The wheel flips between the stacks that are shown, one at a time, instead of changing floor. PgUp / PgDn still change floor' }))),
      group('Register',
        col(
          small('upload', 'Import…', () => void A.importRegister(), { fam: 'manage', tip: 'Load a CSV or XLSX riser register' }),
          small('file-spreadsheet', 'Export CSV', () => void A.exportCsv(), { fam: 'manage' }),
          small('file-spreadsheet', 'Export XLSX', () => void A.exportXlsx(), { fam: 'manage' })),
        col(small('rotate-ccw', 'Revert', () => void A.revertRegister(), { fam: 'bad', tip: 'Reload register.csv from the project folder' }))),
      group('Notes',
        col(
          small('bookmark', 'Bookmark View', () => { showTab('stack'); Notes.startBookmark(); }, { fam: 'note', key: 'B', tip: 'Save the level, pan / zoom and sheet sets you are looking at' }),
          small('pin', 'Pin Note', Notes.togglePlacing, { fam: 'note', on: () => Notes.N.placing, key: 'C', tip: 'The next click pins a quick note to that point on the focus level' }))),
      group('Drawings', big('folder-open', 'Add Drawings', addDwg, { ...nav, key: 'Ctrl+O', tip: 'PDFs or pictures: placed on their level and aligned automatically' })),
    ],
  });

  addTab({
    id: 'view',
    label: 'View',
    build: () => [
      toolsGroup(),
      group('Go To', col(levelUp(), levelDown(), levelBack())),
      group('Zoom',
        big('one', 'Actual Size', A.setZoom100, { ...nav, tip: 'One sheet pixel per screen pixel' }),
        col(
          small('maximize', 'Fit', A.fitView, { ...nav, key: 'F' }),
          small('zoom-in', 'Zoom In', () => A.zoomAt(...centre(), 1.25), { ...nav, key: '+' }),
          small('zoom-out', 'Zoom Out', () => A.zoomAt(...centre(), 0.8), { ...nav, key: '-' }))),
      group('Page Display',
        col(
          small('weights', 'Line Weights', toggleThinLines, { on: () => !thinLines(), key: 'Ctrl+5', tip: 'Off: every line is drawn as a hairline' }),
          small('map', 'Locator', () => { toggleMinimap(); emit('status'); }, { ...nav, on: () => st().minimap, key: 'M', tip: 'Overview of the sheet with the current view marked' }),
          small('badge-info', 'Floor Legend', () => { st().whereLegend = !st().whereLegend; saveSettings(); emit('rail'); }, { ...nav, on: () => st().whereLegend, key: 'H', tip: 'Legend under the floor badge' }))),
      group('Panes', col(...panes()), col(small('search', 'Search', () => togglePane('search'), { ...nav, on: () => paneOn('search'), key: 'Ctrl+F' }))),
      group('Window',
        col(
          small('sun-moon', 'Dark Theme', () => setTheme(!darkTheme()), { on: darkTheme }),
          small('chevrons-up', 'Collapse Ribbon', () => setCollapsed(!ribbonCollapsed()), { key: 'Ctrl+F1', tip: 'Only the tabs stay; a click on a tab drops the ribbon over the plan' }),
          small('keyboard', 'Shortcuts', showHelp, { key: '?' }))),
    ],
  });
}
