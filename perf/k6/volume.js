// Volume: many users pulling the largest things at the same moment.
//   k6 run -e SCEN=pdf_burst|pyramid|big -e BASE=... -e OUT=<folder> perf/k6/volume.js
//   pdf_burst  every user downloads all the sheet PDFs of the project at once (six at a time), twice
//   pyramid    every user downloads every tile of every sheet (the whole dataset)
//   big        every user downloads the largest files of the enlarged project (perf/gen-data.mjs):
//              the 80-page binder and the scanned-sheet PDF. BASE must point at the enlarged project's server.
// The file lists come from perf/data/files.json (and bigfiles.json), written by perf/gen-data.mjs.
import http from 'k6/http';
import { SharedArray } from 'k6/data';
import { Trend } from 'k6/metrics';

const BASE = (__ENV.BASE || 'http://127.0.0.1:4273').replace(/\/$/, '');
const OUT = __ENV.OUT || '.';
const SCEN = __ENV.SCEN || 'pdf_burst';
const USERS = Number(__ENV.USERS || 50);

const files = new SharedArray('files', () => {
  const f = JSON.parse(open('../data/files.json'));
  if (SCEN === 'pdf_burst') return f.pdfs;
  if (SCEN === 'pyramid') return f.tiles;
  return JSON.parse(open('../data/bigfiles.json')).files;
});

export const options = {
  scenarios: {
    volume: { executor: 'per-vu-iterations', vus: USERS, iterations: SCEN === 'pdf_burst' ? 2 : 1, maxDuration: '30m' },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['max>=0'],
    user_total_ms: ['max>=0'],
    mb_per_s: ['max>=0'],
  },
  discardResponseBodies: true,
  batch: 6,
  batchPerHost: 6,
  summaryTrendStats: ['count', 'avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  userAgent: 'fsv-perf-k6',
};

const userTotal = new Trend('user_total_ms', true); // time for one user to get everything
const mbPerS = new Trend('mb_per_s'); // download speed of each single file (big only)

export default function () {
  const t0 = Date.now();
  const list = [];
  for (let i = 0; i < files.length; i++) list.push(files[i]);
  // six at a time, in chunks, so memory stays flat with 3000 tiles
  for (let i = 0; i < list.length; i += 60) {
    const res = http.batch(list.slice(i, i + 60).map((p) => ({ method: 'GET', url: BASE + p, params: { tags: { name: SCEN }, timeout: '900s' } })));
    if (SCEN === 'big') for (const r of res) if (r.status === 200 && r.timings.duration > 0) mbPerS.add(Number(r.headers['Content-Length'] || 0) / 1048576 / (r.timings.duration / 1000));
  }
  userTotal.add(Date.now() - t0);
}

export function handleSummary(data) {
  const m = data.metrics;
  const d = m.http_req_duration.values;
  const u = m.user_total_ms.values;
  const secs = data.state.testRunDurationMs / 1000;
  const lines = [
    `${SCEN}: ${USERS} users, ${files.length} files each, ${secs.toFixed(1)} s`,
    `requests ${m.http_reqs.values.count} (${(m.http_reqs.values.count / secs).toFixed(0)}/s)  failed ${(m.http_req_failed.values.rate * 100).toFixed(3)} %  received ${(m.data_received.values.count / 1048576).toFixed(0)} MB (${(m.data_received.values.count / 1048576 / secs).toFixed(1)} MB/s)`,
    `per file  p50 ${d.med.toFixed(1)}  p95 ${d['p(95)'].toFixed(1)}  p99 ${d['p(99)'].toFixed(1)}  max ${d.max.toFixed(1)} ms`,
    `per user, everything  p50 ${(u.med / 1000).toFixed(1)}  p95 ${(u['p(95)'] / 1000).toFixed(1)}  max ${(u.max / 1000).toFixed(1)} s`,
  ];
  return {
    [`${OUT}/k6-summary.json`]: JSON.stringify({ profile: 'volume-' + SCEN, base: BASE, users: USERS, files: files.length, summary: data }),
    stdout: lines.join('\n') + '\n',
  };
}
