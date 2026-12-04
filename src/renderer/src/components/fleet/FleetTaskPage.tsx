import { useAtomValue, useSetAtom } from "jotai";
import { Antenna, CircleDashed, ImagePlus, Loader2, MessagesSquare, Pause, Play, RotateCcw, SendHorizontal, Square, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FleetClarifyImage, FleetEvent } from "../../../../shared/types/fleet";
import { fleetAgentsAtom, closeFleetTaskAtom, fetchFleetEvents, fleetLeaderActivityAtom, fleetSubtasksAtom, fleetTasksAtom, refreshFleetTaskAtom } from "../../atoms/fleet-atoms";
import { desktopApi } from "../../desktopApi";
import { useImagePaste } from "../../hooks/useImagePaste";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { showNotice } from "../../utils/notice";
import { type ClarifyQuestion, parseLeaderQuestions } from "./fleetClarifyParse";
import { FleetBoard } from "./FleetBoard";
import { FleetEventTimeline, fleetEventLabel } from "./FleetEventTimeline";
import { FleetDelivery } from "./FleetDelivery";
import { FleetPlanCard } from "./FleetPlanCard";
import { FleetTaskRoster } from "./FleetTaskRoster";
import { taskStatusMeta } from "./fleetStatusMeta";

interface FleetTaskPageProps {
	taskId: string;
	active: boolean;
}

/**
 * 任务详情页签（fleet:<taskId>）：左栏指挥蚁线程 + 底部输入框，右栏按状态呈现
 * 计划卡 / DAG 看板 / 交付视图（docs/fleet-plan.md §8.7.2-8.7.5）。
 */
export function FleetTaskPage({ taskId, active }: FleetTaskPageProps) {
	const task = useAtomValue(fleetTasksAtom).find((item) => item.id === taskId);
	const subtasks = useAtomValue(fleetSubtasksAtom)[taskId] ?? [];
	const leaderStage = useAtomValue(fleetLeaderActivityAtom)[taskId];
	const agents = useAtomValue(fleetAgentsAtom);
	const refresh = useSetAtom(refreshFleetTaskAtom);
	const close = useSetAtom(closeFleetTaskAtom);
	const [input, setInput] = useState("");
	const [images, setImages] = useState<FleetClarifyImage[]>([]);
	const [busy, setBusy] = useState(false);
	const filePickerRef = useRef<HTMLInputElement>(null);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const { processImageFile } = useImagePaste({ showToast: (msg, duration) => showNotice(msg, duration, "warning"), t });
	const [events, setEvents] = useState<FleetEvent[]>([]);
	const [stats, setStats] = useState<{ live: Record<string, { contextPercent?: number; tokensIn?: number; tokensOut?: number }>; totals: { tokens: number; costUsd: number } } | null>(null);
	const lastEventId = useRef(0);

	useEffect(() => {
		void refresh(taskId);
	}, [refresh, taskId]);

	// 事件流水增量拉取（事件 id 自增，afterId 游标不落盘）
	useEffect(() => {
		let cancelled = false;
		const pull = async () => {
			const batch = await fetchFleetEvents(taskId, lastEventId.current);
			if (!cancelled && batch.length > 0) {
				lastEventId.current = batch[batch.length - 1].id;
				setEvents((prev) => [...prev, ...batch]);
			}
			// 工蚁观测快照与事件同频轮询（3s）：水位芯片+成本合计，失败静默——观测通道不影响主链
			try {
				const snap = await desktopApi.fleet.workerStats(taskId);
				if (!cancelled) setStats(snap);
			} catch {
				// 观测失败静默
			}
		};
		void pull();
		const timer = setInterval(() => void pull(), 3000);
		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, [taskId]);

	useEffect(() => {
		if (!active) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			close(taskId);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [active, close, taskId]);

	const meta = task ? taskStatusMeta(task.status) : null;
	const canClarify = task && (task.status === "intake" || task.status === "clarify" || task.status === "done" || task.status === "failed" || task.status === "canceled");
	const running = task && (task.status === "dispatch" || task.status === "monitor");
	const terminal = task && (task.status === "done" || task.status === "failed" || task.status === "canceled");
	const eventsByLabel = useMemo(() => events.map((e) => ({ id: e.id, ts: e.ts, type: e.type, label: fleetEventLabel(e) })), [events]);
	// 统一时间线：澄清对话与验收报告/证据宣判按时间戳交织——两个数据源各画各的会让续作追问排到旧验收报告前面（T5 实证）
	const threadItems = useMemo(() => {
		if (!task) return [];
		type Item = { kind: "turn"; ts: number; role: string; text: string; images?: FleetClarifyImage[]; questions?: ClarifyQuestion[] | null; key: string } | { kind: "review"; ts: number; report: string; key: string } | { kind: "impossible"; ts: number; evidence: string; key: string };
		const items: Item[] = task.clarifyLog.map((turn, i) => ({
			kind: "turn",
			ts: turn.ts ?? 0,
			role: turn.role,
			text: turn.text,
			images: turn.images,
			questions: turn.role === "leader" ? parseLeaderQuestions(turn.text) : null,
			key: `turn-${i}`,
		}));
		for (const e of events) {
			const p = e.payload as { report?: unknown; evidence?: unknown };
			if (e.type === "review-approved" && typeof p.report === "string") items.push({ kind: "review", ts: e.ts, report: p.report, key: `review-${e.id}` });
			if (e.type === "task-impossible" && typeof p.evidence === "string") items.push({ kind: "impossible", ts: e.ts, evidence: p.evidence, key: `impossible-${e.id}` });
		}
		// sort 稳定性保证同 ts 项保持插入序；ts 缺失的遗留数据落 0 排最前，符合其时间实际
		return items.sort((a, b) => a.ts - b.ts);
	}, [task, events]);
	const runningAgents = useMemo(
		() =>
			subtasks
				.filter((sub) => sub.status === "running")
				.map((sub) => ({
					id: sub.id,
					agent: agents.find((a) => a.id === (sub.agentEntityId ?? sub.role))?.name ?? sub.role,
					title: sub.title,
				})),
		[subtasks, agents],
	);
	// D3 控制台完整性：running 之外的活跃状态计数——返工/会诊是注意态，排队是 backlog 深度
	const stageCounts = useMemo(() => {
		const c = { reworking: 0, consulting: 0, queued: 0 };
		for (const sub of subtasks) {
			if (sub.status === "rework") c.reworking += 1;
			else if (sub.status === "consulting") c.consulting += 1;
			else if (sub.status === "queued") c.queued += 1;
		}
		return c;
	}, [subtasks]);
	const stripVisible = runningAgents.length > 0 || stageCounts.reworking > 0 || stageCounts.consulting > 0 || stageCounts.queued > 0;

	// 右栏分流：执行/编制/事件 三 tab——一屏只承载一类信息，编制在澄清期最相关（可编辑窗口），
	// 其余相位默认执行面板；切任务时按相位复位，会话内不劫持用户选择
	type RightTab = "work" | "roster" | "events";
	const [rightTab, setRightTab] = useState<RightTab>("work");
	const [eventBaseline, setEventBaseline] = useState(0);
	useEffect(() => {
		setRightTab(task && (task.status === "intake" || task.status === "clarify" || task.status === "plan") ? "roster" : "work");
		setEventBaseline(0);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- 以 taskId 为复位锚，status 取打开瞬间的相位
	}, [taskId]);
	useEffect(() => {
		if (eventsByLabel.length === 0) return;
		const max = eventsByLabel[eventsByLabel.length - 1].id;
		// 初次建立基线（历史不刷未读）；事件 tab 激活时持续归零
		if ((eventBaseline === 0 || rightTab === "events") && max !== eventBaseline) setEventBaseline(max);
	}, [eventsByLabel, rightTab, eventBaseline]);
	const unreadEvents = rightTab === "events" ? 0 : eventsByLabel.filter((e) => e.id > eventBaseline).length;

	const MAX_IMAGES = 4;
	const addImageFiles = async (files: (File | null)[]) => {
		// 体积校验与缩放走主聊天同一套 useImagePaste；上限裁剪在合并时一次收口（用户驱动的串行交互无竞态）
		const processed: FleetClarifyImage[] = [];
		for (const file of files) {
			if (!file) continue;
			const content = await processImageFile(file);
			// data 在类型上可缺省（ref 引用形态），但粘贴/文件路径产物恒为内联 base64——缺 data 等于没图，直接丢弃
			if (content?.data) processed.push({ data: content.data, mimeType: content.mimeType });
		}
		if (processed.length === 0) return;
		let overflow = false;
		setImages((prev) => {
			const merged = [...prev, ...processed];
			if (merged.length > MAX_IMAGES) overflow = true;
			return merged.slice(0, MAX_IMAGES);
		});
		if (overflow) showNotice(t("fleet.thread.imageLimit"), 2500, "warning");
	};

	/** 选项点击填入：同题已有选项字母则替换，否则追加「题号+字母」token——用户仍可自由编辑再发送 */
	const pickOption = (qIndex: number, key: string) => {
		setInput((prev) => {
			const re = new RegExp(`(^|\\s)${qIndex}[A-Ea-e](?!\\w)`);
			if (re.test(prev)) return prev.replace(re, (_m, p1) => `${p1}${qIndex}${key}`);
			const base = prev.trimEnd();
			return base ? `${base} ${qIndex}${key} ` : `${qIndex}${key} `;
		});
		textareaRef.current?.focus();
	};

	const send = async () => {
		const text = input.trim();
		if ((!text && images.length === 0) || busy || !task) return;
		setBusy(true);
		try {
			const payload = images.length ? images.map((img) => ({ data: img.data, mimeType: img.mimeType })) : undefined;
			await desktopApi.fleet.answerClarify(taskId, text, payload);
			setInput("");
			setImages([]);
			await refresh(taskId);
		} finally {
			setBusy(false);
		}
	};

	const skipSubtask = (subtaskId: string) => {
		void act(() => desktopApi.fleet.skipSubtask(taskId, subtaskId));
	};

	const act = async (fn: () => Promise<unknown>) => {
		setBusy(true);
		try {
			await fn();
			await refresh(taskId);
		} finally {
			setBusy(false);
		}
	};

	if (!task) {
		return <div className={cn("absolute inset-0 z-30 flex items-center justify-center bg-background text-micro text-muted-foreground", !active && "hidden")}>{t("fleet.loading")}</div>;
	}

	return (
		<div className={cn("absolute inset-0 z-30 flex flex-col bg-background", !active && "hidden")} role="region" aria-label={task.title}>
			<header className="flex items-center gap-3 border-b border-border px-4 py-2.5">
				<Antenna className="size-4 text-muted-foreground" aria-hidden="true" />
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<h1 className="truncate text-body font-semibold">{task.title}</h1>
						{meta && (
							<span className={cn("flex items-center gap-1 rounded-full px-2 py-0.5 text-micro", meta.className)}>
								{meta.pulse && <span className="size-1.5 animate-pulse rounded-full bg-amber-500" aria-hidden="true" />}
								{meta.label}
							</span>
						)}
						{stats != null && stats.totals.tokens > 0 && (
							<span className="rounded-full bg-muted/60 px-2 py-0.5 text-micro tabular-nums text-muted-foreground" title={t("fleet.stats.tokensHint")}>
								{t("fleet.stats.tokens", { n: stats.totals.tokens >= 1000 ? `${(stats.totals.tokens / 1000).toFixed(1)}k` : String(stats.totals.tokens) })}
							</span>
						)}
					</div>
					{task.understanding && <p className="truncate text-micro text-muted-foreground">{task.understanding.goal}</p>}
				</div>
				{running && (
					<button type="button" disabled={busy} className="flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-micro hover:bg-muted/60" onClick={() => void act(() => desktopApi.fleet.pauseTask(taskId))}>
						<Pause className="size-3" aria-hidden="true" />
						{t("fleet.pause")}
					</button>
				)}
				{task.status === "paused" && (
					<button type="button" disabled={busy} className="flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-micro hover:bg-muted/60" onClick={() => void act(() => desktopApi.fleet.resumeTask(taskId))}>
						<Play className="size-3" aria-hidden="true" />
						{t("fleet.resume")}
					</button>
				)}
				{!terminal && (
					<button type="button" disabled={busy} className="flex items-center gap-1 rounded-lg border border-red-500/40 px-2 py-1 text-micro font-medium text-red-500 hover:bg-red-500/10" onClick={() => void act(() => desktopApi.fleet.cancelTask(taskId))}>
						<Square className="size-3" aria-hidden="true" />
						{t("fleet.cancel")}
					</button>
				)}
				<button type="button" className="rounded-lg p-1 text-muted-foreground hover:bg-muted/60" onClick={() => close(taskId)} aria-label={t("fleet.closeTab")}>
					<X className="size-4" aria-hidden="true" />
				</button>
			</header>
			{/* 实时执行指示：哪些专家在干什么 + 非 running 活跃态计数（D3）——数据来自子任务状态，无需额外推送链 */}
			{stripVisible && (
				<div className="flex items-center gap-4 border-b border-border/60 bg-bg-panel px-4 py-1.5">
					{runningAgents.map((item) => (
						<span key={item.id} className="flex min-w-0 items-center gap-1.5 text-micro text-muted-foreground">
							<Loader2 className="size-3 shrink-0 animate-spin text-emerald-500" aria-hidden="true" />
							<span className="shrink-0 font-medium text-foreground/85">{item.agent}</span>
							<span className="shrink-0 text-muted-foreground/50">·</span>
							<span className="truncate">{item.title}</span>
						</span>
					))}
					{stageCounts.reworking > 0 && (
						<span className="flex shrink-0 items-center gap-1.5 text-micro text-violet-400">
							<RotateCcw className="size-3" aria-hidden="true" />
							{t("fleet.strip.reworking", { n: String(stageCounts.reworking) })}
						</span>
					)}
					{stageCounts.consulting > 0 && (
						<span className="flex shrink-0 items-center gap-1.5 text-micro text-amber-500">
							<MessagesSquare className="size-3" aria-hidden="true" />
							{t("fleet.strip.consulting", { n: String(stageCounts.consulting) })}
						</span>
					)}
					{stageCounts.queued > 0 && (
						<span className="flex shrink-0 items-center gap-1.5 text-micro text-muted-foreground/70">
							<CircleDashed className="size-3" aria-hidden="true" />
							{t("fleet.strip.queued", { n: String(stageCounts.queued) })}
						</span>
					)}
				</div>
			)}

			<div className="flex min-h-0 flex-1">
				{/* 左栏：指挥蚁线程 */}
				<div className="flex min-w-0 flex-1 flex-col border-r border-border">
					<div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
						{/* 原始需求是任务档案不是对话——文档卡样式（全宽+边框+标签），与聊天气泡视觉分野 */}
						<div className="rounded-lg border border-border/70 bg-bg-panel/40 px-3.5 py-2.5">
							<span className="text-micro font-medium text-muted-foreground">{t("fleet.thread.intake")}</span>
							<p className="mt-1 whitespace-pre-wrap text-body leading-relaxed">{task.intakeText}</p>
						</div>
						{threadItems.map((item) => {
							if (item.kind === "review") {
								return (
									<div key={item.key} className="border-l-2 border-emerald-500/60 pl-3.5">
										<span className="text-micro font-medium text-emerald-500">{t("fleet.thread.reviewReport")}</span>
										<p className="mt-1 whitespace-pre-wrap text-body leading-relaxed">{item.report}</p>
									</div>
								);
							}
							if (item.kind === "impossible") {
								return (
									<div key={item.key} className="border-l-2 border-red-500/60 pl-3.5">
										<span className="text-micro font-medium text-red-500">{t("fleet.thread.impossible")}</span>
										<p className="mt-1 whitespace-pre-wrap text-body leading-relaxed">{item.evidence}</p>
									</div>
								);
							}
							// 用户发言：右对齐气泡——直接复用主聊天 user-turn-bubble 视觉类（同一份 accent 描边/底色语言）
							if (item.role === "user") {
								return (
									<div key={item.key} className="flex w-full min-w-0 flex-col items-end">
										{item.images && item.images.length > 0 && (
											<div className="mb-1.5 flex max-w-[min(82%,64ch)] flex-wrap justify-end gap-2">
												{item.images.map((img, index) => (
													<img key={index} src={`data:${img.mimeType};base64,${img.data}`} alt="" className="size-16 max-h-40 rounded-md border border-border object-cover" />
												))}
											</div>
										)}
										{item.text && <div className="user-turn-bubble w-fit min-w-0 max-w-[min(82%,64ch)] rounded-[14px] border px-3 py-2 text-sm text-foreground [overflow-wrap:anywhere] break-words whitespace-pre-wrap">{item.text}</div>}
									</div>
								);
							}
							// 指挥官发言：平铺全宽无气泡——对齐主聊天助手消息的文档式排版；
							// 编号问题解析成功时升级为结构化问答卡（选项可点击填入输入框）
							if (item.questions) {
								return (
									<div key={item.key} className="min-w-0">
										<span className="text-micro font-medium text-muted-foreground/80">{t("fleet.thread.leader")}</span>
										<div className="mt-1.5 space-y-3.5">
											{item.questions.map((q) => (
												<div key={q.index} className="flex gap-2.5">
													<span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-accent/15 text-[11px] font-semibold text-accent">{q.index}</span>
													<div className="min-w-0 flex-1">
														<p className="whitespace-pre-wrap text-body leading-relaxed">{q.body}</p>
														{q.options.length > 0 && (
															<div className="mt-1.5 space-y-1">
																{q.options.map((o) => (
																	<button type="button" key={o.key} title={t("fleet.thread.pickOption")} onClick={() => pickOption(q.index, o.key)} className="group flex w-full items-start gap-2 rounded-lg border border-border/60 px-2.5 py-1.5 text-left transition-colors hover:border-accent/50 hover:bg-accent/5">
																		<span className="mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded border border-border/80 text-[10px] font-semibold text-muted-foreground transition-colors group-hover:border-accent/60 group-hover:text-accent">{o.key}</span>
																		<span className="min-w-0 text-control leading-relaxed text-foreground/90">{o.text}</span>
																	</button>
																))}
															</div>
														)}
													</div>
												</div>
											))}
										</div>
									</div>
								);
							}
							return (
								<div key={item.key} className="min-w-0">
									<span className="text-micro font-medium text-muted-foreground/80">{t("fleet.thread.leader")}</span>
									<p className="mt-1 whitespace-pre-wrap text-body leading-relaxed">{item.text}</p>
								</div>
							);
						})}
						{task.status === "plan" && <p className="text-micro text-muted-foreground">{t("fleet.thread.drafting")}</p>}
						{leaderStage && (
							<div className="flex items-center gap-2 text-body text-muted-foreground">
								<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
								<span>{leaderThinkingLabel(leaderStage)}</span>
							</div>
						)}
						{task.rejectReason && task.status === "clarify" && <p className="text-micro text-amber-600">{task.rejectReason}</p>}
					</div>
					{canClarify && (
						<div className="border-t border-border px-4 py-3">
							{/* composer 外壳对齐主聊天：圆角卡+边框+浮起阴影是全时间线唯一允许投影的元素；
							    内部 textarea 无边框，工具行（插图/发送）沉底 */}
							<div className="rounded-xl border border-border bg-card shadow-md transition-colors focus-within:border-accent/50">
								{images.length > 0 && (
									<div className="flex flex-wrap gap-2 px-3 pt-3">
										{images.map((img, index) => (
											<div key={index} className="group/img relative">
												<img src={`data:${img.mimeType};base64,${img.data}`} alt="" className="size-14 rounded-md border border-border object-cover" />
												<button
													type="button"
													aria-label={t("fleet.thread.removeImage")}
													className="absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full border border-border bg-card text-muted-foreground opacity-0 shadow-sm transition-opacity group-hover/img:opacity-100 hover:text-foreground"
													onClick={() => setImages((prev) => prev.filter((_, i) => i !== index))}
												>
													<X className="size-2.5" aria-hidden="true" />
												</button>
											</div>
										))}
									</div>
								)}
								<textarea
									ref={textareaRef}
									className="max-h-40 min-h-11 w-full resize-none bg-transparent px-3.5 pt-2.5 pb-1 text-body outline-none placeholder:text-muted-foreground/60"
									placeholder={terminal ? t("fleet.thread.placeholderContinue") : t("fleet.thread.placeholder")}
									value={input}
									onChange={(e) => setInput(e.target.value)}
									onPaste={(e) => {
										const files = Array.from(e.clipboardData.items)
											.filter((it) => it.type.startsWith("image/"))
											.map((it) => it.getAsFile());
										if (files.length === 0) return;
										e.preventDefault();
										void addImageFiles(files);
									}}
									onKeyDown={(e) => {
										if (e.key === "Enter" && !e.shiftKey) {
											e.preventDefault();
											void send();
										}
									}}
								/>
								<div className="flex items-center gap-1 px-2 pb-2">
									<button type="button" aria-label={t("fleet.thread.attachImage")} title={t("fleet.thread.attachImage")} className="flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground" onClick={() => filePickerRef.current?.click()}>
										<ImagePlus className="size-4" aria-hidden="true" />
									</button>
									<input
										ref={filePickerRef}
										type="file"
										accept="image/png,image/jpeg,image/gif,image/webp"
										multiple
										className="hidden"
										onChange={(e) => {
											void addImageFiles(Array.from(e.target.files ?? []));
											e.target.value = "";
										}}
									/>
									<div className="flex-1" />
									<button type="button" disabled={busy || (!input.trim() && images.length === 0)} aria-label={t("fleet.thread.send")} className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-opacity disabled:opacity-40" onClick={() => void send()}>
										<SendHorizontal className="size-3.5" aria-hidden="true" />
									</button>
								</div>
							</div>
						</div>
					)}
				</div>

				{/* 右栏：三 tab 分流——一屏一类信息，不再四块堆叠滚动 */}
				<div className="flex w-[46%] min-w-0 flex-col">
					<div className="flex shrink-0 items-center border-b border-border px-2">
						{(
							[
								{ id: "work" as const, label: t("fleet.tabs.work"), badge: null as number | null, attention: task.status === "awaiting-plan-approval" && rightTab !== "work" },
								{ id: "roster" as const, label: t("fleet.tabs.roster"), badge: null as number | null, attention: false },
								{ id: "events" as const, label: t("fleet.tabs.events"), badge: unreadEvents, attention: false },
							] as const
						).map((tab) => (
							<button type="button" key={tab.id} onClick={() => setRightTab(tab.id)} className={cn("relative flex items-center gap-1.5 px-3 py-2 text-control transition-colors", rightTab === tab.id ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground/85")}>
								{tab.label}
								{tab.badge != null && tab.badge > 0 && <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-foreground">{tab.badge}</span>}
								{tab.attention && <span className="size-1.5 animate-pulse rounded-full bg-amber-500" aria-hidden="true" />}
								{rightTab === tab.id && <span className="absolute inset-x-2.5 bottom-0 h-0.5 rounded-full bg-accent" aria-hidden="true" />}
							</button>
						))}
					</div>
					<div className="min-h-0 flex-1 overflow-y-auto">
						{rightTab === "roster" && <FleetTaskRoster task={task} subtasks={subtasks} liveStats={stats?.live} onChanged={() => void refresh(taskId)} />}
						{rightTab === "events" && <FleetEventTimeline events={eventsByLabel} />}
						{rightTab === "work" && (
							<>
								{task.status === "awaiting-plan-approval" && task.plan && <FleetPlanCard taskId={taskId} plan={task.plan} onChanged={() => void refresh(taskId)} />}
								{(running || task.status === "review" || task.status === "paused") && <FleetBoard subtasks={subtasks} onSkip={skipSubtask} liveStats={stats?.live} />}
								{(task.status === "awaiting-deliverable-approval" || task.status === "done") && (
									<>
										<FleetDelivery taskId={taskId} needsConfirm={task.status === "awaiting-deliverable-approval"} onChanged={() => void refresh(taskId)} />
										<FleetBoard subtasks={subtasks} onSkip={skipSubtask} liveStats={stats?.live} />
									</>
								)}
								{task.status === "failed" && (
									<div className="m-3 rounded-lg border border-red-500/40 bg-bg-panel p-4">
										<p className="text-body font-medium text-red-600">{t("fleet.failed")}</p>
										{task.rejectReason && <p className="mt-1 text-micro text-muted-foreground">{task.rejectReason}</p>}
									</div>
								)}
								{(task.status === "intake" || task.status === "clarify" || task.status === "plan") && (
									<div className="flex h-full items-center justify-center px-6">
										{leaderStage ? (
											<div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card px-8 py-6">
												<Loader2 className="size-6 animate-spin text-primary" aria-hidden="true" />
												<p className="text-body font-medium">{leaderThinkingLabel(leaderStage)}</p>
												<p className="text-micro text-muted-foreground">{t("fleet.leader.thinkingHint")}</p>
											</div>
										) : (
											<p className="text-center text-micro text-muted-foreground">{t("fleet.board.waitingPlan")}</p>
										)}
									</div>
								)}
								{leaderStage && (running || task.status === "review" || task.status === "paused") && (
									<div className="m-3 flex items-center gap-2 rounded-lg border border-violet-500/40 bg-violet-500/5 px-3 py-2 text-micro text-violet-600">
										<Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
										{leaderThinkingLabel(leaderStage)}
									</div>
								)}
							</>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

function leaderThinkingLabel(stage: string): string {
	switch (stage) {
		case "clarify":
			return t("fleet.leader.thinking.clarify");
		case "plan":
			return t("fleet.leader.thinking.plan");
		case "review":
			return t("fleet.leader.thinking.review");
		case "consult":
			return t("fleet.leader.thinking.consult");
		default:
			return stage;
	}
}
