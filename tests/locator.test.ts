import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANCHORS, GRIPS, LOCATOR_DEFAULTS, LOCATOR_MAX, LOCATOR_MIN, locatorWidth, nearestAnchor, normaliseLocator, resizeWidth } from '../src/orientmath.ts';

test('locator: a dropped panel snaps to the nearest corner or edge', () => {
  const [pw, ph, sw, sh] = [290, 240, 1200, 800];
  const at = (x: number, y: number) => nearestAnchor(x + pw / 2, y + ph / 2, pw, ph, sw, sh); // by the panel's top-left
  assert.equal(at(0, 0), 'tl');
  assert.equal(at(sw - pw, 0), 'tr');
  assert.equal(at(sw - pw, sh - ph), 'br');
  assert.equal(at(0, sh - ph), 'bl');
  assert.equal(at((sw - pw) / 2, 20), 't');
  assert.equal(at((sw - pw) / 2, sh - ph - 20), 'b');
  assert.equal(at(10, (sh - ph) / 2), 'l');
  assert.equal(at(sw - pw - 10, (sh - ph) / 2), 'r');
  // the middle of the stage is no place to stay: the nearest edge takes it
  assert.equal(at((sw - pw) / 2 - 60, (sh - ph) / 2), 'l');
  assert.equal(at((sw - pw) / 2, (sh - ph) / 2 + 40), 'b');
  // every anchor is reachable, and a stage smaller than the panel does not break it
  assert.ok(ANCHORS.includes(nearestAnchor(50, 50, 300, 300, 100, 100)));
});

test('locator: width is clamped to its limits and to a share of the stage', () => {
  const aspect = 1.4;
  assert.equal(locatorWidth(280, aspect, 1400, 900), 280);
  assert.equal(locatorWidth(20, aspect, 1400, 900), LOCATOR_MIN);
  assert.equal(locatorWidth(5000, aspect, 3000, 2000), LOCATOR_MAX);
  // 60 % of the stage width, frame included
  assert.equal(locatorWidth(600, aspect, 500, 2000, 10, 33), 290);
  // 60 % of the stage height: (0.6 * 400 - 33) * 1.4
  assert.equal(locatorWidth(600, aspect, 3000, 400, 10, 33), Math.round(207 * 1.4));
  // a tiny stage wins over the minimum
  assert.ok(locatorWidth(280, aspect, 200, 200, 10, 33) < LOCATOR_MIN);
});

test('locator: the grip is on the inner corner and resizing keeps the aspect', () => {
  assert.equal(GRIPS.br.corner, 'tl');
  assert.equal(GRIPS.tl.corner, 'br');
  assert.equal(GRIPS.tr.corner, 'bl');
  assert.equal(GRIPS.bl.corner, 'tr');
  for (const a of ANCHORS) {
    const g = GRIPS[a];
    // the grip never sits on the side the panel is anchored to
    if (a.includes('l')) assert.equal(g.hx, 1);
    if (a.includes('r')) assert.equal(g.hx, -1);
    if (a.includes('t')) assert.equal(g.hy, 1);
    if (a.includes('b')) assert.equal(g.hy, -1);
    // centred on an axis: grows both ways there
    assert.equal(g.fx, a === 't' || a === 'b' ? 2 : 1);
    assert.equal(g.fy, a === 'l' || a === 'r' ? 2 : 1);
  }
  // bottom-right panel, grip top-left: dragging left by 100 widens by 100
  assert.equal(resizeWidth(280, 1.4, -100, 0, GRIPS.br), 380);
  // dragging up by 50 heightens by 50, so widens by 70
  assert.ok(Math.abs(resizeWidth(280, 1.4, 0, -50, GRIPS.br) - 350) < 1e-9);
  // the axis dragged further decides
  assert.equal(resizeWidth(280, 1.4, -100, -10, GRIPS.br), 380);
  // top-centre panel: the corner moves half as far as the panel grows
  assert.equal(resizeWidth(280, 1.4, 50, 0, GRIPS.t), 380);
  // dragging inwards shrinks
  assert.equal(resizeWidth(280, 1.4, 60, 0, GRIPS.br), 220);
});

test('locator: saved options are made safe', () => {
  assert.deepEqual(normaliseLocator(undefined), LOCATOR_DEFAULTS);
  assert.deepEqual(normaliseLocator({ anchor: 'nowhere', width: 'big', opacity: 7, rectColour: 'red', rectWeight: 9 }), { ...LOCATOR_DEFAULTS, opacity: 1 });
  const ok = { anchor: 'tl', width: 333, opacity: 0.5, autoFade: true, ghosts: true, rectColour: '#111111', rectWeight: 3 };
  assert.deepEqual(normaliseLocator(ok), ok);
  assert.equal(normaliseLocator({ width: 5 }).width, LOCATOR_MIN);
});
