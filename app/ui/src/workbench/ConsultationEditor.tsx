import type { Employee } from "../company";
import { ct } from "../companyCopy";
import { consultations, type Plan, type ExecutionPolicy } from "./policy";

export function ConsultationEditor({ plan, people, change }: { plan: Plan; people: Employee[]; change: (policy: ExecutionPolicy) => void }) {
	const grants = consultations(plan);
	const reviewer = plan.independent_review ? plan.nodes.at(-1)?.owner : undefined;
	const options = people.filter((e) => !e.builtin && e.status !== "paused" && e.id !== reviewer && e.model_chain?.[0]?.includes("/"));
	return (
		<div className="mt-2 flex flex-col gap-2">
			<small className="text-secondary">{ct("每步最多请教一次，整项任务最多四次。问答在本群公开，每次请教会调用对方模型、消耗一个派工额度，可能产生费用。暂停或修订后授权失效。")}</small>
			{(!options.length || !!plan.knowledge?.length) && <span>{ct("请使用无共享资料的任务，选择已配置模型的其他执行员工，独立复核人除外。")}</span>}
			{plan.nodes.map((node, i) => {
				const grant = grants.find((g) => g.node === i);
				const peers = plan.knowledge?.length || node.owner === reviewer ? [] : options.filter((e) => e.id !== node.owner);
				if (!grant && !peers.length) return null;
				const label = `${i + 1} · ${people.find((e) => e.id === node.owner)?.name ?? ct("待指派")} · ${ct("工作中请教")}`;
				return (
					<label key={i} className="flex min-w-0 flex-col gap-1">
						<span className="truncate">
							{label} · {node.title}
						</span>
						<select
							className="field"
							aria-label={label}
							disabled={!grant && grants.length >= 4}
							value={grant?.employee ?? ""}
							onChange={(ev) => {
								const next = grants.filter((g) => g.node !== i);
								const chosen = peers.find((p) => p.id === ev.target.value);
								if (chosen) next.push({ node: i, employee: chosen.id, model: chosen.model_chain[0] });
								change({ ...plan.execution, consult: undefined, consults: next });
							}}
						>
							<option value="">{ct("不额外调用模型")}</option>
							{grant && !peers.some((e) => e.id === grant.employee && e.model_chain[0] === grant.model) && (
								<option disabled value={grant.employee}>
									{ct("等待授权核对")}
								</option>
							)}
							{peers.map((e) => (
								<option key={e.id} value={e.id}>
									{e.name} · {e.role} · {e.model_chain[0]}
								</option>
							))}
						</select>
					</label>
				);
			})}
		</div>
	);
}
