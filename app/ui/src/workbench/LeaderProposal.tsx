import { useRef, useState } from "react";
import { companyApi, type LeaderCard, type CardAction } from "../company";
import { ct } from "../companyCopy";
import { Avatar } from "../components/RoomPortrait";
import { Input } from "../components/ui-shadcn/input";

const fields = [
	["name", "姓名", 40],
	["role", "岗位", 60],
	["purpose", "岗位职责", 800],
	["persona", "人格提示词", 400],
] as const;

/** A card is issued by the native store, never inferred from chat Markdown. */
export function LeaderProposal({ room, message, card, active }: { room: string; message: string; card: LeaderCard; active: boolean }) {
	const [snapshot, setSnapshot] = useState(card);
	const [editing, edit] = useState(false),
		[draft, set] = useState(card.draft),
		[models, changeModels] = useState(card.draft.models.join("\n"));
	const [busy, wait] = useState(false),
		[error, fail] = useState(false);
	const lock = useRef(false);
	const canAct = active && snapshot.state === "draft";
	const profile = editing && canAct ? draft : snapshot.draft;
	function reset() {
		set(snapshot.draft);
		changeModels(snapshot.draft.models.join("\n"));
		edit(false);
		fail(false);
	}
	async function act(action: CardAction) {
		if (lock.current || !canAct) return;
		lock.current = true;
		wait(true);
		fail(false);
		try {
			const next = await companyApi.leaderCard(room, message, snapshot.revision, action);
			setSnapshot(next);
			set(next.draft);
			changeModels(next.draft.models.join("\n"));
			edit(false);
		} catch {
			fail(true);
		} finally {
			wait(false);
			lock.current = false;
		}
	}
	return (
		<article className="w-80 max-w-full break-words rounded-xl border border-solid border-edge bg-paper p-4 text-control">
			<div className="mb-3 flex items-center gap-2">
				<Avatar avatar={{ style: "personas", seed: profile.name, options: { backgroundColor: ["c5def5"] } }} name={profile.name} />
				<div className="min-w-0 flex-1">
					<b>{profile.name}</b>
					<small className="block text-caption text-secondary">{profile.role}</small>
				</div>
				<span className="text-caption text-mark">{ct("专用项目 Leader")}</span>
			</div>
			{editing && canAct ? (
				<fieldset disabled={busy} className="grid min-w-0 gap-2 border-0 p-0">
					{fields.map(([id, label, max]) => (
						<label key={id} className="grid gap-1 text-caption">
							{ct(label)}
							<Input size="sm" className="w-full min-w-0 rounded-md border border-solid border-edge bg-muted p-2 text-control text-ink" maxLength={max} value={draft[id]} onChange={(ev) => set({ ...draft, [id]: ev.target.value })} />
						</label>
					))}
					<label className="grid gap-1 text-caption">
						{ct("模型链（每行一个 provider/model）")}
						<textarea className="w-full min-w-0 rounded-md border border-solid border-edge bg-muted p-2 text-control text-ink" rows={2} value={models} maxLength={804} onChange={(ev) => changeModels(ev.target.value)} />
					</label>
				</fieldset>
			) : (
				<div className="grid gap-2">
					<p>{profile.purpose}</p>
					<small className="text-caption text-secondary">{profile.persona}</small>
					<div className="text-caption">
						{ct("模型链")} · {profile.models.join(" → ")}
					</div>
				</div>
			)}
			<div className="mt-3 border-0 border-t border-solid border-edge pt-2 text-caption text-secondary">{ct("独立记忆，仅在授权范围内使用")}</div>
			{error && (
				<p role="alert" className="text-caption text-[var(--err)]">
					{ct("请核对岗位和模型，或刷新会话后重试。")}
				</p>
			)}
			{canAct ? (
				<>
					<p className="my-2 text-caption text-secondary">{ct("仅负责规划和协调，不执行工作。确认后由 HR 建档，不自动加入群聊。")}</p>
					<div className="flex flex-wrap gap-2">
						{editing ? (
							<>
								<button disabled={busy} className="co-btn" onClick={reset}>
									{ct("取消编辑")}
								</button>
								<button
									disabled={busy}
									className="co-btn is-primary"
									onClick={() =>
										void act({
											action: "revise",
											draft: {
												...draft,
												models: models
													.split("\n")
													.map((s) => s.trim())
													.filter(Boolean),
											},
										})
									}
								>
									{ct("保存修改")}
								</button>
							</>
						) : (
							<>
								<button disabled={busy} className="co-btn" onClick={() => void act({ action: "cancel" })}>
									{ct("取消")}
								</button>
								<button disabled={busy} className="co-btn" onClick={() => edit(true)}>
									{ct("调整配置")}
								</button>
								<button disabled={busy} className="co-btn is-primary" onClick={() => void act({ action: "confirm" })}>
									{ct("确认创建")}
								</button>
							</>
						)}
					</div>
				</>
			) : (
				<p role="status" className="mt-2 text-caption text-mark">
					{ct(snapshot.state === "created" ? "已由 HR 建档" : snapshot.state === "cancelled" ? "已取消" : "此岗位卡已失效")}
				</p>
			)}
		</article>
	);
}
