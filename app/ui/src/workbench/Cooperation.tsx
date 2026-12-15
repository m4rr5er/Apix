import type { Employee } from "../company";
import { helpLabel } from "./HelpRequest";
import { ct } from "../companyCopy";
import type { BoardPlan } from "./policy";

const waiting = { budget: "等待派工额度", employee: "等员工空闲", hold: "等待目录核对", device: "等设备释放", directory: "等工作区释放", slots: "等待执行位", review: "等待授权核对" };
const states = { asking: "等待答复", answered: "答复已发布", received: "答复已送达", unknown: "送达待核对", interrupted: "未收到有效答复", queued: "已移交至队列" };
export function waitReason(item: BoardPlan, index: number) {
	const turn = item.turns[index];
	if (item.state === "paused" && (!turn || turn.status === "queued")) return "已暂停";
	if (!turn && item.state === "active" && item.plan.nodes[index].after.some((k) => item.quality?.results.some((r) => r.check.node === k && r.state !== "passed"))) return "等待产物检查通过";
	const key = item.waits?.[index];
	return key ? waiting[key] : undefined;
}
export function Cooperation({ item, members }: { item: BoardPlan; members: Employee[] }) {
	const rows = item.exchanges;
	if (!rows?.length && !item.help && !item.device_receipts?.length) return null;
	const name = (id: string) => members.find((e) => e.id === id)?.name ?? ct("成员已离开");
	return (
		<div className="my-2 flex max-h-36 flex-col gap-1 overflow-y-auto rounded-lg bg-muted p-2 text-caption" aria-label={ct("协作记录")}>
			{item.device_receipts?.map((x, i) => (
				<div key={i} className="break-words">
					<time className="text-dim">{new Date(x.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time> · {ct("设备已转交")} · {x.device} · {name(x.from)} → {name(x.to)} · v{x.revision}
				</div>
			))}
			{item.help && (
				<div className="break-words">
					{item.help.node + 1} · {helpLabel(item.help)} · {item.help.question}
				</div>
			)}
			{rows?.map((x) => (
				<div className="flex items-baseline gap-2" key={`${x.kind}-${x.source}-${x.receiver}`}>
					<time className="text-dim">{new Date(x.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
					<span className="min-w-0 flex-1 break-words">
						{x.source + 1} · {name(item.plan.nodes[x.source].owner)} {x.kind === "consult" ? ct("请教") : "→"} {x.receiver != null ? `${x.receiver + 1} · ` : ""}
						{name(x.target)}
					</span>
					<span className={x.phase === "unknown" || x.phase === "interrupted" ? "text-danger" : "text-secondary"}>{ct(states[x.phase])}</span>
				</div>
			))}
		</div>
	);
}
