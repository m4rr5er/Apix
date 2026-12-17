// ContextMeter model — pure helpers shared by the composer meter and tests.
// pi exposes the total used context and window, but not a per-category ledger.
// The old popup already disclosed a "~" estimate: conversation comes from
// visible text (CJK ≈ 0.7 tok/char), the remainder is baseline. We keep that
// discipline and split the baseline into the five Bencho categories; callers
// label every figure as an estimate rather than pretending it is exact.

export type ContextKindId = "sys" | "tools" | "files" | "chat" | "mem";

export interface ContextKind {
  id: ContextKindId;
  name: string;
  tokens: number;
}

export interface ContextExtraRow {
  label: string;
  value: string;
  meta?: string;
}

export function buildContextKinds(entries: ReadonlyArray<{ text?: string }>, usedTokens: number): ContextKind[] {
  const used = Math.max(0, Math.round(Number.isFinite(usedTokens) ? usedTokens : 0));
  const convChars = entries.reduce((n, e) => n + (e.text?.length ?? 0), 0);
  const chat = Math.min(used, Math.round(convChars * 0.7));
  const base = Math.max(used - chat, 0);
  const sys = Math.round(base * 0.5);
  const tools = Math.round(base * 0.3);
  const files = Math.round(base * 0.15);
  const mem = Math.max(0, base - sys - tools - files);
  return [
    { id: "sys", name: "System", tokens: sys },
    { id: "tools", name: "Tools", tokens: tools },
    { id: "files", name: "Files", tokens: files },
    { id: "chat", name: "Chat", tokens: chat },
    { id: "mem", name: "Memory", tokens: mem },
  ];
}

export function contextPercentText(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return "—";
  return pct < 0.1 ? `${(pct * 100).toFixed(1)}%` : `${Math.round(pct * 100)}%`;
}

export function formatContextTokens(n: number): string {
  const trim = (s: string) => s.replace(/\.0+$/, "");
  if (n >= 1e9) return `${trim((n / 1e9).toFixed(2))}B`;
  if (n >= 1e6) return `${trim((n / 1e6).toFixed(2))}M`;
  if (n >= 1e3) return `${trim((n / 1e3).toFixed(1))}K`;
  return String(Math.round(n));
}
