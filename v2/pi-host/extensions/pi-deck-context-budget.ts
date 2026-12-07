/**
 * Apix Context Budget Extension（记忆生命周期自管理）
 *
 * 架构背景（用户决议 2026-10）：pi 自动压缩把旧消息总结成摘要——精确错误输出、
 * 文件内容、命令回显全部压成概述。压缩本身不可避免，真正的问题是：
 *   1. 智能体无法自知水位，只能被动挨打（溢出压缩发生在最糟的时机——推理中途）；
 *   2. 压缩后上下文里没有「你刚被压缩了」这件事，纪律写了「压缩后重读台账」却没有触发器。
 *
 * 本扩展把记忆生命周期交还给智能体自己管理（同 Apix 跨会话 handoff 文档同款模式，
 * 粒度下沉到会话内）：
 *   - context_budget 工具：一手水位（pi 自己的账本，不是宿主的估算）；
 *   - context_compress 工具：在干净边界主动压缩，customInstructions 定制摘要必须保留什么；
 *   - session_compact 钩子：任何压缩（主动/阈值/溢出恢复）完成后，机制级注入
 *     「立即重读 LATEST-HANDOFF.md」steering——纪律的触发器不再依赖自觉。
 *
 * 内部适配器（INTERNAL_BUILT_IN_EXTENSIONS）：记忆生命周期是基础设施不是可选工具，
 * 不上设置页、不参与用户移除列表。无 UI、无网络、无宿主回调——全部数据来自 pi 进程内。
 */

import { appendFileSync } from "node:fs";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, TextContent } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

function isAssistantMessage(message: AgentMessage): message is AssistantMessage {
	return message.role === "assistant" && Array.isArray(message.content);
}

function getTextContent(message: AssistantMessage): string {
	return message.content
		.filter((block): block is TextContent => block.type === "text")
		.map((block) => block.text)
		.join("\n");
}

/** 交接就绪标记：AI 走完 handoff skill 四步后输出，机制侦测到即自动触发压缩。 */
const HANDOFF_READY_MARKER = "[[APIX-HANDOFF-READY]]";

/** 两阈值 auto-loop：80% 提醒交接（给交接留出烧得起的余量），95% 紧急硬压缩保命。 */
const REMIND_THRESHOLD = 80;
const EMERGENCY_THRESHOLD = 95;

const REMIND_MESSAGE = [
	"【系统提示】上下文水位已超过 80%。",
	`立即开始交接流程：按 apix-context-handoff skill 的四步走完（整理工作区 → 更新交接文档 → 确认无误 → 输出 ${HANDOFF_READY_MARKER} 标记），压缩会在标记出现后自动触发。`,
	"不要再开新的子任务——剩余余量只够完成交接。",
].join("\n");

/** 压缩恢复指令：注入一次，幂等——多段压缩连续发生时每段一条是正确行为不是 bug。 */
const RECOVERY_MESSAGE = [
	"【系统提示】上下文压缩刚刚完成——你早前的推理细节、命令输出原文、文件内容摘录已经丢失。",
	"立即重读工作区根目录的 LATEST-HANDOFF.md 恢复现场（已知结论/当前进度/下一步），配合 INDEX.md 找回文件布局，确认状态后再继续工作。",
	"若 LATEST-HANDOFF.md 不存在或明显落后于你的残存记忆，先凭记忆补写再继续——这是最后一次靠记忆的机会。",
].join("\n");

const COMPRESS_SUMMARY_INSTRUCTIONS = [
	"压缩摘要必须保留：",
	"1) 任务目标与当前进度（具体到正在编辑/调试的文件与步骤）；",
	"2) 关键文件路径清单——特别是 LATEST-HANDOFF.md、INDEX.md 与已产出的交付物路径；",
	"3) 已确认的硬性事实（错误结论、验证过的方法、用户明确的约束）；",
	"4) 未完成事项与下一步计划。",
	"摘要末尾必须写明指令：『继续任何工作之前，先重读 LATEST-HANDOFF.md 恢复细节』。",
].join("\n");

export default function piDeckContextBudget(pi: ExtensionAPI): void {

	// ── 工具一：水位查询（只读）────────────────────────────────────────────
	pi.registerTool({
		name: "context_budget",
		label: "Context Budget",
		description: [
			"Check your context window usage (pi's own accounting: tokens/window/percent).",
			"Call it after completing a milestone or before starting a large subtask.",
			"At 60-70%: write full state into LATEST-HANDOFF.md, then finish the current unit of work and call context_compress at a clean boundary — do not wait for emergency overflow compression, which hits mid-reasoning at the worst moment.",
		].join(" "),
		promptSnippet: "Check context window usage and decide whether to checkpoint-compress",
		promptGuidelines: [
			"Your context is a cache, files are memory: anything only in the conversation will be lost to compression — write key facts into LATEST-HANDOFF.md as you go.",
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
							text: "水位未知（通常发生在压缩刚完成、尚无新模型响应时）。按保守策略行动：确保 LATEST-HANDOFF.md 反映当前状态再继续。",
						},
					],
				};
			}
			const pct = Math.round(usage.percent);
			const level =
				pct >= 80
					? "危险——立即把完整状态写进 LATEST-HANDOFF.md，收尾当前最小工作单元后调用 context_compress；再继续蛮干会在最糟的时机被强制压缩"
					: pct >= 60
						? "警戒——开始为压缩做准备：关键结论/错误原文/文件摘录立即落盘 LATEST-HANDOFF.md，找干净边界主动压缩"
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
			"IMPORTANT: before calling this tool you MUST write your full working state into LATEST-HANDOFF.md (established facts with evidence / current progress / next step) — the summary is lossy, the file is not.",
			"Pass focus to tell the summarizer what matters most right now.",
		].join(" "),
		promptSnippet: "Write LATEST-HANDOFF.md first, then compress context at a clean boundary",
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
							: "压缩已触发，将在当前工作单元收尾后执行。压缩完成后你会收到重读 LATEST-HANDOFF.md 的提示——确认你已把完整状态写进去了。",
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

	// ── 钩子二：turn_end 双任务——交接标记侦测 + 两阈值 auto-loop ─────────────
	// 标记侦测是 handoff skill 铁律的接收端：「AI 不自己发起压缩，只输出标记」
	// ——机制保证压缩发生，不靠概率。阈值回环的提醒/紧急态各只发一次，水位回落
	// （压缩完成）即重新武装。
	let remindFired = false;
	let emergencyFired = false;
	pi.on("turn_end", async (event, ctx) => {
		// diagnostics channel — mechanism verification is otherwise invisible:
		// compaction failure modes are silent by design (onError swallow) and
		// the UI surfaces nothing. append-only log, one line per turn_end.
		const diag = (obj: Record<string, unknown>) => {
			try {
				appendFileSync("C:/Users/NPC-341/AppData/Local/Temp/cb-diag.log", JSON.stringify({ t: Date.now(), ...obj }) + "\n");
			} catch {}
		};
		if (!isAssistantMessage(event.message)) return;

		// 任务一：交接就绪标记 → 立即压缩。侦测必须是「独占一行的标记」而不是
		// 子串包含——skill 指令与提醒文案里都写着这个标记的字面量，AI 复述指令
		// （「我将输出 [[...]]」）是高频事件，子串匹配会在交接完成前误触发。
		const text = getTextContent(event.message);
		const markerLine = text
			.split("\n")
			.map((l) => l.trim())
			.some((l) => l === HANDOFF_READY_MARKER || l === `\`${HANDOFF_READY_MARKER}\``);
		if (markerLine) {
			// error-path diagnostics only: compaction failure is silent by design
			// (no UI surface), so the log is the only evidence channel — but a
			// per-turn success log is noise, verified machinery doesn't need it
			try {
				ctx.compact({
					customInstructions: COMPRESS_SUMMARY_INSTRUCTIONS,
					onError: (e) => diag({ kind: "compact-error", err: String(e?.message || e) }),
				});
			} catch (e) {
				diag({ kind: "compact-threw", err: String((e as Error)?.message || e) });
			}
			return;
		}

		// 任务二：阈值回环。压缩进行中/刚完成时水位读数不可靠——读不到就跳过，
		// 宁可少发一次提醒也不发错误提醒。
		const usage = ctx.getContextUsage();
		if (!usage || usage.tokens == null || usage.percent == null) return;
		const pct = usage.percent;
		if (pct < REMIND_THRESHOLD) {
			remindFired = false;
			emergencyFired = false;
			return;
		}
		if (pct >= EMERGENCY_THRESHOLD && !emergencyFired) {
			emergencyFired = true;
			// 95%：没有余量走完整交接了——直接硬压缩保命。恢复钩子会在压缩后
			// 要求重读台账，链条不断。
			try {
				ctx.compact({
					customInstructions: `${COMPRESS_SUMMARY_INSTRUCTIONS}\n紧急压缩：会话已逼近溢出，优先保命，但摘要必须保住下一步行动与关键文件路径。`,
					onError: (e) => diag({ kind: "emergency-error", err: String(e?.message || e) }),
				});
			} catch (e) {
				diag({ kind: "emergency-threw", err: String((e as Error)?.message || e) });
			}
			return;
		}
		if (pct >= REMIND_THRESHOLD && !remindFired) {
			remindFired = true;
			pi.sendMessage(
				{
					customType: "pi-deck-context-remind",
					content: REMIND_MESSAGE,
					display: false,
				},
				{ triggerTurn: true, deliverAs: "followUp" },
			);
		}
	});
}
