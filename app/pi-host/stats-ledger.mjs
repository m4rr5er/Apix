// stats-ledger.mjs — per-session accounting instrumentation, factory-injected
// into every spawn alongside the security gate. passive observer: never
// mutates frames, never blocks the pipeline.
//
// composition bookkeeping — pi does not expose the system/tools/conversation
// split, and this fork's provider layer never emits before_provider_request
// for extension-registered providers (qoder among them), so payload snooping
// is dead. instead:
//
//   system       — estimated from ctx.getSystemPrompt(), memoized (static per session)
//   conversation — INCREMENTAL character accounting: each message_end appends
//                  only the new message's text, O(1) per message. full history
//                  scans would cost ~1s per turn on 95MB sessions and freeze
//                  every session sharing this host process — unacceptable.
//   tools        — residual: contextUsage.tokens − system − conversation,
//                  anchored to pi's TRUE total so estimation error lands here
//                  and the sum is always exact.
//
//   compaction heuristic: when tokens drop sharply turn-over-turn, history was
//   compacted — rescale the conversation accumulator by the same ratio instead
//   of letting stale counts inflate the leg forever.
//
// token estimation heuristic — ascii ≈ 4 chars/tok, non-ascii (CJK) ≈ 1.2.
// consistent across legs so ratios stay meaningful.

function estimateFromCounts(ascii, nonAscii) {
  return Math.ceil(ascii / 4 + nonAscii / 1.2);
}

function countText(text) {
  let ascii = 0;
  let nonAscii = 0;
  if (typeof text === "string") {
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) < 128) ascii++;
      else nonAscii++;
    }
  }
  return { ascii, nonAscii };
}

function textOfContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && typeof part.text === "string") return part.text;
        return "";
      })
      .join("\n");
  }
  return "";
}

export function makeStatsLedgerFactory({ onComposition }) {
  return function statsLedger(pi) {
    // per-session closure state — the factory is instantiated per spawn, so
    // no cross-session keying is needed anywhere below.
    let convoAscii = 0;
    let convoNonAscii = 0;
    let systemTokens = null;
    let prevContextTokens = null;

    pi.on("message_end", async (event) => {
      try {
        const msg = event?.message;
        if (!msg || typeof msg !== "object") return undefined;
        const { ascii, nonAscii } = countText(textOfContent(msg.content));
        convoAscii += ascii;
        convoNonAscii += nonAscii;
      } catch {
        /* passive observer */
      }
      return undefined;
    });

    pi.on("turn_end", async (_event, ctx) => {
      try {
        const usage = ctx?.getContextUsage?.();
        const total = usage && typeof usage.tokens === "number" ? usage.tokens : null;

        // memoize the system leg — the prompt is static for the session's life
        if (systemTokens === null) {
          let sysText = "";
          try {
            sysText = typeof ctx?.getSystemPrompt === "function" ? String(ctx.getSystemPrompt() ?? "") : "";
          } catch {
            sysText = "";
          }
          const c = countText(sysText);
          systemTokens = estimateFromCounts(c.ascii, c.nonAscii);
        }

        // compaction heuristic: sharp token drop means history was compacted —
        // rescale the accumulator by the same ratio (approximation, but keeps
        // the leg honest instead of permanently inflated)
        if (total !== null && prevContextTokens !== null && total < prevContextTokens * 0.55) {
          const ratio = prevContextTokens > 0 ? total / prevContextTokens : 1;
          convoAscii = Math.round(convoAscii * ratio);
          convoNonAscii = Math.round(convoNonAscii * ratio);
        }
        if (total !== null) prevContextTokens = total;

        const convo = estimateFromCounts(convoAscii, convoNonAscii);
        const tools = total !== null ? Math.max(total - systemTokens - convo, 0) : 0;

        onComposition?.({
          system: systemTokens,
          tools,
          conversation: convo,
          at: Date.now(),
        });
      } catch (e) {
      }
      return undefined;
    });
  };
}
