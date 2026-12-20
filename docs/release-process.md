# Apix release process

Apix 0.1.1 is distributed as the Windows x64 NSIS installer. Do not send a bare
`apix.exe`: the installer bundles the `pi-host` resources (host script,
extensions, bundled skills) that the executable resolves beside itself.

## Version contract

Keep these aligned at `0.1.1` (or the next release version):

- `app/src-tauri/Cargo.toml` `package.version`
- `app/src-tauri/tauri.conf.json` `version`
- `app/ui/package.json` `version`

The settings pages read the native `app_version` command; the runtime exposes
`env!("CARGO_PKG_VERSION")` as the single source of truth.

## Build and verify

From the repository root on Windows x64 with Node.js, Rust MSVC, WebView2 and
Tauri dependencies:

```powershell
npm --prefix app/ui run typecheck
npm --prefix app/ui run check:format
npm --prefix app/ui test
node --check app/pi-host/host.mjs
cargo test --locked --lib --manifest-path app/src-tauri/Cargo.toml
.\scripts\build.ps1 -Offline
```

The artifact is
`app/src-tauri/target/release/bundle/nsis/Apix_<version>_x64-setup.exe`.
The build script only builds; it never installs, launches, commits or uploads.
Verify the installer contents include `pi-host/host.mjs` and that a normal
install lands `apix.exe` + `pi-host` under the per-user install directory.

For a manual release smoke test, back up `%APPDATA%\ApixData` and
`%APPDATA%\company\company.db` if present, install over the previous version
(or a disposable Windows profile), confirm the app opens without the console,
settings shows `Apix v0.1.1`, Node/npm/pi detection succeeds, and existing data
counts are unchanged. Never test against production data by resetting or
injecting faults.

## GitHub publication

1. The repository is public: `https://github.com/m4rr5er/Apix`.
2. Push the release commit to `publish-clean` (and keep the public default
   branch/release tag consistent with the published build).
3. Create a GitHub Release with tag `v<version>` and title `Apix <version>`.
   Upload `Apix_<version>_x64-setup.exe` as the Windows x64 asset. Include
   release notes describing user-visible changes and runtime requirements.
4. The update checker reads
   `https://api.github.com/repos/m4rr5er/Apix/releases/latest` (without
   credentials, bounded response, fixed URL allowlist), compares semver with
   the installed version, and only shows a link to the release/download page.
   It never installs, restarts or downloads an executable automatically.
   Drafts and prereleases are ignored. Direct, system-proxy and automatic
   routes follow the settings download policy.

## Runtime requirements on another machine

- Windows 10/11 x64 with WebView2 (the installer handles WebView2 bootstrapping).
- Node.js 22.x or compatible. Apix discovers `node.exe` from `PATH`, standard
  nodejs.org install folders, `NVM_SYMLINK`/`NVM_HOME`, fnm, Volta, Scoop,
  and `%LOCALAPPDATA%\Programs\nodejs`. npm is resolved from the matched Node
  distribution (`node_modules/npm/bin/npm-cli.js`) without relying on a
  `.cmd` spawn.
- pi runtime: either install globally with
  `npm install -g @earendil-works/pi-coding-agent@1.6.0`, or use Settings →
  Updates & runtime → Install pi. Global pi is found beside Node,
  under `%APPDATA%\npm\node_modules`, or via `npm root -g`; the `pi-host`
  sidecar runs with the resolved Node executable.
- Users still need to configure their own model provider/credentials. Release
  artifacts contain no account configuration, secrets or user data.

Send recipients the **installer** (`Apix_0.1.1_x64-setup.exe`), not the raw
`apix.exe`, so the bundled `pi-host` directory is present.
