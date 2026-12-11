// The tutorial's doorway: the few lines the app itself carries. The tutorial proper (tutorial.ts, tutorial.css)
// is a separate chunk that is downloaded only when the address has ?tutorial, so normal use never loads or
// runs it.
//
// The tutorial is a mode of the same viewer, opened on a sample building:
//   - the sample is the project folder at ./sample/ (or ./project/ where a project is still shipped with the app);
//   - it is opened under its own project name, and everything the app stores is keyed by project name
//     (settings, markups, alignment, added drawings), so nothing done in the tutorial touches the user's work;
//   - leaving it is a plain navigation back to the app.

export const TUTORIAL_NAME = 'Tutorial sample building';
/**
 * The page says when the viewer is shipped without a project of its own: <meta name="fsv-mode" content="app">,
 * written by tools/build-pages.mjs --sample and by tools/serve.mjs --no-project. The viewer then asks the server
 * for no project files at start, and the sample is at ./sample/.
 */
export const appMode = (): boolean => document.querySelector<HTMLMetaElement>('meta[name="fsv-mode"]')?.content === 'app';
/** Where the sample may be, in the order tried (the likely place first, so nothing is asked for in vain). */
export const sampleBases = (): string[] => (appMode() ? ['./sample/', './project/'] : ['./project/', './sample/']);
const DONE_KEY = 'floor-stack-viewer/tutorialDone';
export const RESTART_EVENT = 'fsv-tutorial-restart';

export const inTutorial = (): boolean => new URLSearchParams(location.search).has('tutorial');

function address(tutorial: boolean): string {
  const u = new URL(location.href);
  u.search = '';
  u.hash = '';
  if (tutorial) u.searchParams.set('tutorial', '1');
  return u.href;
}
export const tutorialUrl = (): string => address(true);
export const leaveUrl = (): string => address(false);

export function tutorialDone(): boolean {
  try {
    return localStorage.getItem(DONE_KEY) === '1';
  } catch {
    return false;
  }
}
export function markTutorialDone(): void {
  try {
    localStorage.setItem(DONE_KEY, '1');
  } catch {
    /* storage blocked: it is offered again next time */
  }
}

/** The first sample folder that holds a project, or null when this server has none. */
export async function sampleBase(): Promise<string | null> {
  for (const base of sampleBases()) {
    try {
      const res = await fetch(base + 'project.json', { cache: 'no-cache' });
      // a dev server may answer a missing file with its index page
      if (res.ok && /^\s*\{/.test(await res.text())) return base;
    } catch {
      /* not there */
    }
  }
  return null;
}

/** The tutorial button (ribbon): opens the tutorial, or starts it again when it is already open. */
export function openTutorial(): void {
  if (inTutorial()) window.dispatchEvent(new Event(RESTART_EVENT));
  else location.href = tutorialUrl();
}

/** Loads and starts the tutorial proper. Called once, after the viewer is up, and only in tutorial mode. */
export function startTutorial(): void {
  void import('./tutorial.ts').then((m) => m.start()).catch((err) => console.warn('tutorial:', err));
}

/**
 * Start screen (no drawings yet): a line under the drop target that opens the tutorial. Shown only when the
 * sample is on this server; prominent until the tutorial has been finished once.
 */
export async function offerTutorial(hint: HTMLElement | null): Promise<void> {
  if (!hint || !(await sampleBase())) return;
  const a = document.createElement('a');
  a.href = tutorialUrl();
  a.className = 'start-tutorial';
  a.textContent = tutorialDone() ? 'Open the tutorial again' : 'New here? Take the 3-minute tutorial on a sample building';
  a.style.cssText = `margin-top:10px;font-size:${tutorialDone() ? 11 : 13}px;color:var(--accent-focus);text-decoration:underline;cursor:pointer`;
  a.addEventListener('click', (e) => e.stopPropagation()); // the start screen opens the file dialog on any other click
  hint.append(a);
}
