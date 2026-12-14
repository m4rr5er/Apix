# Build a Windows installer without starting or installing the application.
[CmdletBinding()]
param([switch]$Offline)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location (Join-Path $root 'app')
$previous = $env:CARGO_NET_OFFLINE
try {
    if ($Offline) { $env:CARGO_NET_OFFLINE = 'true' }
    & npm.cmd --prefix ui run build
    if ($LASTEXITCODE -ne 0) { throw 'UI build failed' }
    if (!(Test-Path 'ui/dist/index.html')) { throw 'Missing frontend bundle' }
    & ./ui/node_modules/.bin/tauri.cmd build --bundles nsis -- --locked
    if ($LASTEXITCODE -ne 0) { throw 'Desktop build failed' }
} finally {
    $env:CARGO_NET_OFFLINE = $previous
    Pop-Location
}
