import { useEffect, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { projectsAtom } from "../atoms";
import { companyApi, type Employee, type Room, type GroupFolder } from "../company";
import { ct } from "../companyCopy";
import { MIcon } from "../components/MIcon";
import { Input } from "../components/ui-shadcn/input";
import { InputShell } from "../components/controls/InputShell";
import { SelectMenu, type SelectOption } from "../components/controls/SelectMenu";
import { MemberPicker } from "../components/controls/MemberPicker";
import { WorkspaceChoice } from "../workbench/WorkspaceChoice";
import { B, Sheet } from "./StaffControls";
import { isLeader } from "./staffPolicy";
import { TeamFields } from "./RoomTeam";
import { validGroupTitle, validAuthor, validAddress } from "./groupPolicy";

export function GroupSetup({ people, initial, close, enter }: { people: Employee[]; initial?: Employee; close: () => void; enter: (r: Room) => void }) {
	const projects = useAtomValue(projectsAtom).filter((p) => !p.archived && p.id !== "builtin-chat");
	const [leader, appoint] = useState("builtin-project-leader"),
		[address, call] = useState("");
	const [ids, pick] = useState(initial && !initial.builtin && !isLeader(initial) ? [initial.id] : []),
		[title, rename] = useState("");
	const [folder, choose] = useState<GroupFolder>(),
		[pending, wait] = useState(false),
		[error, fail] = useState(""),
		[tree, setTree] = useState(false),
		[project, bind] = useState(""),
		[head, baseline] = useState<string | null>(null);
	const [author, setAuthor] = useState({ name: "", email: "" }),
		[source, select] = useState("custom"),
		seq = useRef(0);
	useEffect(
		() => () => {
			seq.current++;
		},
		[],
	);
	const members = people.filter((x) => !x.builtin && !isLeader(x) && ids.includes(x.id));
	const name =
		title.trim() ||
		Array.from(members.map((m) => m.name).join("、"))
			.slice(0, 40)
			.join("");
	const linked = projects.find((p) => p.id === project);
	const github = folder?.github?.find((p) => "github:" + p.id === source);
	const gitOptions: SelectOption[] = [
		...(source === "choose" ? [{ value: "choose", label: ct("请选择提交身份"), disabled: true }] : []),
		...(folder?.github ?? []).map((profile) => ({
			value: "github:" + profile.id,
			label: `GitHub · @${profile.login} · ${profile.name}`,
			group: "GitHub",
		})),
		...(folder?.authors ?? []).map((a, i) => ({ value: String(i), label: `${a.name} · ${a.email}` })),
		{ value: "custom", label: ct("手动填写") },
	];
	const projectOptions: SelectOption[] = [
		{ value: "", label: ct(tree ? "请选择项目" : "未绑定") },
		...projects.map((p) => ({ value: p.id, label: p.name })),
	];
	const ok = tree ? !!linked && !!head : folder && (folder.existing || !!github || (!source.startsWith("github:") && validAuthor(author.name, author.email)));
	const ready = validAddress(address) && people.some((e) => isLeader(e) && e.id === leader && e.status !== "paused") && !!ok && !pending && ids.length >= 2 && members.length === ids.length && validGroupTitle(name);
	async function browse() {
		const ticket = ++seq.current;
		wait(true);
		fail("");
		try {
			const next = await companyApi.pickGroupFolder();
			if (ticket !== seq.current || !next) return;
			choose(next);
			select(next.authors.length ? "0" : next.github?.length ? "choose" : "custom");
			setAuthor(next.authors[0] ?? { name: "", email: "" });
		} catch (e) {
			if (ticket === seq.current) {
				choose(undefined);
				fail(ct(String(e)));
			}
		} finally {
			if (ticket === seq.current) wait(false);
		}
	}
	async function save() {
		if (!ready) throw Error(ct("请选择工作区和至少两位不同的员工"));
		try {
			const room = await companyApi.createRoom({
				kind: "group",
				title: name,
				employeeIds: ids,
				leaderId: leader,
				address,
				projectId: linked?.id ?? null,
				worktreeHead: tree ? head : null,
				folder: !tree && folder ? { ticket: folder.ticket, github, author: folder.existing || github ? null : { name: author.name.trim(), email: author.email.trim() } } : null,
			});
			enter(room);
		} catch (e) {
			if (!tree) choose(undefined);
			throw ct(String(e));
		}
	}
	const verb = tree ? "创建群聊和工作树" : folder && !folder.existing ? "初始化 Git 并创建群聊" : "创建群聊";
	return (
		<Sheet name={ct("发起群聊")} wide close={close} save={save} off={!ready} yes={ct(verb) + " (" + ids.length + ")"}>
			<div className="group-setup">
				<div>
					<label className="field">
						<span className="field-head">
							<b>{ct("群聊名称")}</b>
							<small className="field-count">{title.length} / 80</small>
						</span>
						<InputShell icon="forum">
							<Input maxLength={80} placeholder={ct("留空使用成员姓名")} value={title} onChange={(e) => rename(e.target.value)} />
						</InputShell>
					</label>
					<TeamFields people={people} leader={leader} appoint={appoint} address={address} call={call} />
					<h3>{ct("工作区")}</h3>
					<div className="folder-options">
						<B
							i="folder_open"
							aria-pressed={!tree}
							disabled={pending}
							onClick={() => {
								setTree(false);
								baseline(null);
							}}
						>
							{ct("指定文件夹")}
						</B>
						<B i="call_split" aria-pressed={tree} disabled={pending || !projects.length} onClick={() => setTree(true)}>
							{ct("独立工作树")}
						</B>
					</div>
					{!tree && (
						<>
							<B c="outline folder-picker" disabled={pending} onClick={browse}>
								<span className="folder-picker-icon"><MIcon name={folder ? "folder_open" : "folder"} size={18} /></span>
								<span className="folder-picker-copy">
									<b>{ct(pending ? "读取中…" : folder ? "更换文件夹" : "选择工作区文件夹")}</b>
									<small>{folder ? ct("已绑定本地文件夹") : ct("选择一个本地文件夹")}</small>
								</span>
							</B>
							{error && (
								<p className="red" role="alert">
									{error}
								</p>
							)}
							{!folder ? (
								<p>{ct("已有 Git 仓库直接复用；没有仓库时，确认建群才初始化。")}</p>
							) : (
								<>
									<div className="folder-review">
										<span className="folder-review-ico"><MIcon name={folder.existing ? "folder_open" : "folder"} size={18} /></span>
										<div className="folder-review-copy">
											<b>{folder.path}</b>
											<small>{ct(folder.existing ? "复用已有 Git 仓库，不修改身份或已有文件。" : folder.nonempty ? "文件夹非空。仅新建 .git，不暂存或提交已有文件。" : "新建 Git 仓库，初始分支 main。不自动提交或推送。")}</small>
										</div>
									</div>
									<h3>{ct("Git 提交身份")}</h3>
									{folder.existing ? (
										<p>{folder.authors[0] ? `${folder.authors[0].name} · ${folder.authors[0].email}` : ct("未检测到完整的 Git 身份")}</p>
									) : (
										<>
											{(!!folder.authors.length || !!folder.github?.length) && (
												<div className="field">
													<span className="field-head"><b>{ct("Git 提交身份")}</b></span>
													<SelectMenu
														label={ct("Git 提交身份")}
														value={source}
														options={gitOptions}
														icon="verified"
														onChange={(key) => {
															select(key);
															setAuthor(folder.authors[Number(key)] ?? { name: "", email: "" });
														}}
													/>
												</div>
											)}
											{github && (
												<div className="folder-review">
													<span className="folder-review-ico"><MIcon name="verified" size={18} /></span>
													<div className="folder-review-copy">
														<b>GitHub · @{github.login}</b>
														<small>
															{github.name} · {github.email}
														</small>
													</div>
												</div>
											)}
											{source === "custom" && (
												<div className="field-pair">
													<label className="field">
														<b>{ct("Git 姓名")}</b>
														<InputShell icon="person_outline">
															<Input aria-label={ct("Git 姓名")} placeholder={ct("Git 姓名")} value={author.name} maxLength={100} onChange={(e) => setAuthor({ ...author, name: e.target.value })} />
														</InputShell>
													</label>
													<label className="field">
														<b>{ct("Git 邮箱")}</b>
														<InputShell icon="alternate_email">
															<Input type="email" aria-label={ct("Git 邮箱")} placeholder={ct("Git 邮箱")} maxLength={254} value={author.email} onChange={(e) => setAuthor({ ...author, email: e.target.value })} />
														</InputShell>
													</label>
												</div>
											)}
											<small>{ct("只写入此仓库的 user.name 和 user.email，不更改全局设置。")}</small>
										</>
									)}
								</>
							)}
						</>
					)}
					{projects.length > 0 && (
						<div className="group-project">
							<div className="field">
								<span className="field-head"><b>{ct(tree ? "来源项目" : "项目记忆（可选）")}</b></span>
								<SelectMenu
									label={ct(tree ? "来源项目" : "项目记忆（可选）")}
									value={linked?.id ?? ""}
									options={projectOptions}
									icon={tree ? "call_split" : "psychology"}
									onChange={(id) => {
										bind(id);
										baseline(null);
									}}
								/>
							</div>
							{tree && linked && <WorkspaceChoice key={linked.id} projectId={linked.id} head={head} select={baseline} />}
							{tree && head && (
								<small>
									{ct("将创建独立工作树")} · {head.slice(0, 10)}
								</small>
							)}
						</div>
					)}
				</div>
				<div className="group-picker">
					<div className="group-picker-head">
						<h3>{ct("执行成员")}</h3>
						<span className="group-picker-count">{members.length}</span>
					</div>
					<p className="group-picker-hint">{ct("至少选择两位员工")}</p>
					<MemberPicker people={people.filter((p) => !p.builtin && !isLeader(p))} selectedIds={ids} onChange={pick} />
				</div>
			</div>
		</Sheet>
	);
}
