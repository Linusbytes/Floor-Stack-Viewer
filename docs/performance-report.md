# Performance report: Floor Stack Viewer

11 December 2026. Target: 50 concurrent users. Scripts and raw results: `perf/` (see `perf/README.md`).

## Verdict

| Question | Answer |
|---|---|
| Server at 50 concurrent users | **PASS**, in a shortened run (5 minutes at 50 users, not 30) |
| Headroom above 50 | **At least 3x.** 150 users passed every threshold with no sign of strain. By request rate the server kept up to 800 requests/s and broke between 800 and 1,600; 50 users make 78. That suggests room for roughly 500 users (inferred) |
| Users' own browsers at 50 users | **Not shown.** One test browser on the test laptop was fast on a quiet machine and slow whenever the laptop was busy. The browser, not the server, is the first limit |
| Soak (2 hours) | **Not run** (cut to finish by 15:00) |
| Uploads | Do not load the server at all. Two realistic files measured in one browser; the largest files were generated but not run |

The campaign was cut from about four hours to one at the owner's request. What that removed is listed
under "Not run". The 50-user PASS therefore rests on minutes of data, not on the 30-minute and 2-hour
runs that were specified.

## What was tested

The application has no backend. `tools/serve.mjs` hands out files; everything else (drawing, PDF
parsing, search, markups, Add drawings, export) runs in each user's browser. So "50 users" is two
separate questions:

1. **Server:** can the static server deliver files to 50 browsers at once? Tested with k6 replaying
   recorded browser sessions.
2. **Browser:** is one user's browser fast enough? Tested with a real headless Chrome.

Environment: one laptop (Intel i5-8265U, 4 cores / 8 threads, 8 GB RAM, Intel UHD 620, Windows 11)
running the server, the load generator and the test browser together, over loopback. Production
(GitHub Pages) was not touched.

User model: 60 % browse and trace, 25 % review and mark up, 10 % search, 5 % returning. Each virtual
user starts with an empty browser cache, sends the requests a real browser sent for each action
(recorded with Chrome, 7 sessions, 263 to 584 requests and 19 to 37 MB each), six at a time, and
thinks 3 to 15 s between actions. This is heavier than real use: a real user stays in one session
with a warm cache.

Thresholds: failed requests under 1 %; tile p95 under 200 ms and p99 under 500 ms; PDF p95 under 1 s.

## Measured facts

### 1. Server only (k6 and the server, no test browser)

| Run | Users | Time at level | Requests | Failed | Tile p95 / p99 ms | PDF p95 ms | Server CPU (% of one core) avg / max | Server RAM max MB | Result |
|---|---|---|---|---|---|---|---|---|---|
| Baseline | 1 | 3 min | 540 | 0 | 7.3 / 14.5 | 18.6 | 1.7 / 8.7 | 60 | PASS |
| Baseline | 3 | 3 min | 870 | 0 | 5.0 / 6.5 | 11.4 | 1.5 / 8.1 | 42 | PASS |
| Load | 50 | 5 min | 23,300 | 0 | 8.7 / 18.9 | 39.0 | 10.1 / 20.9 | 112 | **PASS** |
| Stress | 50 | 1 min | 4,200 | 0 | 9.2 / 21.5 | 38.4 | 9.4 / 25.0 | 101 | PASS |
| Stress | 75 (1.5x) | 1 min | 7,400 | 0 | 7.8 / 14.8 | 31.5 | 18.2 / 41.7 | 103 | PASS |
| Stress | 100 (2x) | 1 min | 8,900 | 0 | 6.1 / 9.9 | 23.7 | 20.6 / 41.3 | 108 | PASS |
| Stress | 150 (3x) | 1 min | 12,500 | 0 | 5.5 / 8.0 | 26.5 | 22.7 / 35.7 | 121 | PASS |
| Recovery | 50 | 1 min | 2,700 | 0 | 6.1 / 8.4 | 25.2 | 6.7 / 10.6 | 91 | PASS |
| Spike: before | 10 | 1 min | 950 | 0 | 20.0 / 36.6 | 51.1 | 3.2 / 8.7 | 61 | PASS |
| Spike: 10 to 50 in 30 s | 50 | 30 s | 6,600 | 0 | 7.2 / 10.2 | 28.3 | 23.5 / 32.0 | 98 | PASS |
| Spike: at 50 | 50 | 1.5 min | 7,700 | 0 | 21.1 / 47.7 | 70.7 | 14.4 / 25.9 | 106 | PASS |
| Spike: back at 10 | 10 | 1 min | 440 | 0 | 4.4 / 5.8 | 18.6 | 0.9 / 2.2 | 77 | PASS |

For rows that cover several 30-second windows, the response times are those of the worst window.

- Baseline rows are from the run with the test browser active; their 1-user and 3-user segments
  were undisturbed. Its 5-user segment was disturbed (see section 3) and is not used.
- No request failed in any run (over 200,000 requests across all runs).
- At 50 users the server delivered 78 requests/s and 6.8 MB/s: 1.6 requests/s and 0.14 MB/s per user.
- Handles and connections followed the user count (623 handles, 326 open connections at 150 users)
  and fell back in recovery (350 handles, 93 connections).
- The first seconds of the stress run (ramp to 50) show tile p95 82 ms and PDF p95 657 ms while
  machine CPU was 75 %; other processes were using about one core at that moment.

**Volume: 50 users each downloading all 16 sheet PDFs at the same moment, twice** (1,600 downloads,
2,171 MB, server only). No failures. Per file: p50 645 ms, p95 1,408 ms, max 1,524 ms. Each user had
all 16 PDFs (24 MB) in 2.4 s (p95 2.6 s). Throughput 455 MB/s; server CPU peaked at 148 % of one
core, memory at 152 MB. The PDF p95 is above the 1 s line here; that line was set for normal use,
where 50 users do not all fetch every PDF in the same second.

**Request-rate ceiling** (requests at a fixed rate with no think time, real mix of tiles, PDFs and
app files, 12 s per step, server only):

| Asked requests/s | Done/s | p50 ms | p95 ms | p99 ms | Failed |
|---|---|---|---|---|---|
| 100 | 100 | 1.4 | 3.4 | 9.2 | 0 |
| 200 | 200 | 1.2 | 3.3 | 7.1 | 0 |
| 400 | 400 | 1.2 | 9.0 | 69.1 | 0 |
| 800 | 800 | 1.1 | 10.7 | 51.9 | 0 |
| 1,600 | 1,374 | 26.9 | 765 | 1,472 | 0 |

The breaking point is between 800 and 1,600 requests/s: at 1,600 the server fell behind (2,714
requests could not be started on time) and tile-class latency passed the thresholds. Server CPU
peaked at 157 % of one core and the load generator at 98 %, on the same laptop, so part of this
limit is the laptop's. It recovered at once when the run ended; nothing crashed.

### 2. Per feature at 50 users (server only, 5-minute hold)

| Feature | Requests | Data MB | p50 ms | p95 ms | p99 ms | max ms |
|---|---|---|---|---|---|---|
| Tiles (level step, pan, zoom) | 28,043 | 1,330 | 2.8 | 8.6 | 17.0 | 101 |
| Sheet PDFs (sharp pass, export) | 524 | 782 | 12.7 | 37.5 | 59.7 | 110 |
| App files (HTML, JS, CSS, PDF library) | 885 | 743 | 10.8 | 30.6 | 52.9 | 156 |
| Search text index | 1,376 | 78 | 3.5 | 9.2 | 14.1 | 23 |
| Project files (project, alignment, register) | 430 | 1 | 2.1 | 6.9 | 14.7 | 22 |

Time for all the requests of one user action (network only, no drawing):

| Action | p50 ms | p95 ms | max ms |
|---|---|---|---|
| Open the viewer (142 requests) | 94 | 208 | 317 |
| Level step | 15 | 68 | 172 |
| Zoom | 48 | 80 | 128 |
| Deep zoom (fetches PDFs) | 15 | 49 | 169 |
| Pan | 6 | 28 | 142 |
| Export (re-fetches the PDF) | 6 | 10 | 12 |

Login, sessions, server-side upload, database and queues do not exist in this application.

### 3. With the test browser on the same laptop

| Run | Users | Failed | Tile p95 / p99 ms | PDF p95 ms | Server CPU avg | Free RAM min | Result |
|---|---|---|---|---|---|---|---|
| Load, 10 min, browser session every 45 s | 50 | 0 | 1,807 / 3,819 | 4,362 | 15.9 % of one core | 17 MB | **FAIL** |
| Baseline, 5-user segment | 5 | 0 | 201 / 1,123 | 351 | 2.7 % of one core | 9 MB | FAIL |

In the same 50-user run, samples taken between two browser sessions (14:24 to 14:26) show machine
CPU at 16 to 31 % and 2.1 to 2.9 GB free. Samples taken during a browser session show machine CPU
at 95 to 100 %, Chrome using 1.5 to 2.9 cores and up to 2.8 GB, and free memory down to 17 MB.
Throughout, the server process used 8 to 30 % of one core and under 80 MB.

Other work was running on the laptop during the whole campaign: the IDE used about one core in
most samples, and a second session ran PDF rendering scripts (one core, about 570 MB) at times.

### 4. Browser timings (one real Chrome, new session each time, empty cache)

| Measure | Quiet machine, 1 to 3 users (5 sessions) | 50 users, laptop saturated (13 sessions) | Threshold |
|---|---|---|---|
| Open: navigation to plan fully drawn, p50 | 1.0 to 1.1 s | 2.1 s (p95 17.6 s) | p95 under 3 s |
| Level step: until fully drawn, p50 | 0.19 s | 0.20 s (p95 2.1 s) | none set |
| Level step: worst gap between frames, p50 | 39 ms | 51 ms (p95 338 ms) | p95 under 300 ms |
| Sharp pass, first (PDFs fetched and parsed), p50 | 1.0 s | 6.9 s (p95 24 s) | under 6 s |
| Sharp pass after a pan, p50 | 0.5 s | 1.8 s (p95 6.4 s) | under 1.5 s |
| Lost graphics contexts, page errors | 0, 0 | 0, 0 | 0 |

On the quiet machine every browser threshold is met. Under the saturated laptop none of the p95
thresholds is met. The quiet-machine figures come from few sessions; treat them as indicative.

### 5. Add drawings (in the browser, quiet server, one browser)

| File | Size | Dialog shown | In the stack and drawn | Placed automatically | Longest page freeze | Graphics context lost |
|---|---|---|---|---|---|---|
| One vector sheet PDF, as issued | 2.2 MB | 0.2 s | 2.7 s | 14.6 s | 1.8 s | No |
| Scan of a sheet, PNG 6622 px | 6.1 MB | 0.2 s | 1.5 s | 12.6 s | 1.0 s | No |

No request reaches the server during Add drawings. The larger cases (8192 px PNG, 13244 px JPEG,
41 MB scan PDF, 10-page and 80-page binders, 16 PDFs at once, three browsers at once) are generated
and scripted but were not run.

## Inferences

- **The server is not the bottleneck at 50 users.** It used about a tenth of one core at 50 users
  and under a quarter at 150, with flat response times. The ceiling run held 800 requests/s; at the
  measured 1.6 requests/s per user that is about 500 users. This figure is inferred from a
  12-second step on a shared laptop, not measured with 500 users.
- **The first bottleneck is the user's own machine.** The evidence is section 3: the slowdown
  follows the test browser's activity, not the user count, and the server stays idle. The same
  Chrome that opens the plan in 1 s on a quiet laptop takes 2 to 17 s when the laptop is out of
  memory. A user on an 8 GB machine with other applications open should expect the same.
- **The 50-user FAIL in section 3 is a property of the test laptop, not of the application
  serving 50 real users**, because real users bring their own machines. This is an inference: it
  was not possible to test with 50 separate machines.
- **GitHub Pages was not tested.** Its capacity cannot be inferred from `serve.mjs`. What can be
  said: one cold session transfers 19 to 37 MB, so the published soft limit of 100 GB per month
  would be about 3,000 cold sessions per month.
- **`serve.mjs` as shipped cannot serve 50 users at all**: it listens on `127.0.0.1` only. That is
  read from the code (`tools/serve.mjs:79`), not a test result.

## Fixes, ranked by impact and effort

| # | Fix | Impact | Effort | Basis |
|---|---|---|---|---|
| 1 | Decide the host for 50 users. `serve.mjs` is local-only; use GitHub Pages or another static host, and rerun these tests against a staging copy of it | Without it there is no 50-user service | Low | Code |
| 2 | Let browsers cache the app files and PDFs. `serve.mjs` sends `no-store` for everything except tiles, so every session downloads them again. They were 52 % of all bytes (1,525 of 2,940 MB). Hashed assets can be cached for a year; PDFs and project files can revalidate | About half the bytes served, faster reopen | Low | Measured share; saving inferred |
| 3 | Compress text responses (JS, CSS, JSON). `serve.mjs` sends them uncompressed; the app files alone are 0.9 MB per session | Smaller first load, matters on slow links | Low | Code; saving inferred |
| 4 | Load the search text index on first use, not at every start. All 16 files (1.0 MB) are fetched in every session, whether or not the user searches | 16 fewer requests and 1 MB per session | Low | Measured |
| 5 | Reduce the browser's memory use on small machines: scale the sharp-patch and texture budgets to the device (`navigator.deviceMemory`), and delay look-ahead work when memory is short | Targets the first bottleneck | Medium | Inferred from section 3 |
| 6 | State a minimum for users' machines (16 GB RAM recommended) | Avoids the slow case | Low | Inferred from section 3 |
| 7 | Add drawings blocks the page for 1 to 1.8 s on a single sheet; move the remaining main-thread work to a worker | Smoother adding of large files | Medium | Measured on two files |

## Fixes applied (11 December 2026, after the tests)

Server fixes are in `tools/serve.mjs` (test: `tests/serve.test.ts`). Application fixes touch four lines of
existing behaviour: one in `src/main.ts`, one in `src/sharp.ts`, one in `src/minimap.ts`, and a new function
in `src/local/localsheets.ts`. `npm test`: 79 of 79 pass. `tools/core-check.mjs`: all 8 core checks pass,
no page errors.

| # | Fix | Status |
|---|---|---|
| 1 | Host for 50 users | Partly: `serve.mjs --host 0.0.0.0` serves a local network (the default is unchanged, this machine only). The choice of host is still open |
| 2 | Browser caching | Done. Hashed app files are kept for a year, tiles for a day (as before), everything else is revalidated on every use and answered with 304 when unchanged, so nothing can be stale |
| 3 | Compression | Done. Text files are sent gzip-compressed; each is compressed once and reused |
| 4 | Search index on first use | Done. A project's index files are fetched when Find is first opened (16 requests, about 1 MB less in every session that does not search). Drawings added in the browser are still indexed in idle time, because that is work, not a download |
| 5 | Browser memory budgets | Done in the only form a browser allows: the sharp-patch budget is halved when the browser reports 4 GB or less. Browsers report 8 GB at most, so the tested laptop and anything larger are unchanged. Not tested on a 4 GB machine |
| 6 | Minimum machine for users | Recommendation only: 16 GB RAM |
| 7 | Add drawings blocking the page | Partly. The largest block was the locator decoding the 4096 px picture of an added drawing on the main thread (0.7 to 1.4 s per redraw); it now gets a 1600 px picture made off the main thread. One vector sheet: longest freeze 1.7 s to 1.0 s, and no script blocks longer than 60 ms in the remaining long frames. One scanned sheet: 2.0 s to 1.7 s; what remains is automatic placing of scans (picture decode and read-back, about 1.4 s, twice), which is alignment code and was left alone. One run each |
Measured in a real browser (open, three level steps, one deep zoom, fit), kilobytes transferred:

| | Old server, first visit | New server, first visit | Old server, second visit | New server, second visit |
|---|---|---|---|---|
| App files | 835 | 261 | 835 | 0 |
| Search text index | 935 | 286 | 935 | 4 |
| Project files | 11 | 2 | 11 | 2 |
| Sheet PDFs | 7,522 | 7,523 | 8,799 | 2,189 |
| Tiles | 12,307 | 12,320 | 1,756 | 1,757 |
| **Total** | **21,610** | **20,392** | **12,335** | **3,953** |

A second visit transfers 68 % less. One run each, on a busy laptop; `node perf/measure-cache.mjs`
repeats it. These fixes apply to `serve.mjs` only. GitHub Pages sets its own headers and compresses
by itself; it was not measured.

## Not run, and what to run next

| Item | Status | Command |
|---|---|---|
| Load at 50 users for 30 minutes | Shortened to 5 min (server only) and 10 min (with browser) | `perf\run.ps1 -Test load` |
| Stress to failure | By users: stopped at 150, 1 minute per step, no failure. By request rate: failure found between 800 and 1,600 requests/s | `perf\run.ps1 -Test stress`, `-Test ceiling` |
| Spike | Run in a 5-minute form (10 to 50 in 30 s as specified, shorter holds) | `perf\run.ps1 -Test spike` |
| Soak, 2 hours | Not run. Memory and connection leaks are untested; in 5 to 10 minute runs server memory stayed between 60 and 121 MB | `perf\run.ps1 -Test soak` |
| Volume: every tile, enlarged 80-sheet project, largest files | Not run (data is generated) | `perf\run.ps1 -Test volume-pyramid`, `-Test volume-big` |
| Volume in the browser: largest uploads, three browsers at once | Two small cases only | `node perf\volume-client.mjs ...` |
| Clean baseline at 5 users | Disturbed, not rerun | `perf\run.ps1 -Test baseline` |

`perf\run-all.ps1` runs the full campaign as specified (about 4 hours). Run it on a machine with
nothing else open, ideally with the load generator and browser on a different machine from the
server; on this laptop the test tools themselves compete with what they measure.
