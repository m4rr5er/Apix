import type { BoardPlan } from "./policy";

type WaitingStep = { id: string; employee: string; kind: "main" | "quick"; title: string; order: number };
type DeviceQueue = { key: string; owner: string | null; held: boolean; occupied: boolean; waiting: WaitingStep[] };

// Never infer a lease or dispatch order from the order of the plan cards.
export function resourceQueues(plans: BoardPlan[]) {
	const groups = new Map<string, DeviceQueue>();
	for (const p of plans) {
		const device = p.plan.execution?.device;
		if (!device || !["active", "paused"].includes(p.state)) continue;
		const key = device.toLowerCase();
		const group: DeviceQueue = groups.get(key) ?? { key, owner: null, held: false, occupied: false, waiting: [] };
		group.owner = p.device_owner ?? group.owner;
		group.held ||= !!p.device_held;
		group.occupied ||= !!p.device_waiting;
		if (p.state === "active")
			p.turns.forEach((turn, i) => {
				const order = p.device_order?.[i];
				if (turn?.status !== "queued" || order == null || !p.plan.nodes[i]) return;
				group.waiting.push({ id: turn.id, employee: turn.employee_id, kind: p.plan.kind, title: p.plan.nodes[i].title, order });
			});
		groups.set(key, group);
	}
	return [...groups.values()].filter((g) => g.owner || g.waiting.length).map((g) => ({ ...g, waiting: g.waiting.sort((a, b) => a.order - b.order) }));
}
