// How many requests per second the static server can answer, whatever the number of users.
//   k6 run -e BASE=http://127.0.0.1:4273 -e OUT=<folder> perf/k6/ceiling.js
// Open model: requests arrive at a fixed rate that is stepped up (no think time, no waiting for the server),
// drawn at random from the recorded sessions, so tiles, PDFs and app files come in their real proportions.
// The rate at which the thresholds first fail, divided by the requests per second one user makes
// (measured in the load run), gives the number of users the server could carry.
import http from 'k6/http';
import { SharedArray } from 'k6/data';

const BASE = (__ENV.BASE || 'http://127.0.0.1:4273').replace(/\/$/, '');
const OUT = __ENV.OUT || '.';
const RATES = (__ENV.RATES || '50,100,200,400,800,1600,3200').split(/[;,]/).map(Number);
const HOLD = Number(__ENV.RATE_HOLD || 40);
const RAMP = 10;

const reqs = new SharedArray('reqs', () => JSON.parse(open('../data/journeys.json')).journeys.flatMap((j) => j.steps.flatMap((s) => s.reqs)));
const kindOf = (p) => (p.startsWith('/project/tiles/') ? 'tile' : p.startsWith('/project/pdf/') ? 'pdf' : p.startsWith('/project/text/') ? 'text' : p.startsWith('/project/') ? 'project' : 'app');

const stages = [];
const segs = [];
let t = 0;
for (const r of RATES) {
  stages.push({ target: r, duration: `${RAMP}s` }, { target: r, duration: `${HOLD}s` });
  segs.push({ name: `ramp_to_${r}`, rate: r, from: t, to: (t += RAMP) }, { name: `rate_${r}`, rate: r, from: t, to: (t += HOLD) });
}
const thresholds = { http_req_failed: ['rate<0.01'], dropped_iterations: ['count>=0'] };
for (const s of segs) {
  thresholds[`http_req_duration{seg:${s.name}}`] = ['max>=0'];
  thresholds[`http_req_duration{seg:${s.name},kind:tile}`] = ['max>=0'];
  thresholds[`http_req_duration{seg:${s.name},kind:pdf}`] = ['max>=0'];
  thresholds[`http_req_failed{seg:${s.name}}`] = ['rate>=0'];
  thresholds[`http_reqs{seg:${s.name}}`] = ['count>=0'];
  thresholds[`data_received{seg:${s.name}}`] = ['count>=0'];
}

export const options = {
  scenarios: {
    ceiling: { executor: 'ramping-arrival-rate', startRate: Math.min(20, RATES[0]), timeUnit: '1s', preAllocatedVUs: 400, maxVUs: Number(__ENV.MAX_VUS || 1500), stages, gracefulStop: '30s' },
  },
  thresholds,
  discardResponseBodies: true,
  summaryTrendStats: ['count', 'avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  userAgent: 'fsv-perf-k6',
};

const ok200 = http.expectedStatuses(200);
const ok404 = http.expectedStatuses(404);

export function setup() {
  return { start: Date.now() };
}

export default function (data) {
  const q = reqs[Math.floor(Math.random() * reqs.length)];
  const el = (Date.now() - data.start) / 1000;
  const seg = (segs.find((s) => el < s.to) || segs[segs.length - 1]).name;
  const kind = kindOf(q.p);
  http.get(BASE + q.p, { tags: { kind, seg, name: kind }, responseCallback: q.s === 404 ? ok404 : ok200, timeout: '30s' });
}

export function handleSummary(data) {
  const m = data.metrics;
  const lines = segs.filter((s) => s.name.startsWith('rate_')).map((s) => {
    const d = m[`http_req_duration{seg:${s.name}}`]?.values ?? {};
    const n = m[`http_reqs{seg:${s.name}}`]?.values?.count ?? 0;
    const f = m[`http_req_failed{seg:${s.name}}`]?.values?.rate ?? 0;
    return `${String(s.rate).padStart(5)} req/s asked: ${(n / (s.to - s.from)).toFixed(0).padStart(5)} done/s  p50 ${(d.med ?? 0).toFixed(1)}  p95 ${(d['p(95)'] ?? 0).toFixed(1)}  p99 ${(d['p(99)'] ?? 0).toFixed(1)} ms  failed ${(f * 100).toFixed(2)} %`;
  });
  lines.push(`dropped iterations (the generator could not start them in time): ${m.dropped_iterations?.values?.count ?? 0}`);
  return {
    [`${OUT}/k6-summary.json`]: JSON.stringify({ profile: 'ceiling', base: BASE, plan: { segs, total: t }, summary: data }),
    stdout: lines.join('\n') + '\n',
  };
}
