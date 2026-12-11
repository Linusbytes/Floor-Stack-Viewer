## baseline

k6 run: 581 s, 3049 requests, 255 MB received, failed 0.000 %, sessions started 6

| Metric | Threshold | Result |
|---|---|---|
| http_req_failed | rate<0.01 | PASS |
| http_req_duration{kind:pdf} | p(95)<1000 | PASS |
| http_req_duration{kind:tile} | p(95)<200 | PASS |
| http_req_duration{kind:tile} | p(99)<500 | FAIL |

Per kind of request (ms):

| Kind | Requests | MB | p50 | p95 | p99 | max | Failed % |
|---|---|---|---|---|---|---|---|
| tile | 2818 | 0.0 | 3.1 | 69.3 | 600 | 2136 | 0.000 |
| pdf | 40 | 0.0 | 7.8 | 46.4 | 670 | 1016 | 0.000 |
| app | 65 | 0.0 | 8.2 | 40.0 | 404 | 820 | 0.000 |
| project | 30 | 0.0 | 2.2 | 4.8 | 5.2 | 5.2 | 0.000 |
| text | 96 | 0.0 | 2.6 | 6.1 | 7.5 | 8.4 | 0.000 |

Per user action, all its requests together (ms, protocol level: no drawing time):

| Action | Count | p50 | p95 | p99 | max |
|---|---|---|---|---|---|
| open | 6 | 65.5 | 144 | 158 | 161 |
| level | 50 | 13.5 | 285 | 2299 | 3729 |
| zoom | 7 | 35.0 | 4702 | 6296 | 6695 |
| deepzoom | 13 | 16.0 | 175 | 200 | 206 |
| pan | 27 | 12.0 | 176 | 352 | 412 |
| fit | 6 | 12.5 | 170 | 211 | 221 |
| set | 1 | 342 | 342 | 342 | 342 |

Per segment of the run:

| Segment | Users | Req/s | MB/s | All p50 / p95 / p99 ms | Tile p95 / p99 | PDF p95 | Failed % | Server CPU % avg / max | Server RAM MB max | Handles max | Open conns max | k6 CPU % | Machine CPU % | Other work CPU % avg / max | Free RAM MB min | Browser open ms p50 | Browser level step ms p50 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ramp_to_1 | 1 | 0.0 | 0.0 | 0.0 / 0.0 / 0.0 | 0.0 / 0.0 | 0.0 | 0.00 | 8.6 / 9.7 | 61.1 | 267 | 7.0 | 0.3 | 40.7 | â€“ / â€“ | 738 | â€“ | â€“ |
| users_1 | 1 | 3.0 | 0.0 | 3.2 / 8.5 / 18.4 | 7.3 / 14.5 | 18.6 | 0.00 | 1.7 / 8.7 | 60.2 | 272 | 12.0 | 0.3 | 16.5 | â€“ / â€“ | 321 | 1085 | 195 |
| ramp_to_3 | 3 | 15.0 | 0.0 | 2.2 / 6.2 / 8.2 | 4.2 / 6.1 | 7.1 | 0.00 | 2.7 / 3.1 | 32.0 | 269 | 12.0 | 0.1 | 12.7 | â€“ / â€“ | 768 | â€“ | â€“ |
| users_3 | 3 | 4.8 | 0.0 | 2.6 / 5.5 / 11.1 | 5.0 / 6.5 | 11.4 | 0.00 | 1.5 / 8.1 | 42.2 | 275 | 24.0 | 0.4 | 18.3 | â€“ / â€“ | 379 | 989 | 195 |
| ramp_to_5 | 5 | 16.0 | 0.0 | 2.2 / 6.7 / 10.2 | 3.8 / 5.6 | 10.3 | 0.00 | 1.3 / 2.5 | 32.6 | 275 | 12.0 | 1.1 | 5.6 | â€“ / â€“ | 2948 | â€“ | â€“ |
| users_5 | 5 | 7.4 | 0.0 | 4.5 / 193 / 1097 | 201 / 1123 | 351 | 0.00 | 2.7 / 14.0 | 34.9 | 291 | 30.0 | 1.4 | 60.4 | â€“ / â€“ | 9.0 | 2137 | 193 |

Server process and machine (monitor.csv, one sample every 5 s; CPU of a process in % of one core):

| When | Samples | Srv CPU avg | Srv CPU max | Srv RAM avg MB | Srv RAM max MB | Srv private max MB | Handles max | Threads max | Open conns max | Closing conns max | Machine CPU avg % | Machine CPU max % | Free RAM min MB | Disk read max KB/s | Disk write max KB/s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| before load | 3 | 0.0 | 0.0 | 51.3 | 51.3 | 60.1 | 261 | 17.0 | 1.0 | 3.0 | 9.9 | 18.8 | 2735 | 12787 | 450 |
| under load | 110 | 2.0 | 14.0 | 36.4 | 61.1 | 75.8 | 291 | 17.0 | 30.0 | 211 | 29.3 | 100 | 9.0 | 307976 | 38594 |
| after load | 3 | 5.7 | 8.6 | 22.3 | 25.2 | 72.8 | 263 | 15.0 | 6.0 | 121 | 65.6 | 96.3 | 595 | 11953 | 5156 |

Drift under load, first quarter against last quarter: server RAM 57.2 to 23.2 MB (private 66.2 to 70.5 MB), handles 264 to 269, open connections 4.6 to 12.4, all TCP sockets on the machine 355 to 526.

Browser probe: 11 sessions, 0 failed, 9 within the loaded period; lost graphics contexts 0; page errors 0.

| Measure (ms) | n | p50 | p95 | max |
|---|---|---|---|---|
| Open: navigation to plan drawn in full | 9 | 1085 | 2819 | 2819 |
| Level step: until drawn in full | 54 | 194 | 261 | 408 |
| Level step: worst gap between frames | 54 | 39.0 | 197 | 371 |
| Sharp pass, first (PDFs fetched and parsed) | 9 | 1022 | 13117 | 13117 |
| Sharp pass after a pan | 9 | 482 | 7077 | 7077 |
| Sharp pass after a level step | 9 | 752 | 10046 | 10046 |
| Tile request as the browser saw it, p95 of each session | 9 | 171 | 2574 | 2574 |
| PDF request as the browser saw it, max of each session | 9 | 47.0 | 1267 | 1267 |

