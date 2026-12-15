import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
const { resourceQueues } = loadTsCommonJs("app/ui/src/workbench/resourcePolicy.ts");
function row(id, kind, order, device = "DISPLAY-a") {
	return { plan: { id, kind, execution: { device }, nodes: [{ title: id }] }, state: "active", device_order: [order], turns: [{ id, status: "queued", employee_id: id }] };
}
test("device requests follow native order, not card order or a second UI scheduler", () => {
	const a = row("main", "main", 4),
		b = row("quick", "quick", 2, "display-A");
	a.device_held = true;
	a.device_owner = "chen";
	const groups = resourceQueues([a, b, { ...a, state: "paused" }, { ...b, state: "cancelled" }, row("unranked", "main", null)]);
	assert.equal(groups.length, 1);
	assert.equal(groups[0].owner, "chen");
	assert.equal(groups[0].held, true);
	assert.equal(groups[0].waiting.map((w) => w.id).join(","), "quick,main");
	b.device_order = [8];
	assert.equal(resourceQueues([a, b])[0].waiting[0].id, "main");
});
test("foreign occupancy reveals no owner and queued work never implies a claim", () => {
	const a = row("local", "quick", 0);
	a.device_waiting = true;
	const [g] = resourceQueues([a]);
	assert.equal(g.owner, null);
	assert.equal(g.occupied, true);
	assert.equal(resourceQueues([{ ...a, state: "accepted" }]).length, 0);
	assert.equal(resourceQueues([row("a", "main", 1, "one"), row("b", "quick", 2, "two")]).length, 2);
});
