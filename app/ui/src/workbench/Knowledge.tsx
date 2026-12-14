import { useEffect, useState } from "react";
import { useAtomValue } from "jotai";
import { projectsAtom } from "../atoms";
import type { Employee, Room } from "../company";
import { ct } from "../companyCopy";
import { Input } from "../components/ui-shadcn/input";
import { Sheet } from "../pages/StaffControls";
import { workApi } from "./api";
import { type KnowledgeBoard, type KnowledgeRef, type Publication, selectReference } from "./policy";

export function canShare(room: Room) {
	return !!room.project_id && !room.archived && room.kind === "group" && !room.employee_ids.includes("builtin-hr");
}

/** Do not display a previous room's response, even for a single render. */
function useKnowledge(room: Room) {
	const project = useAtomValue(projectsAtom).find((p) => p.id === room.project_id && !p.archived && canShare(room));
	const [data, set] = useState<KnowledgeBoard>(),
		[error, fail] = useState(false),
		[revision, reload] = useState(0);
	const audience = JSON.stringify(room.employee_ids);
	const id = project?.id;
	useEffect(() => {
		let live = true;
		set(undefined);
		fail(false);
		if (id)
			void workApi
				.knowledge(room.id, id)
				.then((v) => {
					if (live) {
						if (JSON.stringify(v.scope.members) === audience) set(v);
						else fail(true);
					}
				})
				.catch(() => {
					if (live) fail(true);
				});
		return () => {
			live = false;
		};
	}, [id, room.id, audience, revision]);
	const board =
		data && data.scope.project === id && data.scope.room === room.id && JSON.stringify(data.scope.members) === audience ? data : undefined;
	const status = !project ? (
		<p>{ct("未绑定有效项目，无法使用项目记忆。")}</p>
	) : error ? (
		<button type="button" className="co-btn is-sm" onClick={() => reload((n) => n + 1)}>
			{ct("无法读取共享资料，点击重试")}
		</button>
	) : !board ? (
		<p>{ct("加载中…")}</p>
	) : null;
	return { board, project, status, set };
}

type Draft = { item?: Publication; withdraw: boolean };
/** Only the owner edits this register. The frozen scope is echoed to Rust for comparison. */
export function SharedKnowledge({ room, members, changed }: { room: Room; members: Employee[]; changed: () => void }) {
	const { board, project, status, set } = useKnowledge(room);
	const [draft, edit] = useState<Draft>(),
		[key, name] = useState(""),
		[body, write] = useState(""),
		[source, cite] = useState("");
	if (!board || !project) return status;
	function begin(item?: Publication, withdraw = false) {
		edit({ item, withdraw });
		name(item?.reference.key ?? "");
		write(item?.body ?? "");
		cite(withdraw ? "" : (item?.source ?? ""));
	}
	const audience = board.scope.members.map((id) => members.find((m) => m.id === id)?.name ?? id).join("、");
	const conflict = !draft?.item && board.items.some((i) => i.reference.key === key.trim());
	return (
		<div className="flex flex-col gap-3 break-words">
			<div className="flex items-center justify-between gap-2">
				<b className="min-w-0">{project.name}</b>
				<button className="co-btn is-sm is-primary shrink-0" onClick={() => begin()}>
					{ct("发布资料")}
				</button>
			</div>
			<p className="text-caption text-secondary">
				{ct("本群授权成员")} · {audience}
				<br />
				{ct("只在任务中引用时发送给执行人。不会同步私人笔记。")}
			</p>
			{!board.items.length && <p className="text-secondary">{ct("本群还没有共享资料。")}</p>}
			{board.items.map((i) => (
				<details className="border-0 border-t border-solid border-edge pt-2" key={i.reference.key}>
					<summary className="cursor-pointer">
						<b>{i.reference.key}</b> · v{i.reference.rev}{" "}
						<span className={i.active ? "text-secondary" : "text-danger"}>
							{ct(i.active ? "可引用" : i.body ? "待重新授权" : "已撤回")}
						</span>
					</summary>
					<p className="my-2 whitespace-pre-wrap">{i.body}</p>
					<p className="text-caption text-secondary">
						{ct("老板发布")} · {new Date(i.created).toLocaleString()} · {i.reference.digest.slice(0, 10)}
						<br />
						{i.source}
					</p>
					<div className="mt-2 flex flex-wrap gap-2">
						<button className="co-btn is-sm" onClick={() => begin(i)}>
							{ct("发布新版本")}
						</button>
						{i.body && (
							<button className="co-btn is-sm is-ghost" onClick={() => begin(i, true)}>
								{ct("撤回资料")}
							</button>
						)}
					</div>
				</details>
			))}
			{draft && (
				<div className="staff workbench-scope">
					<Sheet
						name={ct(draft.withdraw ? "撤回资料" : draft.item ? "发布新版本" : "发布资料")}
						close={() => edit(undefined)}
						yes={ct(draft.withdraw ? "确认撤回" : "确认发布")}
						off={conflict || !key.trim() || !source.trim() || (!draft.withdraw && !body.trim())}
						save={async () => {
							try {
								const next = await workApi.knowledge(room.id, project.id, {
									scope: board.scope,
									key,
									expected: draft.item?.reference.rev ?? 0,
									source,
									body: draft.withdraw ? null : body,
								});
								set(next);
								changed();
							} catch (e) {
								throw new Error(
									ct(
										String(e) === "Publication changed" || String(e) === "Audience changed"
											? "版本或成员已变化。请重新打开共享资料并核对。"
											: "保存失败，请检查项目、资料长度和授权范围。",
									),
								);
							}
						}}
					>
						<div className="flex flex-col gap-3 break-words text-control">
							<b>
								{project.name} · {room.title}
							</b>
							<p>
								{ct("本群授权成员")} · {audience}
							</p>
							<label>
								{ct("资料名称")}
								<Input className="field" value={key} disabled={!!draft.item} maxLength={40} onChange={(e) => name(e.target.value)} />
							</label>
							{conflict && <p className="text-danger">{ct("已有同名资料，请从原资料发布新版本。")}</p>}
							{!draft.withdraw && (
								<label>
									{ct("已确认的项目决定")}
									<textarea className="field w-full" rows={5} maxLength={1000} value={body} onChange={(e) => write(e.target.value)} />
								</label>
							)}
							<label>
								{ct(draft.withdraw ? "撤回原因" : "资料来源")}
								<Input className="field" value={source} maxLength={180} onChange={(e) => cite(e.target.value)} />
							</label>
							<p className="text-caption text-secondary">{ct("请勿填写凭据或私人信息。正文和来源都会随引用发送。")}</p>
							{draft.item && (
								<p className="text-caption text-danger">
									v{draft.item.reference.rev} → v{draft.item.reference.rev + 1} ·{" "}
									{ct("引用旧版的任务会暂停，并请求停止执行。已发送的内容无法收回。")}
								</p>
							)}
						</div>
					</Sheet>
				</div>
			)}
		</div>
	);
}

/** A newer version must never silently replace the owner's original selection. */
export function ReferencePicker({
	room,
	selected,
	change,
}: {
	room: Room;
	selected: KnowledgeRef[];
	change: (refs: KnowledgeRef[]) => void;
}) {
	const { board, status } = useKnowledge(room);
	const options = board?.items.filter((i) => i.active) ?? [];
	if (!selected.length && (!canShare(room) || (board && !options.length))) return null;
	return (
		<div className="flex flex-col gap-2 text-caption">
			<b>
				{ct("本次依据")} · {ct("可选，最多四条，发送给本任务所有执行人")}
			</b>
			{status}
			{selected
				.filter((k) => !options.some((i) => i.reference.digest === k.digest))
				.map((k) => (
					<button type="button" key={k.key} className="co-btn is-sm" onClick={() => change(selectReference(selected, k))}>
						{ct("移除引用")} · {k.key} v{k.rev}
					</button>
				))}
			<div className="max-h-48 overflow-y-auto">
				{options.map((i) => {
					const k = i.reference,
						on = selected.some((s) => s.digest === k.digest);
					return (
						<div className="mb-2 break-words" key={k.key}>
							<button
								type="button"
								className={"co-btn is-sm " + (on ? "is-primary" : "")}
								aria-pressed={on}
								disabled={selected.length >= 4 && !selected.some((s) => s.key === k.key)}
								onClick={() => change(selectReference(selected, k))}
							>
								{k.key} · v{k.rev}
							</button>
							<div className="mt-1 whitespace-pre-wrap text-secondary">
								{i.body} · {i.source}
							</div>
						</div>
					);
				})}
			</div>
			{!!selected.length && <p>{ct("更换引用会重开所有节点。请先核对已执行的操作。")}</p>}
		</div>
	);
}
