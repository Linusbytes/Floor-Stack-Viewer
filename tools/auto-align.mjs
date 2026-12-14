// Computes alignment.json from the drawings themselves.
//
// The sheets are CAD plots, so nothing is stretched or rotated: a sheet's scale
// is fixed by its drawing scale (1:150, 1:200 ...) and the only unknown is where
// the building sits on the paper. That offset is found from the vector linework:
// every line of the shared base plan (the grey architectural background) that
// appears on two sheets votes for the offset between them, and the offset that
// thousands of lines agree on is taken, then refined to ~0.01 pt.
//
// Usage:
//   node tools/auto-align.mjs                 write public/project/alignment.json
//   node tools/auto-align.mjs --dry           report only
//   node tools/auto-align.mjs --keep-manual   keep sheets that were aligned by hand in the viewer
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPdf, readPage } from './lib/vector.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const configPath = path.resolve(root, opt('--config') ?? 'project.config.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const configDir = path.dirname(configPath);
const outFile = path.resolve(root, config.out ?? 'public/project', 'alignment.json');
const dpi = config.dpi ?? 200;
const PX = dpi / 72;

const A = config.align ?? {};
const baseColors = (A.baseColors ?? ['#dcdcdc']).map((c) => c.toLowerCase());
const ignoreColors = (A.ignoreColors ?? ['#000000', '#ffffff']).map((c) => c.toLowerCase());
const MIN_VOTES = A.minVotes ?? 25;
const MIN_RATIO = A.minRatio ?? 2.5;
const BIN = 0.1; // pt

const setScale = new Map(config.sets.map((s) => [s.id, s.scale]));

// ---------------------------------------------------------------- load
const pages = new Map();
for (const sheet of config.sheets) {
  const doc = await openPdf(path.resolve(configDir, sheet.pdf));
  const p = await readPage(doc, sheet.page ?? 1, { withText: true });
  await doc.destroy();
  const noted = p.texts.map((t) => /^SCALE\s*1\s*:\s*(\d+)$/i.exec(t.str)).find(Boolean);
  const declared = sheet.scale ?? setScale.get(sheet.set);
  const detected = noted ? Number(noted[1]) : undefined;
  if (declared && detected && declared !== detected)
    console.warn(`! ${sheet.id}: config says 1:${declared} but the sheet is marked 1:${detected}; using the config value`);
  p.drawingScale = declared ?? detected;
  p.sheet = sheet;
  pages.set(sheet.id, p);
}

const refId =
  A.reference ??
  (() => {
    const set = config.sets[0].id;
    const mid = config.levels[Math.floor(config.levels.length / 2)];
    return (config.sheets.find((s) => s.set === set && s.level === mid) ?? config.sheets[0]).id;
  })();
const refScale = pages.get(refId).drawingScale;
if (!refScale) throw new Error(`No drawing scale known for the reference sheet ${refId}. Add "scale" to its set in project.config.json.`);

// ---------------------------------------------------------------- matching
/** Segments of the wanted colours, keyed by their direction vector (0.1 pt), after scaling by k. */
function signatures(p, k, want) {
  const m = new Map();
  const n = p.segs.length / 4;
  for (let i = 0; i < n; i++) {
    if (!want(p.colors[p.colorIdx[i]])) continue;
    let x1 = p.segs[i * 4] * k,
      y1 = p.segs[i * 4 + 1] * k,
      x2 = p.segs[i * 4 + 2] * k,
      y2 = p.segs[i * 4 + 3] * k;
    if (x2 < x1 || (x2 === x1 && y2 < y1)) [x1, y1, x2, y2] = [x2, y2, x1, y1];
    const dx = x2 - x1,
      dy = y2 - y1;
    if (Math.hypot(dx, dy) < 3) continue;
    const key = Math.round(dx / BIN) * 100003 + Math.round(dy / BIN);
    let a = m.get(key);
    if (!a) m.set(key, (a = []));
    a.push(x1, y1, dx, dy);
  }
  return m;
}

/** Offset (pt, in b's frame) that moves a onto b, with vote statistics. */
function match(a, b) {
  const votes = new Map();
  const pairs = [];
  for (const [key, sa] of a) {
    for (const dk of [0, 1, -1, 100003, -100003]) {
      const sb = b.get(key + dk);
      if (!sb || sa.length * sb.length > 16 * 400) continue;
      for (let i = 0; i < sa.length; i += 4)
        for (let j = 0; j < sb.length; j += 4) {
          if (Math.abs(sa[i + 2] - sb[j + 2]) > 0.06 || Math.abs(sa[i + 3] - sb[j + 3]) > 0.06) continue;
          const tx = sb[j] - sa[i],
            ty = sb[j + 1] - sa[i + 1];
          const v = Math.round(tx / BIN) * 100003 + Math.round(ty / BIN);
          votes.set(v, (votes.get(v) ?? 0) + 1);
          pairs.push(tx, ty);
        }
    }
  }
  if (!votes.size) return null;
  let best = 0,
    bestKey = 0;
  for (const [k, c] of votes) if (c > best) [best, bestKey] = [c, k];
  const bx = Math.round(bestKey / 100003),
    by = bestKey - bx * 100003;
  // refine: median of the exact offsets around the peak
  const cx = bx * BIN,
    cy = by * BIN;
  const xs = [],
    ys = [];
  for (let i = 0; i < pairs.length; i += 2)
    if (Math.abs(pairs[i] - cx) <= 0.2 && Math.abs(pairs[i + 1] - cy) <= 0.2) {
      xs.push(pairs[i]);
      ys.push(pairs[i + 1]);
    }
  if (!xs.length) return null;
  const med = (v) => v.sort((p, q) => p - q)[v.length >> 1];
  const tx = med(xs),
    ty = med(ys);
  let inl = 0,
    sum = 0,
    runner = 0;
  for (let i = 0; i < pairs.length; i += 2) {
    const d = Math.hypot(pairs[i] - tx, pairs[i + 1] - ty);
    if (d <= 0.25) {
      inl++;
      sum += d * d;
    }
  }
  for (const [k, c] of votes) {
    const kx = Math.round(k / 100003),
      ky = k - kx * 100003;
    if (Math.abs(kx - bx) > 2 || Math.abs(ky - by) > 2) runner = Math.max(runner, c);
  }
  return {
    tx,
    ty,
    votes: inl,
    runner,
    ratio: inl / Math.max(1, runner),
    spread: inl ? Math.sqrt(sum / inl) : 0,
  };
}

// ---------------------------------------------------------------- solve
const existing = flag('--keep-manual') && fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, 'utf8')).sheets ?? {} : {};
const wantBase = (c) => baseColors.includes(c);
const wantAny = (c) => !ignoreColors.includes(c);

const baseSigs = new Map();
const anySigs = new Map();
for (const [id, p] of pages) {
  const k = (p.drawingScale ?? refScale) / refScale;
  baseSigs.set(id, signatures(p, k, wantBase));
  anySigs.set(id, signatures(p, k, wantAny));
}

const solvedPt = new Map([[refId, { tx: 0, ty: 0 }]]);
const outSheets = {};
const round = (v, n) => Number(v.toFixed(n));

outSheets[refId] = { scale: 1, rotation: 0, tx: 0, ty: 0 };
console.log(`ref ${refId.padEnd(12)}  1:${refScale}  (0.0, 0.0) px`);

const pending = config.sheets.filter((s) => s.id !== refId);

for (let pass = 0; pass < 3 && pending.length; pass++) {
  for (let idx = 0; idx < pending.length; ) {
    const sheet = pending[idx];
    if (existing[sheet.id] && !existing[sheet.id].auto) {
      outSheets[sheet.id] = existing[sheet.id];
      solvedPt.set(sheet.id, { tx: existing[sheet.id].tx / PX, ty: existing[sheet.id].ty / PX });
      console.log(`=   ${sheet.id.padEnd(12)}  kept manual alignment`);
      pending.splice(idx, 1);
      continue;
    }

    const p = pages.get(sheet.id);
    const k = (p.drawingScale ?? refScale) / refScale;
    const useAny = pass >= 1;
    const sigMap = useAny ? anySigs : baseSigs;
    const candidates = pass === 0 ? [refId] : [...solvedPt.keys()].sort((a, b) => (a === refId ? -1 : b === refId ? 1 : 0));

    let best = null;
    let against = null;
    for (const targetId of candidates) {
      if (useAny && pass === 1 && pages.get(targetId).sheet.level !== sheet.level && targetId !== refId) continue;
      const m = match(sigMap.get(sheet.id), sigMap.get(targetId));
      if (m && m.votes >= MIN_VOTES && m.ratio >= MIN_RATIO) {
        if (!best || m.votes > best.votes) {
          best = m;
          against = targetId;
          if (targetId === refId) break;
        }
      }
    }

    if (best && against) {
      const base = solvedPt.get(against);
      const txPt = base.tx + best.tx;
      const tyPt = base.ty + best.ty;
      solvedPt.set(sheet.id, { tx: txPt, ty: tyPt });
      const txPx = txPt * PX;
      const tyPx = tyPt * PX;
      const spreadPx = best.spread * PX;
      outSheets[sheet.id] = {
        scale: round(k, 8),
        rotation: 0,
        tx: round(txPx, 3),
        ty: round(tyPx, 3),
        auto: {
          method: useAny ? 'vector-linework' : 'vector-base',
          against,
          votes: best.votes,
          ratio: round(best.ratio, 2),
          spreadPx: round(spreadPx, 3),
        },
      };
      console.log(
        `+   ${sheet.id.padEnd(12)}  1:${p.drawingScale ?? refScale}  (${txPx.toFixed(2)}, ${tyPx.toFixed(2)}) px  vs ${against}  votes=${best.votes} ratio=${best.ratio.toFixed(1)} spread=${spreadPx.toFixed(2)}px`,
      );
      pending.splice(idx, 1);
    } else {
      idx++;
    }
  }
}

for (const sheet of pending) {
  const p = pages.get(sheet.id);
  const k = (p.drawingScale ?? refScale) / refScale;
  outSheets[sheet.id] = { scale: round(k, 8), rotation: 0, tx: 0, ty: 0 };
  console.warn(`!   ${sheet.id}: could not find a confident match; left at (0, 0) for manual alignment`);
}

// A layout that tools/place-layouts.mjs re-plotted onto a project sheet lies on that sheet to a small part of a
// pixel, which is closer than a second vote against the reference: it takes that sheet's place. The vote above
// stays in the report as an independent check.
for (const sheet of config.sheets) {
  const own = outSheets[sheet.id], like = sheet.fitTo ? outSheets[sheet.fitTo] : undefined;
  if (!own || !like || pending.includes(sheet) || !own.auto) continue;
  const off = Math.hypot(own.tx - like.tx, own.ty - like.ty);
  if (off > 1) { console.warn(`!   ${sheet.id}: placed on ${sheet.fitTo} but voted ${off.toFixed(2)} px away from it; left as voted`); continue; }
  outSheets[sheet.id] = { scale: like.scale, rotation: like.rotation, tx: like.tx, ty: like.ty, auto: { ...own.auto, method: 'placed', against: sheet.fitTo, votedOffPx: round(off, 3) } };
  console.log(`=   ${sheet.id.padEnd(12)}  takes the place of ${sheet.fitTo} (voted ${off.toFixed(2)} px from it)`);
}

// preserve config sheet order
const ordered = {};
for (const s of config.sheets) if (outSheets[s.id]) ordered[s.id] = outSheets[s.id];

const alignment = {
  version: 1,
  units: `px at ${dpi} dpi`,
  reference: refId,
  generatedBy: 'tools/auto-align.mjs',
  sheets: ordered,
};

if (!flag('--dry')) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(alignment, null, 2) + '\n');
  console.log(`\nalignment.json written (${Object.keys(ordered).length - pending.length}/${config.sheets.length} aligned)`);
}
