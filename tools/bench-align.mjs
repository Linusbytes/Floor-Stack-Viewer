// Benchmark of automatic alignment on real sheets, against ground truth.
//
//   (a) as given: every sheet against its level's AC sheet (AC sheets against the reference), truth from the
//       project's alignment.json;
//   (b) synthetic: each sheet moved by a random similarity (scale 0.3x-6x, turn -5..+5 degrees plus a random
//       quarter turn, any offset), with and without its text labels; truth known by construction;
//   (c) the fit-to-page originals of the re-plotted layouts against their level's AC sheet; truth from the
//       matrix tools/place-layouts.mjs wrote when it placed them.
//
// "before": the exact line match alone (what auto-align ran before the similarity search; the picture
// fallback is not run here). "after": src/align/pipeline.ts as the worker runs it. A placement is right when
// it is within 1 px (target sheet px) of the truth everywhere over the moved sheet's linework.
//
// Usage: node tools/bench-align.mjs [--config <project config>] [--synthetic N] [--seed S] [--only a,b,c]
//        [--no-before] [--cache <dir>] [--json <file>]
// The drawings are only read; extracted linework is cached in a temp folder (--cache, default the OS temp).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { invert, mul, apply } from '../src/affine.ts';
import { alignPair } from '../src/align/pipeline.ts';
import { embedPlacement, sheetData } from './bench-data.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : d;
};
const configPath = path.resolve(opt('--config', path.join(root, '..', 'floor-stack-viewer', 'mine.config.json')));
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const repo = path.dirname(configPath);
const outDir = path.resolve(repo, config.out ?? 'public/project');
const dpi = config.dpi ?? 200;
const nSyn = Number(opt('--synthetic', 4));
const only = new Set(opt('--only', 'a,b,c').split(','));
const before = !args.includes('--no-before');
const cache = opt('--cache');
let seed = Number(opt('--seed', 20261214));
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const alignment = JSON.parse(fs.readFileSync(path.join(outDir, 'alignment.json'), 'utf8'));
const matOf = (al) => {
  const r = ((al?.rotation ?? 0) * Math.PI) / 180, s = al?.scale ?? 1;
  return [Math.cos(r) * s, Math.sin(r) * s, -Math.sin(r) * s, Math.cos(r) * s, al?.tx ?? 0, al?.ty ?? 0];
};
const M = (id) => matOf(alignment.sheets[id]);

const data = new Map();
async function load(id) {
  if (!data.has(id)) {
    const s = config.sheets.find((x) => x.id === id);
    data.set(id, await sheetData(path.join(outDir, 'pdf', path.basename(s.pdf)), dpi, cache));
  }
  return data.get(id);
}
const asSheet = (d, labels = true) => ({ segs: d.segs, colorIdx: d.colorIdx, colors: d.colors, unit: d.unit, labels: labels ? d.labels : undefined });

/** The sheet's linework (and labels) moved by S. */
function moved(d, S, labels) {
  const segs = new Float64Array(d.segs.length);
  for (let i = 0; i < d.segs.length; i += 2) {
    segs[i] = S[0] * d.segs[i] + S[2] * d.segs[i + 1] + S[4];
    segs[i + 1] = S[1] * d.segs[i] + S[3] * d.segs[i + 1] + S[5];
  }
  const xy = new Float64Array(d.labels.xy.length);
  for (let i = 0; i < xy.length; i += 2) {
    xy[i] = S[0] * d.labels.xy[i] + S[2] * d.labels.xy[i + 1] + S[4];
    xy[i + 1] = S[1] * d.labels.xy[i] + S[3] * d.labels.xy[i + 1] + S[5];
  }
  return { segs, colorIdx: d.colorIdx, colors: d.colors, unit: d.unit, labels: labels ? { strs: d.labels.strs, xy } : undefined };
}

function boxOf(segs) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < segs.length; i += 2) {
    if (segs[i] < x0) x0 = segs[i];
    if (segs[i] > x1) x1 = segs[i];
    if (segs[i + 1] < y0) y0 = segs[i + 1];
    if (segs[i + 1] > y1) y1 = segs[i + 1];
  }
  return [x0, y0, x1, y1];
}
function err(T, truth, box) {
  let m = 0;
  for (const p of [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]]) {
    const a = apply(T, p), b = apply(truth, p);
    m = Math.max(m, Math.hypot(a[0] - b[0], a[1] - b[1]));
  }
  return m;
}

// ---------------------------------------------------------------- cases
const cases = [];
const levelAC = (lv) => config.sheets.find((s) => s.level === lv && s.set === 'AC');
const ref = alignment.reference;
const targetOf = (s) => (s.set === 'AC' ? (s.id === ref ? config.sheets.find((x) => x.set === 'AC' && x.id !== ref).id : ref) : levelAC(s.level).id);
const relTruth = (a, b) => mul(invert(M(b)), M(a));
// synthetic: against the sheet of the same floor with most in common (an AC sheet against its floor's MV or
// RW sheet); AC sheets of other floors against each other are a separate, harder category
const synTarget = (s) => (s.set === 'AC' ? (config.sheets.find((x) => x.level === s.level && x.set === 'MV') ?? config.sheets.find((x) => x.level === s.level && x.set !== 'AC')).id : levelAC(s.level).id);

if (only.has('a')) for (const s of config.sheets) cases.push({ cat: 'a as given', id: s.id, target: targetOf(s), make: async () => ({ A: asSheet(await load(s.id)), truth: relTruth(s.id, targetOf(s)) }) });
if (only.has('b'))
  for (const [s, cross] of [...config.sheets.map((x) => [x, false]), ...(args.includes('--cross') ? config.sheets.filter((x) => x.set === 'AC').map((x) => [x, true]) : [])])
    for (let r = 0; r < nSyn; r++) {
      const target = cross ? targetOf(s) : synTarget(s);
      const k = Math.exp(Math.log(0.3) + rnd() * Math.log(6 / 0.3));
      const q = rnd() < 0.5 ? 0 : [90, 180, 270][Math.floor(rnd() * 3)];
      const deg = q + (rnd() * 10 - 5);
      const fx = rnd(), fy = rnd();
      for (const labels of [true, false]) {
        const tag = `k ${k.toFixed(3)} ${deg.toFixed(2)}deg${labels ? '' : ' no labels'}`;
        cases.push({
          cat: (cross ? 'b cross-floor' : 'b synthetic') + (labels ? '' : ', no labels'), id: s.id, target, tag,
          make: async () => {
            const d = await load(s.id);
            const c = Math.cos((deg * Math.PI) / 180) * k, sn = Math.sin((deg * Math.PI) / 180) * k;
            // somewhere on (or partly off) a sheet of the same size
            const R = [c, sn, -sn, c, 0, 0];
            const b = boxOf(d.segs.map((v, i) => v)).map((v) => v);
            const pts = [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]].map((p) => apply(R, p));
            const cx = (Math.min(...pts.map((p) => p[0])) + Math.max(...pts.map((p) => p[0]))) / 2;
            const cy = (Math.min(...pts.map((p) => p[1])) + Math.max(...pts.map((p) => p[1]))) / 2;
            const S = [c, sn, -sn, c, d.width * (0.2 + 0.6 * fx) - cx, d.height * (0.2 + 0.6 * fy) - cy];
            return { A: moved(d, S, labels), truth: mul(relTruth(s.id, target), invert(S)) };
          },
        });
      }
    }
if (only.has('c'))
  for (const s of config.sheets.filter((x) => x.from && x.fitTo)) {
    cases.push({
      cat: 'c fit-to-page originals', id: s.id, target: s.fitTo,
      make: async () => {
        const src = path.resolve(repo, s.from);
        const d = await sheetData(src, dpi, cache);
        const place = await embedPlacement(path.join(outDir, 'pdf', path.basename(s.pdf)), src, dpi);
        const truth = mul(relTruth(s.id, s.fitTo), place);
        // sanity of the truth: the labels of the original land on the same labels of the re-plotted sheet
        const p = await load(s.id);
        let worst = 0, n = 0;
        const idx = new Map(p.labels.strs.map((t, i) => [t, i]));
        for (let i = 0; i < d.labels.strs.length; i++) {
          const j = idx.get(d.labels.strs[i]);
          if (j === undefined) continue;
          const q = apply(place, [d.labels.xy[2 * i], d.labels.xy[2 * i + 1]]);
          const e = Math.hypot(q[0] - p.labels.xy[2 * j], q[1] - p.labels.xy[2 * j + 1]);
          if (e < 50) {
            worst = Math.max(worst, e);
            n++;
          }
        }
        return { A: asSheet(d), truth, note: `truth check: ${n} labels within ${worst.toFixed(2)} px` };
      },
    });
  }

// ---------------------------------------------------------------- run
const kOf = () => 1; // every sheet here is marked 1:150
const rows = [];
const targetCaches = new Map();
const idRe = opt('--id') ? new RegExp(opt('--id')) : null;
for (const cs of cases) {
  if (idRe && !idRe.test(cs.id)) continue;
  const { A, truth, note } = await cs.make();
  const B = asSheet(await load(cs.target));
  const box = boxOf(A.segs);
  if (args.includes('--debug'))
    globalThis.FSV_ALIGN_DEBUG = (s, T0, T) => {
      if (!T0) return console.log('    ' + s);
      // the search may run the other way round (B onto A): measure against whichever truth fits
      const e = (X) => Math.min(err(X, truth, box), err(invert(X), truth, box));
      const kd = (X) => `k ${Math.hypot(X[0], X[1]).toFixed(5)} ${((Math.atan2(X[1], X[0]) * 180) / Math.PI).toFixed(3)}deg t ${X[4].toFixed(1)},${X[5].toFixed(1)}`;
      console.log(`    ${s} | start err ${e(T0).toFixed(1)}${T ? ` -> ${e(T).toFixed(2)}` : ''} | start ${kd(T0)} truth ${kd(truth)} inv ${kd(invert(truth))}`);
    };
  const row = { cat: cs.cat, id: cs.id, target: cs.target, tag: cs.tag ?? '', note };
  for (const which of before ? ['before', 'after'] : ['after']) {
    const pc = new Map(targetCaches.get(cs.target) ?? []);
    const t0 = performance.now();
    const r = alignPair(A, B, { k0: kOf(), unit: B.unit, similarity: which === 'after' }, new Map(), pc);
    const ms = performance.now() - t0;
    targetCaches.set(cs.target, [...pc].filter(([k]) => k.startsWith('b|')));
    const e = r ? err(r.T, truth, box) : Infinity;
    const placed = !!r && (r.confident || r.check);
    row[which] = { ms: Math.round(ms), err: e, method: r?.method ?? '', via: r?.via ?? '', confident: !!r?.confident, check: !!r?.check && !r?.confident, n: r?.lines ?? 0, next: r?.nextBest ?? 0, rms: r?.spreadPx ?? 0, decoy: r?.decoy ?? 0, cover: r?.cover ?? 0,
      outcome: !placed ? 'none' : e < 1 ? (r.confident ? 'ok' : 'ok-check') : r.confident ? 'WRONG-CONFIDENT' : 'wrong-check' };
  }
  rows.push(row);
  const f = (x) => (x ? `${x.outcome.padEnd(15)} err ${isFinite(x.err) ? x.err.toFixed(3).padStart(9) : '        -'} n ${String(x.n).padStart(6)} next ${String(x.next).padStart(5)} rms ${String(x.rms).padStart(6)} dec ${String(x.decoy).padStart(4)} cov ${x.cover.toFixed(2)} ${String(x.ms).padStart(6)} ms ${x.method}${x.via ? '/' + x.via : ''}` : '');
  console.log(`${cs.cat.padEnd(24)} ${cs.id.padEnd(12)} -> ${cs.target.padEnd(10)} ${row.tag.padEnd(28)}| ${before ? 'before ' + f(row.before) + ' | ' : ''}after ${f(row.after)}${note ? '  [' + note + ']' : ''}`);
}

// ---------------------------------------------------------------- summary
console.log('\ncategory                   cases | before: right  confident-wrong  worst-err  median-ms | after: right (confident+check)  confident-wrong  check-wrong  none  worst-err(right)  median-ms  max-ms');
const med = (v) => (v.length ? v.sort((a, b) => a - b)[v.length >> 1] : 0);
for (const cat of [...new Set(rows.map((r) => r.cat))]) {
  const R = rows.filter((r) => r.cat === cat);
  const cnt = (w, o) => R.filter((r) => r[w] && o.includes(r[w].outcome)).length;
  const worst = (w) => Math.max(0, ...R.filter((r) => r[w] && r[w].outcome.startsWith('ok')).map((r) => r[w].err));
  const b = before ? `${String(cnt('before', ['ok', 'ok-check'])).padStart(5)}/${R.length}  ${String(cnt('before', ['WRONG-CONFIDENT'])).padStart(5)}  ${worst('before').toFixed(3)}  ${med(R.map((r) => r.before.ms))}` : '-';
  const a = `${cnt('after', ['ok', 'ok-check'])}/${R.length} (${cnt('after', ['ok'])}+${cnt('after', ['ok-check'])})  ${cnt('after', ['WRONG-CONFIDENT'])}  ${cnt('after', ['wrong-check'])}  ${cnt('after', ['none'])}  ${worst('after').toFixed(3)}  ${med(R.map((r) => r.after.ms))}  ${Math.max(...R.map((r) => r.after.ms))}`;
  console.log(`${cat.padEnd(26)} ${String(R.length).padStart(5)} | ${b} | ${a}`);
}
const json = opt('--json');
if (json) fs.writeFileSync(json, JSON.stringify(rows, (k, v) => (v === Infinity ? null : v), 1));