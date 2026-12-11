// Turns the raw results of one or more runs into tables (markdown), one summary.md per results folder.
//   node perf/summarize.mjs [results folder names...]      (no argument = every folder in perf/results)
// For each segment of the run plan: users, throughput, response times (all / tiles / PDFs), errors, and what the
// monitor and the browser probe saw during that segment.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const resDir = join(here, 'results');
const names = process.argv.slice(2).length ? process.argv.slice(2) : readdirSync(resDir).filter((d) => existsSync(join(resDir, d, 'k6-summary.json')));

const f1 = (x) => (x == null || Number.isNaN(x) ? 'â€“' : x >= 100 ? x.toFixed(0) : x.toFixed(1));
const q = (arr, p) => { const a = arr.filter((x) => x != null && !Number.isNaN(x)).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : null; };
const avg = (arr) => { const a = arr.filter((x) => x != null && !Number.isNaN(x)); return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null; };
const max = (arr) => { const a = arr.filter((x) => x != null && !Number.isNaN(x)); return a.length ? Math.max(...a) : null; };
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

function readMonitor(dir, day) {
  const file = join(dir, 'monitor.csv');
  if (!existsSync(file)) return [];
  const [head, ...lines] = readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const cols = head.split(',');
  return lines.map((l) => {
    const v = l.split(',');
    const o = Object.fromEntries(cols.map((c, i) => [c, c === 'time' ? v[i] : v[i] === '' ? null : Number(v[i])]));
    const [h, m, s] = o.time.split(':').map(Number);
    const d = new Date(day);
    d.setHours(h, m, s, 0);
    o.at = d.getTime();
    return o;
  });
}
function readProbe(dir) {
  const file = join(dir, 'probe.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).map((r) => ({ ...r, at: new Date(r.t).getTime() }));
}

for (const name of names) {
  const dir = join(resDir, name);
  const file = join(dir, 'k6-summary.json');
  const R = JSON.parse(readFileSync(file, 'utf8'));
  const m = R.summary.metrics;
  const val = (k, f) => m[k]?.values?.[f] ?? null;
  const end = statSync(file).mtimeMs;
  const start = R.summary.setup_data?.start ?? end - R.summary.state.testRunDurationMs;
  const mon = readMonitor(dir, end);
  const probe = readProbe(dir);
  const md = [`## ${name}`, ''];
  md.push(`k6 run: ${(R.summary.state.testRunDurationMs / 1000).toFixed(0)} s, ${val('http_reqs', 'count')} requests, ${(val('data_received', 'count') / 1048576).toFixed(0)} MB received, failed ${((val('http_req_failed', 'rate') ?? 0) * 100).toFixed(3)} %` + (val('unexpected_responses', 'count') ? `, unexpected responses ${val('unexpected_responses', 'count')}` : '') + (val('dropped_iterations', 'count') ? `, dropped iterations ${val('dropped_iterations', 'count')}` : '') + (val('sessions', 'count') ? `, sessions started ${val('sessions', 'count')}` : ''), '');

  // thresholds that decide pass / fail
  const th = Object.entries(m).flatMap(([k, x]) => Object.entries(x.thresholds ?? {}).filter(([rule]) => !/>=0$/.test(rule)).map(([rule, r]) => [k, rule, r.ok ? 'PASS' : 'FAIL']));
  if (th.length) md.push(table(['Metric', 'Threshold', 'Result'], th), '');

  // per kind of request
  const kinds = ['tile', 'pdf', 'app', 'project', 'text'].filter((k) => m[`http_req_duration{kind:${k}}`]);
  if (kinds.length) {
    md.push('Per kind of request (ms):', '', table(['Kind', 'Requests', 'MB', 'p50', 'p95', 'p99', 'max', 'Failed %'], kinds.map((k) => {
      const d = m[`http_req_duration{kind:${k}}`].values;
      return [k, val(`http_reqs{kind:${k}}`, 'count') ?? d.count ?? 'â€“', f1((val(`body_bytes{kind:${k}}`, 'count') ?? val(`data_received{kind:${k}}`, 'count') ?? 0) / 1048576), f1(d.med), f1(d['p(95)']), f1(d['p(99)']), f1(d.max), ((val(`http_req_failed{kind:${k}}`, 'rate') ?? 0) * 100).toFixed(3)];
    })), '');
  }
  const stepKinds = ['open', 'level', 'zoom', 'deepzoom', 'pan', 'fit', 'set', 'search', 'export'].filter((s) => m[`step_ms{step:${s}}`]?.values?.count);
  if (stepKinds.length) {
    md.push('Per user action, all its requests together (ms, protocol level: no drawing time):', '', table(['Action', 'Count', 'p50', 'p95', 'p99', 'max'], stepKinds.map((s) => { const d = m[`step_ms{step:${s}}`].values; return [s, d.count, f1(d.med), f1(d['p(95)']), f1(d['p(99)']), f1(d.max)]; })), '');
  }

  // per segment
  const segs = R.plan?.segs ?? [];
  if (segs.length) {
    const rows = segs.map((s) => {
      const from = start + s.from * 1000, to = start + s.to * 1000;
      const mm = mon.filter((r) => r.at >= from && r.at < to);
      const pp = probe.filter((r) => r.at >= from && r.at < to && !r.failed);
      const d = m[`http_req_duration{seg:${s.name}}`]?.values ?? {};
      const t = m[`http_req_duration{seg:${s.name},kind:tile}`]?.values ?? {};
      const p = m[`http_req_duration{seg:${s.name},kind:pdf}`]?.values ?? {};
      const n = val(`http_reqs{seg:${s.name}}`, 'count') ?? 0;
      const secs = s.to - s.from;
      return [s.name, s.users ?? s.rate ?? '', f1(n / secs), f1((val(`body_bytes{seg:${s.name}}`, 'count') ?? val(`data_received{seg:${s.name}}`, 'count') ?? 0) / 1048576 / secs), `${f1(d.med)} / ${f1(d['p(95)'])} / ${f1(d['p(99)'])}`, `${f1(t['p(95)'])} / ${f1(t['p(99)'])}`, f1(p['p(95)']), ((val(`http_req_failed{seg:${s.name}}`, 'rate') ?? 0) * 100).toFixed(2),
        `${f1(avg(mm.map((r) => r.srv_cpu_pct)))} / ${f1(max(mm.map((r) => r.srv_cpu_pct)))}`, f1(max(mm.map((r) => r.srv_ws_mb))), f1(max(mm.map((r) => r.srv_handles))), f1(max(mm.map((r) => r.conn_established))), f1(avg(mm.map((r) => r.k6_cpu_pct))), f1(avg(mm.map((r) => r.sys_cpu_pct))), `${f1(avg(mm.map((r) => r.other_all_cpu_pct)))} / ${f1(max(mm.map((r) => r.other_all_cpu_pct)))}`, f1(mm.length ? Math.min(...mm.map((r) => r.sys_avail_mb ?? Infinity)) : null),
        f1(q(pp.map((r) => r.openMs), 0.5)), f1(q(pp.flatMap((r) => r.level?.map((l) => l.ms) ?? []), 0.5))];
    });
    md.push('Per segment of the run:', '', table([R.profile === 'ceiling' ? 'Segment' : 'Segment', R.profile === 'ceiling' ? 'Asked req/s' : 'Users', 'Req/s', 'MB/s', 'All p50 / p95 / p99 ms', 'Tile p95 / p99', 'PDF p95', 'Failed %', 'Server CPU % avg / max', 'Server RAM MB max', 'Handles max', 'Open conns max', 'k6 CPU %', 'Machine CPU %', 'Other work CPU % avg / max', 'Free RAM MB min', 'Browser open ms p50', 'Browser level step ms p50'], rows), '');
  }

  // monitor over the whole run
  if (mon.length) {
    const idle = mon.filter((r) => r.at < start);
    const during = mon.filter((r) => r.at >= start && r.at <= end);
    const after = mon.filter((r) => r.at > end + 15000);
    const row = (label, a) => [label, a.length, f1(avg(a.map((r) => r.srv_cpu_pct))), f1(max(a.map((r) => r.srv_cpu_pct))), f1(avg(a.map((r) => r.srv_ws_mb))), f1(max(a.map((r) => r.srv_ws_mb))), f1(max(a.map((r) => r.srv_private_mb))), f1(max(a.map((r) => r.srv_handles))), f1(max(a.map((r) => r.srv_threads))), f1(max(a.map((r) => r.conn_established))), f1(max(a.map((r) => r.conn_other))), f1(avg(a.map((r) => r.sys_cpu_pct))), f1(max(a.map((r) => r.sys_cpu_pct))), f1(Math.min(...a.map((r) => r.sys_avail_mb ?? Infinity))), f1(max(a.map((r) => r.disk_read_kbps))), f1(max(a.map((r) => r.disk_write_kbps)))];
    md.push('Server process and machine (monitor.csv, one sample every 5 s; CPU of a process in % of one core):', '', table(['When', 'Samples', 'Srv CPU avg', 'Srv CPU max', 'Srv RAM avg MB', 'Srv RAM max MB', 'Srv private max MB', 'Handles max', 'Threads max', 'Open conns max', 'Closing conns max', 'Machine CPU avg %', 'Machine CPU max %', 'Free RAM min MB', 'Disk read max KB/s', 'Disk write max KB/s'],
      [row('before load', idle), row('under load', during), row('after load', after)].filter((r) => r[1] > 0)), '');
    if (mon.some((r) => r.srv_alive === 0)) md.push('**The server process was not running in at least one sample.**', '');
    // drift over a long run: first and last quarter of the loaded period
    if (during.length >= 40) {
      const qn = Math.floor(during.length / 4);
      const a = during.slice(qn * 0, qn), z = during.slice(-qn);
      md.push(`Drift under load, first quarter against last quarter: server RAM ${f1(avg(a.map((r) => r.srv_ws_mb)))} to ${f1(avg(z.map((r) => r.srv_ws_mb)))} MB (private ${f1(avg(a.map((r) => r.srv_private_mb)))} to ${f1(avg(z.map((r) => r.srv_private_mb)))} MB), handles ${f1(avg(a.map((r) => r.srv_handles)))} to ${f1(avg(z.map((r) => r.srv_handles)))}, open connections ${f1(avg(a.map((r) => r.conn_established)))} to ${f1(avg(z.map((r) => r.conn_established)))}, all TCP sockets on the machine ${f1(avg(a.map((r) => r.tcp_total)))} to ${f1(avg(z.map((r) => r.tcp_total)))}.`, '');
    }
  }

  // browser probe over the whole run
  if (probe.length) {
    const ok = probe.filter((r) => !r.failed && r.at >= start && r.at <= end);
    const lv = ok.flatMap((r) => r.level ?? []);
    const line = (label, a) => [label, a.filter((x) => x != null).length, f1(q(a, 0.5)), f1(q(a, 0.95)), f1(max(a))];
    md.push(`Browser probe: ${probe.length} sessions, ${probe.filter((r) => r.failed).length} failed, ${ok.length} within the loaded period; lost graphics contexts ${ok.reduce((n, r) => n + (r.ctxLost ?? 0), 0)}; page errors ${ok.reduce((n, r) => n + (r.errors?.length ?? 0), 0)}.`, '',
      table(['Measure (ms)', 'n', 'p50', 'p95', 'max'], [
        line('Open: navigation to plan drawn in full', ok.map((r) => r.openMs)),
        line('Level step: until drawn in full', lv.map((l) => l.ms)),
        line('Level step: worst gap between frames', lv.map((l) => l.worstFrame)),
        line('Sharp pass, first (PDFs fetched and parsed)', ok.map((r) => r.sharpFirst?.ms)),
        line('Sharp pass after a pan', ok.map((r) => r.sharpPan?.ms)),
        line('Sharp pass after a level step', ok.map((r) => r.sharpLevel?.ms)),
        line('Tile request as the browser saw it, p95 of each session', ok.map((r) => r.net?.tile?.p95)),
        line('PDF request as the browser saw it, max of each session', ok.map((r) => r.net?.pdf?.max)),
      ]), '');
    for (const r of probe.filter((x) => x.failed)) md.push(`- probe session ${r.cycle} failed: ${r.failed}`);
  }
  writeFileSync(join(dir, 'summary.md'), md.join('\n') + '\n');
  console.log(md.join('\n'));
}
