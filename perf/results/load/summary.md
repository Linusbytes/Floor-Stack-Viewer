## load

k6 run: 674 s, 50107 requests, 4573 MB received, failed 0.000 %, sessions started 131

| Metric | Threshold | Result |
|---|---|---|
| http_req_duration{kind:tile} | p(95)<200 | FAIL |
| http_req_duration{kind:tile} | p(99)<500 | FAIL |
| http_req_duration{kind:pdf} | p(95)<1000 | FAIL |
| http_req_failed | rate<0.01 | PASS |

Per kind of request (ms):

| Kind | Requests | MB | p50 | p95 | p99 | max | Failed % |
|---|---|---|---|---|---|---|---|
| tile | 45199 | 2115 | 23.5 | 1807 | 3819 | 9962 | 0.000 |
| pdf | 803 | 1192 | 92.0 | 4362 | 15763 | 22792 | 0.000 |
| app | 1354 | 1137 | 61.7 | 4139 | 11543 | 20555 | 0.000 |
| project | 655 | 1.3 | 11.0 | 1334 | 2615 | 4540 | 0.000 |
| text | 2096 | 119 | 13.0 | 359 | 1484 | 4717 | 0.000 |

Per user action, all its requests together (ms, protocol level: no drawing time):

| Action | Count | p50 | p95 | p99 | max |
|---|---|---|---|---|---|
| open | 131 | 792 | 16811 | 20081 | 24525 |
| level | 659 | 125 | 10547 | 20529 | 23488 |
| zoom | 72 | 305 | 21733 | 23460 | 26024 |
| deepzoom | 291 | 216 | 8010 | 17524 | 21048 |
| pan | 436 | 99.5 | 5676 | 8672 | 11352 |
| fit | 61 | 349 | 6106 | 8585 | 11267 |
| set | 19 | 4444 | 19178 | 21594 | 22198 |
| export | 26 | 220 | 4357 | 4494 | 4518 |

Per segment of the run:

| Segment | Users | Req/s | MB/s | All p50 / p95 / p99 ms | Tile p95 / p99 | PDF p95 | Failed % | Server CPU % avg / max | Server RAM MB max | Handles max | Open conns max | k6 CPU % | Machine CPU % | Other work CPU % avg / max | Free RAM MB min | Browser open ms p50 | Browser level step ms p50 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ramp | 50 | 143 | 14.9 | 12.0 / 1238 / 3808 | 1317 / 3773 | 2479 | 0.00 | 23.4 / 29.5 | 72.3 | 463 | 178 | 11.3 | 81.9 | 241 / 333 | 268 | 1957 | 195 |
| hold_01 | 50 | 64.0 | 5.7 | 146 / 2992 / 5134 | 2874 / 5008 | 8231 | 0.00 | 14.4 / 28.8 | 79.9 | 585 | 188 | 8.3 | 80.1 | 179 / 294 | 17.0 | 2297 | 197 |
| hold_02 | 50 | 74.4 | 6.6 | 13.5 / 544 / 1754 | 520 / 1547 | 1981 | 0.00 | 15.2 / 28.5 | 74.3 | 416 | 133 | 8.2 | 66.2 | 131 / 294 | 188 | 2080 | 197 |

Server process and machine (monitor.csv, one sample every 5 s; CPU of a process in % of one core):

| When | Samples | Srv CPU avg | Srv CPU max | Srv RAM avg MB | Srv RAM max MB | Srv private max MB | Handles max | Threads max | Open conns max | Closing conns max | Machine CPU avg % | Machine CPU max % | Free RAM min MB | Disk read max KB/s | Disk write max KB/s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| before load | 2 | 0.0 | 0.0 | 53.2 | 57.2 | 60.5 | 261 | 17.0 | 0.0 | 969 | 58.1 | 90.6 | 757 | 474531 | 6411 |
| under load | 53 | 15.9 | 29.5 | 59.6 | 79.9 | 123 | 585 | 17.0 | 188 | 1555 | 74.2 | 100 | 17.0 | 241810 | 111358 |

Drift under load, first quarter against last quarter: server RAM 62.4 to 63.8 MB (private 99.9 to 107 MB), handles 401 to 362, open connections 121 to 99.8, all TCP sockets on the machine 1633 to 2083.

Browser probe: 14 sessions, 0 failed, 13 within the loaded period; lost graphics contexts 0; page errors 0.

| Measure (ms) | n | p50 | p95 | max |
|---|---|---|---|---|
| Open: navigation to plan drawn in full | 13 | 2080 | 17623 | 17623 |
| Level step: until drawn in full | 78 | 197 | 2056 | 6435 |
| Level step: worst gap between frames | 78 | 51.0 | 338 | 554 |
| Sharp pass, first (PDFs fetched and parsed) | 13 | 6917 | 24433 | 24433 |
| Sharp pass after a pan | 13 | 1814 | 6414 | 6414 |
| Sharp pass after a level step | 13 | 7683 | 10915 | 10915 |
| Tile request as the browser saw it, p95 of each session | 13 | 2252 | 15259 | 15259 |
| PDF request as the browser saw it, max of each session | 13 | 719 | 17846 | 17846 |

