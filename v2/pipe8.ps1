# pipe8: packaging run via npm-local tauri cli (cargo-tauri is NOT installed)
$ErrorActionPreference = "Continue"
Set-Location C:\projects\APIX\v2
# touch rust sources so fresh dist assets get embedded in the binary
Get-ChildItem src-tauri\src\*.rs | ForEach-Object { $_.LastWriteTime = Get-Date }
"tauri build starting " + (Get-Date -Format HH:mm:ss) | Out-File C:\projects\APIX\v2\pipe8.log -Encoding utf8
& .\ui\node_modules\.bin\tauri.cmd build --bundles nsis 2>&1 | Out-File C:\projects\APIX\v2\pipe8.log -Append -Encoding utf8
"BUILD-EXIT=$LASTEXITCODE " + (Get-Date -Format HH:mm:ss) | Out-File C:\projects\APIX\v2\pipe8.log -Append -Encoding utf8
"PIPE-DONE" | Out-File C:\projects\APIX\v2\pipe8.log -Append -Encoding utf8
