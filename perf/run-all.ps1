# The whole campaign in order: baseline, load, stress, spike, soak, volume (server side, then in the browser).
#   powershell -ExecutionPolicy Bypass -File perf\run-all.ps1 [-Skip soak,stress] [-Target 50]
# About 4 hours. Progress is appended to perf\results\campaign.log. Leave the machine alone meanwhile.
param([string[]]$Skip = @(), [int]$Target = 50, [int]$Port = 4273)
$perf = $PSScriptRoot
$app = Split-Path $perf -Parent
$log = Join-Path $perf 'results\campaign.log'
New-Item -ItemType Directory -Force (Join-Path $perf 'results') | Out-Null
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe' }
function Say([string]$text) { $line = "{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $text; $line; Add-Content -Path $log -Value $line -Encoding utf8 }

foreach ($t in 'baseline', 'load', 'stress', 'spike', 'soak', 'ceiling', 'volume-pdf', 'volume-pyramid', 'volume-big') {
  if ($Skip -contains $t) { Say "$t skipped"; continue }
  Say "$t starting"
  $every = if ($t -eq 'soak') { 300 } elseif ($t -eq 'baseline') { 60 } else { 120 }
  $o = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $perf 'run.ps1') -Test $t -Target $Target -Port $Port -ProbeEvery $every
  $o | ForEach-Object { Add-Content -Path $log -Value "    $_" -Encoding utf8 }
  Say "$t finished"
  Start-Sleep -Seconds 20
}

if ($Skip -notcontains 'volume-client') {
  Say 'volume-client starting'
  $server = Start-Process $node -ArgumentList 'tools\serve.mjs', '--port', $Port -WorkingDirectory $app -WindowStyle Hidden -PassThru
  Start-Sleep -Seconds 2
  try {
    $out = Join-Path $perf 'results\volume-client'
    New-Item -ItemType Directory -Force $out | Out-Null
    & $node (Join-Path $perf 'volume-client.mjs') "http://127.0.0.1:$Port/" (Join-Path $out 'uploads.json') | ForEach-Object { Add-Content -Path $log -Value "    $_" -Encoding utf8 }
    & $node (Join-Path $perf 'volume-client.mjs') "http://127.0.0.1:$Port/" (Join-Path $out 'parallel3.json') --cases single,scanpdf,set16 --parallel 3 | ForEach-Object { Add-Content -Path $log -Value "    $_" -Encoding utf8 }
  }
  finally { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
  Say 'volume-client finished'
}
& $node (Join-Path $perf 'summarize.mjs') | Out-Null
Say 'campaign finished'
