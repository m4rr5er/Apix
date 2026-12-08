import type { TimelineEntry } from "../atoms";
import type { PiHostEvent } from "../bridge";

export type SessionEvent = NonNullable<PiHostEvent["payload"]>;
export type AssistantRows = { thinkingKey: number; textKey: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function lastIndex<T>(entries: T[], match: (entry: T) => boolean): number {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (match(entries[i])) return i;
  }
  return -1;
}

function setRow(entries: TimelineEntry[], index: number, row: TimelineEntry): TimelineEntry[] {
  if (index < 0) return [...entries, row];
  const next = entries.slice();
  next[index] = row;
  return next;
}

function readParts(content: unknown, type: string, field: string): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (!isRecord(part) || part.type !== type) continue;
    const text = stringValue(part[field]) ?? (type === "thinking" ? stringValue(part.text) : undefined);
    if (text) parts.push(text);
  }
  return parts.join("\n");
}

export function assistantMessage(event: SessionEvent): Record<string, unknown> | undefined {
  const update = record(event.assistantMessageEvent);
  const message = record(event.message) ?? record(update?.partial);
  return message?.role === "assistant" ? message : undefined;
}

/** One pair of row keys per assistant message, so end snapshots reconcile instead of duplicating rows. */
export function applyAssistantFrame(entries: TimelineEntry[], rows: AssistantRows, event: SessionEvent, now: number): TimelineEntry[] {
  const message = assistantMessage(event);
  if (!message) return entries;
  const update = record(event.assistantMessageEvent);
  const kind = stringValue(update?.type);
  const delta = stringValue(update?.delta);
  const endContent = stringValue(update?.content);
  const complete = event.type === "message_end" || event.type === "turn_end";
  const content = Array.isArray(message.content) ? message.content : record(update?.partial)?.content;
  const text = readParts(content, "text", "text");
  const thinking = readParts(content, "thinking", "thinking");

  let next = entries;
  const thinkIndex = lastIndex(next, (row) => row.key === rows.thinkingKey);
  const priorThink = next[thinkIndex];
  const thinkText = thinking || (kind === "thinking_delta" && delta ? (priorThink?.text ?? "") + delta : "")
    || (kind === "thinking_end" ? endContent : undefined) || priorThink?.text || "";
  // Pi emits thinking_start with an empty block. Start the row and its clock
  // on that frame, not after the provider sends the first visible token.
  // Materialize the live row at assistant message_start, not at the first
  // provider-specific thinking delta. Real pi streams can sit in the assistant
  // preflight for seconds before thinking_start; if that nested frame is late,
  // missing, or buried under a delta burst, the operator must still see the
  // in-progress row immediately. text_start cancels the placeholder below.
  // streaming persists for the whole assistant message once started, not just
  // while thinking-kind frames arrive: providers can finish the thinking burst
  // and stream text for many more seconds, and dropping the live clock at that
  // boundary made the row visibly vanish mid-turn. the clock stops at the
  // completing frame, which is exactly "思考了 Xs".
  const thinkingNow = !complete && (event.type === "message_start" || kind === "thinking_start" || kind === "thinking_delta"
    || (priorThink?.streaming ?? false)
    || (!kind && Boolean(thinkText) && !text && (priorThink?.streaming ?? true)));
  if (thinkingNow || thinkText.trim()) {
    const thinkStartMs = thinkingNow ? priorThink?.thinkStartMs ?? now : undefined;
    const elapsed = !thinkingNow && priorThink?.thinkStartMs !== undefined ? now - priorThink.thinkStartMs : 0;
    const thinkMs = elapsed ? (priorThink?.thinkMs ?? 0) + elapsed : priorThink?.thinkMs;
    if (!priorThink || priorThink.text !== thinkText || priorThink.streaming !== thinkingNow) {
      next = setRow(next, thinkIndex, { key: rows.thinkingKey, role: "thinking", text: thinkText, streaming: thinkingNow, thinkStartMs, thinkMs });
    }
  }
  // no mid-turn deletion: an empty-content end frame (spurious empty assistant
  // messages do occur inside multi-message turns) used to wipe the placeholder
  // row and its clock with it. settleTimelineRun already culls rows that stay
  // empty through the end of the run, so the row simply lives until then.

  const textIndex = lastIndex(next, (row) => row.key === rows.textKey);
  const priorText = next[textIndex];
  const replyText = text || (kind === "text_delta" && delta ? (priorText?.text ?? "") + delta : "")
    || (kind === "text_end" ? endContent : undefined) || priorText?.text;
  if (replyText && (!priorText || priorText.text !== replyText || priorText.streaming !== !complete)) {
    next = setRow(next, textIndex, { key: rows.textKey, role: "assistant", text: replyText, streaming: !complete });
  }
  return next;
}

function summarizeToolArgs(name: string, args: Record<string, unknown>): string {
  const picker = ["bash", "shell", "cmd", "powershell"].includes(name)
    ? args.command
    : ["read", "write", "edit", "ls", "glob", "grep"].includes(name) ? (args.path ?? args.file_path) : undefined;
  const raw = stringValue(picker) ?? Object.values(args).find((value) => typeof value === "string") ?? "";
  const oneLine = raw.replace(/\n/g, " ⏎ ");
  return oneLine.length > 120 ? oneLine.slice(0, 120) + "…" : oneLine;
}

/** Use the tool ID to update the same row through start, output, and completion. */
export function applyToolFrame(entries: TimelineEntry[], key: number, event: SessionEvent, now: number): TimelineEntry[] {
  const id = stringValue(event.toolCallId);
  if (!id) return entries;
  const index = lastIndex(entries, (row) => row.tool?.id === id);
  const existing = entries[index];
  const prior = existing?.tool;
  const ended = event.type === "tool_execution_end";
  if (!ended && prior?.running === false) return entries;
  const name = stringValue(event.toolName) ?? prior?.name ?? "tool";
  const args = record(event.args) ?? prior?.args;
  const result = record(ended ? event.result : event.partialResult);
  const content = result?.content ?? event.content;
  const text = readParts(content, "text", "text");
  const hasImage = ended && Array.isArray(content) && content.some((part) => record(part)?.type === "image");
  return setRow(entries, index, {
    key: existing?.key ?? key,
    role: "tool",
    text: "",
    tool: {
      id, name, args,
      summary: args ? summarizeToolArgs(name, args) : prior?.summary ?? "",
      running: !ended,
      startMs: ended ? undefined : prior?.startMs ?? now,
      duration_ms: typeof event.durationMs === "number" ? event.durationMs
        : ended && prior?.startMs !== undefined ? now - prior.startMs : prior?.duration_ms,
      is_error: ended && event.isError === true,
      result_text: text.length > 4000 ? text.slice(0, 4000) + "…" : text || prior?.result_text,
      has_image: hasImage || prior?.has_image,
    },
  });
}

/** The last message may be a tool result, not the assistant's terminal response. */
export function terminalAssistant(event: SessionEvent): Record<string, unknown> | undefined {
  const messages = event.messages;
  if (!Array.isArray(messages)) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = record(messages[i]);
    if (message?.role === "assistant") return message;
  }
  return undefined;
}

/** At a round-trip boundary the assistant message is definitionally complete:
    no more frames for it can arrive after turn_end/agent_end. End frames that
    carry no message payload are otherwise dropped upstream, which used to leave
    thinking rows frozen in their streaming state for the rest of a long turn.
    Finalize any streaming row of this run regardless of payload presence. */
export function finalizeStreamingRows(entries: TimelineEntry[], firstKey: number, now: number): TimelineEntry[] {
  let touched = false;
  const next = entries.flatMap((entry) => {
    if (entry.key < firstKey) return [entry];
    if (entry.role === "thinking" && entry.streaming) {
      touched = true;
      // empty placeholders never gathered real content — cull them the same
      // way settle does, or long turns would litter vacuous "思考了 0s" rows.
      if (!entry.text.trim()) return [];
      const thinkMs = (entry.thinkMs ?? 0) + (entry.thinkStartMs !== undefined ? now - entry.thinkStartMs : 0);
      return [{ ...entry, streaming: false, thinkMs, thinkStartMs: undefined }];
    }
    // tools provably finish inside their round-trip (tool_execution_end
    // precedes turn_end in the pi event order) — a missing end frame would
    // otherwise pin the row in its running state for the rest of the turn.
    if (entry.tool?.running) {
      touched = true;
      const duration_ms = entry.tool.startMs !== undefined ? now - entry.tool.startMs : entry.tool.duration_ms;
      return [{ ...entry, tool: { ...entry.tool, running: false, startMs: undefined, duration_ms } }];
    }
    if (entry.streaming) {
      touched = true;
      return [{ ...entry, streaming: false }];
    }
    return [entry];
  });
  return touched ? next : entries;
}

/** Settle only rows belonging to this run; a tool-only turn must not re-stamp an older reply. */
export function settleTimelineRun(entries: TimelineEntry[], firstKey: number, now: number, meta?: TimelineEntry["meta"]): TimelineEntry[] {
  const finalIndex = meta ? lastIndex(entries, (row) => row.key >= firstKey && row.role === "assistant") : -1;
  return entries.flatMap((entry, i) => {
    if (entry.key < firstKey) return [entry];
    if (i === finalIndex) return [{ ...entry, streaming: false, meta }];
    if (entry.role === "thinking" && entry.streaming) {
      if (!entry.text.trim()) return [];
      const thinkMs = (entry.thinkMs ?? 0) + (entry.thinkStartMs !== undefined ? now - entry.thinkStartMs : 0);
      return [{ ...entry, streaming: false, thinkMs, thinkStartMs: undefined }];
    }
    if (entry.tool?.running) return [{ ...entry, tool: { ...entry.tool, running: false, startMs: undefined } }];
    if (entry.streaming) return [{ ...entry, streaming: false }];
    return [entry];
  });
}
