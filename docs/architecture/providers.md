# Apix Model Providers — IPC Contract (AUTHORITATIVE)

## File formats (pi-owned, ~/.pi/agent/ — MUST stay pi-compatible)

- `models.json`: `{ providers: { <name>: { baseUrl?, api?, apiKey?, userAgent?, compat?, modelOverrides?, models: ModelItem[] } } }`
- `auth.json`: `{ <provider>: { type: "api_key", key } }`
- `settings.json`: `packages[]` — npm provider extensions (qoder lives here)
- `ModelItem`: `{ id, name?, reasoning?, thinkingLevelMap?, input?, contextWindow?, maxTokens?, cost?{input,output,cacheRead,cacheWrite,tiers?}, ...passthrough }`
- `ProviderCompat`: `{ supportsDeveloperRole?, supportsReasoningEffort?, requiresReasoningContentOnAssistantMessages?, supportsStrictMode?, ...passthrough }`

Reference v1 types: `src/renderer/src/config/configTypes.ts`

## Tauri commands (snake_case, all return `Result<T, String>` via serde)

1. `providers_list() -> ProvidersSnapshot`
   - `ProvidersSnapshot = { providers: ProviderInfo[], qoder: QoderStatus }`
   - `ProviderInfo = { name, baseUrl?, api?, hasKey: bool, compat?, models: ModelItem[], modelOverrides? }`
   - reads models.json; marks which providers have auth.json keys; qoder exposed separately
2. `provider_save(input) -> null`
   - `input = { originalName?: string|null, name, baseUrl?, api?, apiKey?, userAgent?, compat?, models: ModelItem[], modelOverrides? }`
   - create or edit using originalName; reject stale originals and name collisions (including an existing grant); write apiKey through to auth.json; atomic write (tmp+rename); preserve unknown fields of untouched providers verbatim
3. `provider_delete(name) -> null` — remove from models.json AND auth.json
4. `provider_fetch_models({ baseUrl, apiKey?, api? }) -> FetchedModel[]`
   - `FetchedModel = { id, name?, contextWindow?, maxTokens?, reasoning?, images? }`
   - HTTP GET `{baseUrl}/models`; Bearer by default, x-api-key for Anthropic or x-goog-api-key for Gemini. No redirects, URL credentials, query or fragment; 20s timeout, 4 MiB response limit. Empty lists allow manual model IDs.
5. `qoder_setup({ pat }) -> { ok, models: FetchedModel[], error? }`
   - International only:
     env `QODER_PERSONAL_ACCESS_TOKEN`, region fixed `global`; steps: spawn `node.exe <sdk_entry> --list-models`;
     if no qoder models found AND package not registered in `~/.pi/agent/settings.json` `packages[]` → install
     using the existing pi CLI; retry list; write auth.json `qoder` entry
   - pi location: `app/src-tauri/src/core/pihost/locate.rs` `locate_pi()` yields node_exe + sdk_entry
6. `qoder_status() -> { configured: bool, models: FetchedModel[] }`
   - configured = auth.json has `qoder` key; models from fresh `--list-models` run when configured (reuse setup parsing)

## Frontend

Use `app/ui/src/bridge.ts` for typed commands and `app/ui/src/components/settings/` for provider drafts. Locale strings are merged into app/ui/src/i18n.ts from components/settings/copy.ts. The directory distinguishes API or plan credentials, PAT setup and informational entries. A listing does not grant account access. Standard connection drafts retain only bounded identifiers, protocol and a preset reference. User-entered endpoints, keys, headers, retrieved metadata and authorization are not in the journal. Advanced provider edits stay in memory and require save or discard.

## Runtime packages

- `runtime_status(route, online)` reads bounded package metadata from the selected SDK. Automatic checks are opt-in. Online checks compare fixed npm and mirror metadata endpoints and the Windows manual HTTPS proxy route. A fixed route never silently falls back. Timings represent metadata requests, not throughput. A conflicting mirror cannot supersede official metadata.
- `runtime_install(route, expected, previous, ticket)` requires separate confirmation in the settings UI. Only direct and proxy routes to the official registry are eligible. Recheck local identity, stable upgrade direction, idle work and the exact release; validate the top-level tarball against the fresh npm SHA-512 before invoking bundled npm with lifecycle scripts disabled, no shell, isolated configuration and bounded execution. Dependencies use npm registry integrity checks. The mirror is never used to authorize an install. A one-shot runtime_cancel(ticket) request applies only to the matching operation before the publication step.
- A new UUID directory under ApixData/runtime holds the isolated SDK. Verify the entry and version, check idle state again under the admission lock and atomically replace active.json. No global package changes, live host replacement, automatic restart or release publishing. Host configuration is captured on startup; the new SDK takes effect on next launch. Incomplete slots are not selected. Existing installations remain on disk. A supported Node distribution with bundled npm is required.
- Local discovery covers PATH, standard nodejs.org folders, nvm-windows (`NVM_SYMLINK`/`NVM_HOME`), fnm, Volta, Scoop and user installs; global pi is checked beside Node, in `%APPDATA%\npm\node_modules`, and via Node-driven `npm root -g`. `runtime_status` also reports `node`, `npm` and bundled `host` presence so missing runtime components are distinguishable from missing app resources.
- `app_update_check(route, online)` reads the fixed public GitHub Releases endpoint `repos/m4rr5er/APIX/releases/latest` with bounded JSON, rejects drafts/prereleases, compares semver and validates release/download URLs. `app_version` exposes `0.1.0` from the native manifest; `app_open_release` opens only validated GitHub release URLs after explicit user action. No automatic download, install or restart is performed.

## Hard rules

- NEVER invent a second config format — pi's files are the single truth; unknown fields round-trip verbatim
- atomic writes for all pi file mutations (write tmp + rename)
- no decorative UI: every control must map to a persisted field
- qoder international only (no cn region UI)
