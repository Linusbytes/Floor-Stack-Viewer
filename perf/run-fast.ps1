# The shortened campaign (about 35 minutes): load 10 min, stress to 3x in 1-minute steps, spike, ceiling, PDF burst.
#   powershell -ExecutionPolicy Bypass -File perf\run-fast.ps1
$perf = $PSScriptRoot
$log = Join-Path $perf 'results\campaign.log'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe' }
function Say([string]$text) { $line = "{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $text; $line; Add-Content -Path $log -Value $line -Encoding utf8 }
function Run([string]$test, [string[]]$k6env, [int]$every = 45) {
  Say "$test starting (short form)"
  $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $perf 'run.ps1'), '-Test', $test, '-Rest', '10', '-ProbeEvery', $every)
  if ($k6env.Count) { $a += '-K6Env'; $a += ($k6env -join ',') }
  & powershell @a | ForEach-Object { Add-Content -Path $log -Value "    $_" -Encoding utf8 }
  Say "$test finished"
}
Run 'load' @('HOLD_MIN=10', 'LOAD_RAMP=60')
Run 'stress' @('STRESS_LEVELS=50;75;100;150', 'STRESS_HOLD=60', 'STRESS_RAMP=20')
Run 'spike' @('SPIKE_RAMP=20', 'SPIKE_BEFORE=60', 'SPIKE_PEAK=90', 'SPIKE_AFTER=60')
Run 'ceiling' @('RATES=100;200;400;800;1600;3200', 'RATE_HOLD=15')
Run 'volume-pdf' @()
& $node (Join-Path $perf 'summarize.mjs') | Out-Null
Say 'campaign finished'
