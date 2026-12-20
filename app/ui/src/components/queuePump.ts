// Queue pump — the ONE owner of "release the head of the queue".
//
// The mid-turn queue is per session and lives in an atom, but the drain used to
// run inside the session page's settle handler. Only one SessionDetailPage is
// mounted at a time (SessionsPage renders it for the open session), so a turn
// that finished while the operator was reading another session left its queue
// stranded forever: the settle event was filtered out by sessionId, and nothing
// re-examines an already-settled turn.
//
// The pump therefore listens to the host event stream at module scope, keeps a
// per-session turn state, verifies each boundary against the runtime (the same
// rules the timeline uses) and releases the head of that session's queue.
// If the session is on screen the page claims the release and does it through
// its normal send path (optimistic echo + working latch); otherwise the pump
// sends directly, so delivery never depends on what the operator is looking at.
import { getDefaultStore } from "jotai";
import { messageQueueFamily, openSessionAtom, sessionEmployeeBindings, sessionsAtom, type QueuedMessage } from "../atoms";
import { freshEmployeeSpawnPrompt, isHrBinding } from "../employeeContext";
import { wrapTurnMessage } from "../turnIdentity";
import { bridge, onPiHostEvent } from "../bridge";
import { composeQueueWire } from "./queueWire";
import { releaseQueued } from "./queuePersistence";
import { readModelPref, readThinkingPref } from "./modelPref";
import {
	initialQueueTurnState,
	queueDrainVerdict,
	queueProbeDelay,
	reduceQueueTurn,
	type QueueEvent,
	type QueueTurnState,
} from "./queuePumpRules";

/// Page-side release: adds the optimistic echo and latches the turn.
export type QueueSender = (item: QueuedMessage) => Promise<boolean>;

const senders = new Map<string, QueueSender>();
const tracks = new Map<string, QueueTurnState>();
const timers = new Map<string, number>();
const rechecks = new Map<string, number>();
const draining = new Set<string>();

const RECHECK_MS = 2500;
/// ~5 minutes of "the runtime insists it is busy" — then stop watching. The
/// item stays queued; a later boundary (or opening the session) tries again.
const MAX_RECHECKS = 120;

function trackOf(sessionId: string): QueueTurnState {
	const existing = tracks.get(sessionId);
	if (existing) return existing;
	const fresh = { ...initialQueueTurnState };
	tracks.set(sessionId, fresh);
	return fresh;
}

function clearTimer(sessionId: string): void {
	const timer = timers.get(sessionId);
	if (timer !== undefined) {
		window.clearTimeout(timer);
		timers.delete(sessionId);
	}
	rechecks.delete(sessionId);
}

function armProbe(sessionId: string, delay: number): void {
	clearTimer(sessionId);
	const seqAtArm = trackOf(sessionId).seq;
	timers.set(
		sessionId,
		window.setTimeout(() => {
			timers.delete(sessionId);
			void probe(sessionId, seqAtArm);
		}, delay),
	);
}

async function probe(sessionId: string, seqAtArm: number): Promise<void> {
	// anything arrived after arming: the run is alive, that event re-arms
	if (trackOf(sessionId).seq !== seqAtArm) return;
	// nothing queued → nothing to verify. every session (legacy worker sessions included)
	// hits agent_settled, and an unconditional probe would spend one RPC per
	// turn plus a recheck loop whenever a runtime looks busy for minutes.
	if (getDefaultStore().get(messageQueueFamily(sessionId)).length === 0) return;
	const state = await bridge.piGetState(sessionId).catch(() => null);
	// re-read: reduceQueueTurn replaces the state object on every event, so a
	// captured reference would keep reporting the pre-probe sequence forever
	const track = trackOf(sessionId);
	if (track.seq !== seqAtArm) return;
	const verdict = queueDrainVerdict(track, state);
	if (verdict === "wait") {
		const attempts = (rechecks.get(sessionId) ?? 0) + 1;
		if (attempts > MAX_RECHECKS) return;
		rechecks.set(sessionId, attempts);
		armProbe(sessionId, RECHECK_MS);
		return;
	}
	if (verdict === "stop") return;
	// the page on screen releases through its own settle (echo + working latch,
	// and crucially AFTER the timeline has settled that turn). the pump would
	// otherwise race the page here and send while it still owns a live run.
	if (senders.has(sessionId)) return;
	await pump(sessionId);
}

/// Release one item. The pop happens here and nowhere else, so two observers
/// can never pop twice (the old page-side drain and a pump would have).
export async function pump(sessionId: string): Promise<void> {
	if (draining.has(sessionId)) return;
	draining.add(sessionId);
	try {
		const store = getDefaultStore();
		const queueAtom = messageQueueFamily(sessionId);
		const items = store.get(queueAtom);
		if (items.length === 0) return;
		const head = items[0];
		// remove by IDENTITY, not by writing back a snapshot: the operator may
		// reorder or delete while the send is in flight, and a stale slice write
		// would silently undo that edit
		const pop = () => store.set(queueAtom, (prev) => prev.filter((item) => item.id !== head.id));
		const sender = senders.get(sessionId);
        const seq=trackOf(sessionId).seq;
        const released=await releaseQueued(sessionId,head.id,async()=>{
          if(store.get(queueAtom)[0]?.id!==head.id||trackOf(sessionId).seq!==seq)return false;
          if(senders.get(sessionId)!==sender)return false;
          return sender ? sender(head) : sendDirect(sessionId,head);
        },pop);
		if (released) {
			// a release is an event: any probe armed for this boundary must not fire
			// again and pop the NEXT item before the new turn announces itself
			const track = trackOf(sessionId);
			tracks.set(sessionId, { ...track, seq: track.seq + 1 });
		}
	} finally {
		draining.delete(sessionId);
	}
}

/// A session on screen hands its queued messages to its own send path so the
/// operator sees the echo and the working latch. Returns the unregister hook.
export function registerQueueSender(sessionId: string, sender: QueueSender): () => void {
	senders.set(sessionId, sender);
	return () => {
		if (senders.get(sessionId) === sender) senders.delete(sessionId);
	};
}

/// Try to release right now — used when a session becomes visible again (its
/// queue may have been stranded by an earlier foreign turn end) and after the
/// operator reorders or removes items.
export async function kickQueue(sessionId: string): Promise<void> {
	const state = await bridge.piGetState(sessionId).catch(() => null);
	if (!state) return;
	if (queueDrainVerdict(trackOf(sessionId), state) === "drain") await pump(sessionId);
}

/// Background send for a session nobody is looking at. Mirrors the page's send:
/// same wire composition, same model preference, same respawn-on-unknown-session
/// recovery — the prompt must be identical to what the composer would have sent.
async function sendDirect(sessionId: string, item: QueuedMessage): Promise<boolean> {
	const text = composeQueueWire(item.text, item.pastes ?? []);
	const images = item.images.map((img) => ({ data: img.data, mimeType: img.mimeType }));
	const binding = sessionEmployeeBindings.get(sessionId);
	const identityPrompt = await freshEmployeeSpawnPrompt(binding);
	const wireText = wrapTurnMessage(identityPrompt, text);
	try {
        return (await bridge.piPrompt(sessionId, wireText, images))?.accepted===true;
    } catch (error) {
        if (String(error)!=="unknown session: "+sessionId) {
			console.warn("[queue] background drain failed:", String(error));
			return false;
		}
	}
	// the runtime was recycled (idle timeout / host restart) — respawn from the
	// session file so the conversation continues with its memory intact
	const store = getDefaultStore();
	const active = store.get(openSessionAtom);
	const meta = store.get(sessionsAtom).find((candidate) => candidate.id === sessionId) ?? (active && active.id === sessionId ? active : undefined);
	if (!meta) return false;
	try {
		// the persona is spawn-time payload: dropping it here would silently turn
		// a forged identity into a generic assistant for the rest of the session
		await bridge.piSpawnSession(sessionId, meta.cwd, meta.path || undefined, readModelPref() || undefined, identityPrompt || undefined, readThinkingPref() || undefined, isHrBinding(binding));
        return (await bridge.piPrompt(sessionId, wireText, images))?.accepted===true;
    } catch (error) {
        console.warn("[queue] background drain respawn failed:", String(error));
		return false;
	}
}

let listening = false;

/// Module-scope subscription (no React lifecycle): the queue must survive page
/// switches, which is precisely what used to break it.
export function startQueuePump(): void {
	if (listening) return;
	listening = true;
	onPiHostEvent((event) => {
		const sessionId = event.sessionId;
		const payload = event.payload;
		// Employee turns have a separate durable dispatcher and no ordinary outbox.
        if (!sessionId || !payload || sessionId.startsWith("company-")) return;
		const type = payload.type;
		// every other event still counts as "the run is alive" (noise), which is
		// what makes an in-flight probe void
		let action: QueueEvent = { kind: "noise" };
		switch (type) {
			case "agent_start":
			case "turn_start":
				action = { kind: "start" };
				break;
			case "queue_update": {
				const followUp = Array.isArray(payload.followUp) ? payload.followUp.length : 0;
				const steering = Array.isArray(payload.steering) ? payload.steering.length : 0;
				action = { kind: "queue", queued: followUp + steering };
				break;
			}
			case "compaction_start":
				action = { kind: "compacting", active: true };
				break;
			case "compaction_end":
				action = { kind: "compacting", active: false };
				break;
			case "agent_end":
				action = {
					kind: "agent_end",
					stopReason: lastStopReason(payload),
					willRetry: payload.willRetry === true,
				};
				break;
			case "agent_settled":
				action = { kind: "settled", aborted: payload.aborted === true };
				break;
			case "send_status":
				if (payload.phase === "failed") action = { kind: "send_failed" };
				break;
			default:
				break;
		}
		const next = reduceQueueTurn(trackOf(sessionId), action);
		tracks.set(sessionId, next);
		const delay = queueProbeDelay(action);
		if (delay === null) {
			// a start / retry / queue change invalidates any armed probe
			if (action.kind === "start" || action.kind === "queue" || action.kind === "compacting" || action.kind === "send_failed") clearTimer(sessionId);
			return;
		}
		armProbe(sessionId, delay);
	});
}

/// agent_end carries the run's messages — the last assistant's stopReason is the
/// only honest "did this turn fail" signal the pump can see.
function lastStopReason(payload: { [k: string]: unknown }): string | undefined {
	const messages = payload.messages;
	if (!Array.isArray(messages)) return undefined;
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (!message || typeof message !== "object") continue;
		const record = message as { role?: unknown; stopReason?: unknown };
		if (record.role !== "assistant") continue;
		return typeof record.stopReason === "string" ? record.stopReason : undefined;
	}
	return undefined;
}
