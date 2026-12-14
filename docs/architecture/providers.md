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
   - upsert into models.json (rename when originalName differs); write apiKey through to auth.json; atomic write (tmp+rename); preserve unknown fields of untouched providers verbatim
3. `provider_delete(name) -> null` — remove from models.json AND auth.json
4. `provider_fetch_models({ baseUrl, apiKey?, api? }) -> FetchedModel[]`
   - `FetchedModel = { id, name?, contextWindow?, maxTokens?, reasoning?, images? }`
   - HTTP GET `{baseUrl}/models` (OpenAI-compatible), `Authorization: Bearer <key>` when present; 20s timeout; parse `data[]` entries
5. `qoder_setup({ pat }) -> { ok, models: FetchedModel[], error? }`
   - FAITHFUL PORT of `src/main/config/qoderProviderSetup.ts` — READ IT FIRST. International only:
     env `QODER_PERSONAL_ACCESS_TOKEN`, region fixed `global`; steps: spawn `node.exe <sdk_entry> --list-models`;
     if no qoder models found AND package not registered in `~/.pi/agent/settings.json` `packages[]` → install
     following v1 exactly; retry list; write auth.json `qoder` entry
   - pi location: `app/src-tauri/src/core/pihost/locate.rs` `locate_pi()` yields node_exe + sdk_entry
6. `qoder_status() -> { configured: bool, models: FetchedModel[] }`
   - configured = auth.json has `qoder` key; models from fresh `--list-models` run when configured (reuse setup parsing)

## Frontend

Use `app/ui/src/bridge.ts` for typed commands and `app/ui/src/components/settings/` for provider drafts. Locale strings live in `app/ui/src/i18n.ts`.

## Hard rules

- NEVER invent a second config format — pi's files are the single truth; unknown fields round-trip verbatim
- atomic writes for all pi file mutations (write tmp + rename)
- no decorative UI: every control must map to a persisted field
- qoder international only (no cn region UI)
