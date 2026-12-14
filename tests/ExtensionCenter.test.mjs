import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const policy = loadTsCommonJs("app/ui/src/extensions/policy.ts");

test("GitHub lookup accepts a public username, not an endpoint, email or access key", () => {
	assert.equal(policy.githubLogin(" @Octo-Cat "), "Octo-Cat");
	assert.equal(policy.githubLogin("x"), "x");
	for (const v of ["", "foo--bar", "user@domain", "https://github.com/octocat", "@@a", "-a", "a-", "a/b", "x".repeat(40), "ghp_fixture"]) assert.equal(policy.githubLogin(v), "");
});

test("creating and importing a skill preserves id, body and trigger", () => {
	const text = policy.skillSource("review", "Review notes", "Writing", "# Review\n\nReview this.");
	const result = policy.parseSkill("\uFEFF" + text.replaceAll("\n", "\r\n"));
	assert.equal(result.id, "review");
	assert.equal(result.description, "Review notes");
	assert.match(result.body, /^\s*# Review/);
	assert.match(text, /when_to_use:\s*"Writing"/);
});

test("a skill without a name never treats the heading as a valid identifier", () => {
	assert.equal(policy.parseSkill("# Something\nname: hidden").id, "");
});

test("assignment resolves legacy name and directory id and does not match prefixes", () => {
	const skill = { name: "UI Design", dirName: "design" };
	assert.equal(policy.assigned(skill, ["UI Design"]), true);
	assert.equal(policy.assigned(skill, ["design"]), true);
	assert.equal(policy.assigned(skill, ["design-pro"]), false);
});

test("a configured service is not reported connected before an actual handshake", () => {
	assert.equal(policy.status({ enabled: true }), "未检测");
	assert.equal(policy.status({ enabled: true }, { state: "needs-auth" }), "需要登录");
	assert.equal(policy.status({ enabled: false }, { state: "connected" }), "已停用");
});

test("hidden tools and offline services do not count toward available tools", () => {
	const report = { state: "connected", tools: ["list", "get"], hidden: ["get"] };
	assert.deepEqual([...policy.visibleTools({ enabled: true }, report)], ["list"]);
	assert.equal(policy.visibleTools({ enabled: false }, report).length, 0);
	assert.equal(policy.visibleTools({ enabled: true }, { ...report, state: "error" }).length, 0);
});
