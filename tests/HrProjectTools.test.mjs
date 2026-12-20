import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL("../" + rel, import.meta.url), "utf8");
const hrExt = read("app/pi-host/extensions/hr/apix-hr.ts");
const host = read("app/pi-host/host.mjs");
const bridge = read("app/ui/src/bridge.ts");
const context = read("app/ui/src/employeeContext.ts");
const session = read("app/ui/src/pages/SessionDetailPage.tsx");
const ipc = read("app/src-tauri/src/ipc.rs");
const endpoint = read("app/src-tauri/src/core/company/hr_endpoint.rs");

test("HR tool supports creating and updating ordinary employees only", () => {
	assert.match(hrExt, /employeeId: Type\.Optional/);
	assert.match(hrExt, /if \(params\.employeeId\) payload\.employeeId = params\.employeeId/);
	assert.match(hrExt, /已有普通员工的 id/);
	assert.match(endpoint, /if !e\.executor\(\) \{\s*return Err\("Protected employee is read-only"\.into\(\)\);/);
	assert.match(endpoint, /hr_update_receipts/);
});

test("project chats bound to HR inject the HR tool and current roster", () => {
	assert.match(context, /export function isHrBinding/);
	assert.match(context, /【当前员工名册（只读；修改已有普通员工时/);
	assert.match(context, /hire_employee 并传 employeeId/);
	assert.match(session, /freshEmployeeSpawnPrompt\(spawnBinding\)/);
	assert.match(session, /const spawnHrTool = isHrBinding\(spawnBinding\)/);
	assert.match(session, /isHrBinding\(desiredBinding\)/);
	assert.match(bridge, /hrTool: hrTool === true/);
	assert.match(ipc, /hr_tool: Option<bool>/);
	assert.match(host, /function bindHireInstruction/);
	assert.match(host, /!sessionId\.startsWith\("company-"\)/);
});
