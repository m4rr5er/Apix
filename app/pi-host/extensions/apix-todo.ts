import { isEntryType } from "../entry-types";
/**
 * Apix Todo Extension
 *
 * This extension owns a branch-scoped, durable current work plan. A plan changes
 * only through an explicit tool action: `replace` starts a new plan, `restore`
 * swaps back the immediately superseded plan, and `clear` intentionally removes
 * it. Completion, idle time, normal user messages, and session startup never
 * infer a plan boundary.
 *
 * Actions: list | add | update | delete | replace | restore | clear. The legacy flip
 * action and the `done` boolean field are gone; explicit old calls are rejected
 * by throwing, never silently accepted. Validation failures throw from execute
 * without writing a snapshot or changing state.
 *
 * State is persisted as v3 custom entries (TodoState from
 * `./apix-todo-state.ts`) and rebuilt on both `session_start` and
 * `session_tree`, so switching a session branch restores that branch's plan.
 * Reading only ever accepts full v3 snapshots: legacy `{todos,nextId}` and v2
 * `done` snapshots are treated as no plan and are never re-persisted.
 *
 * The widget stays line-based for the existing pi RPC transport; its first
 * machine-readable line carries the active plan identity and is ignored only by
 * Apix's own todo-widget parser. It therefore participates in the renderer's
 * dismiss fingerprint even if two plans have identical visible task text.
 *
 * `context` 不再注入任何每轮提醒。历史上提醒曾以「删旧追新」浮动尾注入（冻结
 * 中转站缓存于 36,480 / 19,200），后改为固定早位，但计划每次变更仍会使槽位之后
 * 的前缀失效一次（实测跌落到 17,024 = developer 块边界）。当前为**零失效**设计：
 *
 * - 模型对计划的最新视图由**最近一次变更的 toolResult** 携带（execute 在真实
 *   变更后附加计划全文）。toolResult 是 append-only 历史的一部分，天然不打断
 *   提示前缀缓存（与 pi 官方示例 todo.ts 的「状态活在工具结果里」同一模式）。
 * - 唯一会冲掉计划可见性的是压缩/分支摘要（firstKeptEntryId 之前的历史被摘要
 *   替换），而它们本身已使缓存全部失效。`before_agent_start` 用
 *   `todoBriefNeededAfterCompaction` 检测「压缩比最后一次计划可见点更新」，
 *   此时才持久追加一条计划简报（`{message}` 返回值 = 写入会话历史，goal-mode
 *   同款机制），对缓存零额外成本，且补注幂等、下次压缩后自愈。
 *
 * 私有快照/标记条目（appendEntry）不发给模型，只用于状态重建与补注判定。
 *
 * This is intentionally independent from `apix-plan-mode.ts`: plan mode has
 * a separate lifecycle and continues to publish the `apix-plan-todos` widget.
 *
 * @packageDocumentation
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import {
	countTodoStatuses,
	decodeTodoState,
	emptyTodoState,
	firstBareTopLevel,
	formatTodoPlanModelText,
	formatTodoWidgetLine,
	reduceTodoState,
	TODO_BRIEF_ENTRY_TYPE,
	TODO_SNAPSHOT_ENTRY_TYPE,
	TODO_STATUSES,
	todoBriefNeededAfterCompaction,
	VALID_TODO_ACTIONS,
	type TodoPlan,
	type TodoState,
	type TodoUpdateFields,
} from "./apix-todo-state";

// Widget key stays stable so existing clients keep working; entry types come from
// the pure state module so the visibility scan and the writer cannot drift apart.
const WIDGET_KEY = "apix-todo";
const ENTRY_TYPE = TODO_SNAPSHOT_ENTRY_TYPE;
const OWN_EXTENSION_FILE = "apix-todo.ts";
// 旧版「每轮临时提醒」的类型。已停止生产；context 保留防御性剥离，防止降级/
// 历史进程混入的同类消息进入出站请求。
const TODO_CONTEXT_ENTRY_TYPE = "apix-todo-context";
// This is a private Apix widget-line contract, not user-facing text. Keep it first in the array.
const PLAN_METADATA_PREFIX = "[[pid:todo-plan:";
const PLAN_METADATA_SUFFIX = "]]";

const TodoParams = Type.Object(
	{
		action: StringEnum(VALID_TODO_ACTIONS),
		text: Type.Optional(Type.String({ description: "Todo text (for add / update)" })),
		status: Type.Optional(StringEnum(TODO_STATUSES)),
		id: Type.Optional(Type.Number({ description: "Todo ID (for update / delete)" })),
		parentId: Type.Optional(Type.Number({ description: "Parent todo ID (for add, creating a subtask under an existing item)" })),
		items: Type.Optional(
			Type.Array(
				Type.Object({
					text: Type.String({ description: "Todo text in a replacement plan" }),
					status: Type.Optional(StringEnum(TODO_STATUSES)),
					depth: Type.Optional(
						Type.Number({ description: "Hierarchy depth in a replacement plan: 0 top-level task, 1 required subtask, 2 optional grand-subtask. Items are ordered depth-first (preorder)." }),
					),
				}),
				{ description: "Complete replacement plan (required for replace), ordered depth-first. Every depth 0 item MUST have at least one depth 1 child before the next depth 0 item." },
			),
		),
	},
	{ additionalProperties: false },
);

type SuccessResult = Extract<ReturnType<typeof reduceTodoState>, { ok: true }>;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTodoPlanContextMessage(message: unknown): boolean {
	return isRecord(message) && isEntryType(message.customType, TODO_CONTEXT_ENTRY_TYPE);
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

export default function apixTodoExtension(pi: ExtensionAPI): void {
	// 内存单一真源：只读恢复（decode）与每次成功变更（reducer）都在这里。
	let state: TodoState = emptyTodoState();
	// A third-party `todo` tool owns the name once it replaces ours. Stop publishing widget/reminders.
	let yielded = false;
	// First-step planning gate: for every new user turn we require a visible
	// plan before other tools execute. The gate is enforced in `tool_call` (not
	// by removing tools from the active loadout): every registered tool stays
	// active and executable for the session, and a premature bash/write call
	// gets a clear planning instruction instead of `Tool bash not found`.
	// The gate clears inside the first successful todo mutation (and defensively
	// at agent_settled if the run aborts or answers without planning).
	let planGate = false;

	function clearPlanGate(): void {
		planGate = false;
	}

	function resetState(): void {
		state = emptyTodoState();
	}

	function ownExtensionPath(): string {
		// pi 用 jiti 以 CommonJS 包装加载扩展：__filename 指向扩展自身文件。
		if (typeof __filename === "string" && __filename.length > 0) return __filename;
		return "";
	}

	function normalizeExtensionPath(value: string): string {
		return value.replace(/\\/g, "/").toLowerCase();
	}

	function basenameOf(normalized: string): string {
		const slash = normalized.lastIndexOf("/");
		return slash >= 0 ? normalized.slice(slash + 1) : normalized;
	}

	/**
	 * 工具归属精确比较：与自身路径规范化后相等，或 basename 恰好等于自身（缺失
	 * 自身路径时对比约定部署文件名）。不做任何子串匹配——近似命名第三方不被误认。
	 */
	function isOwnTodo(): boolean {
		const tool = pi.getAllTools().find((candidate) => candidate.name === "todo");
		const sourceInfo = isRecord(tool?.sourceInfo) ? tool.sourceInfo : undefined;
		const path = typeof sourceInfo?.path === "string" ? sourceInfo.path : "";
		if (!path) return false;
		const candidate = normalizeExtensionPath(path);
		const own = normalizeExtensionPath(ownExtensionPath());
		return own !== ""
			? candidate === own
			: basenameOf(candidate) === OWN_EXTENSION_FILE;
	}

	function clonePlan(plan: TodoPlan): TodoPlan {
		return { id: plan.id, todos: plan.todos.map((item) => ({ ...item })) };
	}

	function persistState(): void {
		pi.appendEntry(ENTRY_TYPE, {
			version: 3,
			...(state.activePlan ? { activePlan: clonePlan(state.activePlan) } : {}),
			...(state.previousPlan ? { previousPlan: clonePlan(state.previousPlan) } : {}),
			nextPlanId: state.nextPlanId,
			nextTodoId: state.nextTodoId,
		});
	}

	function planMetadataLine(scopeId: string | undefined, planId: number): string {
		const identity = scopeId ? `${encodeURIComponent(scopeId)}:${planId}` : String(planId);
		return `${PLAN_METADATA_PREFIX}${identity}${PLAN_METADATA_SUFFIX}`;
	}

	/** Extensions always publish complete item rows. Disclosure is renderer-owned. */
	function updateWidget(ctx: ExtensionContext): void {
		const activePlan = state.activePlan;
		if (!activePlan) {
			ctx.ui.setWidget(WIDGET_KEY, undefined);
			return;
		}
		ctx.ui.setWidget(WIDGET_KEY, [
			planMetadataLine(nonEmptyString(ctx.sessionManager.getLeafId()), activePlan.id),
			...activePlan.todos.map((item) => formatTodoWidgetLine(item)),
		]);
	}

	/** Restore only the latest custom snapshot in the selected session branch. */
	function reconstructState(ctx: ExtensionContext): void {
		let lastData: unknown;
		for (const entry of ctx.sessionManager.getBranch()) {
			if (!isRecord(entry)) continue;
			if (entry.type === "custom" && isEntryType(entry.customType, ENTRY_TYPE)) lastData = entry.data;
		}
		// 只读 v3：旧格式/非法快照解码为 undefined → 无计划，不迁移、不写回。
		const decoded = decodeTodoState(lastData);
		state = decoded ?? emptyTodoState();
	}

	function restoreForCurrentBranch(ctx: ExtensionContext): void {
		if (!isOwnTodo()) {
			yielded = true;
			resetState();
			ctx.ui.setWidget(WIDGET_KEY, undefined);
			return;
		}
		yielded = false;
		reconstructState(ctx);
		updateWidget(ctx);
	}

	/** 压缩后补注的简报正文（与旧提醒同款指引；不再每轮注入）。 */
	function planBriefContent(plan: TodoPlan): string {
		return [
			`[CURRENT TODO PLAN #${plan.id}]`,
			"This is the current plan, not a history-based task boundary. Continue it with add/update while it still applies. Remove one obsolete item with action=delete and its id. For a new or materially re-scoped request, call action=replace with the complete new plan even if old items are unfinished. Do not clear because items are complete or because a new user message arrived. Use action=restore after an accidental replacement. If an id is uncertain, call action=list first.",
			"",
			formatTodoPlanModelText(plan),
		].join("\n");
	}

	function todoCountSuffix(count: number): string {
		return count === 1 ? " (1 todo in plan)" : ` (${count} todos in plan)`;
	}

	function todoResultText(action: string, result: SuccessResult): string {
		switch (action) {
			case "list":
				return formatTodoPlanModelText(state.activePlan);
			case "add":
				return `Added todo #${result.addedItem?.id}: ${result.addedItem?.text}${todoCountSuffix(result.todoCount)}`;
			case "update": {
				const item = result.updatedItem;
				const fields: TodoUpdateFields | undefined = result.updatedFields;
				if (fields && !fields.status && !fields.text) {
					return `Todo #${item?.id} already ${item?.status}${todoCountSuffix(result.todoCount)}`;
				}
				const changes: string[] = [];
				if (fields?.status) changes.push(`→ ${item?.status}`);
				if (fields?.text) changes.push(`text: ${item?.text}`);
				return `Updated todo #${item?.id} ${changes.join(", ")}${todoCountSuffix(result.todoCount)}`;
			}
			case "replace":
				return `Replaced the current plan with ${result.todoCount} todos`;
			case "delete":
				return `Deleted todo #${result.deletedItem?.id}: ${result.deletedItem?.text}${todoCountSuffix(result.todoCount)}`;
			case "restore":
				return `Restored todo plan #${result.activePlanId}${todoCountSuffix(result.todoCount)}`;
			default:
				return "Cleared the current todo plan";
		}
	}

	pi.registerTool({
		name: "todo",
		label: "Todo",
		description:
			"Create and maintain the current task's hierarchical thought chain and todo plan. At the start of answering a new task, before any other tool call or final reply, call action=replace with 2–5 top-level subtasks (depth 0); every depth-0 item MUST include at least one depth-1 child step, and may include depth-2 grandchildren. Each top-level row is collapsible in the UI, so flat plans are rejected during the first-plan gate. Actions: list, add, update (id + status/text), delete (id, removes a subtree), replace (atomically begin a new plan), restore (undo the latest replacement), and clear (intentionally remove it).",
		promptSnippet: "List or change the current todo plan (hierarchical thought chain: list / add / update / delete / replace / restore / clear)",
		promptGuidelines: [
			"At the start of answering a new or materially re-scoped request, BEFORE running tools or writing the final answer, call action=replace once to create the current task's hierarchical thought chain: split the problem into 2–5 top-level subtasks (depth 0), and give EVERY depth-0 subtask at least one depth-1 child step. Add depth-2 grandchildren when a child step itself has multiple concrete actions. Keep it focused on the current task only; never carry an old task's plan into a new request. The host rejects non-todo tool calls with a clear error until the plan is saved — call action=replace first instead of attempting other tools.",
			"Each plan item is one clear step or sub-question with concise text. NEVER submit a flat plan: every depth-0 item must be followed by at least one depth-1 item. Use depth 0 for main subtasks, depth 1 for subtasks under the preceding depth-0 item, depth 2 for grandchildren under the preceding depth-1 item; replace items are preorder (parent before children).",
			"Progress updates are mandatory and must be immediate: BEFORE starting a concrete step, call action=update on that depth-1 subtask with status=in_progress (the parent big item becomes in_progress automatically). IMMEDIATELY after the step really finishes, call action=update on the same subtask with status=completed; the parent big item becomes completed automatically when all its children are complete. NEVER batch all status updates until the final answer. The thought-chain sidebar names the current big item and subtask from status=in_progress, so stale statuses make the UI lie. Use action=add with parentId to append a newly discovered child under an existing item. Delete obsolete items with action=delete (removing a parent removes its subtree). If an id is uncertain, call action=list first.",
			"If a step fails or new evidence changes the approach, call action=replace with the revised complete plan instead of silently editing around it; the UI keeps the superseded route crossed out and shows the new route. If a replacement was mistaken, call action=restore immediately. Use action=clear only when intentionally discarding the active plan.",
			"Todo state is per-branch: switching branches restores that branch's plan.",
		],
		parameters: TodoParams,
		// Sibling todo calls in one assistant message mutate shared plan state.
		// Parallel execution produced stale full-plan snapshots whose arrival
		// order could overwrite a completed item back to pending in the UI.
		// Serialization makes each update/result a consistent step.
		executionMode: "sequential",

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const mutation = {
				action: params.action,
				text: params.text,
				status: params.status,
				id: params.id,
				parentId: params.parentId,
				items: params.items,
			};
			const result = reduceTodoState(state, mutation);
			if (!result.ok) {
				// 校验失败抛错：不写快照、不改状态；由 pi 转 isError。
				throw new Error(result.error);
			}
			if (planGate && params.action === "replace") {
				const bare = firstBareTopLevel(result.state.activePlan ?? { id: 0, todos: [] });
				if (bare) {
					throw new Error(
						`top-level todo "${bare.text}" needs at least one depth 1 child step; ` +
							"split every main task into concrete subtasks before saving the plan",
					);
				}
			}
			if (result.changed) {
				state = result.state;
				persistState();
			}
			updateWidget(ctx);
			// Arm the gate only after a real plan exists; list-only or rejected
			// calls keep it so the model cannot bypass planning. Active tools are
			// never removed, so the full toolset remains available on the next call.
			if (planGate && params.action !== "list" && state.activePlan) {
				clearPlanGate();
			}
			// 模型可见的计划视图由最近一次变更的 toolResult 携带（append-only，
			// 前缀缓存零影响）：每次真实变更后附加计划全文，替代旧版每轮注入提醒。
			let text = todoResultText(params.action, result);
			if (result.changed && state.activePlan) {
				text += `\n\n${formatTodoPlanModelText(state.activePlan)}`;
			}
			return {
				content: [{ type: "text" as const, text }],
			};
		},
	});

	pi.registerCommand("todo", {
		description: "查看、清空或恢复当前分支待办计划",
		handler: async (args, ctx) => {
			if (!isOwnTodo()) {
				ctx.ui.setWidget(WIDGET_KEY, undefined);
				ctx.ui.notify("Todo 工具由其他扩展提供，请使用其对应命令（如 /todos）查看。", "info");
				return;
			}
			const command = String(args ?? "").trim().toLowerCase();
			if (command === "clear") {
				const result = reduceTodoState(state, { action: "clear" });
				if (!result.ok || !result.changed) {
					ctx.ui.notify("当前没有待办计划可清空。", "info");
					return;
				}
				state = result.state;
				persistState();
				updateWidget(ctx);
				ctx.ui.notify("已清空当前待办计划。", "info");
				return;
			}
			if (command === "restore") {
				const result = reduceTodoState(state, { action: "restore" });
				if (!result.ok) {
					ctx.ui.notify("没有可恢复的被替换计划。", "info");
					return;
				}
				state = result.state;
				persistState();
				updateWidget(ctx);
				ctx.ui.notify(`已恢复待办计划 #${state.activePlan?.id}。`, "info");
				return;
			}
			if (command === "collapse" || command === "expand") {
				ctx.ui.notify("待办计划可在 Apix 输入框上方展开或折叠。", "info");
				return;
			}
			if (!state.activePlan) {
				ctx.ui.notify("还没有待办计划，可以告诉 AI 添加或替换计划。", "info");
				return;
			}
			const todos = state.activePlan.todos;
			const counts = countTodoStatuses(todos);
			ctx.ui.notify(
				`Todos ${counts.completed}/${todos.length}\n${todos.map((item) => formatTodoWidgetLine(item)).join("\n")}`,
				"info",
			);
		},
	});

	pi.on("context", async (event, ctx) => {
		// 本扩展不再通过 context 注入任何内容（零失效设计，见文件头）。保留两件事：
		// 1) 防御性剥离旧版「每轮临时提醒」类型的消息（已停止生产，防降级混入）；
		// 2) 第三方扩展接管 `todo` 工具时的让位状态维护。
		const messages = event.messages.filter((message) => !isTodoPlanContextMessage(message));
		const removedLegacy = messages.length !== event.messages.length;

		if (!isOwnTodo()) {
			if (!yielded) {
				yielded = true;
				resetState();
				ctx.ui.setWidget(WIDGET_KEY, undefined);
			}
			return removedLegacy ? { messages } : undefined;
		}

		if (yielded) {
			yielded = false;
			reconstructState(ctx);
			updateWidget(ctx);
		}
		return removedLegacy ? { messages } : undefined;
	});

	pi.on("before_agent_start", async (event, ctx) => {
		// Every new user turn must produce a visible plan before any other tool
		// runs. Keep the active loadout intact (apix-tool-health repairs missing
		// tools on load/before each run) and block non-todo tool calls in the
		// tool_call hook instead of declaring a reduced toolset.
		clearPlanGate();
		if (event.messageType === "user" && isOwnTodo()) {
			const known = new Set(pi.getAllTools().map((tool) => tool.name));
			if (known.has("todo")) planGate = true;
		}
		// 压缩/分支摘要会冲掉历史里的计划视图（toolResult 被摘要替换），而该事件
		// 本身已使提示缓存全部失效——此刻持久追加一条简报是零缓存成本的。
		// 返回值 {message} 会写入会话历史（goal-mode 同款持久机制），配合
		// appendEntry 的可见性标记，保证每轮判定幂等、不会重复追加。
		if (!isOwnTodo()) return;
		if (!state.activePlan) return;
		if (!todoBriefNeededAfterCompaction(ctx.sessionManager.getBranch())) return;
		pi.appendEntry(TODO_BRIEF_ENTRY_TYPE, { reason: "post-compaction" });
		return {
			message: {
				customType: TODO_BRIEF_ENTRY_TYPE,
				content: planBriefContent(state.activePlan),
				display: false,
			},
		};
	});

	pi.on("tool_call", async (event) => {
		if (!planGate || !isOwnTodo() || event.toolName === "todo") return;
		return {
			block: true,
			reason:
				"Planning required before other tools: call the todo tool with action=replace to save the current task's hierarchical plan first (2–5 top-level items; every top-level item needs at least one child step). All other tools are already available as soon as the plan is saved.",
		};
	});

	pi.on("agent_settled", async () => {
		// Safety valve for aborted/plain-text runs that never reached a todo
		// mutation. Clearing only the hook keeps every tool active for the next turn.
		clearPlanGate();
	});

	pi.on("session_start", async (_event, ctx) => {
		clearPlanGate();
		restoreForCurrentBranch(ctx);
	});

	pi.on("session_tree", async (_event, ctx) => {
		clearPlanGate();
		restoreForCurrentBranch(ctx);
	});
}