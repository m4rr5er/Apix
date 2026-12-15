import { randomUUID } from "node:crypto";

// Each binding belongs to one SDK session object, even across a tab rekey.
export function createSecurityAsks(emit) {
	const pending = new Map();
	function finish(askId, allowed, expired) {
		const ask = pending.get(askId);
		if (!ask) return { answered: false, reason: "unknown or expired askId" };
		pending.delete(askId);
		clearTimeout(ask.timer);
		ask.resolve(allowed === true && !expired);
		if (expired) emit({ event: "security_ask_expired", sessionId: ask.sessionId, askId });
		return { answered: !expired };
	}
	function bind(owner) {
		let stopped = false;
		const expire = () => {
			for (const [id, ask] of pending) if (ask.owner === owner) finish(id, false, true);
		};
		return {
			expire,
			stop() {
				stopped = true;
				expire();
			},
			begin() {
				if (stopped && owner.key.startsWith("company-") && /:(work|vision):/.test(owner.key)) throw Error("Attempt stopped");
				stopped = false;
			},
			isCurrent: () => !stopped,
			ask({ tool, detail, level }) {
				if (stopped) return Promise.resolve(false);
				const askId = randomUUID();
				const sessionId = owner.key;
				return new Promise((resolve) => {
					const timer = setTimeout(() => finish(askId, false, true), 300000);
					pending.set(askId, { owner, sessionId, timer, resolve });
					emit({ event: "security_ask", sessionId, askId, tool, detail, level });
				});
			},
		};
	}
	return { pending, bind, answer: (id, allowed, expired = false) => finish(id, allowed, expired) };
}
