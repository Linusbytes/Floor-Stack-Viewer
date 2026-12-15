import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseNotes, serializeNotes } from '../src/notes.ts';

test('notes parse and serialize preserves bookmarks with asymmetric/picked ghosts and comments', () => {
  const raw = JSON.stringify({
    version: 1,
    bookmarks: [
      {
        id: 'bm-1',
        name: 'Shaft A',
        level: 'L3',
        view: { zoom: 1.5, x: -400, y: -200 },
        centre: [800, 500],
        viewport: [1200, 800],
        sets: ['AC'],
        ghosts: { on: true, depth: 2, above: 1, picked: [1, 3, 6], opacity: 0.35 },
        created: '2026-12-09T00:00:00Z',
      },
    ],
    comments: [
      { id: 'c-1', level: 'L3', x: 812.5, y: 498, text: 'Verify fire damper clearance', created: '2026-12-09T00:01:00Z', resolved: true },
    ],
  });
  const parsed = parseNotes(raw, 'px at 200 dpi');
  assert.equal(parsed.bookmarks.length, 1);
  assert.deepEqual(parsed.bookmarks[0].ghosts?.picked, [1, 3, 6]);
  assert.equal(parsed.bookmarks[0].ghosts?.above, 1);
  assert.equal(parsed.comments.length, 1);
  assert.equal(parsed.comments[0].resolved, true);

  const reparsed = parseNotes(serializeNotes(parsed, 'px at 200 dpi'), 'px at 200 dpi');
  assert.deepEqual(reparsed, parsed);
});

test('a markups.json carrying notes gives back its comments; one without gives none', () => {
  const withNotes = JSON.stringify({
    version: 1,
    project: 'P',
    markups: [],
    calibration: {},
    notes: { bookmarks: [], comments: [{ id: 'c-9', level: 'L6', x: 10, y: 20, text: 'red pipe', created: '' }] },
  });
  const n = parseNotes(withNotes, 'px at 200 dpi');
  assert.equal(n.comments.length, 1);
  assert.equal(n.comments[0].text, 'red pipe');
  const without = JSON.stringify({ version: 1, project: 'P', markups: [], calibration: {} });
  assert.equal(parseNotes(without, 'px at 200 dpi').comments.length, 0);
});