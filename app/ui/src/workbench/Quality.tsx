import { ct } from "../companyCopy";
import { MIcon } from "../components/MIcon";
import { Input } from "../components/ui-shadcn/input";
import { type BoardPlan, type Plan, type QualityCheck, type QualityResult, validChecks } from "./policy";

const ruleLabel = { nonempty: "非空文本", json: "JSON 对象或数组" } as const;
const states: Record<QualityResult["state"], string> = {
	passed: "检查通过",
	pending: "等待交付",
	missing: "文件缺失",
	empty: "文件为空",
	invalid_json: "JSON 格式无效",
	unverifiable: "产物无法核验",
};
export function QualityEditor({ plan, change }: { plan: Plan; change: (checks: QualityCheck[]) => void }) {
	const checks = plan.quality_checks ?? [];
	let count = plan.nodes.length - (plan.independent_review ? 1 : 0);
	const patch = (i: number, part: Partial<QualityCheck>) => change(checks.map((c, k) => (k === i ? { ...c, ...part } : c)));
	return (
		<details className="text-caption">
			<summary className="cursor-pointer">
				{ct("产物检查")} · {checks.length}/8
			</summary>
			{checks.map((c, i) => (
				<div key={i} className="my-2 border-0 border-t border-solid border-edge pt-2">
					<div className="flex items-center gap-2">
						<Input
							className="field min-w-0 flex-1"
							aria-label={ct("检查文件路径")}
							placeholder="reports/result.json"
							value={c.file}
							maxLength={500}
							onChange={(e) => patch(i, { file: e.target.value })}
						/>
						<button
							type="button"
							className="co-btn is-sm is-ghost"
							aria-label={ct("移除检查")}
							onClick={() => change(checks.filter((_, k) => k !== i))}
						>
							<MIcon name="close" />
						</button>
					</div>
					<div className="mt-2 flex flex-wrap gap-1" role="group" aria-label={ct("检查类型")}>
						{(["nonempty", "json"] as const).map((rule) => (
							<button
								key={rule}
								type="button"
								className={"co-btn is-sm " + (c.rule === rule ? "is-primary" : "")}
								aria-pressed={c.rule === rule}
								onClick={() => patch(i, { rule })}
							>
								{ct(ruleLabel[rule])}
							</button>
						))}
					</div>
					<div className="mt-1 flex flex-wrap gap-1" role="group" aria-label={ct("步骤")}>
						{plan.nodes.slice(0, Math.max(count, 0)).map((n, node) => (
							<button
								key={node}
								type="button"
								className={"co-btn is-sm " + (c.node === node ? "is-primary" : "")}
								title={n.title}
								aria-pressed={c.node === node}
								onClick={() => patch(i, { node })}
							>
								{ct("步骤")} {node + 1}
							</button>
						))}
					</div>
				</div>
			))}
			{!validChecks(plan) && <p className="my-2 text-danger">{ct("请核对检查项及其对应步骤。")}</p>}
			<button
				type="button"
				className="co-btn is-sm mt-2"
				disabled={checks.length >= 8 || count <= 0}
				onClick={() => change([...checks, { file: "", node: 0, rule: "nonempty" }])}
			>
				<MIcon name="add" />
				{ct("添加检查")}
			</button>
		</details>
	);
}

/** The backend owns the verdict. Show the checked candidate, not artifact text. */
export function QualityResults({ plan }: { plan: BoardPlan }) {
	if (!plan.plan.quality_checks?.length) return null;
	const report = plan.quality;
	return (
		<section className="my-2 border-0 border-t border-solid border-edge pt-2 text-caption">
			<b>{ct("产物检查")}</b>
			{report?.rev !== plan.rev ? (
				<p className="text-secondary">{ct("产物无法核验")}</p>
			) : (
				report.results.map((r) => (
					<div className="mt-2 break-words" key={JSON.stringify(r.check)}>
						<div>
							{ct("步骤")} {r.check.node + 1} · <code>{r.check.file}</code> · {ct(ruleLabel[r.check.rule])}
						</div>
						<div className={r.state === "passed" || r.state === "pending" ? "text-secondary" : "text-danger"}>
							{ct(states[r.state])}
							{r.digest && " · " + r.digest.slice(0, 12)}
						</div>
					</div>
				))
			)}
		</section>
	);
}
