# Prints, every -Interval seconds, the memory of all chrome.exe processes whose command line contains -Match
# (the profile folder of one test browser): "<working set MB>,<private MB>,<process count>". Runs until killed.
param([Parameter(Mandatory)][string]$Match, [int]$Interval = 2)
$ErrorActionPreference = 'SilentlyContinue'
while ($true) {
  $p = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like "*$Match*" })
  $ws = [math]::Round((($p | Measure-Object WorkingSetSize -Sum).Sum) / 1MB)
  $pv = [math]::Round((($p | Measure-Object PrivatePageCount -Sum).Sum) / 1MB)
  [Console]::Out.WriteLine("$ws,$pv,$($p.Count)")
  Start-Sleep -Seconds $Interval
}
