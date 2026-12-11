# Server-only form of the short campaign: the same runs without the test browser, so the load generator and the
# server are the only test processes on the machine. Results go to results\<test>-server.
#   powershell -ExecutionPolicy Bypass -File perf\run-server-only.ps1
$perf = $PSScriptRoot
$log = Join-Path $perf 'results\campaign.log'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe' }
function Say([string]$text) { $line = "{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $text; $line; Add-Content -Path $log -Value $line -Encoding utf8 }
function Run([string]$test, [string[]]$k6env) {
  Say "$test starting (server only)"
  $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $perf 'run.ps1'), '-Test', $test, '-Rest', '8', '-NoProbe', '-Name', "$test-server")
  if ($k6env.Count) { $a += '-K6Env'; $a += ($k6env -join ',') }
  & powershell @a | ForEach-Object { Add-Content -Path $log -Value "    $_" -Encoding utf8 }
  Say "$test finished"
}
Run 'load' @('HOLD_MIN=5', 'LOAD_RAMP=45')
Run 'stress' @('STRESS_LEVELS=50;75;100;150', 'STRESS_HOLD=60', 'STRESS_RAMP=15')
Run 'spike' @('SPIKE_RAMP=15', 'SPIKE_BEFORE=60', 'SPIKE_PEAK=90', 'SPIKE_AFTER=60')
Run 'volume-pdf' @()
Run 'ceiling' @('RATES=100;200;400;800;1600', 'RATE_HOLD=12')
& $node (Join-Path $perf 'summarize.mjs') | Out-Null
Say 'campaign finished'
