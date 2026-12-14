// Queue pump rules — when a queued message may be released.
//
// Kept pure and separate from the transport so the whole decision is testable:
// the queue used to drain from inside the session page's settle handler, which
// meant a turn that finished while the operator was looking at another session
// released nothing — the strip sat there forever (operator report 2026-12:
// "任务完成后没有自动插入队列里面的任务… 不知道是不是切换了会话的原因").
import { maySettle, type RuntimeState } from "../pages/sessionDetailEvents";

export interface QueueTurnState {
	/// monotonic count of host events for this session — a probe armed at seq N
	/// is void the moment anything arrives, exactly like the timeline's probe
	seq: number;
	/// a run is in flight (agent_start … agent_settled)
	busy: boolean;
	/// pi is compacting: minutes of legitimate silence, never a turn end
	compacting: boolean;
	/// pi's own queued followUp/steering count (goal mode, compaction recovery)
	queued: number;
	stopReason?: string;
	/// the send-retry loop declared this turn dead — never auto-release under it
	failed: boolean;
}

export const initialQueueTurnState: QueueTurnState = {
	seq: 0,
	busy: false,
	compacting: false,
	queued: 0,
	failed: false,
};

export type QueueEvent =
	| { kind: "start" }
	| { kind: "queue"; queued: number }
	| { kind: "compacting"; active: boolean }
	| { kind: "agent_end"; stopReason?: string; willRetry: boolean }
	| { kind: "settled"; aborted: boolean }
	| { kind: "send_failed" }
	| { kind: "noise" };

/// Fold one host event into the tracked state. `seq` always advances: it is the
/// "did anything move while the probe was in flight" witness.
export function reduceQueueTurn(state: QueueTurnState, event: QueueEvent): QueueTurnState {
	const next: QueueTurnState = { ...state, seq: state.seq + 1 };
	switch (event.kind) {
		case "start":
			// a new run discards the previous verdict: a stale "aborted"/"error"
			// would otherwise veto the drain of every later turn in this session
			return { ...next, busy: true, failed: false, stopReason: undefined };
		case "queue":
			return { ...next, queued: Math.max(0, event.queued) };
		case "compacting":
			return { ...next, compacting: event.active };
		case "agent_end":
			return { ...next, stopReason: event.stopReason ?? next.stopReason };
		case "settled":
			return { ...next, busy: false, stopReason: event.aborted ? "aborted" : next.stopReason };
		case "send_failed":
			return { ...next, failed: true };
		default:
			return next;
	}
}

/// Delay before verifying a boundary, or null when this event cannot be a turn
/// end at all (a start, queue churn, a retry in flight).
export function queueProbeDelay(event: QueueEvent, settleMs = 1200, idleMs = 8000): number | null {
	switch (event.kind) {
		case "settled":
			return event.aborted ? null : settleMs;
		case "agent_end":
			// pi announced a retry: the turn is provably not finished, and a probe
			// between attempts would settle falsely
			return event.willRetry ? null : idleMs;
		default:
			return null;
	}
}

/// The decision the probe makes once the runtime has been asked.
export function queueDrainVerdict(state: QueueTurnState, runtime: RuntimeState | null): "drain" | "wait" | "stop" {
	// runtime unreadable — never invent an ending
	if (!runtime) return "wait";
	const settled = maySettle({ state: runtime, queued: state.queued, compacting: state.compacting });
	if (!settled) return "wait";
	// a clean end is the contract: after an abort or a model error the queued
	// words no longer mean what they meant when they were written, so the strip
	// stays put until the operator decides (same rule the timeline already had)
	if (state.failed) return "stop";
	if (state.stopReason === "aborted" || state.stopReason === "error") return "stop";
	return "drain";
}
