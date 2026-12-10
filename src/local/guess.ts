// Reading a drawing's level, sheet set and drawing scale from its file name and its text,
// so an uploaded PDF lands on the right floor without the user typing anything.
// Pure functions (tests/upload.test.ts).

/** Canonical level name: "L03", "Level 3", "3" -> "L3"; "B01", "Basement 1" -> "B1"; roof -> "RF". */
export function canonLevel(s: string): string {
  const t = s.trim().toUpperCase().replace(/\s+/g, '');
  let m = /^(?:L|LEVEL|LVL|LV)?0*(\d+)$/.exec(t);
  if (m) return 'L' + m[1];
  m = /^(?:B|BASEMENT)0*(\d+)$/.exec(t);
  if (m) return 'B' + m[1];
  if (/^(?:RF|ROOF|ROOFLEVEL|RL)$/.test(t)) return 'RF';
  if (/^(?:URF|UPPERROOF)$/.test(t)) return 'URF';
  if (/^(?:GF|G|GROUND|GROUNDFLOOR|G\/F)$/.test(t)) return 'GF';
  return t;
}

/** Sort key of a level: basements below ground, roofs on top, mezzanines between floors. */
export function levelKey(name: string): number {
  const c = canonLevel(name);
  let m = /^B(\d+)$/.exec(c);
  if (m) return -Number(m[1]);
  m = /^L(\d+)$/.exec(c);
  if (m) return Number(m[1]);
  m = /^L?(\d+)M$/.exec(c) ?? /^M(\d+)$/.exec(c);
  if (m) return Number(m[1]) + 0.5;
  if (c === 'GF') return 0.9;
  if (c === 'RF') return 1000;
  if (c === 'URF') return 1001;
  return NaN;
}

/** Where a new level goes in an existing bottom-to-top list (after the last level that sorts below it). */
export function insertAt(levels: string[], name: string): number {
  const k = levelKey(name);
  if (!Number.isFinite(k)) return levels.length;
  let at = 0;
  levels.forEach((l, i) => {
    const kl = levelKey(l);
    if (Number.isFinite(kl) && kl < k) at = i + 1;
  });
  return at;
}

export interface LevelGuess {
  /** level as named in `known` when it matches one, else canonical ("L3") */
  level: string;
  /** where it was read: the file name, or the drawing's text */
  from: 'name' | 'text';
  /** the file name with the level token cut out (used to recognise the sheet set) */
  stem: string;
}

const ORD = '(\\d{1,2})(?:ST|ND|RD|TH)';
const NAME_RULES: { re: RegExp; to: (m: RegExpExecArray) => string }[] = [
  { re: /(?:^|[^A-Z0-9])(?:LEVEL|LVL|LV)[\s_-]*0*(\d{1,3})(?![0-9])/, to: (m) => 'L' + Number(m[1]) },
  { re: /(?:^|[^A-Z0-9])BASEMENT[\s_-]*0*(\d{1,2})(?![0-9])/, to: (m) => 'B' + Number(m[1]) },
  { re: new RegExp(`(?:^|[^A-Z0-9])${ORD}[\\s_-]*(?:STOREY|STORY|FLOOR|FLR)`), to: (m) => 'L' + Number(m[1]) },
  { re: /(?:^|[^A-Z0-9])(?:UPPER[\s_-]*ROOF|URF)(?![A-Z0-9])/, to: () => 'URF' },
  { re: /(?:^|[^A-Z0-9])(?:ROOF|RF)(?![A-Z0-9])/, to: () => 'RF' },
  { re: /(?:^|[^A-Z0-9])(?:GROUND|GF)(?![A-Z0-9])/, to: () => 'GF' },
  { re: /(?:^|[^A-Z0-9])B0*(\d)(?![0-9A-Z])/, to: (m) => 'B' + Number(m[1]) },
  { re: /(?:^|[^A-Z0-9])L0*(\d{1,3})(?![0-9A-Z])/, to: (m) => 'L' + Number(m[1]) },
  // CAD sheet numbers: discipline letters, then the level (2 digits or B + digit), then the sheet number: ACMV03_01, ACMVB1_01, M-03-01
  { re: /(?:^|[^A-Z0-9])[A-Z]{1,6}[_-]?(B\d|\d{2})[_-]\d{1,3}(?![0-9])/, to: (m) => (m[1][0] === 'B' ? m[1] : 'L' + Number(m[1])) },
];

const TEXT_RULES: { re: RegExp; to: (m: RegExpExecArray) => string }[] = [
  { re: /\b(?:LEVEL|LVL)\s*0*(\d{1,3})\b(?!\s*(?:MM|M\b|\.|,\d))/, to: (m) => 'L' + Number(m[1]) },
  { re: /\bBASEMENT\s*0*(\d{1,2})\b/, to: (m) => 'B' + Number(m[1]) },
  { re: new RegExp(`\\b${ORD}\\s*(?:STOREY|STORY|FLOOR)\\b`), to: (m) => 'L' + Number(m[1]) },
  { re: /\bUPPER\s*ROOF\b/, to: () => 'URF' },
  { re: /\bROOF\s*(?:PLAN|LEVEL|LAYOUT)\b/, to: () => 'RF' },
  { re: /\bGROUND\s*(?:FLOOR|LEVEL)\b/, to: () => 'GF' },
];

/** The level in `known` with the same canonical name, or the canonical name itself. */
export function matchKnown(level: string, known: string[]): string {
  const c = canonLevel(level);
  const hit = known.find((k) => canonLevel(k) === c);
  if (hit) return hit;
  // "GF" in a project that counts the ground floor as L1 (Singapore 1st storey), and the reverse
  if (c === 'GF') return known.find((k) => canonLevel(k) === 'L1') ?? c;
  return c;
}

function baseName(file: string): string {
  return file.replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]{2,4}$/i, '');
}

/** Level from the file name, else from the drawing's text (most frequent title-like mention). */
export function guessLevel(fileName: string, texts: string[], known: string[]): LevelGuess | null {
  const name = baseName(fileName);
  const up = name.toUpperCase();
  for (const r of NAME_RULES) {
    const m = r.re.exec(up);
    if (!m) continue;
    const tokenAt = m.index + m[0].indexOf(m[1] ?? m[0].trim());
    const token = m[1] ?? m[0].trim();
    const stem = (name.slice(0, tokenAt) + '#' + name.slice(tokenAt + token.length)).replace(/^[^A-Za-z0-9#]+/, '');
    return { level: matchKnown(r.to(m), known), from: 'name', stem };
  }
  const votes = new Map<string, number>();
  for (const t of texts) {
    const u = t.toUpperCase();
    if (u.length > 80) continue; // notes paragraphs mention levels in passing; titles are short
    for (const r of TEXT_RULES) {
      const m = r.re.exec(u);
      if (m) {
        const l = r.to(m);
        votes.set(l, (votes.get(l) ?? 0) + (/PLAN|LAYOUT/.test(u) ? 3 : 1));
        break;
      }
    }
  }
  let best: string | null = null;
  let bv = 0;
  for (const [l, v] of votes) if (v > bv) [best, bv] = [l, v];
  return best ? { level: matchKnown(best, known), from: 'text', stem: name } : null;
}

/** Drawing scale written on the sheet ("SCALE 1:150", "1 : 100 @ A1"); the most common one wins. */
export function guessScale(texts: string[]): number | null {
  const votes = new Map<number, number>();
  for (const t of texts) {
    const u = t.toUpperCase();
    const m = /(?:SCALE\s*:?\s*)?\b1\s*:\s*(\d{2,4})\b/.exec(u);
    if (!m) continue;
    const n = Number(m[1]);
    if (n < 10 || n > 5000) continue;
    votes.set(n, (votes.get(n) ?? 0) + (/SCALE/.test(u) ? 5 : 1));
  }
  let best: number | null = null;
  let bv = 0;
  for (const [n, v] of votes) if (v > bv) [best, bv] = [n, v];
  return best;
}

/** Recognises the sheet set from the file name: the existing set whose sheets have the same name apart from the level. */
export function guessSet(stem: string, sets: { id: string; stems: string[] }[]): string | null {
  const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9#]/g, '');
  const n = norm(stem);
  for (const s of sets) if (s.stems.some((x) => norm(x) === n)) return s.id;
  return null;
}

/** A short sheet id from the file name: the CAD sheet number when there is one (ACMV03_01), else the cleaned name. */
export function sheetIdFor(fileName: string, page: number, pages: number, taken: (id: string) => boolean): string {
  const name = baseName(fileName);
  const up = name.toUpperCase();
  const cad = /(?:^|[^A-Z0-9])([A-Z]{1,6}[_-]?(?:B\d|\d{2})[_-]\d{1,3})(?![0-9])/.exec(up);
  let id = (cad ? cad[1] : name).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'sheet';
  if (pages > 1) id += `_p${page}`;
  let out = id;
  for (let k = 2; taken(out); k++) out = `${id}_${k}`;
  return out;
}

/** A short set name for a new set made from a file stem: "EWC_P26079_BLK5_ELEC#_01" -> "ELEC _01". */
export function setNameFor(stem: string): string {
  const s = stem.replace(/\.[a-z]+$/i, '');
  const m = /([A-Za-z]{1,8})#([_-]?\d{1,3})?$/.exec(s) ?? /([A-Za-z]{1,8})[_-]?#/.exec(s);
  if (m) return `${m[1].toUpperCase()}${m[2] ? ' ' + m[2] : ''}`.trim();
  return s.replace(/#/g, '').replace(/[_-]+/g, ' ').trim().slice(0, 24) || 'Uploaded';
}
