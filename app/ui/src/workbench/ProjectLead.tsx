import { useEffect, useRef, useState } from "react";
import type { Employee, Room } from "../company";
import { ct } from "../companyCopy";
import { Sheet } from "../pages/StaffControls";
import { MIcon } from "../components/MIcon";
import { workApi, type LeadBrief } from "./api";
import { canCoordinate, teamSnapshot, withAnswers } from "./leaderPolicy";
import type { NewPlan } from "./Tasks";

/** A deliberate user action starts one tool-free request. Never run a model
 * from a mount effect (StrictMode, navigation and reloads must stay inert). */
export function ProjectLead({
 leader,
	room,
	members,
	initial,
	close,
	review,
}: {
	room: Room;
 leader?:Employee;
	members: Employee[];
	initial: string;
	close: () => void;
	review: (draft: NewPlan) => void;
}) {
	const [goal, edit] = useState(initial),
		[answers, answer] = useState<string[]>([]),
		[proposal, set] = useState<LeadBrief>(),
		[error, fail] = useState(""),
		[busy, wait] = useState(false);
	const [snapshot] = useState(() => teamSnapshot(room, members));
	const stale = snapshot !== teamSnapshot(room, members) || !canCoordinate(room, members);
	const generation = useRef(0);
	useEffect(
		() => () => {
			generation.current++;
		},
		[],
	);
	const questions = proposal?.questions ?? [];
	const input = withAnswers(goal.trim(), questions, answers);
	const tooLong = new TextEncoder().encode(input).length > 4096;
	const people = members.filter((p) => !p.builtin && p.status !== "paused");
	const options = [...new Set((leader?.model_chain??[]).filter((m) => m.includes("/")))];
	const [model, choose] = useState(() => options[0] || "");
	function reset(value: string) {
		edit(value);
		answer([]);
		set(undefined);
		fail("");
	}
	async function plan() {
		if (!input || tooLong || busy || stale || !options.includes(model)) return;
		const ticket = ++generation.current;
		wait(true);
		fail("");
		try {
			const brief = await workApi.lead(room.id, input, model);
			if (ticket !== generation.current) return;
			edit(input);
			answer([]);
			set(brief);
		} catch {
			if (ticket === generation.current) fail(ct("未取得有效方案，请核对模型和群成员后重试。没有派工。"));
		} finally {
			if (ticket === generation.current) wait(false);
		}
	}
	const draft = error ? null : proposal?.plan;
	return (
		<div className="staff workbench-scope">
			<Sheet name={(leader?.name ?? ct("项目负责人")) + " · " + room.title} wide close={close}>
				<div className="flex flex-col gap-3 text-control">
					<div className="flex flex-wrap items-center gap-2 text-caption text-secondary">
						<MIcon name="account_tree" />
						<b>{ct("需求理解")}</b>
						<MIcon name="chevron_right" />
						{ct("分工与依赖")}
						<MIcon name="chevron_right" />
						{ct("先确认计划再实施")}
					</div>
					<label className="flex flex-col gap-1">
						<b>{ct("工作目标")}</b>
						<textarea
							className="w-full resize-y"
							rows={Math.min(7, Math.max(3, goal.split("\n").length))}
							value={goal}
							disabled={busy}
							onChange={(e) => reset(e.target.value)}
							placeholder={ct("写明需求、交付物和限制。不会自动带入历史消息。")}
						/>
					</label>
					<label className="flex flex-wrap items-center gap-2">
						<b>{ct("规划模型")}</b>
						{options.length ? (
							<select
								aria-label={ct("规划模型")}
								value={model}
								disabled={busy}
								onChange={(e) => {
									choose(e.target.value);
									reset(goal);
								}}
							>
								{options.map((key) => (
									<option key={key} value={key}>
										{key}
									</option>
								))}
							</select>
						) : (
							<small>{ct("请先在员工名册为项目负责人配置模型链")}</small>
						)}
					</label>
					<details className="rounded-lg border border-solid border-edge p-3">
						<summary className="cursor-pointer">
							{ct("可分配成员")} · {people.length}
						</summary>
						{people.map((e) => (
							<div key={e.id} className="mt-2 flex flex-wrap items-center gap-2">
								<b>{e.name}</b>
								<span>{e.role}</span>
								<span className="text-caption text-secondary">{e.skills.slice(0, 12).join(" · ")}</span>
							</div>
						))}
					</details>
					{stale ? (
						<div className="text-danger" role="alert">
							{ct("群聊或成员状态已变化，请重新规划")}
						</div>
					) : (
						<>
							{proposal && (
								<div className="rounded-xl bg-muted p-4">
									<b>{ct("需求理解")}</b>
									<div className="mt-2 whitespace-pre-wrap break-words">{proposal.understanding}</div>
								</div>
							)}
							{questions.length > 0 && (
								<>
									<b>{ct("请先补充以下信息")}</b>
									{questions.map((question, i) => (
										<label key={i} className="flex flex-col gap-1">
											{i + 1}. {question}
											<textarea
												rows={2}
												value={answers[i] ?? ""}
												disabled={busy}
												onChange={(e) => {
													const v = e.target.value;
													answer((prev) => {
														const next = prev.slice();
														next[i] = v;
														return next;
													});
												}}
											/>
										</label>
									))}
								</>
							)}
							{draft && (
								<>
									<b>
										{ct("分工与依赖")} · {new Set(draft.nodes.map((n) => n.owner)).size} {ct("位员工")}
									</b>
									{draft.nodes.map((node, i) => (
										<div className="flex items-start gap-3 rounded-lg bg-muted p-3" key={i}>
											<span className="text-secondary">{i + 1}</span>
											<div className="min-w-0 flex-1">
												<b>{people.find((e) => e.id === node.owner)?.name}</b>
												<div className="break-words">{node.title}</div>
											</div>
											<span className="text-caption text-secondary">
												{node.after.length ? ct("等待步骤") + " " + node.after.map((k) => k + 1).join("、") : ct("无依赖")}
											</span>
										</div>
									))}
									<div>
										<b>{ct("验收要求")}</b>
										<div className="mt-1 whitespace-pre-wrap break-words">{draft.criteria}</div>
									</div>
									<small>{ct("无依赖不代表同时执行。共用工作目录时按队列执行。")}</small>
								</>
							)}
							{tooLong && <div className="text-danger">{ct("需求和补充信息合计不能超过 4096 字节。")}</div>}
							{error && (
								<div className="text-danger" role="alert">
									{error}
								</div>
							)}
							<div className="text-caption text-secondary">
								{ct("仅发送需求、负责人岗位与职责、执行成员资料与负载。无工具，可能产生费用。")}
							</div>
							<div className="flex flex-wrap justify-end gap-2">
								<button className="surface" onClick={close}>
									{ct(busy ? "关闭并忽略结果" : "取消")}
								</button>
								<button className={draft ? "surface" : "primary"} disabled={busy || !input || tooLong || !options.includes(model)} onClick={plan}>
									{ct(busy ? "正在规划…" : draft ? "重新规划" : questions.length ? "补充并重新规划" : "理解需求并分工")}
								</button>
								{draft && proposal && (
									<button
										className="primary"
										disabled={busy}
										onClick={() =>
											review({ kind: "main", goal: initial, lead: { plan: draft, scope: proposal.scope, understanding: proposal.understanding, snapshot } })
										}
									>
										{ct("核对与编辑计划")}
									</button>
								)}
							</div>
						</>
					)}
				</div>
			</Sheet>
		</div>
	);
}
