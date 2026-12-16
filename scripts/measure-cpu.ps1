# 测量鱼塘运行时的 CPU / 内存占用（开发自测用）
# 用法：powershell -File scripts/measure-cpu.ps1 [-ExtraArgs "--no-gpu"]
param([string]$ExtraArgs = "")
$dir = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $dir "node_modules\electron\dist\electron.exe"
$argList = @("`"$dir`"", "--demo") + ($ExtraArgs -split ' ' | Where-Object { $_ })
$p = Start-Process -FilePath $exe -ArgumentList $argList -PassThru -WorkingDirectory $dir
Start-Sleep -Seconds 8
function Get-Tree { Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $exe } }
$c0 = @{}; foreach ($x in Get-Tree) { $c0[$x.ProcessId] = (Get-Process -Id $x.ProcessId).CPU }
Start-Sleep -Seconds 10
$total = 0
foreach ($x in Get-Tree) {
  $pr = Get-Process -Id $x.ProcessId
  $type = if ($x.CommandLine -match '--type=([a-z-]+)') { $matches[1] } else { 'main' }
  $d = ($pr.CPU - $c0[$x.ProcessId]) / 10 * 100
  $total += $d
  "{0,-10} {1,6:N1}%  {2,5:N0}MB" -f $type, $d, ($pr.WorkingSet64 / 1MB)
}
"TOTAL      {0,6:N1}% of one core" -f $total
Get-Tree | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
