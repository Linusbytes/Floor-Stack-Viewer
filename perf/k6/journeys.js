// Replays recorded user sessions (perf/data/journeys.json) against the static server.
//   k6 run -e PROFILE=load -e BASE=http://127.0.0.1:4273 -e OUT=<folder> perf/k6/journeys.js
// PROFILE: smoke | baseline | load | stress | spike | soak   (perf/run.ps1 sets all of this)
//
// One virtual user = one person: it opens the viewer (cold browser cache, except the "returning" journey),
// does one recorded action at a time (the requests the browser made for it, six at once as a browser does),
// and thinks 3 to 15 s between actions. At the end of a session it starts another.
import http from 'k6/http';
import { sleep } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter, Trend } from 'k6/metrics';

const BASE = (__ENV.BASE || 'http://127.0.0.1:4273').replace(/\/$/, '');
const PROFILE = __ENV.PROFILE || 'smoke';
const OUT = __ENV.OUT || '.';
const TARGET = Number(__ENV.TARGET || 50); // the capacity the app must support
const THINK_MIN = Number(__ENV.THINK_MIN || 3);
const THINK_MAX = Number(__ENV.THINK_MAX || 15);
const WEIGHTS = { browse: 60, review: 25, search: 10, returning: 5 };

const journeys = new SharedArray('journeys', () => JSON.parse(open('../data/journeys.json')).journeys);

// ---- the run plan: [seconds, target users, segment name]; results are reported per segment
function hold(parts, secs, users, name, windowSecs) {
  const n = Math.max(1, Math.round(secs / windowSecs));
  for (let i = 0; i < n; i++) parts.push([secs / n, users, n > 1 ? `${name}_${String(i + 1).padStart(2, '0')}` : name]);
}
function plan() {
  const p = [];
  if (PROFILE === 'smoke') {
    p.push([10, 3, 'ramp'], [50, 3, 'hold']);
  } else if (PROFILE === 'baseline') {
    for (const u of [1, 3, 5]) p.push([10, u, `ramp_to_${u}`], [180, u, `users_${u}`]);
  } else if (PROFILE === 'load') {
    p.push([Number(__ENV.LOAD_RAMP || 120), TARGET, 'ramp']);
    hold(p, Number(__ENV.HOLD_MIN || 30) * 60, TARGET, 'hold', 300);
  } else if (PROFILE === 'stress') {
    const levels = (__ENV.STRESS_LEVELS || '50,75,100,150,200,300,400').split(/[;,]/).map(Number);
    const holdS = Number(__ENV.STRESS_HOLD || 240);
    const rampS = Number(__ENV.STRESS_RAMP || 60);
    levels.forEach((u, i) => p.push([i ? rampS : rampS * 2, u, `ramp_to_${u}`], [holdS, u, `users_${u}`]));
    p.push([rampS, TARGET, 'ramp_back'], [holdS, TARGET, `recovery_${TARGET}`]);
  } else if (PROFILE === 'spike') {
    const low = Number(__ENV.SPIKE_LOW || 10);
    p.push([Number(__ENV.SPIKE_RAMP || 60), low, 'ramp']);
    hold(p, Number(__ENV.SPIKE_BEFORE || 120), low, 'before', 30);
    p.push([30, TARGET, 'spike_up']);
    hold(p, Number(__ENV.SPIKE_PEAK || 180), TARGET, 'peak', 30);
    p.push([30, low, 'spike_down']);
    hold(p, Number(__ENV.SPIKE_AFTER || 180), low, 'after', 30);
  } else if (PROFILE === 'soak') {
    p.push([120, TARGET, 'ramp']);
    hold(p, Number(__ENV.SOAK_MIN || 120) * 60, TARGET, 'hold', 600);
  } else throw new Error('unknown PROFILE ' + PROFILE);
  let t = 0;
  const segs = p.map(([d, users, name]) => ({ name, users, from: t, to: (t += d) }));
  return { stages: p.map(([d, users]) => ({ duration: `${d}s`, target: users })), segs, total: t };
}
const PLAN = plan();

// ---- pass / fail lines (the thresholds agreed in step 1), and per-segment sub-metrics for the report
const KINDS = ['tile', 'pdf', 'app', 'project', 'text'];
const STEPS = ['open', 'level', 'zoom', 'deepzoom', 'pan', 'fit', 'set', 'search', 'export'];
const thresholds = {
  http_req_failed: ['rate<0.01'],
  'http_req_duration{kind:tile}': ['p(95)<200', 'p(99)<500'],
  'http_req_duration{kind:pdf}': ['p(95)<1000'],
};
const show = (k, rule) => { if (!thresholds[k]) thresholds[k] = [rule]; }; // always true: only makes k6 report the sub-metric
for (const k of KINDS) {
  show(`http_req_duration{kind:${k}}`, 'max>=0');
  show(`http_req_failed{kind:${k}}`, 'rate>=0');
  show(`http_reqs{kind:${k}}`, 'count>=0');
  show(`body_bytes{kind:${k}}`, 'count>=0');
}
for (const s of STEPS) show(`step_ms{step:${s}}`, 'max>=0');
for (const s of PLAN.segs) {
  show(`http_req_duration{seg:${s.name}}`, 'max>=0');
  show(`http_req_duration{seg:${s.name},kind:tile}`, 'max>=0');
  show(`http_req_duration{seg:${s.name},kind:pdf}`, 'max>=0');
  show(`http_req_failed{seg:${s.name}}`, 'rate>=0');
  show(`http_reqs{seg:${s.name}}`, 'count>=0');
  show(`body_bytes{seg:${s.name}}`, 'count>=0');
  show(`step_ms{seg:${s.name},step:open}`, 'max>=0');
  show(`step_ms{seg:${s.name},step:level}`, 'max>=0');
}

export const options = {
  scenarios: {
    users: { executor: 'ramping-vus', startVUs: 0, stages: PLAN.stages, gracefulRampDown: '30s', gracefulStop: '30s' },
  },
  thresholds,
  discardResponseBodies: true,
  batch: 6,
  batchPerHost: 6, // a browser's connections per host over HTTP/1.1
  summaryTrendStats: ['count', 'avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  userAgent: 'fsv-perf-k6',
  setupTimeout: '30s',
};

const stepMs = new Trend('step_ms', true); // time for all the requests of one user action
const sessions = new Counter('sessions');
const unexpected = new Counter('unexpected_responses');
const bodyBytes = new Counter('body_bytes'); // Content-Length of each answer (k6's own data_received carries no request tags)

const ok200 = http.expectedStatuses(200);
const ok404 = http.expectedStatuses(404); // notes.json and markups.json are optional and absent in this project
const kindOf = (p) => (p.startsWith('/project/tiles/') ? 'tile' : p.startsWith('/project/pdf/') ? 'pdf' : p.startsWith('/project/text/') ? 'text' : p.startsWith('/project/') ? 'project' : 'app');

const byName = {};
journeys.forEach((j, i) => (byName[j.name] = byName[j.name] || []).push(i));
function pick() {
  let r = Math.random() * Object.values(WEIGHTS).reduce((a, b) => a + b, 0);
  for (const [name, w] of Object.entries(WEIGHTS)) {
    if ((r -= w) < 0 && byName[name]) return journeys[byName[name][Math.floor(Math.random() * byName[name].length)]];
  }
  return journeys[0];
}

export function setup() {
  const res = http.get(BASE + '/', { tags: { kind: 'app', seg: 'setup' } });
  if (res.status !== 200) throw new Error(`the server at ${BASE} answered ${res.status}`);
  return { start: Date.now() };
}

let me = null; // this virtual user's session
let warned = 0;

export default function (data) {
  if (!me || me.i >= me.j.steps.length) {
    me = { j: pick(), i: 0 };
    sessions.add(1, { journey: me.j.name });
  }
  const step = me.j.steps[me.i++];
  const t = (Date.now() - data.start) / 1000;
  const seg = (PLAN.segs.find((s) => t < s.to) || PLAN.segs[PLAN.segs.length - 1]).name;
  if (step.reqs.length) {
    const reqs = step.reqs.map((q) => {
      const kind = kindOf(q.p);
      return { method: 'GET', url: BASE + q.p, params: { tags: { kind, seg, name: kind }, responseCallback: q.s === 404 ? ok404 : ok200, timeout: '60s' } };
    });
    const t0 = Date.now();
    const res = http.batch(reqs);
    stepMs.add(Date.now() - t0, { step: step.kind, seg });
    for (let i = 0; i < res.length; i++) {
      const want = step.reqs[i].s === 404 ? 404 : 200;
      bodyBytes.add(Number(res[i].headers['Content-Length'] || 0), { kind: kindOf(step.reqs[i].p), seg });
      if (res[i].status !== want) {
        unexpected.add(1, { seg });
        if (warned++ < 5) console.warn(`unexpected: ${step.reqs[i].p} status ${res[i].status} error "${res[i].error}" code ${res[i].error_code} (segment ${seg})`);
      }
    }
  }
  sleep(THINK_MIN + Math.random() * (THINK_MAX - THINK_MIN));
}

export function handleSummary(data) {
  const m = data.metrics;
  const v = (k, f) => (m[k] && m[k].values && m[k].values[f] != null ? m[k].values[f] : null);
  const ms = (x) => (x == null ? 'n/a' : x.toFixed(1) + ' ms');
  const lines = [
    `profile ${PROFILE}: ${PLAN.total} s planned, peak ${Math.max(...PLAN.segs.map((s) => s.users))} users`,
    `requests ${v('http_reqs', 'count')}  failed ${((v('http_req_failed', 'rate') || 0) * 100).toFixed(3)} %  unexpected ${v('unexpected_responses', 'count') || 0}`,
    `tile p50 ${ms(v('http_req_duration{kind:tile}', 'med'))} p95 ${ms(v('http_req_duration{kind:tile}', 'p(95)'))} p99 ${ms(v('http_req_duration{kind:tile}', 'p(99)'))}`,
    `pdf  p50 ${ms(v('http_req_duration{kind:pdf}', 'med'))} p95 ${ms(v('http_req_duration{kind:pdf}', 'p(95)'))} p99 ${ms(v('http_req_duration{kind:pdf}', 'p(99)'))}`,
    ...Object.entries(m).filter(([, x]) => x.thresholds).flatMap(([k, x]) => Object.entries(x.thresholds).filter(([rule]) => !/>=0$/.test(rule)).map(([rule, r]) => `${r.ok ? 'PASS' : 'FAIL'}  ${k}  ${rule}`)),
  ];
  return {
    [`${OUT}/k6-summary.json`]: JSON.stringify({ profile: PROFILE, base: BASE, target: TARGET, think: [THINK_MIN, THINK_MAX], plan: PLAN, summary: data }),
    stdout: lines.join('\n') + '\n',
  };
}
