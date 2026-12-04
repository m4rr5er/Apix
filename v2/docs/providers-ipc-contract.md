# Apix v2 Model Providers — IPC Contract (AUTHORITATIVE)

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
   - pi location: `v2/src-tauri/src/core/pihost/locate.rs` `locate_pi()` yields node_exe + sdk_entry
6. `qoder_status() -> { configured: bool, models: FetchedModel[] }`
   - configured = auth.json has `qoder` key; models from fresh `--list-models` run when configured (reuse setup parsing)

## Frontend surface (v2/ui/src/)

- `bridge.ts` additions mirroring the above (invoke wrappers + TS types)
- SettingsModal new tab `模型`/`Models` — position between 外观 and 快捷键
- FULL v1 feature-parity port. Reference implementations (READ THEM):
  - `src/renderer/src/config/AddProviderDialog.tsx` (add/edit wizard, fetch models, batch select)
  - `src/renderer/src/config/ProviderConnectionForm.tsx`, `ModelsTable.tsx`, `FetchedModelCombobox.tsx`
  - `src/renderer/src/config/addProviderDraft.ts`, `modelsUtils.ts`, `modelBatchSelection.ts`, `hiddenModels.ts`, `providerHeaders.ts`
  - `src/renderer/src/utils/modelSpecAutoFill.ts` (adaptive templates)
  - `src/shared/modelThinkingLevels.ts`, `src/shared/types/modelSpecs.ts`
  - `src/renderer/src/components/app/ProviderAuthTable.tsx` (provider list surface in settings)
- v1 uses `desktopApi` (Electron) — REPLACE with v2 bridge invoke wrappers
- v1 `ui-shadcn` components DO NOT exist in v2 — use plain elements matching v2 SettingsModal visual language (READ `v2/ui/src/components/SettingsModal.tsx` FIRST; v2 styling = scoped classes in app.css / component-local styles)
- v1 `t()` i18n — v2 has own `useT` in `v2/ui/src/i18n.ts`; extend zh+en string tables for all new UI strings (Chinese-as-key pattern: Chinese source strings are keys, English table provides overrides)
- hidden models storage: check v1 `hiddenModels.ts` for where v1 persists; if PiDeck-settings-bound, store in v2 settings store (settings_get/set passthrough) under a dedicated key
- per-model thinking-level defaults: same treatment if settings-bound; if pi-file-bound keep in models.json fields

## Hard rules

- NEVER invent a second config format — pi's files are the single truth; unknown fields round-trip verbatim
- atomic writes for all pi file mutations (write tmp + rename)
- no decorative UI: every control must map to a persisted field
- qoder international only (no cn region UI)
