// The stacks this browser knows, and the small file that opens one from File Explorer. No DOM here (tests).

export interface StackEntry {
  name: string;
  /** the address after the page: ?local=<name> for added drawings, ?project=<folder> for a project */
  query: string;
  /** last opened or left, ms; 0 = before this was kept */
  at: number;
  /** number of drawings, and the floor last shown */
  sheets?: number;
  level?: string;
}

export const localQuery = (name: string): string => '?' + new URLSearchParams({ local: name });
const localNameOf = (query: string): string | null => new URLSearchParams(query).get('local');

/** Puts a stack at the head of the list: the one open now. */
export function remember(list: StackEntry[], entry: StackEntry): StackEntry[] {
  return [entry, ...list.filter((e) => e.query !== entry.query)].slice(0, 100);
}

/** What was read from storage, without anything that is not an entry. */
export function readEntries(value: unknown): StackEntry[] {
  return (Array.isArray(value) ? value : []).filter((e): e is StackEntry =>
    typeof e?.name === 'string' && typeof e.query === 'string' && /^\?(local|project)=/.test(e.query) && Number.isFinite(e.at));
}

/**
 * Every stack that can be opened, latest first. `stored`: the names with drawings kept in this browser (null: not
 * known). A stack whose drawings are gone is left out; one made before the list was kept is added.
 */
export function stackList(recent: StackEntry[], stored: string[] | null): StackEntry[] {
  const list = recent.filter((e) => {
    const name = localNameOf(e.query);
    return name == null || !stored || stored.includes(name);
  });
  for (const name of stored ?? []) if (!list.some((e) => e.name === name)) list.push({ name, query: localQuery(name), at: 0 });
  return list.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
}

export const fileNameOf = (name: string): string =>
  (name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 80).replace(/[ .]+$/, '') || 'Stack') + ' - Floor Stack.html';

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The file for File Explorer: a page that goes to the stack. Web pages cannot save Windows shortcuts (.url, .lnk), and
 * this opens the same way. On a viewer that runs on this computer it waits until the viewer has been started.
 */
export function launcherHtml(name: string, url: string, local: boolean): string {
  const target = JSON.stringify(url).replace(/</g, '\\u003c');
  const script = local
    ? `var u=${target};function go(){fetch(u,{mode:"no-cors",cache:"no-store"}).then(function(){location.replace(u)},function(){document.getElementById("w").hidden=false;setTimeout(go,1500)})}go();`
    : `location.replace(${target});`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escape(name)} - Floor Stack Viewer</title>
<style>body{font:15px/1.5 "Segoe UI",system-ui,sans-serif;margin:15vh auto;max-width:34em;padding:0 20px;color:#222}h1{font-size:20px}</style></head>
<body><h1>${escape(name)}</h1><p><a href="${escape(url)}">Open this stack</a></p>
${local ? '<p id="w" hidden>The viewer is not running on this computer yet. Start it with start.bat in the viewer folder: this page then opens the stack by itself.</p>\n' : ''}<script>${script}</script></body></html>
`;
}
