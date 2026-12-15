import type { Employee } from "../company";
import { ct } from "../companyCopy";
import { MIcon } from "../components/MIcon";
import type { DeviceTarget } from "./api";
import type { BoardPlan } from "./policy";
import { resourceQueues } from "./resourcePolicy";

export function SharedResources({ plans, members }: { plans: BoardPlan[]; members: Employee[] }) {
	const queues = resourceQueues(plans);
	if (!queues.length) return null;
	const name = (id: string) => members.find((x) => x.id === id)?.name ?? ct("成员已离开");
	return (
		<section className="mb-5" aria-label={ct("共享资源")}>
			<b>{ct("共享资源")}</b>
			{queues.map(({ key, owner, held, occupied, waiting }) => (
				<details key={key} className="mt-2 rounded-lg bg-muted p-3 text-caption">
					<summary className="flex cursor-pointer list-none items-center gap-2">
						<MIcon name="schedule" size={16} />
						<span className="min-w-0 flex-1">
							<b className="block truncate">{key}</b>
							<span className="block break-words text-secondary">{owner ? `${name(owner)} · ${ct(held ? "设备待核对释放" : "使用中")}` : ct(occupied ? "设备已占用，等待原群核对释放" : "等待调度")}</span>
						</span>
						<span>
							{ct("等待队列")} · {waiting.length}
						</span>
						<MIcon name="expand_more" size={14} />
					</summary>
					<div className="mt-3 border-0 border-t border-solid border-edge pt-2">
						<b>{ct("本群等待队列")}</b>
						<ol className="my-2 max-h-44 overflow-y-auto">
							{waiting.map((w, i) => (
								<li key={w.id} className="mb-2 break-words">
									<span>
										{i + 1} · {name(w.employee)} · {ct(w.kind === "quick" ? "临时任务" : "主线任务")}
									</span>
									<span className="block text-secondary">{w.title}</span>
								</li>
							))}
						</ol>
						{!waiting.length && <p>{ct("无人等待")}</p>}
						<p className="text-secondary">{ct("新插单可优先，等待满 30 秒后按先后顺序。实际执行还需员工和工作区空闲。")}</p>
						<p className="mt-2">
							{ct("释放条件")} · {ct("当前操作结束后，在原群核对并释放。")}
						</p>
					</div>
				</details>
			))}
		</section>
	);
}

export function TransferChoice({ queue, members, selected, stale, choose }: { queue: DeviceTarget[]; members: Employee[]; selected: string; stale: boolean; choose: (scope: string) => void }) {
	const target = queue.find((q) => q.scope === selected);
	const name = (q: DeviceTarget) => members.find((e) => e.id === q.employeeId)?.name ?? ct("成员已离开");
	return (
		<div className="my-3 rounded-lg bg-muted p-3 text-control">
			<label>
				{ct("核对后的安排")}
				<select className="field mt-1 w-full" value={selected} onChange={(e) => choose(e.target.value)}>
					<option value="">{ct("解除占用，按队列调度")}</option>
					{stale && (
						<option value={selected} disabled>
							{ct("转交对象已变化，请重新核对")}
						</option>
					)}
					{queue.map((q) => (
						<option key={q.turnId} value={q.scope}>
							{ct(q.kind === "quick" ? "临时任务" : "主线任务")} · {name(q)} · {q.node + 1}. {q.title} · v{q.revision}
						</option>
					))}
				</select>
			</label>
			{stale ? (
				<p role="alert" className="mt-2 text-danger">
					{ct("转交对象已变化，请重新核对")}
				</p>
			) : target ? (
				<div className="mt-2 break-words">
					<b>
						{name(target)} · {target.goal}
					</b>
					<p>
						{target.node + 1}. {target.title}
					</p>
					<p className="text-caption text-secondary">{ct("优先启动选定的已批准步骤，可能产生费用。若不能接手，原占用保持不变。")}</p>
				</div>
			) : (
				<p className="mt-2 text-caption text-secondary">{ct("也可指定本群已批准的排队步骤优先接手。")}</p>
			)}
		</div>
	);
}
