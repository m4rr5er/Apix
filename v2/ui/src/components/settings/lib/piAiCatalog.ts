// pi-ai catalog — browser-side read of the same generated artifact v1 uses.
// The JSON is imported as raw text (not as a typed JSON module) so TypeScript
// does not materialize a 1MB literal type; validation happens at runtime.
import catalogRaw from "./pi-ai-catalog.json?raw";
import type { FetchedModel } from "../../../bridge";
import type { ModelSpec } from "./modelSpecs";
import { findModelCapabilityMatch, modelCapabilityMatchToSpec, parseThinkingLevelMap, plausibleContextWindow, plausibleMaxTokens, type ModelCapabilityCandidate, type ModelCapabilityLookupInput } from "./modelCapabilityMatch";

export type PiAiModelType = "chat" | "image" | "classifier";

export type PiAiCatalogEntry = FetchedModel & {
  provider?: string;
  type?: PiAiModelType;
  api?: string;
  baseUrl?: string;
};

export type PiAiCatalogIndex = {
  entries: readonly PiAiCatalogEntry[];
};

export function piAiCatalogEntryType(entry: Pick<PiAiCatalogEntry, "type">): PiAiModelType {
  return entry.type === "image" || entry.type === "classifier" ? entry.type : "chat";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function catalogEntryFromArtifact(model: Record<string, unknown>): PiAiCatalogEntry | undefined {
  const id = nonEmptyString(model.id)?.trim();
  if (!id) return undefined;
  const name = nonEmptyString(model.name);
  const provider = nonEmptyString(model.provider);
  const contextWindow = positiveInt(model.contextWindow);
  const maxTokens = positiveInt(model.maxTokens);
  const reasoning = typeof model.reasoning === "boolean" ? model.reasoning : undefined;
  const input = Array.isArray(model.input) ? model.input.filter((item): item is string => typeof item === "string") : undefined;
  const thinkingLevelMap = parseThinkingLevelMap(model.thinkingLevelMap);
  const api = nonEmptyString(model.api);
  const baseUrl = nonEmptyString(model.baseUrl);
  const type = model.type === "image" || model.type === "classifier" ? model.type : model.type === "chat" ? "chat" : undefined;
  return {
    id,
    ...(name ? { name } : {}),
    ...(provider ? { provider } : {}),
    ...(type ? { type } : {}),
    ...(contextWindow != null ? { contextWindow } : {}),
    ...(maxTokens != null ? { maxTokens } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(input && input.length > 0 ? { input } : {}),
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
    ...(api ? { api } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  };
}

function parseCatalog(raw: string): PiAiCatalogEntry[] {
  try {
    const artifact: unknown = JSON.parse(raw);
    if (!isRecord(artifact) || artifact.schemaVersion !== 2 || !Array.isArray(artifact.entries)) return [];
    return artifact.entries.flatMap((value) => {
      if (!isRecord(value)) return [];
      const entry = catalogEntryFromArtifact(value);
      return entry ? [entry] : [];
    });
  } catch {
    return [];
  }
}

let cachedEntries: readonly PiAiCatalogEntry[] | undefined;

export function getPiAiCatalogEntries(): readonly PiAiCatalogEntry[] {
  cachedEntries ??= parseCatalog(catalogRaw);
  return cachedEntries;
}

function asInput(values: readonly string[] | undefined): Array<"text" | "image"> | undefined {
  if (!values) return undefined;
  const input = values.filter((value): value is "text" | "image" => value === "text" || value === "image");
  return input.length > 0 ? input : undefined;
}

function piAiCandidates(entries: readonly PiAiCatalogEntry[]): ModelCapabilityCandidate[] {
  return entries.flatMap((entry) => {
    if (piAiCatalogEntryType(entry) !== "chat") return [];
    const provider = entry.provider?.trim();
    if (!provider || !entry.id.trim()) return [];
    const contextWindow = plausibleContextWindow(entry.contextWindow);
    const maxTokens = plausibleMaxTokens(entry.maxTokens, contextWindow);
    const input = asInput(entry.input);
    return [
      {
        source: "pi-ai" as const,
        provider,
        id: entry.id,
        ...(entry.name ? { name: entry.name } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(maxTokens !== undefined ? { maxTokens } : {}),
        ...(entry.reasoning !== undefined ? { reasoning: entry.reasoning } : {}),
        ...(input ? { input } : {}),
        ...(entry.thinkingLevelMap ? { thinkingLevelMap: { ...entry.thinkingLevelMap } } : {}),
      },
    ];
  });
}

let cachedCandidates: readonly ModelCapabilityCandidate[] | undefined;

/** Resolve a model spec from the bundled official pi-ai catalog (v1 parity). */
export function resolveModelSpecFromCatalog(input: ModelCapabilityLookupInput): ModelSpec | null {
  cachedCandidates ??= piAiCandidates(getPiAiCatalogEntries());
  const match = findModelCapabilityMatch(input, cachedCandidates);
  return match ? modelCapabilityMatchToSpec(match) : null;
}
