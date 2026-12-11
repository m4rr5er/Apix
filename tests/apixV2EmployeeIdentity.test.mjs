// 身份链路（数字员工）的纯策略回归测试。
//
// 这组断言钉住的是「绑定 → 人格 prompt」的换算规则：身份一旦换算错，
// UI 上完全看不出来（pill 照样显示名字），只有 AI 答得不像那个人时才暴露。
import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const id = loadTsCommonJs("v2/ui/src/employeeIdentity.ts");
const {
	cacheEmployee,
	refreshEmployeeCache,
	employeePersona,
	employeeSpawnPrompt,
	pruneEmployeeBindingsIn,
	cachedEmployeeCount,
	MAX_PERSONA_CHARS,
} = id;

const emp = (over = {}) => ({ id: "e1", name: "逆向分析师", role: "协议逆向", purpose: "负责通信层逆向", system_prompt: "", ...over });

test("人格层：员工写了 system_prompt 就用它，不拼岗位", () => {
	refreshEmployeeCache([emp({ system_prompt: "你只回结论，不复述问题。" })]);
	assert.equal(employeePersona("e1"), "你只回结论，不复述问题。");
});

test("人格层：没写 system_prompt 时用「名字 + 岗位 + 职责」拼一条", () => {
	refreshEmployeeCache([emp()]);
	assert.equal(employeePersona("e1"), "你是「逆向分析师」，岗位：协议逆向。负责通信层逆向");
});

test("人格层：岗位为空时只说名字，不出现空的「岗位：」", () => {
	refreshEmployeeCache([emp({ role: "", purpose: "" })]);
	assert.equal(employeePersona("e1"), "你是「逆向分析师」。");
});

test("人格层：超长设定被截断到上限（不让 spawn payload 无限膨胀）", () => {
	refreshEmployeeCache([emp({ system_prompt: "甲".repeat(MAX_PERSONA_CHARS + 500) })]);
	assert.equal(employeePersona("e1").length, MAX_PERSONA_CHARS);
});

test("缓存未就绪：spawn prompt 兜底成「你是「名字」。」，绝不静默变通用助手", () => {
	refreshEmployeeCache([]);
	assert.equal(employeeSpawnPrompt({ employeeId: "e-missing", name: "指纹分析师" }), "你是「指纹分析师」。");
});

test("没有绑定时 spawn prompt 为空（不注入任何身份）", () => {
	refreshEmployeeCache([emp()]);
	assert.equal(employeeSpawnPrompt(undefined), "");
});

test("缓存重建：员工被删除后，旧人格不再被取到", () => {
	refreshEmployeeCache([emp({ system_prompt: "旧人格" })]);
	assert.equal(employeePersona("e1"), "旧人格");
	refreshEmployeeCache([emp({ id: "e2", name: "新人", system_prompt: "新人格" })]);
	assert.equal(employeePersona("e1"), "");
	assert.equal(cachedEmployeeCount(), 1);
});

test("缓存写入：缺字段/空 id 不抛异常，也不会造出空人格条目", () => {
	assert.doesNotThrow(() => cacheEmployee(null));
	assert.doesNotThrow(() => cacheEmployee({ id: "" }));
	assert.doesNotThrow(() => cacheEmployee({ id: "e9" }));
	assert.equal(employeePersona("e9"), "你是「」。");
});

test("绑定剪枝：删掉指向已不存在员工的绑定，只改传入的 Map", () => {
	const bindings = new Map([
		["s1", { employeeId: "e1", name: "逆向分析师" }],
		["s2", { employeeId: "gone", name: "已离职" }],
		["s3", { employeeId: "", name: "" }],
	]);
	const dropped = pruneEmployeeBindingsIn(bindings, ["e1"]);
	assert.equal(dropped, 2);
	assert.deepEqual([...bindings.keys()], ["s1"]);
});

test("绑定剪枝：名单全在时一个都不动（幂等）", () => {
	const bindings = new Map([["s1", { employeeId: "e1", name: "逆向分析师" }]]);
	assert.equal(pruneEmployeeBindingsIn(bindings, ["e1", "e2"]), 0);
	assert.equal(bindings.size, 1);
});
