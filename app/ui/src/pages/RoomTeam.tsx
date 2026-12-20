import { useState } from "react";
import { createPortal } from "react-dom";
import { companyApi, type Employee, type Room, type TransferPreview } from "../company";
import { ct } from "../companyCopy";
import { Input } from "../components/ui-shadcn/input";
import { InputShell } from "../components/controls/InputShell";
import { SelectMenu, type SelectOption } from "../components/controls/SelectMenu";
import { Avatar } from "../components/RoomPortrait";
import { isLeader } from "./staffPolicy";
import { validAddress } from "./groupPolicy";
import { B, Sheet } from "./StaffControls";

type Fields = { people: Employee[]; leader: string; appoint: (id: string) => void; address: string; call: (name: string) => void };
export function TeamFields({ people, leader, appoint, address, call }: Fields) {
	const choices = people.filter((p) => isLeader(p) && p.status !== "paused");
	const selected = choices.find((e) => e.id === leader);
	const valid = validAddress(address);
	return (
		<>
			<div className="field">
				<b>{ct("项目负责人")}</b>
				<SelectMenu
					label={ct("项目负责人")}
					value={leader}
					options={[
						...(!selected ? [{ value: leader, label: ct("项目负责人不可用，请重新选择"), disabled: true }] : []),
						...choices.map((e) => ({ value: e.id, label: `${ct(e.name)} · ${ct(e.role)}` })),
					] satisfies SelectOption[]}
					icon="person_raised_hand"
					onChange={appoint}
				/>
				<small>{!selected?.model_chain.length ? ct("请先在员工名册为项目负责人配置模型链") : ct("只负责规划与协调，不占执行名额。")}</small>
			</div>
			<label className="field">
				<b>{ct("大家怎么称呼我")}</b>
				<InputShell icon="alternate_email">
					<Input aria-label={ct("大家怎么称呼我")} value={address} placeholder={ct("老板")} aria-invalid={!valid} maxLength={128} onChange={(e) => call(e.target.value)} />
				</InputShell>
			</label>
			<div className="between team-sample">
				<small aria-live="polite" className={valid ? "" : "red"}>
					{valid ? (address.trim() || ct("老板")) + ct("，报表已经整理好了。") : ct("称呼请使用 1 至 24 个可见文字或数字")}
				</small>
				{address && (
					<B c="link" onClick={() => call("")}>
						{ct("恢复默认称呼")}
					</B>
				)}
			</div>
		</>
	);
}

export function TeamSettings({ room, people, close, reload }: { room: Room; people: Employee[]; close: () => void; reload: () => Promise<void> }) {
	const [initial] = useState(room.team);
	const [leader, setLeader] = useState(initial?.leader ?? ""),
		[address, call] = useState(initial?.address ?? "");
	const [share, setShare] = useState(false);
	const [receipt, preview] = useState<TransferPreview>(),
		[error, fail] = useState(""),
		[busy, wait] = useState(false);
	if (!initial || !room.team) return null;
	const current = people.find((e) => e.id === initial.leader);
	const next = people.find((e) => e.id === leader && isLeader(e) && e.status !== "paused");
	const changed = leader !== initial.leader || !!initial.pending;
	const renamed = address.trim() !== (initial.address ?? "");
	const stale = room.team.generation !== initial.generation || room.team.revision !== initial.revision;
	const summary = receipt?.summary;
	const ready = !room.archived && !busy && !stale && validAddress(address) && (renamed ? leader === initial.leader : changed && !!next && !!receipt && !summary?.blocked);
	async function review() {
		setShare(false);
		wait(true);
		fail("");
		preview(undefined);
		try {
			preview(await companyApi.previewTransfer(room.id, leader));
		} catch (e) {
			fail(ct(String(e)));
		} finally {
			wait(false);
		}
	}
	return createPortal(
		<div className="staff">
			<Sheet
				name={ct("负责人和称呼")}
				close={close}
				off={!ready}
				yes={ct(renamed ? "保存称呼" : "确认交接")}
				save={async () => {
					if (!ready) return;
					try {
						if (renamed) await companyApi.address(room.id, initial.revision, address);
						else if (receipt) await companyApi.transfer(room.id, leader, receipt.scope, share && receipt.summary.canShare);
						await reload();
					} catch (e) {
						preview(undefined);
						throw ct(String(e));
					}
				}}
			>
				<div className="row">
					<Avatar name={current?.name} avatar={current?.avatar ?? null} size="s36" />
					<b>
						{room.title} · {current?.name ?? ct("成员已离开")}
					</b>
				</div>
				<p>{ct(initial.pending ? "旧群有待核对状态。核对后确认交接，不会重放原任务。" : initial.legacy && initial.generation === 1 ? "旧群已绑定通用负责人，原消息、工作区和资料权限不变。" : "称呼只影响本群之后的新回复，清空即恢复默认。")}</p>
				<fieldset disabled={busy} className="team-fields">
					<TeamFields
						people={people}
						leader={leader}
						appoint={(id) => {
							setLeader(id);
							preview(undefined);
							fail("");
						}}
						address={address}
						call={call}
					/>
				</fieldset>
				{stale ? (
					<p role="alert" className="red">
						{ct("群设置已变化，请重新打开")}
					</p>
				) : changed && renamed && leader !== initial.leader ? (
					<p>{ct("请分开保存称呼和交接负责人。")}</p>
				) : (
					changed &&
					!renamed && (
						<>
							<p>
								{(current ? ct(current.name) : "")} → {(next ? ct(next.name) : "")}
							</p>
							<B c="outline" disabled={!next || busy} onClick={review}>
								{ct(busy ? "读取中…" : "核对交接")}
							</B>
							{summary && (
								<div className="team-summary">
									<p>
										{ct("工作中")} {summary.active} · {ct("排队中")} {summary.queued} · {ct("待核对")} {summary.holds} · {ct("未结算")} {summary.unsettled} · {ct("已验收")} {summary.accepted}
									</p>
									{summary.plans.map((p) => (
										<p key={p.id}>
											<b>
												{p.goal} · v{p.version}
											</b>
											<br />
											{ct(p.state === "paused" ? "已暂停" : "进行中")} · {p.owners || ct("待指派")}
											<br />
											{ct("已回复")} {p.delivered} · {ct("复核通过")} {p.reviews} · {ct("阻塞节点")} {p.blocked}
										</p>
									))}
									{summary.canShare && !summary.blocked && (
										<label className="block my-2">
											<input type="checkbox" checked={share} disabled={busy} onChange={e => setShare(e.target.checked)} /> {ct("向新负责人分享任务摘要")}
											<small className="block">{ct("后续受理需求时，允许将上方目标节选、回复数和阻塞数发给新负责人的模型。仅限当前任务版本，不含原文报告。")}</small>
										</label>
									)}
									<small>{ct(summary.blocked ? "请先处理在途、排队或待核对事项，再重新核对。" : "只移交管理职责，旧规划建议失效。不会重派、签收或复制私人记忆。")}</small>
								</div>
							)}
						</>
					)
				)}
				{error && (
					<p className="red" role="alert">
						{error}
					</p>
				)}
			</Sheet>
		</div>,
		document.body,
	);
}
