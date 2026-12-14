import { useState } from "react";
import type { Employee } from "../company";
import { TextRecovery } from "./TextRecovery";
import { ct } from "../companyCopy";
import { workApi, type Evidence } from "./api";
import type { Plan } from "./policy";

/** Never replace a plan while the user is editing. Applying a proposal is a
 * separate decision from dispatching the work. */
export function Suggestions({
	roomId,
	plan,
	people,
	apply,
}: {
	roomId: string;
	plan: Plan;
	people: Employee[];
	apply: (value: Plan) => void;
}) {
	const [busy, lock] = useState(false),
		[error, fail] = useState("");
	const [candidate, set] = useState<{ source: Plan; proposal: Plan; roster: string } | null>(null);
	const planner = people.find((p) => p.id === plan.nodes[0]?.owner);
	const roster = JSON.stringify(people.map((p) => [p.id, p.role, p.skills, p.model_chain]));
	const current = candidate?.source === plan && candidate.roster === roster ? candidate.proposal : null;
	async function suggest() {
		if (!planner || busy) return;
		lock(true);
		fail("");
		set(null);
		try {
			const proposal = await workApi.preview(roomId, plan, planner.id);
			set({ source: plan, proposal, roster });
		} catch {
			fail(ct("无法生成有效计划，请手动安排或重新生成。"));
		} finally {
			lock(false);
		}
	}
	return (
		<details className="text-caption">
			<summary className="cursor-pointer">{ct("智能拆分")}</summary>
			<p className="my-2 text-secondary">
				{ct("将目标、验收要求和成员岗位技能交给首步员工的模型，仅生成建议，不执行任务。")} {planner?.name}
			</p>
			<button type="button" className="co-btn is-sm" disabled={busy || !plan.goal.trim() || !planner} onClick={() => void suggest()}>
				{ct(busy ? "正在规划…" : "生成计划建议")}
			</button>
			{error && (
				<p role="alert" className="text-danger">
					{error}
				</p>
			)}
			{candidate && !current && <p>{ct("计划或成员已变更，请重新生成。")}</p>}
			{current && (
				<div className="my-2 rounded-lg bg-muted p-3">
					<p>{current.criteria}</p>
					{current.nodes.map((n, i) => (
						<p key={i}>
							{i + 1}. {people.find((e) => e.id === n.owner)?.name} · {n.title}{" "}
							{n.after.length > 0 && " ← " + n.after.map((k) => k + 1).join(", ")}
						</p>
					))}
					<button
						type="button"
						className="co-btn is-sm"
						onClick={() => {
							apply(current);
							set(null);
						}}
					>
						{ct("采用建议，替换当前步骤")}
					</button>
				</div>
			)}
		</details>
	);
}
/** Only read the evidence for an explicitly opened attempt. */
export function AttemptEvidence({ roomId, id, reload }: { roomId: string; id: string; reload?: () => void }) {
	const [busy, lock] = useState(false),
		[data, set] = useState<Evidence | null>(null),
		[error, fail] = useState(false);
	async function load() {
		if (busy) return;
		lock(true);
		fail(false);
		set(null);
		try {
			set(await workApi.evidence(roomId, id));
		} catch {
			fail(true);
		} finally {
			lock(false);
		}
	}
	return (
		<div className="my-2 text-caption text-secondary">
			<button className="co-btn is-sm is-ghost" disabled={busy} onClick={() => void load()}>
				{ct(busy ? "读取中…" : "检查点与工具回执")}
			</button>
			{error && (
				<p role="alert" className="text-danger">
					{ct("检查点无法核实，请核对实际操作。")}
				</p>
			)}
			{data && (
				<>
					<p>
						{ct("已收到回执")} {data.completed}/{data.started} · {ct("执行失败")} {data.failed}
					</p>
					{data.started !== data.completed && <p className="text-danger">{ct("仍有操作结果未知，不要重复执行。")}</p>}
					{data.actions.map((a) => (
						<p key={a.reference} className="break-words">
							{a.name} · {a.reference.slice(0, 10)} ·{" "}
							{ct(a.status === "end" ? "已收到回执" : a.status === "failed" ? "执行失败" : "执行结果未知")}{" "}
							{a.decision && ct(a.decision === "applied" ? "已生效" : a.decision === "absent" ? "未生效" : "已另行处理")}
						</p>
					))}
					{data.recovery && reload && (
						<TextRecovery roomId={roomId} id={id} preview={data.recovery} progress={data.latest?.progress ?? ""} reload={reload} />
					)}
					{data.latest ? (
						<>
							<p>
								v{data.latest.rev} · #{data.latest.seq} · {data.latest.phase}
							</p>
							<p className="whitespace-pre-wrap break-words">{data.latest.progress}</p>
						</>
					) : (
						<p>{ct("当前版本暂无检查点")}</p>
					)}
				</>
			)}
		</div>
	);
}
