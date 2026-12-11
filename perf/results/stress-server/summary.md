## stress-server

k6 run: 404 s, 65975 requests, 6221 MB received, failed 0.000 %, sessions started 196

| Metric | Threshold | Result |
|---|---|---|
| http_req_duration{kind:tile} | p(95)<200 | PASS |
| http_req_duration{kind:tile} | p(99)<500 | PASS |
| http_req_failed | rate<0.01 | PASS |
| http_req_duration{kind:pdf} | p(95)<1000 | PASS |

Per kind of request (ms):

| Kind | Requests | MB | p50 | p95 | p99 | max | Failed % |
|---|---|---|---|---|---|---|---|
| tile | 58782 | 2764 | 2.5 | 12.5 | 55.2 | 828 | 0.000 |
| pdf | 1133 | 1641 | 11.6 | 78.7 | 519 | 1255 | 0.000 |
| app | 1944 | 1623 | 10.2 | 69.1 | 340 | 1182 | 0.000 |
| project | 980 | 2.0 | 1.8 | 37.6 | 84.9 | 451 | 0.000 |
| text | 3136 | 178 | 3.4 | 20.1 | 59.7 | 612 | 0.000 |

Per user action, all its requests together (ms, protocol level: no drawing time):

| Action | Count | p50 | p95 | p99 | max |
|---|---|---|---|---|---|
| open | 196 | 98.0 | 606 | 2819 | 3178 |
| level | 751 | 13.0 | 82.5 | 369 | 2135 |
| zoom | 80 | 25.0 | 79.5 | 129 | 135 |
| deepzoom | 343 | 13.0 | 44.0 | 167 | 469 |
| pan | 490 | 5.0 | 19.0 | 37.1 | 66.0 |
| fit | 69 | 12.0 | 23.0 | 39.7 | 73.0 |
| set | 29 | 54.0 | 109 | 181 | 207 |
| export | 26 | 5.0 | 13.8 | 16.5 | 17.0 |

Per segment of the run:

| Segment | Users | Req/s | MB/s | All p50 / p95 / p99 ms | Tile p95 / p99 | PDF p95 | Failed % | Server CPU % avg / max | Server RAM MB max | Handles max | Open conns max | k6 CPU % | Machine CPU % | Other work CPU % avg / max | Free RAM MB min | Browser open ms p50 | Browser level step ms p50 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ramp_to_50 | 50 | 262 | 28.4 | 8.6 / 91.6 / 380 | 82.1 / 308 | 657 | 0.00 | 47.5 / 60.3 | 68.8 | 411 | 161 | 22.8 | 75.1 | 105 / 150 | 577 | â€“ | â€“ |
| users_50 | 50 | 70.0 | 5.9 | 2.9 / 11.5 / 28.4 | 9.2 / 21.5 | 38.4 | 0.00 | 9.4 / 25.0 | 101 | 394 | 135 | 6.0 | 20.2 | 81.0 / 113 | 1085 | â€“ | â€“ |
| ramp_to_75 | 75 | 323 | 31.8 | 3.5 / 15.4 / 31.2 | 13.6 / 23.2 | 55.3 | 0.00 | 33.5 / 41.6 | 76.7 | 411 | 158 | 17.6 | 25.8 | 78.2 / 85.2 | 1332 | â€“ | â€“ |
| users_75 | 75 | 124 | 10.5 | 2.5 / 9.8 / 22.1 | 7.8 / 14.8 | 31.5 | 0.00 | 18.2 / 41.7 | 103 | 443 | 174 | 9.0 | 28.2 | 86.9 / 134 | 937 | â€“ | â€“ |
| ramp_to_100 | 100 | 415 | 43.5 | 2.5 / 8.9 / 18.5 | 7.4 / 11.0 | 37.1 | 0.00 | 31.5 / 44.1 | 80.0 | 503 | 238 | 16.8 | 16.3 | 27.4 / 30.4 | 941 | â€“ | â€“ |
| users_100 | 100 | 149 | 12.8 | 2.1 / 7.0 / 14.1 | 6.1 / 9.9 | 23.7 | 0.00 | 20.6 / 41.3 | 108 | 546 | 250 | 10.5 | 28.8 | 75.7 / 135 | 1067 | â€“ | â€“ |
| ramp_to_150 | 150 | 639 | 65.4 | 2.5 / 10.6 / 20.5 | 8.4 / 14.2 | 36.9 | 0.00 | 68.2 / 68.2 | 71.5 | 595 | 304 | 34.9 | 21.3 | 41.9 / 41.9 | 1350 | â€“ | â€“ |
| users_150 | 150 | 209 | 18.1 | 2.0 / 6.4 / 13.4 | 5.5 / 8.0 | 26.5 | 0.00 | 22.7 / 35.7 | 121 | 623 | 326 | 13.0 | 16.1 | 47.1 / 72.6 | 1290 | â€“ | â€“ |
| ramp_back | 50 | 103 | 8.9 | 3.1 / 12.6 / 25.5 | 11.1 / 18.1 | 40.2 | 0.00 | 20.4 / 20.4 | 90.1 | 527 | 273 | 12.7 | 83.1 | 116 / 116 | 1401 | â€“ | â€“ |
| recovery_50 | 50 | 45.7 | 4.6 | 2.4 / 7.5 / 16.0 | 6.1 / 8.4 | 25.2 | 0.00 | 6.7 / 10.6 | 91.1 | 350 | 93.0 | 4.8 | 15.4 | 51.3 / 67.6 | 1237 | â€“ | â€“ |

Server process and machine (monitor.csv, one sample every 5 s; CPU of a process in % of one core):

| When | Samples | Srv CPU avg | Srv CPU max | Srv RAM avg MB | Srv RAM max MB | Srv private max MB | Handles max | Threads max | Open conns max | Closing conns max | Machine CPU avg % | Machine CPU max % | Free RAM min MB | Disk read max KB/s | Disk write max KB/s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| before load | 2 | 0.0 | 0.0 | 43.5 | 51.6 | 60.4 | 261 | 17.0 | 7.0 | 1259 | 84.3 | 92.1 | 465 | 71222 | 386 |
| under load | 48 | 19.4 | 68.2 | 85.0 | 121 | 150 | 623 | 17.0 | 326 | 4553 | 26.8 | 87.7 | 577 | 53292 | 4013 |

Drift under load, first quarter against last quarter: server RAM 81.1 to 89.9 MB (private 111 to 119 MB), handles 361 to 406, open connections 108 to 150, all TCP sockets on the machine 1701 to 4369.

