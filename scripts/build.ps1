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
    # Tauri copies bundle resources without deleting stale files from earlier
    # builds. Clean the staged pi-host tree so the installer never ships removed
    # extensions or skills from an older revision.
    $stagedPiHost = Join-Path $root 'app/src-tauri/target/release/pi-host'
    if (Test-Path -LiteralPath $stagedPiHost) {
        Remove-Item -LiteralPath $stagedPiHost -Recurse -Force
    }
    & ./ui/node_modules/.bin/tauri.cmd build --bundles nsis -- --locked
    if ($LASTEXITCODE -ne 0) { throw 'Desktop build failed' }
} finally {
    $env:CARGO_NET_OFFLINE = $previous
    Pop-Location
}
