import type { ArsenalSkill } from "../bridge";
import type { Service, Report } from "./api";

export const categories = ["办公", "设计", "数据", "写作", "开发", "研究"];
export const tones = ["amber", "iris", "jade", "rose", "slate", "blue"];
const patterns = [
	/ppt|sheet|meeting|办公|报告|周报|会议|pdf|docx/i,
	/design|diagram|frontend|image|画图|设计|生图/i,
	/sql|data|csv|数据|分析/i,
	/writing|translate|article|翻译|文案|写作/i,
	/code|test|engine|debug|develop|代码|调试|开发/i,
	/search|research|调研|搜索/i,
];
export function classify(skill: ArsenalSkill) {
	const found = patterns.findIndex((p) => p.test(skill.dirName + " " + skill.description));
	return skill.builtin && found < 0 ? 4 : Math.max(found, 0);
}
export function includes(text: string[], q: string) {
	return text.join(" ").toLowerCase().includes(q.trim().toLowerCase());
}
export function toggle(values: string[], id: string) {
	return values.includes(id) ? values.filter((i) => i !== id) : [...values, id];
}
export function assigned(s: ArsenalSkill, skills: string[]) {
	return skills.includes(s.dirName) || skills.includes(s.name);
}
/** Source editor preserves custom metadata, instructions and relative asset references verbatim. */
export function parseSkill(source: string) {
	const match = source.replace(/^\uFEFF/, "").match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
	const field = (key: string) =>
		match?.[1]
			.match(new RegExp("^" + key + ":[ \\t]*(.*)$", "m"))?.[1]
			.trim()
			.replace(/^(['"])(.*)\1$/, "$2") || "";
	return { id: field("name"), description: field("description"), body: source.slice(match?.[0].length ?? 0) };
}
export function skillSource(name: string, description: string, trigger: string, body: string) {
	return `---\nname: ${name.trim()}\ndescription: ${JSON.stringify(description.trim())}\n${trigger.trim() ? `when_to_use: ${JSON.stringify(trigger.trim())}\n` : ""}---\n\n${body.trim()}\n`;
}
export function status(s: Service, r?: Report) {
	if (!s.enabled) return "已停用";
	if (!r) return "未检测";
	return r.state === "connected" ? "已连接" : r.state === "needs-auth" ? "需要登录" : "连接异常";
}
export function visibleTools(s: Service, r?: Report) {
	if (!r || !s.enabled || r.state !== "connected") return [];
	const hidden = new Set(r.hidden);
	return r.tools.filter((t) => !hidden.has(t));
}
export function githubLogin(input: string) {
	const name = input.trim().replace(/^@/, "");
	return /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(name) && !name.includes("--") ? name : "";
}
export const platforms = [
	["feishu", "飞书", "企业协作", "blue"],
	["wechat", "企业微信", "企业协作", "jade"],
	["dingtalk", "钉钉", "企业协作", "blue"],
	["telegram", "Telegram", "即时通讯", "blue"],
	["discord", "Discord", "开发社区", "iris"],
	["qq", "QQ 机器人", "即时通讯", "blue"],
	["slack", "Slack", "企业协作", "rose"],
	["github", "GitHub", "开发社区", "slate"],
	["webhook", "Webhook", "自定义", "mint"],
].map(([id, name, category, tone]) => ({ id, name, category, tone }));
export type Platform = (typeof platforms)[number];
export const events: Record<string, string> = { direct: "私聊消息", mention: "群聊 @ 提及", task: "任务完成通知", approval: "审批提醒" };
