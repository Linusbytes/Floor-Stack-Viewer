# Samples the server process, the load generator and the machine every few seconds into a CSV.
#   powershell -File perf\monitor.ps1 -ServerPid 1234 -Port 4273 -Out results\load\monitor.csv -StopFile results\load\stop
# Stops when the stop file appears. CPU of a process is in percent of ONE core (100 = one core busy).
param(
  [Parameter(Mandatory)][int]$ServerPid,
  [Parameter(Mandatory)][int]$Port,
  [Parameter(Mandatory)][string]$Out,
  [Parameter(Mandatory)][string]$StopFile,
  [int]$Interval = 5
)
$ErrorActionPreference = 'SilentlyContinue'
'time,elapsed_s,srv_alive,srv_cpu_pct,srv_ws_mb,srv_private_mb,srv_handles,srv_threads,k6_cpu_pct,k6_ws_mb,chrome_cpu_pct,chrome_ws_mb,sys_cpu_pct,sys_avail_mb,disk_read_kbps,disk_write_kbps,conn_established,conn_other,tcp_total,other_top_name,other_top_cpu_pct,other_all_cpu_pct' | Set-Content -Path $Out -Encoding ascii
$counters = '\Processor(_Total)\% Processor Time', '\Memory\Available MBytes', '\PhysicalDisk(_Total)\Disk Read Bytes/sec', '\PhysicalDisk(_Total)\Disk Write Bytes/sec'
$start = Get-Date
$prev = @{}
function CpuPct([string]$key, [double]$cpuSeconds, [datetime]$now) {
  $pct = ''
  if ($script:prev.ContainsKey($key)) {
    $dt = ($now - $script:prev[$key].t).TotalSeconds
    if ($dt -gt 0) { $pct = [math]::Round(100 * ($cpuSeconds - $script:prev[$key].c) / $dt, 1) }
  }
  $script:prev[$key] = @{ t = $now; c = $cpuSeconds }
  $pct
}
while (-not (Test-Path $StopFile)) {
  $tick = Get-Date
  $srv = Get-Process -Id $ServerPid
  $k6 = @(Get-Process -Name k6)
  $chrome = @(Get-Process -Name chrome)
  $now = Get-Date
  $srvCpu = ''; $srvWs = ''; $srvPriv = ''; $srvH = ''; $srvT = ''
  if ($srv) {
    $srvCpu = CpuPct 'srv' $srv.TotalProcessorTime.TotalSeconds $now
    $srvWs = [math]::Round($srv.WorkingSet64 / 1MB, 1); $srvPriv = [math]::Round($srv.PrivateMemorySize64 / 1MB, 1)
    $srvH = $srv.HandleCount; $srvT = $srv.Threads.Count
  }
  $k6Cpu = ''; $k6Ws = ''
  if ($k6.Count) {
    $k6Cpu = CpuPct 'k6' (($k6 | ForEach-Object { $_.TotalProcessorTime.TotalSeconds } | Measure-Object -Sum).Sum) $now
    $k6Ws = [math]::Round((($k6 | Measure-Object WorkingSet64 -Sum).Sum) / 1MB, 1)
  } else { $prev.Remove('k6') }
  $chCpu = ''; $chWs = ''
  if ($chrome.Count) {
    $chCpu = CpuPct 'chrome' (($chrome | ForEach-Object { $_.TotalProcessorTime.TotalSeconds } | Measure-Object -Sum).Sum) $now
    $chWs = [math]::Round((($chrome | Measure-Object WorkingSet64 -Sum).Sum) / 1MB, 1)
  } else { $prev.Remove('chrome') }
  $c = (Get-Counter -Counter $counters -SampleInterval 1 -MaxSamples 1).CounterSamples
  $sysCpu = ''; $avail = ''; $dr = ''; $dw = ''
  if ($c) {
    $sysCpu = [math]::Round($c[0].CookedValue, 1); $avail = [math]::Round($c[1].CookedValue)
    $dr = [math]::Round($c[2].CookedValue / 1KB); $dw = [math]::Round($c[3].CookedValue / 1KB)
  }
  $conns = @(Get-NetTCPConnection -LocalPort $Port)
  $est = @($conns | Where-Object { $_.State -eq 'Established' }).Count
  $oth = @($conns | Where-Object { $_.State -ne 'Established' -and $_.State -ne 'Listen' }).Count
  $tcpAll = @(Get-NetTCPConnection).Count
  # everything that is not part of the test (not the server, k6 or a Chrome): the busiest one by name, and their total.
  # A high value here means the numbers of this sample are disturbed by other work on the machine.
  $topName = ''; $topCpu = ''; $allOther = ''
  $nowO = Get-Date
  $cur = @{}
  foreach ($p in Get-Process) {
    if ($p.Id -eq $ServerPid -or $p.Id -eq $PID -or $p.Id -eq 0 -or $p.ProcessName -eq 'k6' -or $p.ProcessName -eq 'chrome' -or $p.ProcessName -eq 'Idle') { continue }
    $t = $p.TotalProcessorTime
    if ($null -ne $t) { $cur[$p.Id] = @{ n = $p.ProcessName; c = $t.TotalSeconds } }
  }
  if ($script:others) {
    $dt = ($nowO - $script:othersAt).TotalSeconds
    $byName = @{}
    foreach ($id in $cur.Keys) {
      $before = $script:others[$id]
      if ($before -and $before.n -eq $cur[$id].n) { $byName[$cur[$id].n] += ($cur[$id].c - $before.c) }
    }
    if ($dt -gt 0 -and $byName.Count) {
      $best = $byName.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 1
      $topName = $best.Key -replace '[, ]', '_'
      $topCpu = [math]::Round(100 * $best.Value / $dt, 1)
      $allOther = [math]::Round(100 * (($byName.Values | Measure-Object -Sum).Sum) / $dt, 1)
    }
  }
  $script:others = $cur; $script:othersAt = $nowO
  $row = @($tick.ToString('HH:mm:ss'), [math]::Round(($tick - $start).TotalSeconds), [int][bool]$srv, $srvCpu, $srvWs, $srvPriv, $srvH, $srvT, $k6Cpu, $k6Ws, $chCpu, $chWs, $sysCpu, $avail, $dr, $dw, $est, $oth, $tcpAll, $topName, $topCpu, $allOther) -join ','
  Add-Content -Path $Out -Value $row -Encoding ascii
  $left = $Interval - ((Get-Date) - $tick).TotalSeconds
  if ($left -gt 0) { Start-Sleep -Milliseconds ([int]($left * 1000)) }
}
