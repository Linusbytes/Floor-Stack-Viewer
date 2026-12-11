## volume-pdf-server

k6 run: 5 s, 1600 requests, 2171 MB received, failed 0.000 %

| Metric | Threshold | Result |
|---|---|---|
| http_req_failed | rate<0.01 | PASS |

Server process and machine (monitor.csv, one sample every 5 s; CPU of a process in % of one core):

| When | Samples | Srv CPU avg | Srv CPU max | Srv RAM avg MB | Srv RAM max MB | Srv private max MB | Handles max | Threads max | Open conns max | Closing conns max | Machine CPU avg % | Machine CPU max % | Free RAM min MB | Disk read max KB/s | Disk write max KB/s |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| before load | 2 | 0.0 | 0.0 | 51.8 | 51.8 | 60.2 | 261 | 17.0 | 1.0 | 400 | 46.6 | 71.2 | 1836 | 4912 | 1833 |
| under load | 1 | 17.7 | 17.7 | 152 | 152 | 161 | 839 | 17.0 | 300 | 313 | 48.3 | 48.3 | 1733 | 3208 | 56.0 |

