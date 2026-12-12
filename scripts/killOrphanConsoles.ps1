<#
killOrphanConsoles.ps1 — 清掉父进程已退出的 conhost（Windows 控制台窗口主机）。

背景：用 `nohup powershell -File … &`、`Start-Process`、以及频繁的一次性
`powershell -Command` 起后台任务时，父进程退出后 conhost 常常继续留着（有时空转吃 CPU）。
本脚本只杀「父进程已不存在」的 conhost —— 父进程还活着的绝不动（那是 mysqld / vmos /
Apix 的 pi-host 等真实服务的控制台，杀掉会连带干掉服务）。

用法：
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/killOrphanConsoles.ps1
  ... -WhatIf      # 只列不杀
#>
param([switch]$WhatIf)

$ErrorActionPreference = "SilentlyContinue"
$procs = Get-CimInstance Win32_Process
$byId = @{}
foreach ($p in $procs) { $byId[[int]$p.ProcessId] = $p }

$orphans = @()
foreach ($c in ($procs | Where-Object { $_.Name -eq 'conhost.exe' })) {
    $parentPid = [int]$c.ParentProcessId
    if (-not $byId.ContainsKey($parentPid)) {
        $live = Get-Process -Id $c.ProcessId
        $orphans += [pscustomobject]@{
            pid     = $c.ProcessId
            parent  = $parentPid
            cpuSec  = if ($live) { [math]::Round($live.CPU, 1) } else { 0 }
            started = $c.CreationDate.ToString("HH:mm:ss")
        }
    }
}

if ($orphans.Count -eq 0) {
    "没有孤儿 conhost。"
    exit 0
}

$orphans | Sort-Object cpuSec -Descending | Format-Table -AutoSize

if ($WhatIf) {
    "（-WhatIf：只列出，未结束进程）"
    exit 0
}

foreach ($o in $orphans) { Stop-Process -Id $o.pid -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2
"已结束 {0} 个孤儿 conhost；剩余 conhost {1} 个（均为活父进程）。" -f $orphans.Count, (Get-Process conhost -ErrorAction SilentlyContinue | Measure-Object).Count
