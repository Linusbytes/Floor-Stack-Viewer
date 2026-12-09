// Floor colours: which tint a level is drawn in when it is a ghost, and the
// colour maths used to check those tints (contrast against white paper,
// separation under colour-vision deficiency). Pure functions, no DOM and no
// app state, so the unit tests can import this file directly.
// Rationale: docs/design-note-spatial-comprehension.md

export type TintMode = 'direction' | 'identity' | 'custom';
export const TINT_MODES: TintMode[] = ['direction', 'identity', 'custom'];
export const TINT_MODE_NAMES: Record<TintMode, string> = {
  direction: 'Above / below',
  identity: 'Floor identity',
  custom: 'Custom',
};

/**
 * "Direction" mode, the onion-skin convention: every level above the focus in
 * a warm colour, every level below in a cool one (up = warm, like rising heat;
 * down = cool). Okabe-Ito vermilion and blue: the pair differs along the
 * blue-yellow axis, which protan and deutan viewers keep, and both are dark
 * enough to read as linework on white. The level rail shows the same colours,
 * so the rail is the legend.
 */
export const ABOVE = '#d55e00';
export const BELOW = '#0072b2';
/**
 * The one colour for "selected / active / you are here" in the interface and on
 * the plan (focus ring, pressed buttons, locator rectangle). Okabe-Ito bluish
 * green: not warm, not cool, so it is never mistaken for a floor above or below,
 * also with a red-green deficiency; readable on white paper and on the dark panels.
 */
export const ACCENT = '#009e73';
/** each further step from the focus loses this much colour (the opacity falls as well: state.ts GHOST_FALLOFF) */
export const FADE_PER_STEP = 0.2;
/** ... but never more than this, so above and below stay apart however far away */
export const FADE_MAX = 0.6;
/** the focus level itself, if it is tinted at all ("Tint the focus level too"): neutral ink */
export const FOCUS_INK = '#1d1d1d';

/**
 * "Floor identity" mode: one fixed colour per level, cycling. Eight colours is
 * the honest limit (only about 6-8 hues can be told apart at a glance, fewer
 * with a colour-vision deficiency), so level i and level i+8 share a colour;
 * with a depth window of up to +/-3 no colour appears twice on screen. The
 * colours are from Paul Tol's schemes, each at least 3:1 against white and
 * clearly apart for normal colour vision (CIE76 delta E >= 38 for every pair).
 * No eight dark colours stay far apart for a red-green deficient viewer:
 * under simulated protanopia and deuteranopia the weakest pair here is at
 * delta E 10.7 (visible side by side, not at a glance). The order was searched
 * so that those weakest pairs sit four levels apart and levels up to three
 * apart keep delta E >= 14. "Above / below" is the default mode for that reason. tests/palette.test.ts checks all of this numerically.
 */
export const FLOOR_TINTS: string[] = [
  '#0077bb', // blue (Tol vibrant)
  '#009988', // teal (Tol vibrant)
  '#ee3377', // magenta (Tol vibrant)
  '#999933', // olive (Tol muted)
  '#aa4499', // purple (Tol muted)
  '#332288', // indigo (Tol muted)
  '#228833', // green (Tol bright)
  '#cc3311', // red (Tol vibrant)
];

export function identityTint(i: number): string {
  const n = FLOOR_TINTS.length;
  return FLOOR_TINTS[((i % n) + n) % n];
}

/**
 * The tint of level `i` when the focus is at `pos` (fractional while a level
 * change is animating), used on the level rail, floor badge and stack markers.
 */
export function tintFor(mode: TintMode, i: number, pos: number, custom: string, blend = false): string {
  if (mode === 'custom') return custom;
  if (mode === 'identity') return identityTint(i);
  const d = i - pos;
  const k = Math.abs(d);
  if (k < 1e-6) return FOCUS_INK;
  const side = d < 0 ? BELOW : ABOVE;
  if (k < 1) return blend ? mix(FOCUS_INK, side, Math.ceil(k * 16) / 16) : side;
  return fadeTint(side, Math.round((k - 1) * 20) / 20);
}

/** The grey with the same lightness as a colour: fading towards it removes colour without making linework lighter. */
export function greyOf(hex: string): string {
  const L = lab(hex)[0];
  const y = L > 8 ? Math.pow((L + 16) / 116, 3) : L / 903.3;
  const v = toSrgb(y);
  return rgbToHex([v, v, v]);
}

/** A ghost colour `steps` floors beyond the nearest neighbour (0 = the neighbour itself: full colour). */
export function fadeTint(hex: string, steps: number): string {
  const t = Math.max(0, Math.min(FADE_MAX, FADE_PER_STEP * steps));
  return t === 0 ? hex : mix(hex, greyOf(hex), t);
}

// ---------------------------------------------------------------- colour maths
export type RGB = [number, number, number];

export function hexToRgb(hex: string): RGB {
  const h = hex.replace('#', '');
  const f = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
  const n = parseInt(f, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(c: RGB): string {
  return '#' + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

/** Linear mix of two colours in sRGB, t = 0 gives a, t = 1 gives b. */
export function mix(a: string, b: string, t: number): string {
  const p = hexToRgb(a);
  const q = hexToRgb(b);
  return rgbToHex([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]);
}

const toLinear = (v: number) => {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};
const toSrgb = (l: number) => {
  const c = Math.max(0, Math.min(1, l));
  return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
};

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(toLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two colours, 1 to 21. */
export function contrast(a: string, b = '#ffffff'): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export type Cvd = 'normal' | 'protan' | 'deutan' | 'tritan';
export const CVDS: Cvd[] = ['normal', 'protan', 'deutan', 'tritan'];

// Machado, Oliveira & Fernandes (2009), severity 1.0 (dichromacy), applied to linear RGB
const CVD_MATRIX: Record<Exclude<Cvd, 'normal'>, number[]> = {
  protan: [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  deutan: [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
  tritan: [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039],
};

/** The colour as someone with the given colour-vision deficiency would see it. */
export function simulate(hex: string, cvd: Cvd): string {
  if (cvd === 'normal') return hex;
  const m = CVD_MATRIX[cvd];
  const [r, g, b] = hexToRgb(hex).map(toLinear);
  return rgbToHex([
    toSrgb(m[0] * r + m[1] * g + m[2] * b),
    toSrgb(m[3] * r + m[4] * g + m[5] * b),
    toSrgb(m[6] * r + m[7] * g + m[8] * b),
  ]);
}

/** CIELAB (D65) of an sRGB colour. */
export function lab(hex: string): RGB {
  const [r, g, b] = hexToRgb(hex).map(toLinear);
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** Colour difference (CIE76 delta E) of two colours as seen with `cvd`. About 2 is just noticeable; 20+ is obvious. */
export function deltaE(a: string, b: string, cvd: Cvd = 'normal'): number {
  const p = lab(simulate(a, cvd));
  const q = lab(simulate(b, cvd));
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** Smallest colour difference of a pair over normal, protan and deutan vision (the common deficiencies). */
export function worstDeltaE(a: string, b: string): number {
  return Math.min(deltaE(a, b, 'normal'), deltaE(a, b, 'protan'), deltaE(a, b, 'deutan'));
}
