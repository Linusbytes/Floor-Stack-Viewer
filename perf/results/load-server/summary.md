## load-server

k6 run: 358 s, 31258 requests, 2940 MB received, failed 0.000 %, sessions started 86

| Metric | Threshold | Result |
|---|---|---|
| http_req_duration{kind:pdf} | p(95)<1000 | PASS |
| http_req_failed | rate<0.01 | PASS |
| http_req_duration{kind:tile} | p(95)<200 | PASS |
| http_req_duration{kind:tile} | p(99)<500 | PASS |

Per kind of request (ms):

| Kind | Requests | MB | p50 | p95 | p99 | max | Failed % |
|---|---|---|---|---|---|---|---|
| tile | 28043 | 1330 | 2.8 | 8.6 | 17.0 | 101 | 0.000 |
| pdf | 524 | 782 | 12.7 | 37.5 | 59.7 | 110 | 0.000 |
| app | 885 | 743 | 10.8 | 30.6 | 52.9 | 156 | 0.000 |
| project | 430 | 0.9 | 2.1 | 6.9 | 14.7 | 22.1 | 0.000 |
| text | 1376 | 78.2 | 3.5 | 9.2 | 14.1 | 22.8 | 0.000 |

Per user action, all its requests together (ms, protocol level: no drawing time):

| Action | Count | p50 | p95 | p99 | max |
|---|---|---|---|---|---|
| open | 86 | 94.0 | 208 | 250 | 317 |
| level | 398 | 15.0 | 68.1 | 122 | 172 |
| zoom | 39 | 48.0 | 79.5 | 118 | 128 |
| deepzoom | 177 | 15.0 | 48.6 | 90.4 | 169 |
| pan | 241 | 6.0 | 28.0 | 49.0 | 142 |
| fit | 38 | 13.0 | 32.9 | 104 | 142 |
| set | 12 | 57.0 | 108 | 128 | 133 |
| export | 16 | 6.0 | 9.8 | 11.5 | 12.0 |

Per segment of the run:

| Segment | Users | Req/s | MB/s | All p50 / p95 / p99 ms | Tile p95 / p99 | PDF p95 | Failed % | Server CPU % avg / max | Server RAM MB max | Handles max | Open conns max | k6 CPU % | Machine CPU % | Other work CPU % avg / max | Free RAM MB min | Browser open ms p50 | Browser level step ms p50 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| ramp | 50 | 176 | 20.1 | 3.0 / 11.4 / 20.9 | 8.3 / 12.8 | 33.3 | 0.00 | 24.3 / 41.1 | 110 | 407 | 154 | 17.8 | 22.5 | 63.6 / 80.7 | 1367 | â€“ | â€“ |
| hold | 50 | 77.8 | 6.8 | 2.9 / 10.7 / 24.7 | 8.7 / 18.9 | 39.0 | 0.00 | 10.1 / 20.9 | 112 | 403 | 146 | 5.5 | 31.7 | 103 / 313 | 535 | â€“ | â€“ |

Server process and machine (monitor.csv, one sample every 5 s; CPU of a process in % of one core):

| When | Samples | Srv CPU avg | Srv CPU max | Srv RAM avg MB | Srv RAM max MB | Srv private max MB | Handles max | Threads max | Open conns max | Closing conns max | Machine CPU avg % | Machine CPU max % | Free RAM min MB | Disk read max KB/s | Disk write max KB/s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| before load | 3 | 0.0 | 0.0 | 53.3 | 53.3 | 60.5 | 261 | 17.0 | 1.0 | 503 | 35.8 | 77.7 | 1575 | 12418 | 468 |
| under load | 55 | 12.1 | 41.1 | 78.5 | 112 | 120 | 407 | 17.0 | 154 | 1890 | 30.0 | 95.0 | 535 | 98767 | 4696 |

Drift under load, first quarter against last quarter: server RAM 90.6 to 63.8 MB (private 98.7 to 82.4 MB), handles 353 to 336, open connections 95.5 to 73.8, all TCP sockets on the machine 1097 to 2133.

