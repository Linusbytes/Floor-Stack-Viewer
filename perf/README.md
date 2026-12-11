# Performance tests

Load, stress, spike, soak and volume tests for Floor Stack Viewer. Results and conclusions are in
`docs/performance-report.md`.

**Never run these against production (GitHub Pages).** Every script targets the local static server
(`tools/serve.mjs`) on `127.0.0.1`. Nothing here changes application code.

## What is tested, and why in two parts

The viewer has no backend: the server only hands out files. So there are two separate questions.

1. **Server side** (k6): can the static server deliver the files to N browsers at once? k6 replays
   recorded browser sessions, request for request.
2. **Client side** (headless Chrome): is one user's browser fast enough? Drawing, PDF parsing and
   Add drawings all run in the browser. A real browser is timed while k6 holds the load, and again
   on its own with large files.

## Set-up (once)

1. Node.js 22 or newer and Chrome (or Edge).
2. k6: put `k6.exe` in `perf/bin/` (https://github.com/grafana/k6/releases; tested with v2.4.0).
3. Build the app: `npm run build`.
4. Record the user journeys (about 20 minutes; needs the server running):

   ```
   node tools/serve.mjs --port 4273        (in another window)
   node perf/record-journeys.mjs http://127.0.0.1:4273/
   ```

   This writes `perf/data/journeys.json`. Record again after the app or the project changes. Stop
   the server afterwards: `run.ps1` starts its own.
5. Generate the test data (about 600 MB in `perf/data/`, not in git):

   ```
   node --max-old-space-size=4096 perf/gen-data.mjs
   ```

## Running

```
powershell -ExecutionPolicy Bypass -File perf\run.ps1 -Test <name>
```

| Test | What it does | Time |
|---|---|---|
| `smoke` | 3 users for a minute: checks the set-up | 1 min |
| `baseline` | 1, 3 and 5 users, 3 minutes each | 10 min |
| `load` | 50 users for 30 minutes | 33 min |
| `stress` | 50, 75, 100, 150, 200, 300, 400 users, 4 minutes each, then back to 50 | 42 min |
| `spike` | 10 users, to 50 within 30 s, back to 10 | 10 min |
| `soak` | 50 users for 2 hours | 2 h 3 min |
| `ceiling` | requests at a rising fixed rate (no users, no think time) until the server cannot keep up | 6 min |
| `volume-pdf` | 50 users each download all 16 sheet PDFs at the same moment, twice | 1 min |
| `volume-pyramid` | 50 users each download every tile of the project | a few min |
| `volume-big` | 50 users each download the 80-page binder and the scan PDF from the enlarged project | a few min |

Options: `-Target 50` (the user count that must pass), `-Port 4273`, `-NoProbe`, `-ProbeEvery 120`
(seconds between browser sessions), `-Name <folder>`, and `-K6Env 'NAME=value',...` for the settings
at the top of each k6 script (`SOAK_MIN`, `HOLD_MIN`, `STRESS_LEVELS`, `STRESS_HOLD`, `THINK_MIN`,
`THINK_MAX`, `RATES`).

The browser-side volume test is run by hand, with the server started first:

```
node tools/serve.mjs --port 4273
node perf/volume-client.mjs http://127.0.0.1:4273/ perf/results/volume-client/uploads.json
node perf/volume-client.mjs http://127.0.0.1:4273/ perf/results/volume-client/parallel3.json --cases set16 --parallel 3
```

Whole campaigns: `run-all.ps1` (everything as specified, about 4 hours), `run-fast.ps1` (short
forms with the browser probe, about 35 minutes), `run-server-only.ps1` (short forms without the
browser probe, about 22 minutes; results in `results\<test>-server`). The report of 11 Dec 2026
used `run-server-only.ps1`, plus `baseline` and a 10-minute `load` with the probe.

Then make the tables: `node perf/summarize.mjs` (writes `summary.md` into each results folder).

Leave the machine alone during a run: the server, the load generator and the test browser share
its CPU, and anything else running shows up in the numbers.

## Files

| File | Purpose |
|---|---|
| `run.ps1` | One test from start to finish: server, monitor, browser probe, k6, clean-up |
| `k6/journeys.js` | Replays the recorded sessions; profiles smoke, baseline, load, stress, spike, soak; the pass / fail thresholds are at its top |
| `k6/ceiling.js` | Fixed request rates, stepped up |
| `k6/volume.js` | Bulk downloads |
| `record-journeys.mjs` | Records what a real browser requests during each journey |
| `browser-probe.mjs` | Times open, level step and sharp pass in a real browser, one new session after another |
| `volume-client.mjs` | Add drawings with large files in a real browser |
| `tutorial-check.mjs` | The tutorial costs nothing in normal use and does not slow the viewer when open (20 checks) |
| `measure-cache.mjs` | Bytes a real browser transfers on a first and a second visit (cache headers, compression) |
| `gen-data.mjs` | File lists, upload files, the enlarged project |
| `monitor.ps1` | CPU, memory, handles, threads, connections, disk every 5 s |
| `summarize.mjs` | Results to markdown tables |
| `lib/cdp.mjs`, `lib/procmem.ps1` | Chrome control and browser memory sampling |

## The user model

- One virtual user is one person. A session starts with an empty browser cache (the worst case),
  except the "returning" journey. Journeys: browse and trace 60 %, review and mark up 25 %,
  search 10 %, returning 5 %.
- Each user action sends the requests the real browser sent for it, six at a time, then the user
  thinks for 3 to 15 s.
- The two optional project files that this project does not have (`notes.json`, `markups.json`)
  answer 404 by design; they are expected and not counted as errors.

## Thresholds (at 50 users)

| Measure | Threshold |
|---|---|
| Failed requests | under 1 % |
| Tile response | p95 under 200 ms, p99 under 500 ms |
| PDF download | p95 under 1 s |
| Browser, open to plan drawn | p95 under 3 s |
| Browser, level step | p95 under 300 ms (worst gap between frames) |
| Browser, sharp pass | first under 6 s, later under 1.5 s |
| Soak | server memory growth under 10 % after warm-up, no growth in handles |
| Add drawings | a 50 MB PDF is placed without a crash or a lost graphics context |
