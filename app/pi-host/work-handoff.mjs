// Each attempt owns one handoff. Only an actual terminating tool call may request it.
// Rust persists and checks the work contract before each transition on the existing stdio channel.
export function workHandoff(id, enabled) {
	if (!enabled || !/^company-.+:work:[0-9a-f-]+$/i.test(id)) return null;
	let phase = "available",
		request,
		sdkCompacted = false,
		identity,
		leaf;
	function idle(session) {
		if (session.isIdle !== true || session.isCompacting || session.isRetrying || session.pendingMessageCount > 0)
			throw Error("Attempt still busy");
		if (!session.sessionId || !session.model?.provider || !session.model?.id) throw Error("Missing runtime identity");
		return [session.sessionId, session.model.provider, session.model.id].join("\0");
	}
	const factory = (pi) => {
		pi.registerTool({
			name: "context_budget",
			label: "Context budget",
			description: "Check available context before large work. Do not write shared handoff files.",
			parameters: { type: "object", properties: {}, additionalProperties: false },
			async execute(_id, _args, _signal, _update, ctx) {
				const percent = ctx.getContextUsage()?.percent;
				return {
					content: [{ type: "text", text: Number.isFinite(percent) ? `${Math.round(percent)}% used` : "Usage unknown" }],
					details: {},
				};
			},
		});
		pi.registerTool({
			name: "work_handoff",
			label: "Request checkpoint",
			description:
				"Only at 80% context usage or above, when work remains. Call alone at a safe boundary with concise verified progress and one pending step. No secrets. Do not use for a finished task. Available once.",
			parameters: {
				type: "object",
				properties: { progress: { type: "string", minLength: 1, maxLength: 1200 }, next: { type: "string", minLength: 1, maxLength: 600 } },
				required: ["progress", "next"],
				additionalProperties: false,
			},
			async execute(call, args, signal, _update, ctx) {
				const percent = ctx.getContextUsage()?.percent;
				if (
					phase !== "available" ||
					!Number.isFinite(percent) ||
					percent < 80 ||
					signal?.aborted ||
					!call ||
					!args.progress.trim() ||
					!args.next.trim()
				)
					throw Error("No safe handoff available");
				request = { call, progress: args.progress, next: args.next };
				phase = "requested";
				return {
					content: [{ type: "text", text: "Checkpoint requested. Wait for the workbench." }],
					details: { requested: true },
					terminate: true,
				};
			},
		});
	};
	return {
		factory,
		observe(event) {
			if (["settled", "compacting", "ready"].includes(phase) &&
				(["agent_settled", "agent_start", "turn_start", "message_start", "tool_execution_start", "auto_retry_start"].includes(event.type) || event.willRetry)) {
				phase = "invalid";
			}
			if (phase === "requested") {
				if (event.type === "compaction_end") {
					if (event.result?.summary?.trim() && !event.aborted && !event.willRetry) sdkCompacted = true;
					else phase = "invalid";
				}
				if (
					event.type === "tool_execution_start" ||
					event.type === "auto_retry_start" ||
					event.willRetry ||
					event.type === "turn_start" ||
					(event.type === "tool_execution_end" && event.isError)
				)
					phase = "invalid";
			}
			if (event.type === "agent_settled" && request) {
				const workRequest = phase === "requested" && event.aborted === false ? request : { invalid: true };
				phase = workRequest === request ? "settled" : "invalid";
				return { ...event, workRequest };
			}
			return event;
		},
		cancel() {
			phase = "cancelled";
		},
		async compact(session, call) {
			if (phase !== "settled" || !request || request.call !== call) throw Error("No matching handoff");
			identity = idle(session);
			phase = "compacting";
			if (!sdkCompacted) {
				const result = await session.compact(
					"Preserve verified results, unresolved actions, original constraints, and exact artifact references. Never replay tool calls.",
				);
				if (!result?.summary?.trim()) throw Error("No compaction result");
			}
			if (phase !== "compacting" || identity !== idle(session)) throw Error("Handoff cancelled or changed");
			leaf = session.sessionManager?.getLeafId?.();
			if (!leaf) throw Error("Missing compaction branch");
			phase = "ready";
			return { call, ready: true };
		},
		consume(session, call) {
			if (phase !== "ready" || request?.call !== call || identity !== idle(session) || leaf !== session.sessionManager?.getLeafId?.()) throw Error("Stale handoff");
			request = null;
			phase = "consumed";
		},
	};
}

// Room employees must never share the ordinary chat extension's root-level handoff files.
export function includeBudgetExtension(sessionId, name) {
	return !(
		(sessionId.startsWith("company-") || sessionId === "apix-hr") &&
		["apix-context-budget.ts", "apix-request-size-recovery.ts"].includes(name)
	);
}
