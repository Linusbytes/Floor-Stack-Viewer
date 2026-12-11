## spike-server

k6 run: 293 s, 18610 requests, 1869 MB received, failed 0.000 %, sessions started 61

| Metric | Threshold | Result |
|---|---|---|
| http_req_duration{kind:pdf} | p(95)<1000 | PASS |
| http_req_duration{kind:tile} | p(95)<200 | PASS |
| http_req_duration{kind:tile} | p(99)<500 | PASS |
| http_req_failed | rate<0.01 | PASS |

Per kind of request (ms):

| Kind | Requests | MB | p50 | p95 | p99 | max | Failed % |
|---|---|---|---|---|---|---|---|
| tile | 16384 | 797 | 3.1 | 9.4 | 22.0 | 117 | 0.000 |
| pdf | 347 | 514 | 12.9 | 40.3 | 69.5 | 145 | 0.000 |
| app | 598 | 500 | 10.3 | 30.7 | 61.7 | 133 | 0.000 |
| project | 305 | 0.6 | 2.1 | 8.3 | 12.1 | 14.0 | 0.000 |
| text | 976 | 55.5 | 3.3 | 7.7 | 12.8 | 20.7 | 0.000 |

Per user action, all its requests together (ms, protocol level: no drawing time):

| Action | Count | p50 | p95 | p99 | max |
|---|---|---|---|---|---|
| open | 61 | 97.0 | 171 | 210 | 223 |
| level | 175 | 22.0 | 97.0 | 156 | 226 |
| zoom | 7 | 46.0 | 57.3 | 59.5 | 60.0 |
| deepzoom | 124 | 17.0 | 53.0 | 161 | 181 |
| pan | 122 | 6.0 | 35.0 | 57.4 | 160 |
| fit | 10 | 16.5 | 25.2 | 26.6 | 27.0 |
| set | 8 | 77.5 | 99.4 | 103 | 104 |
| export | 6 | 6.5 | 10.5 | 10.9 | 11.0 |

Per segment of the run:

| Segment | Users | Req/s | MB/s | All p50 / p95 / p99 ms | Tile p95 / p99 | PDF p95 | Failed % | Server CPU % avg / max | Server RAM MB max | Handles max | Open conns max | k6 CPU % | Machine CPU % | Other work CPU % avg / max | Free RAM MB min | Browser open ms p50 | Browser level step ms p50 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ramp | 10 | 91.6 | 9.9 | 3.1 / 10.3 / 17.0 | 7.9 / 10.6 | 23.1 | 0.00 | 10.4 / 17.7 | 66.4 | 290 | 30.0 | 4.3 | 16.7 | 67.7 / 125 | 1060 | â€“ | â€“ |
| before_01 | 10 | 21.7 | 2.6 | 3.4 / 9.3 / 24.3 | 7.7 / 11.9 | 34.5 | 0.00 | 3.2 / 8.7 | 58.9 | 301 | 42.0 | 1.1 | 18.0 | 67.4 / 149 | 1015 | â€“ | â€“ |
| before_02 | 10 | 10.1 | 0.7 | 5.5 / 27.5 / 41.4 | 20.0 / 36.6 | 51.1 | 0.00 | 2.6 / 4.4 | 60.5 | 284 | 25.0 | 1.3 | 59.7 | 58.0 / 159 | 677 | â€“ | â€“ |
| spike_up | 50 | 219 | 23.3 | 3.1 / 9.3 / 18.3 | 7.2 / 10.2 | 28.3 | 0.00 | 23.5 / 32.0 | 97.7 | 420 | 155 | 10.8 | 29.7 | 18.2 / 31.2 | 1118 | â€“ | â€“ |
| peak_01 | 50 | 86.8 | 8.8 | 3.8 / 23.4 / 57.0 | 21.1 / 47.7 | 70.7 | 0.00 | 14.4 / 25.0 | 106 | 396 | 143 | 6.6 | 33.0 | 30.2 / 58.4 | 838 | â€“ | â€“ |
| peak_02 | 50 | 88.1 | 9.9 | 3.5 / 15.6 / 36.3 | 11.0 / 30.0 | 46.5 | 0.00 | 12.2 / 25.9 | 86.6 | 387 | 142 | 7.1 | 26.0 | 36.4 / 58.8 | 721 | â€“ | â€“ |
| peak_03 | 50 | 80.3 | 6.7 | 3.3 / 10.0 / 19.7 | 9.0 / 12.5 | 45.1 | 0.00 | 11.7 / 16.6 | 91.7 | 395 | 117 | 5.6 | 18.1 | 11.6 / 21.4 | 881 | â€“ | â€“ |
| spike_down | 10 | 53.6 | 4.5 | 2.3 / 6.3 / 12.2 | 5.2 / 7.2 | 21.8 | 0.00 | 7.8 / 13.1 | 82.4 | 355 | 110 | 3.8 | 15.7 | 11.0 / 17.1 | 973 | â€“ | â€“ |
| after_01 | 10 | 5.0 | 0.3 | 2.9 / 4.1 / 16.6 | 4.0 / 5.8 | 18.6 | 0.00 | 0.9 / 1.9 | 77.2 | 282 | 25.0 | 0.5 | 13.1 | 9.4 / 10.9 | 931 | â€“ | â€“ |
| after_02 | 10 | 9.6 | 0.4 | 2.6 / 4.5 / 7.2 | 4.4 / 5.8 | 10.5 | 0.00 | 0.8 / 2.2 | 76.0 | 283 | 24.0 | 1.0 | 8.0 | 9.5 / 12.4 | 1143 | â€“ | â€“ |

Server process and machine (monitor.csv, one sample every 5 s; CPU of a process in % of one core):

| When | Samples | Srv CPU avg | Srv CPU max | Srv RAM avg MB | Srv RAM max MB | Srv private max MB | Handles max | Threads max | Open conns max | Closing conns max | Machine CPU avg % | Machine CPU max % | Free RAM min MB | Disk read max KB/s | Disk write max KB/s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| before load | 1 | â€“ | â€“ | 54.3 | 54.3 | 60.3 | 261 | 17.0 | 0.0 | 1072 | 82.5 | 82.5 | 1248 | 1467 | 1192 |
| under load | 56 | 8.3 | 32.0 | 73.2 | 106 | 118 | 420 | 17.0 | 155 | 1613 | 24.1 | 99.6 | 677 | 216882 | 100744 |

Drift under load, first quarter against last quarter: server RAM 56.3 to 75.5 MB (private 69.3 to 88.5 MB), handles 281 to 271, open connections 21.9 to 12.6, all TCP sockets on the machine 840 to 1591.

