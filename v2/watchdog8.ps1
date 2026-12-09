# watchdog8: wait for pipe8 success, deploy installer, relaunch with CDP
$log = "C:\projects\APIX\v2\pipe8.log"
$deadline = (Get-Date).AddMinutes(25)
$done = $false
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 20
  if ((Test-Path $log) -and (Select-String -Path $log -Pattern "PIPE-DONE" -Quiet)) { $done = $true; break }
}
if (-not $done) { "WATCHDOG-TIMEOUT" | Out-File C:\projects\APIX\v2\watchdog8.log -Encoding utf8; exit 1 }
# gate: never install a failed build — PIPE-DONE alone is not success
if (-not (Select-String -Path $log -Pattern "BUILD-EXIT=0" -Quiet)) {
  "BUILD-FAILED-NO-DEPLOY" | Out-File C:\projects\APIX\v2\watchdog8.log -Encoding utf8; exit 1
}
$exe = "C:\projects\APIX\v2\src-tauri\target\release\bundle\nsis\Apix_0.1.0_x64-setup.exe"
if (-not (Test-Path $exe)) { "INSTALLER-MISSING" | Out-File C:\projects\APIX\v2\watchdog8.log -Encoding utf8; exit 1 }
# installer must not run while app is alive — file locks silently corrupt bundling
Get-Process | Where-Object { $_.ProcessName -match "^(Apix|apix)" } | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2
"installing " + (Get-Date -Format HH:mm:ss) | Out-File C:\projects\APIX\v2\watchdog8.log -Append -Encoding utf8
Start-Process -FilePath $exe -ArgumentList "/S","/D=C:\Users\NPC-341\AppData\Local\Apix2" -Wait
"installed " + (Get-Date -Format HH:mm:ss) | Out-File C:\projects\APIX\v2\watchdog8.log -Append -Encoding utf8
Start-Sleep -Seconds 2
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9223"
Start-Process -FilePath "C:\Users\NPC-341\AppData\Local\Apix2\Apix.exe" -WorkingDirectory "C:\Users\NPC-341\AppData\Local\Apix2"
"relaunched " + (Get-Date -Format HH:mm:ss) | Out-File C:\projects\APIX\v2\watchdog8.log -Append -Encoding utf8
