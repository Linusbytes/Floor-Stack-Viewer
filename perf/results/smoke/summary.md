## smoke

k6 run: 64 s, 596 requests, 61 MB received, failed 0.000 %, sessions started 3

| Metric | Threshold | Result |
|---|---|---|
| http_req_failed | rate<0.01 | PASS |
| http_req_duration{kind:pdf} | p(95)<1000 | PASS |
| http_req_duration{kind:tile} | p(95)<200 | PASS |
| http_req_duration{kind:tile} | p(99)<500 | PASS |

Per kind of request (ms):

| Kind | Requests | MB | p50 | p95 | p99 | max | Failed % |
|---|---|---|---|---|---|---|---|
| tile | 496 | 0.0 | 5.0 | 14.0 | 18.5 | 24.4 | 0.000 |
| pdf | 12 | 0.0 | 23.6 | 37.2 | 40.5 | 41.4 | 0.000 |
| app | 25 | 0.0 | 15.2 | 39.9 | 42.8 | 43.7 | 0.000 |
| project | 15 | 0.0 | 3.5 | 14.8 | 15.3 | 15.5 | 0.000 |
| text | 48 | 0.0 | 5.7 | 11.7 | 13.0 | 13.2 | 0.000 |

Per user action, all its requests together (ms, protocol level: no drawing time):

| Action | Count | p50 | p95 | p99 | max |
|---|---|---|---|---|---|
| open | 3 | 205 | 223 | 225 | 225 |
| level | 4 | 39.5 | 73.3 | 73.8 | 74.0 |
| deepzoom | 2 | 23.0 | 25.7 | 25.9 | 26.0 |

Per segment of the run:

| Segment | Users | Req/s | MB/s | All p50 / p95 / p99 ms | Tile p95 / p99 | PDF p95 | Failed % | Server CPU % avg / max | Server RAM MB max | Handles max | Open conns max | k6 CPU % | Machine CPU % | Other work CPU % avg / max | Free RAM MB min | Browser open ms p50 | Browser level step ms p50 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ramp | 3 | 28.4 | 0.0 | 6.2 / 20.5 / 39.4 | 15.1 / 21.6 | 39.5 | 0.00 | 15.6 / 23.0 | 69.6 | 272 | 13.0 | 5.6 | 45.9 | â€“ / â€“ | 665 | â€“ | â€“ |
| hold | 3 | 6.2 | 0.0 | 4.3 / 14.6 / 30.4 | 11.9 / 16.2 | 30.3 | 0.00 | 3.1 / 9.1 | 64.8 | 284 | 18.0 | 0.8 | 25.5 | â€“ / â€“ | 479 | 1224 | 198 |

Server process and machine (monitor.csv, one sample every 5 s; CPU of a process in % of one core):

| When | Samples | Srv CPU avg | Srv CPU max | Srv RAM avg MB | Srv RAM max MB | Srv private max MB | Handles max | Threads max | Open conns max | Closing conns max | Machine CPU avg % | Machine CPU max % | Free RAM min MB | Disk read max KB/s | Disk write max KB/s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| before load | 3 | 0.0 | 0.0 | 49.6 | 49.6 | 60.2 | 261 | 17.0 | 1.0 | 1.0 | 11.3 | 16.6 | 2378 | 32.0 | 3899 |
| under load | 13 | 5.2 | 23.0 | 58.3 | 69.6 | 78.2 | 284 | 17.0 | 18.0 | 54.0 | 30.5 | 84.8 | 479 | 37304 | 8986 |
| after load | 3 | 2.0 | 6.1 | 48.8 | 49.2 | 65.0 | 265 | 14.0 | 6.0 | 54.0 | 26.9 | 64.1 | 2058 | 589 | 2967 |

Browser probe: 4 sessions, 0 failed, 2 within the loaded period; lost graphics contexts 0; page errors 0.

| Measure (ms) | n | p50 | p95 | max |
|---|---|---|---|---|
| Open: navigation to plan drawn in full | 2 | 1224 | 1224 | 1224 |
| Level step: until drawn in full | 12 | 196 | 253 | 253 |
| Level step: worst gap between frames | 12 | 33.0 | 97.0 | 97.0 |
| Sharp pass, first (PDFs fetched and parsed) | 2 | 1913 | 1913 | 1913 |
| Sharp pass after a pan | 2 | 395 | 395 | 395 |
| Sharp pass after a level step | 2 | 578 | 578 | 578 |
| Tile request as the browser saw it, p95 of each session | 2 | 178 | 178 | 178 |
| PDF request as the browser saw it, max of each session | 2 | 99.0 | 99.0 | 99.0 |

