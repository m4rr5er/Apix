/**
 * PiDeck Context Budget Extension（记忆生命周期自管理）
 *
 * 架构背景（用户决议 2026-10）：pi 自动压缩把旧消息总结成摘要——精确错误输出、
 * 文件内容、命令回显全部压成概述。压缩本身不可避免，真正的问题是：
 *   1. 智能体无法自知水位，只能被动挨打（溢出压缩发生在最糟的时机——推理中途）；
 *   2. 压缩后上下文里没有「你刚被压缩了」这件事，纪律写了「压缩后重读台账」却没有触发器。
 *
 * 本扩展把记忆生命周期交还给智能体自己管理（同 PiDeck 跨会话 handoff 文档同款模式，
 * 粒度下沉到会话内）：
 *   - context_budget 工具：一手水位（pi 自己的账本，不是宿主的估算）；
 *   - context_compress 工具：在干净边界主动压缩，customInstructions 定制摘要必须保留什么；
 *   - session_compact 钩子：任何压缩（主动/阈值/溢出恢复）完成后，机制级注入
 *     「立即重读 worklog.md」steering——纪律的触发器不再依赖自觉。
 *
 * 内部适配器（INTERNAL_BUILT_IN_EXTENSIONS）：记忆生命周期是基础设施不是可选工具，
 * 不上设置页、不参与用户移除列表。无 UI、无网络、无宿主回调——全部数据来自 pi 进程内。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

/** 压缩恢复指令：注入一次，幂等——多段压缩连续发生时每段一条是正确行为不是 bug。 */
const RECOVERY_MESSAGE = [
	"【系统提示】上下文压缩刚刚完成——你早前的推理细节、命令输出原文、文件内容摘录已经丢失。",
	"立即重读 worklog.md 恢复现场（已知结论/当前进度/下一步），确认状态后再继续工作。",
	"若 worklog.md 不存在或明显落后于你的残存记忆，先凭记忆补写再继续——这是最后一次靠记忆的机会。",
].join("\n");

const COMPRESS_SUMMARY_INSTRUCTIONS = [
	"压缩摘要必须保留：",
	"1) 任务目标与当前进度（具体到正在编辑/调试的文件与步骤）；",
	"2) 关键文件路径清单——特别是 worklog.md 与已产出的交付物路径；",
	"3) 已确认的硬性事实（错误结论、验证过的方法、用户明确的约束）；",
	"4) 未完成事项与下一步计划。",
	"摘要末尾必须写明指令：『继续任何工作之前，先重读 worklog.md 恢复细节』。",
].join("\n");

export default function piDeckContextBudget(pi: ExtensionAPI): void {
	// ── 工具一：水位查询（只读）────────────────────────────────────────────
	pi.registerTool({
		name: "context_budget",
		label: "Context Budget",
		description: [
			"Check your context window usage (pi's own accounting: tokens/window/percent).",
			"Call it after completing a milestone or before starting a large subtask.",
			"At 60-70%: write full state into worklog.md, then finish the current unit of work and call context_compress at a clean boundary — do not wait for emergency overflow compression, which hits mid-reasoning at the worst moment.",
		].join(" "),
		promptSnippet: "Check context window usage and decide whether to checkpoint-compress",
		promptGuidelines: [
			"Your context is a cache, files are memory: anything only in the conversation will be lost to compression — write key facts into worklog.md as you go.",
			"Check context_budget after milestones; above 60-70% checkpoint thoroughly and compress proactively at a clean boundary instead of waiting for forced overflow compression.",
		],
		parameters: Type.Object({}),
		async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
			const usage = ctx.getContextUsage();
			if (!usage || usage.tokens == null || usage.percent == null) {
				return {
					content: [
						{
							type: "text" as const,
							text: "水位未知（通常发生在压缩刚完成、尚无新模型响应时）。按保守策略行动：确保 worklog.md 反映当前状态再继续。",
						},
					],
				};
			}
			const pct = Math.round(usage.percent);
			const level =
				pct >= 80
					? "危险——立即把完整状态写进 worklog.md，收尾当前最小工作单元后调用 context_compress；再继续蛮干会在最糟的时机被强制压缩"
					: pct >= 60
						? "警戒——开始为压缩做准备：关键结论/错误原文/文件摘录立即落盘 worklog.md，找干净边界主动压缩"
						: pct >= 40
							? "充裕但已过半程——保持「发现当即落盘」纪律，不要等到警戒线才补台账"
							: "充裕——正常干活，保持落盘纪律";
			return {
				content: [
					{
						type: "text" as const,
						text: `上下文水位 ${pct}%（约 ${Math.round(usage.tokens / 1000)}k / ${Math.round(usage.contextWindow / 1000)}k tokens）。${level}。`,
					},
				],
			};
		},
	});

	// ── 工具二：主动压缩（在干净边界触发，摘要指令定制）──────────────────────
	pi.registerTool({
		name: "context_compress",
		label: "Context Compress",
		description: [
			"Trigger context compression NOW, at a clean boundary of your choosing, with custom instructions controlling what the summary must preserve.",
			"IMPORTANT: before calling this tool you MUST write your full working state into worklog.md (established facts with evidence / current progress / next step) — the summary is lossy, the file is not.",
			"Pass focus to tell the summarizer what matters most right now.",
		].join(" "),
		promptSnippet: "Write worklog.md first, then compress context at a clean boundary",
		parameters: Type.Object({
			focus: Type.Optional(Type.String({ description: "What the summary must preserve above all (current debugging focus, fragile state, pending decisions)" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const customInstructions = `${COMPRESS_SUMMARY_INSTRUCTIONS}${params.focus?.trim() ? `\n本次压缩的特别焦点：${params.focus.trim()}` : ""}`;
			let compactError: string | null = null;
			ctx.compact({
				customInstructions,
				onError: (error) => {
					compactError = error.message;
				},
			});
			return {
				content: [
					{
						type: "text" as const,
						text: compactError
							? `压缩触发失败：${compactError}。继续工作并保持落盘纪律，稍后可重试。`
							: "压缩已触发，将在当前工作单元收尾后执行。压缩完成后你会收到重读 worklog.md 的提示——确认你已把完整状态写进去了。",
					},
				],
			};
		},
	});

	// ── 钩子：任何压缩完成后，机制级注入恢复指令（纪律触发器不依赖自觉）────────
	pi.on("session_compact", async () => {
		pi.sendMessage(
			{
				customType: "pi-deck-compact-recovery",
				content: RECOVERY_MESSAGE,
				display: false,
			},
			{ triggerTurn: true, deliverAs: "followUp" },
		);
	});
}
