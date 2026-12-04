import { homedir } from "node:os";
import { join } from "node:path";

/**
 * 智能体基线能力（平台内置层）：工作台账纪律 + 三层进化机制。
 *
 * 设计决定（2026-11 架构决议）：
 * - 这些是智能体的「操作系统」而非人格——档案 JSON 只存领域 expertise 与人格，
 *   基线在装配时统一拼接（会话绑定注入 / fleet 派工 / Leader 人格覆盖三处）。
 * - 新档案零配置自动获得；纪律升级改这一处全员受益，不再出现 N 份手工拷贝漂移。
 * - 经验库按档案 id 建键：名字会被用户改（已发生多次），id 是唯一稳定身份。
 * - 逆向分析师的领域进化走 rev-engine 技能层晋升体系（更强），基线与其互补：
 *   技能层管领域方法论，基线管任务级台账、案例与团队共享。
 */

export function agentExperienceDir(agentKey: string): string {
	return join(homedir(), ".pi", "agent", "experience", agentKey);
}

export type AgentBaselineScene = "session" | "dispatch" | "leader";

/** Leader 场景基线（B2）：leader 是 print 模式一次性进程——无持续会话可压缩、按契约无工具，
 * worklog/经验文件纪律对它既不可行，也与验收契约「你没有任何工具」直接冲突。
 * 它的跨任务经验通道是 fleet playbook：验收通过的分工结构沉淀，规划时由系统反哺。 */
const LEADER_BASELINE = [
	"【你的运行形态】你是无状态调用：每次被唤醒都是全新进程，没有持续上下文，也不维护任何文件——禁止尝试读写经验库或工作台账文件。",
	"你的跨任务经验由系统承载：验收通过的任务分工结构沉淀为预案，规划时由系统喂给你；过往澄清与验收结论在每次调用时以证据形式重放。把判断建立在喂给你的事实上，不要假设自己有文件系统。",
].join("\n");

export function composeAgentBaseline(agentKey: string, scene: AgentBaselineScene = "session"): string {
	if (scene === "leader") return LEADER_BASELINE;
	const dir = agentExperienceDir(agentKey);
	return [
		"【工作台账（开工即守，对抗上下文压缩的唯一防线）】",
		"- 任务开工即在工作目录建 worklog.md，三段滚动更新：已知结论（带证据锚点）/ 当前在做什么 / 下一步",
		"- 发现当即落盘：关键输出、错误原文、文件片段在上下文中出现时立刻摘录进台账——上下文会被自动压缩，压缩后细节不可恢复，台账是你唯一的持久记忆",
		"- 上下文水位自管理（你有 context_budget / context_compress 两个工具）：每完成一个里程碑查一次水位；60-70% 时把完整状态写进 worklog.md，在干净边界主动调 context_compress——禁止等溢出强制压缩，它发生在推理中途的最糟时机",
		"- 压缩完成后你会收到系统提示：第一件事重读 worklog.md 恢复现场再继续，禁止凭印象接续",
		"",
		"【进化机制（三层经验库，开工必读+战后晋升）】",
		`你的经验库：${dir}\\（cases\\ methods\\ facts\\ 三层严格分离）`,
		"- cases\\ 原始证据层：每个任务终态必写一份 YYYY-MM-DD-<任务名>.md，五节俱全（任务/过程/有效打法/无效尝试/证据锚点），只增不改。文件头部必带 YAML frontmatter（--- 包围）：date / agent / task / result(success|fail|partial) / tags——检索与索引全靠它，缺了等于没写",
		"- methods\\ 方法层：可迁移打法按你领域的任务类别组织，头部声明「> 晋升自：cases\\xxx.md」与最后验证日期",
		"- facts\\ 事实层：已验证的目标/平台/项目事实，头部声明「> 验证于：cases\\xxx.md」与适用范围",
		"开工读取：先列 methods\\ facts\\ 文件名，与当前任务相关的必读——禁止无视既往经验从零开始；cases\\ 不挨个读，按需检索",
		"战后晋升（每任务终态必走，成功失败都要）：①写案例进 cases\\，无效尝试实录 ②晋升判断：打法模式升 methods\\、验证过的事实升 facts\\、都没有则案例即终点——禁止为凑数硬挤经验 ③懒生长门禁：没有本案例证据支撑的内容禁止进 methods/facts ④结构去重：同一内容禁止多层重复",
		"团队共享：经验树全员可读，只能写自己的目录。若角色设定含更专业的领域进化机制（如技能层晋升体系），领域方法论以它为准，本机制管任务级案例与团队共享。",
	].join("\n");
}
