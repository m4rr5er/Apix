import { useEffect, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { projectsAtom } from "../atoms";
import { companyApi, type Employee, type Room, type GroupFolder } from "../company";
import { ct } from "../companyCopy";
import { MIcon } from "../components/MIcon";
import { Avatar } from "../components/RoomPortrait";
import { Input } from "../components/ui-shadcn/input";
import { WorkspaceChoice } from "../workbench/WorkspaceChoice";
import { B, Search, Sheet } from "./StaffControls";
import { isLeader } from "./staffPolicy";
import { TeamFields } from "./RoomTeam";
import { validGroupTitle, validAuthor, validAddress } from "./groupPolicy";

export function GroupSetup({ people, initial, close, enter }: { people: Employee[]; initial?: Employee; close: () => void; enter: (r: Room) => void }) {
	const projects = useAtomValue(projectsAtom).filter((p) => !p.archived && p.id !== "builtin-chat");
	const [leader, appoint] = useState("builtin-project-leader"),
		[address, call] = useState("");
	const [ids, pick] = useState(initial && !initial.builtin && !isLeader(initial) ? [initial.id] : []),
		[q, search] = useState(""),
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
						<b>{ct("群聊名称")}</b>
						<Input maxLength={80} placeholder={ct("留空使用成员姓名")} value={title} onChange={(e) => rename(e.target.value)} />
					</label>
					<TeamFields people={people} leader={leader} appoint={appoint} address={address} call={call} />
					<h3>{ct("工作区")}</h3>
					<div className="folder-options">
						<B
							aria-pressed={!tree}
							disabled={pending}
							onClick={() => {
								setTree(false);
								baseline(null);
							}}
						>
							{ct("指定文件夹")}
						</B>
						<B aria-pressed={tree} disabled={pending || !projects.length} onClick={() => setTree(true)}>
							{ct("独立工作树")}
						</B>
					</div>
					{!tree && (
						<>
							<B c="outline folder-picker" i="folder_open" disabled={pending} onClick={browse}>
								{ct(pending ? "读取中…" : folder ? "更换文件夹" : "选择工作区文件夹")}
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
										<b>{folder.path}</b>
										<small>{ct(folder.existing ? "复用已有 Git 仓库，不修改身份或已有文件。" : folder.nonempty ? "文件夹非空。仅新建 .git，不暂存或提交已有文件。" : "新建 Git 仓库，初始分支 main。不自动提交或推送。")}</small>
									</div>
									<h3>{ct("Git 提交身份")}</h3>
									{folder.existing ? (
										<p>{folder.authors[0] ? `${folder.authors[0].name} · ${folder.authors[0].email}` : ct("未检测到完整的 Git 身份")}</p>
									) : (
										<>
											{(!!folder.authors.length || !!folder.github?.length) && (
												<label className="field">
													<select
														aria-label={ct("Git 提交身份")}
														value={source}
														onChange={(e) => {
															const key = e.target.value;
															select(key);
															setAuthor(folder.authors[Number(key)] ?? { name: "", email: "" });
														}}
													>
														{source === "choose" && (
															<option value="choose" disabled>
																{ct("请选择提交身份")}
															</option>
														)}
														{!!folder.github?.length && (
															<optgroup label="GitHub">
																{folder.github.map((profile) => (
																	<option key={profile.id} value={"github:" + profile.id}>
																		GitHub · @{profile.login} · {profile.name}
																	</option>
																))}
															</optgroup>
														)}
														{folder.authors.map((a, i) => (
															<option value={i} key={a.email + " " + a.name}>
																{a.name} · {a.email}
															</option>
														))}
														<option value="custom">{ct("手动填写")}</option>
													</select>
												</label>
											)}
											{github && (
												<div className="folder-review">
													<b>GitHub · @{github.login}</b>
													<small>
														{github.name} · {github.email}
													</small>
												</div>
											)}
											{source === "custom" && (
												<>
													<Input className="field" aria-label={ct("Git 姓名")} placeholder={ct("Git 姓名")} value={author.name} maxLength={100} onChange={(e) => setAuthor({ ...author, name: e.target.value })} />
													<Input className="field" type="email" aria-label={ct("Git 邮箱")} placeholder={ct("Git 邮箱")} maxLength={254} value={author.email} onChange={(e) => setAuthor({ ...author, email: e.target.value })} />
												</>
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
							<label className="field">
								<b>{ct(tree ? "来源项目" : "项目记忆（可选）")}</b>
								<select
									value={linked?.id ?? ""}
									onChange={(e) => {
										bind(e.target.value);
										baseline(null);
									}}
								>
									<option value="">{ct(tree ? "请选择项目" : "未绑定")}</option>
									{projects.map((p) => (
										<option key={p.id} value={p.id}>
											{p.name}
										</option>
									))}
								</select>
							</label>
							{tree && linked && <WorkspaceChoice key={linked.id} projectId={linked.id} head={head} select={baseline} />}
							{tree && head && (
								<small>
									{ct("将创建独立工作树")} · {head.slice(0, 10)}
								</small>
							)}
						</div>
					)}
				</div>
				<div>
					<h3>
						{ct("执行成员")} · {members.length}
					</h3>
					<Search value={q} change={search} />
					<small>{ct("至少选择两位员工")}</small>
					{people
						.filter((p) => !p.builtin && !isLeader(p) && [p.name, p.role, ct(p.name), ct(p.role), ...p.skills].join(" ").toLowerCase().includes(q.toLowerCase()))
						.map((p) => (
							<B
								c="area"
								key={p.id}
								aria-pressed={ids.includes(p.id)}
								onClick={() => {
									pick(ids.includes(p.id) ? ids.filter((x) => x !== p.id) : [...ids, p.id]);
								}}
							>
								<Avatar avatar={p.avatar} name={ct(p.name)} size="s36" />
								{ct(p.name)}
								<small>{ct(p.role)}</small>
								<MIcon name={ids.includes(p.id) ? "check_circle" : "radio_button_unchecked"} />
							</B>
						))}
				</div>
			</div>
		</Sheet>
	);
}
