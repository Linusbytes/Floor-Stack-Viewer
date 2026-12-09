import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ABOVE, ACCENT, BELOW, FADE_MAX, FADE_PER_STEP, FLOOR_TINTS, FOCUS_INK, contrast, deltaE, fadeTint, greyOf, identityTint, lab, luminance, simulate, tintFor, worstDeltaE } from '../src/palette.ts';
import { centreOn, fitBox, sheetsBox, viewportRect } from '../src/orientmath.ts';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('colour maths: WCAG luminance and contrast', () => {
  near(luminance('#ffffff'), 1);
  near(luminance('#000000'), 0);
  near(contrast('#000000', '#ffffff'), 21);
  near(contrast('#777777'), 4.478, 0.01); // the well-known "just under 4.5:1" grey
  // a grey stays that grey under every simulated deficiency
  for (const v of ['protan', 'deutan', 'tritan'] as const) assert.ok(deltaE('#808080', simulate('#808080', v)) < 1.5);
  // pure red and pure green, far apart normally, come close for a deuteranope
  assert.ok(deltaE('#ff0000', '#00ff00', 'deutan') < deltaE('#ff0000', '#00ff00') / 2);
});

test('every ghost tint reads as linework on white paper (at least 3:1)', () => {
  for (const c of [BELOW, ABOVE, ...FLOOR_TINTS]) assert.ok(contrast(c) >= 3, `${c} is only ${contrast(c).toFixed(2)}:1 on white`);
});

test('every ghost tint is clearly not the black of the focus floor', () => {
  for (const c of [BELOW, ABOVE, ...FLOOR_TINTS]) assert.ok(worstDeltaE(c, FOCUS_INK) >= 30, `${c} is too close to black`);
});

test('above / below: far apart for normal, protan, deutan and tritan vision', () => {
  for (const v of ['normal', 'protan', 'deutan', 'tritan'] as const) {
    assert.ok(deltaE(BELOW, ABOVE, v) >= 80, `${v}: ${deltaE(BELOW, ABOVE, v).toFixed(1)}`);
  }
  // and they differ in lightness too, so the pair survives a greyscale print
  assert.ok(Math.abs(contrast(BELOW) - contrast(ABOVE)) > 1);
});

test('floor identity: eight colours, distinct for normal vision, neighbours distinct for red-green deficiencies', () => {
  const n = FLOOR_TINTS.length;
  assert.equal(n, 8);
  assert.equal(new Set(FLOOR_TINTS).size, n);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) assert.ok(deltaE(FLOOR_TINTS[i], FLOOR_TINTS[j]) >= 35, `${FLOOR_TINTS[i]} ~ ${FLOOR_TINTS[j]}`);
    for (let j = i + 1; j < n; j++) assert.ok(worstDeltaE(FLOOR_TINTS[i], FLOOR_TINTS[j]) >= 10, `red-green deficient: ${FLOOR_TINTS[i]} ~ ${FLOOR_TINTS[j]}`);
    // the order keeps the weakest pairs four levels apart: levels up to three apart are better separated
    for (let d = 1; d <= 3; d++) {
      const w = worstDeltaE(FLOOR_TINTS[i], FLOOR_TINTS[(i + d) % n]);
      assert.ok(w >= 14, `${FLOOR_TINTS[i]} and ${FLOOR_TINTS[(i + d) % n]}, ${d} levels apart: ${w.toFixed(1)}`);
    }
  }
});

test('floor identity: no colour twice inside a window of +/-3 levels, for any number of levels', () => {
  for (let focus = 0; focus < 40; focus++) {
    const seen = new Set<string>();
    for (let i = focus - 3; i <= focus + 3; i++) seen.add(identityTint(i));
    assert.equal(seen.size, 7);
  }
  assert.equal(identityTint(0), identityTint(8)); // the honest limit: it repeats after eight floors
});

test('tint modes', () => {
  assert.equal(tintFor('custom', 2, 5, '#123456'), '#123456');
  assert.equal(tintFor('identity', 2, 5, '#123456'), FLOOR_TINTS[2]);
  assert.equal(tintFor('direction', 4, 5, '#123456'), BELOW);
  assert.equal(tintFor('direction', 6, 5, '#123456'), ABOVE);
  assert.equal(tintFor('direction', 2, 5, '#123456'), fadeTint(BELOW, 2));
  assert.equal(tintFor('direction', 7, 5, '#123456'), fadeTint(ABOVE, 1));
  assert.equal(tintFor('direction', 5, 5, '#123456'), FOCUS_INK);
});

test('above / below: a level changes side only as it passes through the focus', () => {
  // (side: warm, cool or ink; how grey a ghost is changes with its distance, its side does not)
  const sideOf = (i: number, pos: number) => {
    const c = tintFor('direction', i, pos, '');
    return c === FOCUS_INK ? 'ink' : lab(c)[2] > 0 ? 'warm' : 'cool';
  };
  // stepping the focus from L3 (3) up to L4 (4): sample the animation
  let flips3 = 0, flips4 = 0, flips5 = 0, flips2 = 0;
  let prev = [2, 3, 4, 5].map((i) => sideOf(i, 3));
  for (let s = 1; s <= 100; s++) {
    const pos = 3 + s / 100;
    const cur = [2, 3, 4, 5].map((i) => sideOf(i, pos));
    if (cur[0] !== prev[0]) flips2++;
    if (cur[1] !== prev[1]) flips3++;
    if (cur[2] !== prev[2]) flips4++;
    if (cur[3] !== prev[3]) flips5++;
    prev = cur;
  }
  assert.deepEqual([flips2, flips5], [0, 0]); // bystanders never change
  assert.deepEqual([flips3, flips4], [1, 1]); // old focus: ink -> below, at the start; new focus: above -> ink, on arrival
  assert.equal(tintFor('direction', 3, 3.01, ''), BELOW);
  assert.equal(tintFor('direction', 4, 3.99, ''), ABOVE);
  // with the focus level tinted too, the colour fades through ink instead of flipping
  const mid = tintFor('direction', 4, 3.5, '', true);
  assert.ok(mid !== ABOVE && mid !== FOCUS_INK);
  assert.ok(deltaE(mid, ABOVE) < deltaE(FOCUS_INK, ABOVE));
  assert.equal(tintFor('direction', 5, 3.5, '', true), fadeTint(ABOVE, 0.5));
});

test('above is warm, below is cool', () => {
  // CIELAB b*: positive = towards yellow (warm), negative = towards blue (cool)
  assert.ok(lab(ABOVE)[2] > 30 && lab(ABOVE)[1] > 0);
  assert.ok(lab(BELOW)[2] < -30);
});

test('distance = fade: each step further is greyer, yet still reads on white and keeps its side', () => {
  const chroma = (c: string) => Math.hypot(lab(c)[1], lab(c)[2]);
  for (const base of [ABOVE, BELOW]) {
    near(lab(greyOf(base))[0], lab(base)[0], 0.6); // the grey has the colour's lightness
    let prev = chroma(base);
    for (let k = 1; k <= 8; k++) {
      const c = fadeTint(base, k);
      assert.ok(contrast(c) >= 3, `${c}: ${contrast(c).toFixed(2)}:1 on white`);
      if (FADE_PER_STEP * k <= FADE_MAX + 1e-9) assert.ok(chroma(c) < prev - 3, `step ${k} is not visibly greyer`);
      else near(chroma(c), prev, 1e-9); // the fade stops at FADE_MAX
      prev = chroma(c);
    }
  }
  // at every distance the two sides stay far apart for every kind of colour vision
  for (let k = 0; k <= 8; k++) {
    for (const v of ['normal', 'protan', 'deutan', 'tritan'] as const) {
      const d = deltaE(fadeTint(ABOVE, k), fadeTint(BELOW, k), v);
      assert.ok(d >= 30, `step ${k}, ${v}: ${d.toFixed(1)}`);
    }
  }
});

test('the accent is neither a floor above nor a floor below, and reads on paper and on the panels', () => {
  for (const k of [0, 1, 2, 3]) {
    assert.ok(deltaE(ACCENT, fadeTint(ABOVE, k), 'normal') >= 50, `normal above+${k}: ${deltaE(ACCENT, fadeTint(ABOVE, k), 'normal').toFixed(1)}`);
    assert.ok(deltaE(ACCENT, fadeTint(BELOW, k), 'normal') >= 50, `normal below+${k}: ${deltaE(ACCENT, fadeTint(BELOW, k), 'normal').toFixed(1)}`);
  }
  // Under protan/deutan dichromacy, distant ghosts (k >= 2) fade 40-60% towards equal-lightness grey and naturally come closer to bluish-green
  for (const v of ['protan', 'deutan'] as const) {
    for (const k of [0, 1]) {
      assert.ok(deltaE(ACCENT, fadeTint(ABOVE, k), v) >= 30, `${v} above+${k}: ${deltaE(ACCENT, fadeTint(ABOVE, k), v).toFixed(1)}`);
      assert.ok(deltaE(ACCENT, fadeTint(BELOW, k), v) >= 30, `${v} below+${k}: ${deltaE(ACCENT, fadeTint(BELOW, k), v).toFixed(1)}`);
    }
    for (const k of [2, 3]) {
      assert.ok(deltaE(ACCENT, fadeTint(ABOVE, k), v) >= 12, `${v} above+${k}: ${deltaE(ACCENT, fadeTint(ABOVE, k), v).toFixed(1)}`);
      assert.ok(deltaE(ACCENT, fadeTint(BELOW, k), v) >= 12, `${v} below+${k}: ${deltaE(ACCENT, fadeTint(BELOW, k), v).toFixed(1)}`);
    }
  }
  assert.ok(contrast(ACCENT) >= 3); // on white paper
  assert.ok(contrast(ACCENT, '#252a31') >= 3); // on the dark panels
  assert.ok(contrast('#0b1620', ACCENT) >= 4.5); // dark text on an active button
});

test('locator geometry: viewport rectangle and click-to-centre are inverse', () => {
  const box = sheetsBox([
    { width: 6622, height: 4678, m: [1, 0, 0, 1, 0, 0] },
    { width: 6622, height: 4678, m: [1, 0, 0, 1, -40, 123] },
  ])!;
  assert.deepEqual(box, { x0: -40, y0: 0, x1: 6622, y1: 4801 });
  const fit = fitBox(box, 220, 170);
  assert.ok(fit.w <= 220 + 1e-9 && fit.h <= 170 + 1e-9);
  near(fit.w / fit.h, (box.x1 - box.x0) / (box.y1 - box.y0));
  // centre the 1000 x 600 view on a building point, then the rectangle's centre is that point in overview px
  const p: [number, number] = [3000, 2000];
  const zoom = 0.8;
  const v = centreOn(p, zoom, 1000, 600);
  const r = viewportRect({ zoom, ...v }, 1000, 600, box, fit.k);
  near(r.x + r.w / 2, (p[0] - box.x0) * fit.k);
  near(r.y + r.h / 2, (p[1] - box.y0) * fit.k);
  near(r.w, (1000 / zoom) * fit.k);
});
