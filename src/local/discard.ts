// Discarding drawings that were added in this browser: one, several that were ticked or whose stacks were
// picked, or all of them. The project's own sheets (the ones that come with the viewer) are not drawings of
// this kind: they can be hidden, not discarded.
import { S, emit, toast } from '../state.ts';
import { localRecords, removeLocalSheets } from './project.ts';

/** Stack tabs picked with Ctrl+click, for discarding their drawings together. */
const picked = new Set<string>();
export const pickedStacks = (): string[] => S.project.sets.map((s) => s.id).filter((id) => picked.has(id));
export function togglePickedStack(id: string): void {
  if (!picked.delete(id)) picked.add(id);
  emit('panels', 'status');
}
export function clearPickedStacks(): void {
  if (!picked.size) return;
  picked.clear();
  emit('panels', 'status');
}

export const addedIds = (): string[] => localRecords().map((r) => r.sheet.id);
export const addedIdsOf = (sets: string[]): string[] => localRecords().filter((r) => sets.includes(r.sheet.set)).map((r) => r.sheet.id);

/** Asks once, then removes the drawings. With none left at all, the viewer goes back to its start screen. */
export async function discardDrawings(ids: string[], what: string): Promise<void> {
  if (!ids.length) {
    toast('Nothing to discard there: only drawings added in this browser can be discarded (the others can be hidden)');
    return;
  }
  const n = ids.length;
  if (!confirm(`Discard ${n === 1 ? 'this drawing' : `these ${n} drawings`} (${what})?\n\nThey are removed from this browser. The files on your computer are not touched.`)) return;
  let done: number;
  try {
    done = await removeLocalSheets(ids);
  } catch (err) {
    alert('Drawings could not be discarded. ' + (err instanceof Error ? err.message : String(err)));
    return;
  }
  picked.clear();
  if (!S.project.sheets.length) {
    location.reload(); // nothing left to show: the start screen
    return;
  }
  emit('panels', 'status');
  toast(`${done} drawing${done === 1 ? '' : 's'} discarded`);
}