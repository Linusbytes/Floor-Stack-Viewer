// The tutorial proper: a small card that walks through the viewer on the sample building, one step at a time.
// A separate chunk, loaded by entry.ts only when the address has ?tutorial.
//
// What it must never do (docs/core-inventory.md):
//   - change the size of the plan: the card and the ring are position: fixed overlays;
//   - draw while nothing happens: there is no timer and no frame loop here. A step is checked when the app
//     announces a change (its own events), or after a key or a click; the ring is placed again only then;
//   - take the wheel or the keys from the plan: the card handles neither, and gives the focus back after a click;
//   - write into the user's work: the sample is open under its own project name (entry.ts).
import './tutorial.css';
import * as A from '../actions.ts';
import { APP_TITLE } from '../appName.ts';
import { onMarkups, MK } from '../markup/store.ts';
import { showComparison, stackPair } from '../stacks.ts';
import { S, on } from '../state.ts';
import { RESTART_EVENT, leaveUrl, markTutorialDone } from './entry.ts';

interface Step {
  title: string;
  /** paragraphs; <kbd> is the only markup used */
  body: string[];
  /** what to try, when the step can be checked */
  task?: string;
  /** the control the step is about (a ring is drawn round it) */
  target?: () => Element | null;
  /** remembers the state when the step is shown */
  enter?: () => unknown;
  /** has the user done it? `then` is what enter() returned */
  done?: (then: any) => boolean;
}

const q = (sel: string) => document.querySelector(sel);
/** The second sheet set of the sample (MV), and its tab above the plan. */
const otherSet = () => S.project.sets.find((s) => /\(MV\)|ventilation/i.test(s.name)) ?? S.project.sets[1] ?? null;
const setTab = () => {
  const set = otherSet();
  return set ? [...document.querySelectorAll('#doctabs .dtab')].find((b) => b.textContent?.includes(set.name)) ?? null : null;
};

function steps(): Step[] {
  const levels = S.levels;
  const sets = S.project.sets;
  const mv = otherSet();
  return [
    {
      title: 'A sample building to try things on',
      body: [
        `This is a real set of drawings: ${levels.length} levels (${levels[0]} to ${levels[levels.length - 1]})` + (sets.length > 1 ? `, in ${sets.length} sheet sets: air-conditioning (AC) and mechanical ventilation (MV).` : '.'),
        'The viewer stacks the floors exactly on top of each other, so a duct or riser can be followed from one level to the next.',
        'Nothing you do here touches your own drawings.',
      ],
    },
    {
      title: 'Move between floors',
      body: ['Scroll the mouse wheel over the plan: one notch is one floor. <kbd>PgUp</kbd> and <kbd>PgDn</kbd> do the same, and the rail on the left shows where you are.', 'The view does not move when the floor changes, so the same spot stays under the cursor.'],
      task: 'Go to another floor',
      target: () => q('#rail'),
      enter: () => S.focus,
      done: (then) => S.focus !== then,
    },
    {
      title: 'See the floors above and below',
      body: ['The faint drawings are the neighbouring floors, showing through. That is how a riser is traced through a slab.', 'Press <kbd>U</kbd> for one more floor above, <kbd>J</kbd> for one more below (<kbd>Shift</kbd> for fewer), or drag the two handles on the rail. <kbd>G</kbd> hides and shows them all.'],
      task: 'Change how many floors show through',
      target: () => q('#rail'),
      enter: () => `${S.settings.depthAbove}/${S.settings.depthBelow}/${S.settings.ghostsOn}/${JSON.stringify(S.settings.pickedLevels)}`,
      done: (then) => `${S.settings.depthAbove}/${S.settings.depthBelow}/${S.settings.ghostsOn}/${JSON.stringify(S.settings.pickedLevels)}` !== then,
    },
    {
      title: 'Zoom and pan',
      body: ['Hold <kbd>Ctrl</kbd> and scroll to zoom at the cursor; drag to pan. <kbd>F</kbd> fits the sheet to the window.', 'When you stop, the sheet is drawn again from the PDF itself, so small text stays sharp at any zoom.'],
      task: 'Zoom in on part of the plan',
      enter: () => S.view.zoom,
      done: (then) => Math.abs(S.view.zoom / then - 1) > 0.2,
    },
    ...(mv
      ? [{
          title: 'Lay one discipline over another',
          body: [`Each tab above the plan is a sheet set. Click <b>${mv.name}</b> to lay the ventilation drawings over the air-conditioning ones, on every floor at once.`, 'Click a tab again to take that set away.'],
          task: `Switch on ${mv.name}`,
          target: setTab,
          enter: () => null,
          done: () => S.settings.activeSets.includes(mv.id),
        } satisfies Step,
        {
          title: 'Order and fade the layers',
          body: ['The Layers pane on the right lists the sets of this floor, top first. Drag a row to choose which lies on top, and use its slider to fade it.', 'A set covers what is under it only where it has linework; its paper stays see-through.'],
          task: 'Fade one of the sets',
          target: () => q('#side'),
          enter: () => JSON.stringify(S.settings.setOpacity ?? {}),
          done: (then) => JSON.stringify(S.settings.setOpacity ?? {}) !== then,
        } satisfies Step]
      : []),
    {
      title: 'Compare two floors',
      body: ['Press <kbd>D</kbd>: this floor turns red, the floor below blue, and linework that is the same on both reads black. Press <kbd>D</kbd> again to leave.', '<kbd>L</kbd> gives a lens that shows another floor under the cursor, and <kbd>X</kbd> a crosshair to hold one point while you change floors.'],
    },
    ...(S.project.sets.length > 1
      ? [{
          title: 'Before and after: one stack against another',
          body: [`On the <b>Stack</b> tab, <b>Stack | Stack</b> sets the two stacks that are shown against each other: drag the divider, or press <kbd>L</kbd> for a lens and <kbd>D</kbd> for red and blue. Here it is <b>${S.project.sets[0].name}</b> against <b>${S.project.sets[S.project.sets.length - 1].name}</b>.`, 'Under Layers, tick <b>Left</b> and <b>Right</b> to put several stacks on a side. <kbd>`</kbd> makes the wheel flip between the stacks instead of the floors, and the tabs can be dragged into another order.'],
          task: 'Set two stacks against each other',
          target: () => q('#tabstrip .rtab[data-id=stack]'),
          enter: () => null,
          done: () => !!stackPair(),
        } satisfies Step]
      : []),
    {
      title: 'Mark up and measure',
      body: ['Open the <b>Comment</b> tab and pick a tool, such as Cloud, Text or Distance, then draw on the plan. <kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes.', 'Markups are kept in this browser. They can be written into the PDF for PDF-XChange or Acrobat, and comments already in a PDF come in as markups.'],
      task: 'Draw one markup',
      target: () => q('#tabstrip .rtab[data-id=comment]'),
      enter: () => MK.list.length,
      done: (then) => MK.list.length > then,
    },
    {
      title: 'Find a tag on any floor',
      body: ['Press <kbd>Ctrl</kbd>+<kbd>F</kbd> and type a tag, for example <b>AHU</b>. The list shows every floor it appears on; click a result to go there.'],
    },
    {
      title: 'Now your own drawings',
      body: ['Use <b>+</b> beside the sheet tabs, or drop PDFs or scans on the plan. The viewer reads the level from each file and lines the sheets up by itself.', 'Your files are read in this browser and are not sent anywhere.', '<b>Use these drawings</b> opens this building for real work, on the before and after comparison: what you mark up there is kept.', 'This tutorial stays under the cap icon at the top right.'],
      target: () => q('#doctabs .dtab.add'),
    },
  ];
}

let card: HTMLDivElement | null = null;
let ring: HTMLDivElement | null = null;
let list: Step[] = [];
let at = 0;
let then: unknown = null;
let achieved = false;
let moved = false; // the user dragged the card: it stays where it was put
let placeQueued = false;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/** Puts the ring round the step's control and, until it has been dragged, the card in the plan's top right corner. */
function place(): void {
  placeQueued = false;
  if (!card || !ring) return;
  const target = list[at]?.target?.() ?? null;
  const r = target?.getBoundingClientRect();
  if (r && r.width > 0 && r.height > 0) {
    ring.hidden = false;
    ring.style.left = `${r.left - 3}px`;
    ring.style.top = `${r.top - 3}px`;
    ring.style.width = `${r.width + 6}px`;
    ring.style.height = `${r.height + 6}px`;
  } else ring.hidden = true;
  if (!moved) {
    const s = document.getElementById('stage')!.getBoundingClientRect();
    card.style.left = `${Math.max(12, s.right - card.offsetWidth - 12)}px`;
    card.style.top = `${s.top + 12}px`;
  }
}
/** At most once per frame, and only after something happened. */
function queuePlace(): void {
  if (placeQueued || !card) return;
  placeQueued = true;
  requestAnimationFrame(place);
}

/** Has the task of the step on show been done? Called after app events, keys and clicks: a few comparisons. */
function check(): void {
  if (!card) return;
  const step = list[at];
  if (!achieved && step?.done) {
    let ok = false;
    try {
      ok = step.done(then);
    } catch {
      ok = false;
    }
    if (ok) {
      achieved = true;
      const t = card.querySelector('.tut-try');
      if (t) {
        t.classList.add('ok');
        t.textContent = '✓ Done';
      }
      card.querySelector<HTMLButtonElement>('.tut-next')?.classList.add('main');
    }
  }
}
/** The layout may have changed (a pane opened, tabs rebuilt): the ring follows its control. */
function checkAndPlace(): void {
  check();
  queuePlace();
}

function show(i: number): void {
  if (!card) return;
  at = Math.max(0, Math.min(list.length - 1, i));
  const step = list[at];
  then = step.enter ? step.enter() : null;
  achieved = false;
  const last = at === list.length - 1;

  const head = el('div', 'tut-head');
  const x = el('button', 'tut-x', '×');
  x.type = 'button';
  x.title = 'Close the tutorial (it stays under the cap icon at the top right)';
  x.setAttribute('aria-label', 'Close the tutorial');
  x.onclick = () => close();
  head.append(el('span', 'tut-count', `Tutorial ${at + 1} / ${list.length}`), el('span', 'tut-tag', 'sample building'), x);
  head.addEventListener('pointerdown', drag);

  const body = el('div', 'tut-body');
  for (const p of step.body) {
    const para = el('p', '');
    para.innerHTML = p; // fixed text from this file only (see steps())
    body.append(para);
  }
  const tryLine = el('div', 'tut-try', step.task && step.done ? `Try it: ${step.task.charAt(0).toLowerCase()}${step.task.slice(1)}.` : '');

  const foot = el('div', 'tut-foot');
  const back = el('button', 'tut-btn', 'Back');
  back.type = 'button';
  back.disabled = at === 0;
  back.onclick = () => go(at - 1);
  foot.append(back);
  if (last) {
    const keep = el('button', 'tut-btn', 'Keep exploring');
    keep.type = 'button';
    keep.onclick = () => close();
    const mine = el('button', 'tut-btn main', 'Use my own drawings');
    mine.type = 'button';
    mine.onclick = () => {
      markTutorialDone();
      location.href = leaveUrl();
    };
    // the sample building for real: its own project name (markups and settings are kept), opened on the comparison
    const real = el('button', 'tut-btn main', 'Use these drawings');
    real.type = 'button';
    real.title = 'Opens this building outside the tutorial, on the before and after comparison';
    real.onclick = () => {
      markTutorialDone();
      const u = new URL(leaveUrl());
      u.searchParams.set('project', S.base);
      u.searchParams.set('compare', '1');
      location.href = u.href;
    };
    mine.className = 'tut-btn';
    foot.append(el('span', 'grow'), keep, mine, real);
  } else {
    const skip = el('button', 'tut-link', 'Skip the tutorial');
    skip.type = 'button';
    skip.title = 'Goes to the end, with the before and after comparison on the plan';
    skip.onclick = () => {
      showComparison((i) => A.setFocus(i, false)); // the end of the tutorial is the comparison itself
      go(list.length - 1);
    };
    const next = el('button', `tut-btn tut-next${step.done ? '' : ' main'}`, 'Next');
    next.type = 'button';
    next.onclick = () => go(at + 1);
    foot.append(skip, el('span', 'grow'), next);
  }
  card.replaceChildren(head, el('div', 'tut-title', step.title), body, tryLine, foot);
  if (ring) {
    ring.classList.remove('in');
    void ring.offsetWidth; // the short fade-in plays once per step
    ring.classList.add('in');
  }
  place();
}

function go(i: number): void {
  show(i);
  // the keys and the wheel go on working on the plan after a click on the card
  (document.activeElement as HTMLElement | null)?.blur();
}

function drag(e: PointerEvent): void {
  if (!card || (e.target as HTMLElement).closest('button')) return;
  const head = e.currentTarget as HTMLElement;
  const r = card.getBoundingClientRect();
  const dx = e.clientX - r.left, dy = e.clientY - r.top;
  head.setPointerCapture(e.pointerId);
  const move = (m: PointerEvent) => {
    if (!card) return;
    moved = true;
    card.style.left = `${Math.max(0, Math.min(innerWidth - 80, m.clientX - dx))}px`;
    card.style.top = `${Math.max(0, Math.min(innerHeight - 40, m.clientY - dy))}px`;
  };
  const up = () => {
    head.removeEventListener('pointermove', move);
    head.removeEventListener('pointerup', up);
    head.removeEventListener('pointercancel', up);
  };
  head.addEventListener('pointermove', move);
  head.addEventListener('pointerup', up);
  head.addEventListener('pointercancel', up);
}

function close(): void {
  markTutorialDone();
  card?.remove();
  ring?.remove();
  card = ring = null;
}

function open(): void {
  if (card) {
    show(0);
    return;
  }
  list = steps();
  moved = false;
  ring = el('div', 'tut-ring');
  ring.hidden = true;
  card = el('div', 'tut-card');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', 'Tutorial');
  // a key pressed while a card button has the focus is for the card, not a shortcut of the viewer
  card.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(ring, card);
  show(0);
}

let wired = false;
/** Called once by entry.ts when the viewer is up in tutorial mode. */
export function start(): void {
  if (!wired) {
    wired = true;
    // the app's own announcements: a change of floor, view, sets, panes, status
    // 'render' and 'status' fire on every pan and zoom step: there only the step's few comparisons run, and
    // the page is not measured (the app keeps layout reads off the pointer path, and so does this)
    for (const ev of ['render', 'status'] as const) on(ev, check);
    for (const ev of ['rail', 'panels'] as const) on(ev, checkAndPlace);
    onMarkups(check);
    // changes that announce nothing are caught after the key or click that made them
    window.addEventListener('keyup', checkAndPlace);
    window.addEventListener('pointerup', checkAndPlace);
    window.addEventListener('resize', queuePlace);
    window.addEventListener(RESTART_EVENT, open);
  }
  document.title = `Tutorial – ${APP_TITLE}`;
  open();
}
