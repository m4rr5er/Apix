import type { ModelItem, ProviderCompat, ProviderConfig, ProviderInfo, ProviderSaveInput } from "../../../bridge";
import { deriveProviderCompat, looksDeepSeekBacked } from "./modelSpecAutoFill";
import { getHeaderValue, pruneModelOverrides } from "./providerHeaders";

/** Editor draft — the UI-owned staging shape before one atomic provider_save call. */
export type ProviderEditorDraft = {
  name: string;
  baseUrl: string;
  api: string;
  apiKey: string;
  userAgent: string;
  compat: {
    supportsDeveloperRole: boolean;
    supportsReasoningEffort: boolean;
    requiresReasoningContentOnAssistantMessages?: boolean;
    supportsStrictMode?: boolean;
  };
  models: ModelItem[];
  modelOverrides?: Record<string, Record<string, unknown>>;
  hiddenModelIds?: string[];
};

export type ProviderDraftSecrets = {
  /** Edit mode: false means the write-only key field was never touched and must be omitted. */
  apiKeyTouched: boolean;
  /** Edit mode: false means omit userAgent so an existing backend-side value survives. */
  userAgentTouched: boolean;
};

/** Tri-state default for reasoning_content replay: explicit file value wins; DeepSeek-looking drafts preselect true. */
export function resolveInitialReasoningContentReplay(initial: { name: string; baseUrl?: string; models?: ModelItem[]; compat?: ProviderCompat } | undefined): boolean | undefined {
  const saved = initial?.compat?.requiresReasoningContentOnAssistantMessages;
  if (saved !== undefined) return saved;
  if (!initial) return undefined;
  return looksDeepSeekBacked({ models: initial.models ?? [], baseUrl: initial.baseUrl }, initial.name) ? true : undefined;
}

/** Snapshot UA in either canonical v2 shape (`userAgent`) or legacy pi headers. */
export function readProviderUserAgent(provider: ProviderInfo | undefined): string {
  if (!provider) return "";
  if (typeof provider.userAgent === "string") return provider.userAgent;
  return getHeaderValue(provider.headers, "User-Agent");
}

function providerConfigForCompat(draft: ProviderEditorDraft, original?: ProviderInfo): ProviderConfig {
  return {
    ...(original ?? {}),
    baseUrl: draft.baseUrl.trim() || undefined,
    models: draft.models,
    compat: {
      ...(original?.compat ?? {}),
      supportsDeveloperRole: draft.compat.supportsDeveloperRole,
      supportsReasoningEffort: draft.compat.supportsReasoningEffort,
      ...(draft.compat.requiresReasoningContentOnAssistantMessages !== undefined
        ? { requiresReasoningContentOnAssistantMessages: draft.compat.requiresReasoningContentOnAssistantMessages }
        : {}),
      ...(draft.compat.supportsStrictMode !== undefined ? { supportsStrictMode: draft.compat.supportsStrictMode } : {}),
    },
  };
}

/**
 * Draft → provider_save input. Unknown top-level fields present in the snapshot
 * are preserved verbatim; form-owned fields are overwritten or removed.
 * Write-only secrets are included only when touched (or when adding).
 */
export function buildProviderSaveInput(draft: ProviderEditorDraft, secrets: ProviderDraftSecrets, original?: ProviderInfo): ProviderSaveInput {
  const input: ProviderSaveInput = {
    ...(original ?? {}),
    originalName: original?.name ?? null,
    name: draft.name.trim(),
    models: draft.models,
  };
  delete input.hasKey;
  delete input.apiKey;
  // userAgent is tri-state at the backend: absent means preserve. The snapshot
  // object carries the current value for prefill, so spreading `original` would
  // accidentally turn every untouched edit into an explicit rewrite without this.
  delete input.userAgent;

  if (draft.baseUrl.trim()) input.baseUrl = draft.baseUrl.trim();
  else delete input.baseUrl;
  if (draft.api) input.api = draft.api;
  else delete input.api;

  if (secrets.apiKeyTouched || !original) {
    const key = draft.apiKey.trim();
    if (key) input.apiKey = key;
    else if (secrets.apiKeyTouched) input.apiKey = "";
  }
  if (secrets.userAgentTouched || (!original && draft.userAgent.trim())) {
    input.userAgent = draft.userAgent.trim();
  } else if (!original) {
    delete input.userAgent;
  }

  if (draft.modelOverrides !== undefined) {
    const pruned = pruneModelOverrides(
      draft.modelOverrides,
      draft.models.map((model) => model.id),
    );
    // modelOverrides is form-owned in the editor: send the complete desired map.
    // `{}` is meaningful — the backend treats an explicit empty object as clear,
    // while omitting the key would preserve orphaned overrides for deleted models.
    input.modelOverrides = pruned ?? {};
  }

  const compat = deriveProviderCompat(providerConfigForCompat(draft, original), draft.name.trim());
  // strict is deliberately tri-state: undefined means pi's protocol default, not a persisted false.
  if (draft.compat.supportsStrictMode === undefined) delete compat.supportsStrictMode;
  else compat.supportsStrictMode = draft.compat.supportsStrictMode;
  input.compat = compat;
  return input;
}
