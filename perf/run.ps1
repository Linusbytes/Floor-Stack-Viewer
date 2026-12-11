# Runs one performance test from start to finish: starts the static server, the monitor and (for the
# session tests) the browser probe, runs k6, then stops everything it started.
#   powershell -ExecutionPolicy Bypass -File perf\run.ps1 -Test load
# Tests: smoke baseline load stress spike soak ceiling volume-pdf volume-pyramid volume-big
# Results go to perf\results\<test>\ : k6-summary.json, k6.out.log, k6.err.log, monitor.csv, probe.jsonl
# The server under test is tools\serve.mjs, unchanged, on 127.0.0.1 only. Never point this at production.
param(
  [Parameter(Mandatory)][ValidateSet('smoke', 'baseline', 'load', 'stress', 'spike', 'soak', 'ceiling', 'volume-pdf', 'volume-pyramid', 'volume-big')][string]$Test,
  [int]$Port = 4273,
  [int]$Target = 50,
  [int]$ProbeEvery = 120,
  [switch]$NoProbe,
  [int]$Rest = 30,           # seconds the server is watched at rest after the load
  [string[]]$K6Env = @(),    # extra k6 settings, e.g. -K6Env 'SOAK_MIN=30','THINK_MAX=5'
  [string]$Name = ''         # results folder name (default: the test name)
)
$ErrorActionPreference = 'Stop'
$perf = $PSScriptRoot
$app = Split-Path $perf -Parent
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe' }
if (-not (Test-Path $node)) { throw 'Node.js was not found' }
$k6 = Join-Path $perf 'bin\k6.exe'
if (-not (Test-Path $k6)) { $k6 = (Get-Command k6 -ErrorAction SilentlyContinue).Source }
if (-not $k6) { throw 'k6 was not found: put k6.exe in perf\bin (https://github.com/grafana/k6/releases)' }
if (-not (Test-Path (Join-Path $perf 'data\journeys.json'))) { throw 'perf\data\journeys.json is missing: run "node perf\record-journeys.mjs" first' }

# volume-big runs against the enlarged copy of the project (same serve.mjs, more and larger files)
$root = $app
if ($Test -eq 'volume-big') {
  $root = Join-Path $perf 'data\bigproject'
  if (-not (Test-Path (Join-Path $root 'tools\serve.mjs'))) { throw 'perf\data\bigproject is missing: run "node perf\gen-data.mjs" first' }
}
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) { throw "Port $Port is already in use. Stop what is listening there, or pass -Port." }

if (-not $Name) { $Name = $Test }
$out = Join-Path $perf "results\$Name"
if (Test-Path $out) { Remove-Item $out -Recurse -Force -Confirm:$false }
New-Item -ItemType Directory -Force $out | Out-Null
$stop = Join-Path $out 'stop'
$base = "http://127.0.0.1:$Port"

$script = 'journeys.js'
$kenv = @("BASE=$base", "OUT=$($out -replace '\\','/')", "TARGET=$Target")
switch -Wildcard ($Test) {
  'ceiling' { $script = 'ceiling.js'; $NoProbe = $true }
  'volume-*' { $script = 'volume.js'; $kenv += 'SCEN=' + @{ 'volume-pdf' = 'pdf_burst'; 'volume-pyramid' = 'pyramid'; 'volume-big' = 'big' }[$Test]; $kenv += "USERS=$Target"; $NoProbe = $true }
  default { $kenv += "PROFILE=$Test" }
}
$kenv += @($K6Env | ForEach-Object { $_ -split ',' } | Where-Object { $_ }) # lists inside a value use ; (e.g. STRESS_LEVELS=50;100)

$server = $null; $monitor = $null; $probe = $null
try {
  $server = Start-Process $node -ArgumentList 'tools\serve.mjs', '--port', $Port -WorkingDirectory $root -WindowStyle Hidden -PassThru
  $up = $false
  for ($i = 0; $i -lt 40 -and -not $up; $i++) {
    Start-Sleep -Milliseconds 250
    try { $up = (Invoke-WebRequest "$base/" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { }
  }
  if (-not $up) { throw "the server did not start on $base" }
  "{0}  {1}: server pid {2} on {3} (root {4})" -f (Get-Date -Format 'HH:mm:ss'), $Test, $server.Id, $base, $root

  $monitor = Start-Process powershell -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$perf\monitor.ps1`"", '-ServerPid', $server.Id, '-Port', $Port, '-Out', "`"$out\monitor.csv`"", '-StopFile', "`"$stop`"" -WindowStyle Hidden -PassThru
  Start-Sleep -Seconds 12 # a few samples of the idle server before any load
  if (-not $NoProbe) {
    $probe = Start-Process $node -ArgumentList "`"$perf\browser-probe.mjs`"", "$base/", "`"$out\probe.jsonl`"", '--every', $ProbeEvery, '--stop', "`"$stop`"" -WindowStyle Hidden -PassThru -RedirectStandardOutput "$out\probe.out.log" -RedirectStandardError "$out\probe.err.log"
  }

  $kargs = @('run', '--no-usage-report', '--quiet') + ($kenv | ForEach-Object { '-e'; "`"$_`"" }) + @("`"$perf\k6\$script`"")
  $run = Start-Process $k6 -ArgumentList $kargs -WorkingDirectory $perf -WindowStyle Hidden -PassThru -Wait -RedirectStandardOutput "$out\k6.out.log" -RedirectStandardError "$out\k6.err.log"
  "{0}  k6 finished, exit code {1} (0 = all thresholds passed, 99 = a threshold failed)" -f (Get-Date -Format 'HH:mm:ss'), $run.ExitCode
  Get-Content "$out\k6.out.log" -Tail 40

  Start-Sleep -Seconds $Rest # the server at rest after the load: memory and handles should come back down
}
finally {
  New-Item -ItemType File -Force $stop | Out-Null
  foreach ($p in @($probe, $monitor)) {
    if ($p) { if (-not $p.WaitForExit(300000)) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } }
  }
  if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
  elseif ($server) { "the server process had already exited (code $($server.ExitCode)): it crashed during the test" }
  Remove-Item $stop -Force -Confirm:$false -ErrorAction SilentlyContinue
}
"results in $out"
