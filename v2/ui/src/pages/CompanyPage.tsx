// CompanyPage — 数字员工：名册 / 检查器（常驻）/ 招纳 / 头像编辑。
// 视觉基准 apix_company_demo.html；数据全部来自 company:* IPC。
import { CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { MIcon } from "../components/MIcon";
import { ct } from "../companyCopy";
import { toastAtom, currentRoomIdAtom, pageAtom } from "../atoms";
import {
	AgentAvatar,
	Employee,
	AVATAR_BG,
	AVATAR_STYLES,
	buildAvatarUri,
	avatarUriCached,
	companyApi,
	companyRevisionAtom,
	loadStyleProps,
	propLabel,
	propValueLabel,
	randomAvatar,
	statusDotClass,
	type Room,
	type StyleProp,
	type Turn,
} from "../company";

const STATUS_TEXT: Record<Employee["status"], string> = {
	idle: "空闲",
	working: "工作中",
	ask: "待你确认",
	paused: "已暂停",
};

/** 头像：缓存命中就同步出图，否则先渲染首字母再异步补。 */
export function Avatar({
	avatar,
	name,
	size = "s32",
	hue,
}: {
	avatar: AgentAvatar | null;
	name?: string;
	size?: string;
	hue?: string;
}) {
	const key = avatar ? `${avatar.style}|${avatar.seed}|${JSON.stringify(avatar.options ?? {})}` : "";
	const [uri, setUri] = useState<string | null>(() => avatarUriCached(avatar));
	useEffect(() => {
		let live = true;
		const cached = avatarUriCached(avatar);
		if (cached) {
			setUri(cached);
			return;
		}
		setUri(null);
		if (!avatar) return;
		void buildAvatarUri(avatar).then((u) => {
			if (live) setUri(u);
		});
		return () => {
			live = false;
		};
		// key 覆盖 style/seed/options 的全部变化
	}, [key, avatar]);
	return (
		<span className={`co-av ${size}`} style={{ "--hue": hue ?? "#8e8e93" } as CSSProperties}>
			{uri ? <img src={uri} alt="" draggable={false} /> : (name ?? "?").slice(0, 1)}
		</span>
	);
}

type Tab = "overview" | "memory" | "runs";

type MemoryState = {
	facts: string[];
	topics: string[];
	archived: number;
	pending: { id: string; text: string }[];
};

export function CompanyPage() {
	const setToast = useSetAtom(toastAtom);
	const revision = useAtomValue(companyRevisionAtom);
	const [page, setPage] = useAtom(pageAtom);
	const [, setRoomId] = useAtom(currentRoomIdAtom);

	const [employees, setEmployees] = useState<Employee[]>([]);
	const [memCounts, setMemCounts] = useState<Record<string, number>>({});
	const [newGroup, setNewGroup] = useState<{ picked: string[] } | null>(null);
	/** 正在「拉进群聊」的员工（弹层列出可加入的群） */
	const [addToRoom, setAddToRoom] = useState<{ employeeId: string; rooms: Room[] } | null>(null);
	const [query, setQuery] = useState("");
	/** 非空 = 正在编辑已有员工（表单复用招纳单） */
	const [editingEmployee, setEditingEmployee] = useState<Employee | null>(null);
	const [selected, setSelected] = useState<string | null>(null);
	const [inspectorTab, setInspectorTab] = useState<Tab>("overview");
	const [tab, setTab] = useState<"roster" | "recruit">("roster");
	const [memory, setMemory] = useState<MemoryState | null>(null);
	const [memDraft, setMemDraft] = useState("");
	const [editing, setEditing] = useState<{ employeeId: string | null } | null>(null);

	// 招纳单
	const [draft, setDraft] = useState({
		name: "",
		role: "",
		purpose: "",
		models: "",
		avatar: randomAvatar() as AgentAvatar,
	});

	const load = useCallback(async () => {
		try {
			const list = await companyApi.listEmployees();
			setEmployees(list);
			setSelected((cur) => cur ?? list[0]?.id ?? null);
			// 一次 IPC 拿全部计数（原先每位员工一次 memory()：7 人 = 7 个 IPC + 7 次读盘，每次事件都重来）
			const counts = await companyApi.memoryCounts().catch(() => ({}) as Record<string, number>);
			setMemCounts(counts);
		} catch (err) {
			setToast(`读取员工失败：${String(err)}`);
		}
	}, [setToast]);

	useEffect(() => {
		void load();
	}, [load, revision]);

	const current = useMemo(() => employees.find((e) => e.id === selected) ?? null, [employees, selected]);

	useEffect(() => {
		if (!current) {
			setMemory(null);
			return;
		}
		let live = true;
		void companyApi
			.memory(current.id)
			.then((m) => {
				if (live) setMemory({ facts: m.facts, topics: m.topics, archived: m.archived, pending: m.pending });
			})
			.catch(() => live && setMemory(null));
		return () => {
			live = false;
		};
	}, [current?.id, revision]);

	const working = employees.filter((e) => e.status === "working").length;
	const asks = employees.filter((e) => e.status === "ask").length;

	const openDm = async (employeeId: string) => {
		try {
			const rooms = await companyApi.listRooms();
			const existing = rooms.find((r) => r.kind === "dm" && r.employee_ids[0] === employeeId);
			const room = existing ?? (await companyApi.createRoom({ kind: "dm", title: employees.find((e) => e.id === employeeId)?.name ?? "私聊", employeeIds: [employeeId] }));
			setRoomId(room.id);
			setPage("room");
		} catch (err) {
			setToast(`打开私聊失败：${String(err)}`);
		}
	};

	const hire = async () => {
		if (!draft.name.trim()) {
			setToast(ct("先给他起个名字"));
			return;
		}
		const editingId = editingEmployee?.id;
		try {
			const saved = await companyApi.upsertEmployee({
				...(editingId ? { id: editingId } : {}),
				name: draft.name.trim(),
				role: draft.role.trim() || "新员工",
				purpose: draft.purpose.trim(),
				model_chain: draft.models.split(",").map((s) => s.trim()).filter(Boolean),
				avatar: draft.avatar,
				status: editingEmployee?.status ?? "idle",
				task: editingEmployee?.task ?? "",
				system_prompt: editingEmployee?.system_prompt ?? "",
				skills: editingEmployee?.skills ?? [],
				builtin: editingEmployee?.builtin ?? false,
			});
			setDraft({ name: "", role: "", purpose: "", models: "", avatar: randomAvatar() });
			setEditingEmployee(null);
			setSelected(saved.id);
			setTab("roster");
			setToast(editingId ? `${saved.name} 已更新` : `${saved.name} 已入职`);
			void load();
		} catch (err) {
			setToast(editingId ? `保存失败：${String(err)}` : `招纳失败：${String(err)}`);
		}
	};

	const addMemory = async () => {
		if (!current || !memDraft.trim()) return;
		try {
			const snap = await companyApi.memoryWrite(current.id, memDraft.trim());
			setMemory({ facts: snap.facts, topics: snap.topics, archived: snap.archived, pending: snap.pending });
			setMemDraft("");
		} catch (err) {
			setToast(`写入记忆失败：${String(err)}`);
		}
	};

	const removeMemory = async (index: number) => {
		if (!current) return;
		try {
			const snap = await companyApi.memoryDelete(current.id, index);
			setMemory({ facts: snap.facts, topics: snap.topics, archived: snap.archived, pending: snap.pending });
		} catch (err) {
			setToast(`删除失败：${String(err)}`);
		}
	};

	return (
		<div className="co-root">
			<div className="co-head">
				<div className="co-head-main">
					<div className="co-title">{ct("数字员工")}</div>
					<div className="co-sub">
						你是这家公司的老板 —— {employees.length} 名员工在岗，{working} 名正在工作，{asks} 项等你确认
					</div>
				</div>
				<div className="co-actions">
					<label className="co-search">
						<MIcon name="search" size={13} />
						<input placeholder={ct("搜索员工")} value={query} onChange={(e) => setQuery(e.target.value)} />
					</label>
					<button className="co-btn" onClick={() => setNewGroup({ picked: employees.slice(0, 2).map((e) => e.id) })}>
						<MIcon name="group" size={13} />
						发起群聊
					</button>
					<button className="co-btn is-primary" onClick={() => setTab("recruit")}>
						<MIcon name="person_add" size={13} />
						招纳新员工
					</button>
				</div>
			</div>

			<div className="co-tabs">
				<div className="co-seg" style={{ width: 344 }}>
					<span
						className="co-seg-thumb"
						style={{ transform: `translateX(${tab === "roster" ? "0%" : "100%"})` }}
					/>
					<button className={tab === "roster" ? "on" : ""} onClick={() => setTab("roster")}>
						已招纳的员工 {employees.length}
					</button>
					<button className={tab === "recruit" ? "on" : ""} onClick={() => setTab("recruit")}>
						招纳新员工
					</button>
				</div>
			</div>

			<div className="co-body">
				<div className="co-pane">
					<div className="co-pad">
						{tab === "roster" ? (
							<>
								<div className="co-stats">
									<div className="co-stat">
										<div className="co-stat-k">{ct("在岗员工")}</div>
										<div className="co-stat-v">
											{employees.length}
											<small>{ct("名")}</small>
										</div>
									</div>
									<div className="co-stat">
										<div className="co-stat-k">
											<span className="co-dot is-work" />
											正在工作
										</div>
										<div className="co-stat-v">
											{working}
											<small>{ct("名")}</small>
										</div>
									</div>
									<div className="co-stat">
										<div className="co-stat-k">
											<span className="co-dot is-ask" />
											待你确认
										</div>
										<div className="co-stat-v" style={asks > 0 ? { color: "var(--warn)" } : undefined}>
											{asks}
											<small style={asks > 0 ? { color: "var(--warn)", opacity: 0.7 } : undefined}>{ct("项")}</small>
										</div>
									</div>
									<div className="co-stat">
										<div className="co-stat-k">{ct("进行中的群聊")}</div>
										<div className="co-stat-v">
											<RoomCount />
											<small>{ct("个")}</small>
										</div>
									</div>
								</div>

								<div className="co-roster">
									{employees.length === 0 && (
										<div className="co-empty">
											<div className="t">{ct("还没有员工")}</div>
											<div className="s">{ct("从「招纳新员工」开始 —— 选个岗位模板，或自己写职责。")}</div>
										</div>
									)}
									{employees
										.filter((e) => {
											const q = query.trim().toLowerCase();
											return !q || e.name.toLowerCase().includes(q) || e.role.toLowerCase().includes(q);
										})
										.map((e) => (
										<div
											key={e.id}
											className={`co-emp${selected === e.id ? " on" : ""}`}
											role="button"
											tabIndex={0}
											onClick={() => {
												setSelected(e.id);
												setInspectorTab("overview");
											}}
											onKeyDown={(ev) => {
												if (ev.key === "Enter") setSelected(e.id);
											}}
										>
											<Avatar avatar={e.avatar} name={e.name} size="s32" />
											<span className="co-emp-main">
												<span className="co-emp-name">{e.name}</span>
												<span className="co-emp-sub">{e.role}</span>
											</span>
											<span className="co-emp-right">
												<span className="co-chain">
													{e.model_chain.slice(0, 2).map((m, i) => (
														<span key={m + i} style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
															{i > 0 && <span className="ar">→</span>}
															<span className="m">{m}</span>
														</span>
													))}
												</span>
												<span className="co-mem">
													<b>{memCounts[e.id] ?? 0}</b> 条记忆
												</span>
												<span className={`co-status ${e.status === "ask" ? "is-ask" : ""}`}>
													<span className={`co-dot ${statusDotClass(e.status)}`} />
													{STATUS_TEXT[e.status]}
												</span>
												<span className="co-row-actions">
													<button
														className="co-btn is-ghost is-sm"
														title={ct("私聊")}
														onClick={(ev) => {
															ev.stopPropagation();
															void openDm(e.id);
														}}
													>
														<MIcon name="forum" size={12} />
													</button>
													<button
														className="co-btn is-ghost is-sm"
														title={ct("拉进群聊")}
														onClick={async (ev) => {
															ev.stopPropagation();
															try {
																const rooms = (await companyApi.listRooms()).filter(
																	(r) => r.kind === "group" && !r.employee_ids.includes(e.id),
																);
																if (!rooms.length) {
																	setToast(ct("没有可加入的群聊 —— 先发起一个群聊"));
																	return;
																}
																setAddToRoom({ employeeId: e.id, rooms });
															} catch (err) {
																setToast(`读取群聊失败：${String(err)}`);
															}
														}}
													>
														<MIcon name="group" size={12} />
													</button>
													<button
														className="co-btn is-ghost is-sm"
														title={ct("编辑员工")}
														onClick={(ev) => {
															ev.stopPropagation();
															setEditingEmployee(e);
															setDraft({
																name: e.name,
																role: e.role,
																purpose: e.purpose,
																models: e.model_chain.join(","),
																avatar: e.avatar ?? randomAvatar(),
															});
															setTab("recruit");
														}}
													>
														<MIcon name="edit" size={12} />
													</button>
													<button
														className="co-btn is-ghost is-sm"
														title={ct("移除员工")}
														onClick={async (ev) => {
															ev.stopPropagation();
															if (!window.confirm(`把「${e.name}」从公司移除？记忆文件会保留在磁盘上。`)) return;
															try {
																await companyApi.deleteEmployee(e.id);
																setSelected(null);
																setToast(`${e.name} 已移除`);
																void load();
															} catch (err) {
																setToast(`移除失败：${String(err)}`);
															}
														}}
													>
														<MIcon name="delete" size={12} />
													</button>
												</span>
											</span>
										</div>
									))}
								</div>
							</>
						) : (
							<div className="co-recruit">
								<div>
									<div className="co-sub-head" style={{ marginTop: 0 }}>
										岗位模板
									</div>
									<div className="co-tgrid">
										{TEMPLATES.map((t) => (
											<button
												key={t.name}
												className={`co-tcard${draft.role === t.role ? " on" : ""}`}
												onClick={() =>
													setDraft((d) => ({ ...d, role: t.role, purpose: t.purpose, models: t.models }))
												}
											>
												<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
													<span className="co-appicon" style={{ "--hue": t.hue } as CSSProperties}>
														<MIcon name={t.icon} size={19} />
													</span>
													<span className="co-tcard-name">{t.name}</span>
												</div>
												<div className="co-tcard-desc">{t.purpose}</div>
												<div className="co-tcard-meta">
													<span className="co-chain" style={{ width: "auto" }}>
														<span className="m">{t.models}</span>
													</span>
												</div>
											</button>
										))}
									</div>
								</div>

								<div className="co-form">
									<div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
										<button
											className="co-av-btn"
											title={ct("编辑头像")}
											onClick={() => setEditing({ employeeId: null })}
										>
											<Avatar avatar={draft.avatar} name={draft.name || "新"} size="s56" />
											<span className="co-av-pen">
												<MIcon name="edit" size={11} />
											</span>
										</button>
										<div style={{ flex: 1, minWidth: 0 }}>
											<div style={{ fontSize: 12.5, fontWeight: 600 }}>{ct("头像")}</div>
											<div className="co-hint" style={{ marginTop: 2 }}>
												入职时随机生成，之后随时可改
											</div>
											<div style={{ display: "flex", gap: 6, marginTop: 8 }}>
												<button
													className="co-btn is-sm"
													onClick={() => setDraft((d) => ({ ...d, avatar: randomAvatar() }))}
												>
													换一个
												</button>
												<button className="co-btn is-sm" onClick={() => setEditing({ employeeId: null })}>
													自定义
												</button>
											</div>
										</div>
									</div>
									<div style={{ height: 1, background: "var(--line-subtle)" }} />
									{editingEmployee && (
										<div className="co-hint" style={{ color: "var(--info)" }}>
											正在编辑「{editingEmployee.name}」—— 改完点保存
										</div>
									)}
									<div className="co-field">
										<label>{ct("姓名")}</label>
										<input value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} placeholder={ct("例如：日志分析师")} />
									</div>
									<div className="co-field">
										<label>{ct("岗位")}</label>
										<input value={draft.role} onChange={(e) => setDraft((d) => ({ ...d, role: e.target.value }))} placeholder={ct("例如：逆向 · 日志分析")} />
									</div>
									<div className="co-field">
										<label>{ct("职责")}</label>
										<textarea value={draft.purpose} onChange={(e) => setDraft((d) => ({ ...d, purpose: e.target.value }))} />
									</div>
									<div className="co-field">
										<label>{ct("模型链")}</label>
										<input
											value={draft.models}
											placeholder={ct("留空 = 用默认模型，可填 provider/model")}
											onChange={(e) => setDraft((d) => ({ ...d, models: e.target.value }))}
										/>
										<div className="co-hint">{ct("主模型失败时自动降级到下一个；留空表示跟随 pi 的默认模型")}</div>
									</div>
									<button className="co-btn is-primary" style={{ height: 30 }} onClick={() => void hire()}>
										<MIcon name={editingEmployee ? "check" : "person_add"} size={13} />
										{editingEmployee ? "保存修改" : "招纳入职"}
									</button>
									{editingEmployee && (
										<button
											className="co-btn is-ghost"
											style={{ height: 28 }}
											onClick={() => {
												setEditingEmployee(null);
												setDraft({ name: "", role: "", purpose: "", models: "", avatar: randomAvatar() });
												setTab("roster");
											}}
										>
											取消编辑
										</button>
									)}
								</div>
							</div>
						)}
					</div>
				</div>

				{tab === "roster" && current && (
					<aside className="co-inspector">
						<div className="co-insp-head">
							<button className="co-av-btn" title={ct("编辑头像")} onClick={() => setEditing({ employeeId: current.id })}>
								<Avatar avatar={current.avatar} name={current.name} size="s72" />
								<span className="co-av-pen">
									<MIcon name="edit" size={11} />
								</span>
							</button>
							<div className="co-insp-name">{current.name}</div>
							<div className="co-insp-role">{current.role}</div>
							<div className="co-insp-actions">
								<button className="co-btn is-primary" onClick={() => void openDm(current.id)}>
									<MIcon name="forum" size={13} />
									{ct("私聊")}
								</button>
								<button
									className="co-btn"
									onClick={async () => {
										try {
											const rooms = (await companyApi.listRooms()).filter(
												(r) => r.kind === "group" && !r.employee_ids.includes(current.id),
											);
											if (!rooms.length) {
												setToast(ct("没有可加入的群聊 —— 先发起一个群聊"));
												return;
											}
											setAddToRoom({ employeeId: current.id, rooms });
										} catch (err) {
											setToast(`读取群聊失败：${String(err)}`);
										}
									}}
								>
									<MIcon name="group" size={13} />
									{ct("拉进群聊")}
								</button>
							</div>
						</div>
						<div className="co-insp-tabs">
							{(
								[
									["overview", "概览"],
									["memory", "全局记忆"],
									["runs", "任务"],
								] as Array<[Tab, string]>
							).map(([id, label]) => (
								<button key={id} className={`co-itab${inspectorTab === id ? " on" : ""}`} onClick={() => setInspectorTab(id)}>
									{label}
								</button>
							))}
							<span className="grow" />
						</div>
						<div className="co-insp-body">
							{inspectorTab === "overview" && (
								<>
									<div className="co-kv">
										<div className="co-kv-k">{ct("状态")}</div>
										<div className="co-kv-v">
											<span className={`co-status ${current.status === "ask" ? "is-ask" : ""}`} style={{ width: "auto" }}>
												<span className={`co-dot ${statusDotClass(current.status)}`} />
												{STATUS_TEXT[current.status]}
											</span>
											{current.task && <span className="co-hint">{current.task}</span>}
										</div>
									</div>
									<div className="co-kv">
										<div className="co-kv-k">{ct("模型链")}</div>
										<div className="co-kv-v">
											<span className="co-chain" style={{ width: "auto", justifyContent: "flex-start" }}>
												{current.model_chain.map((m, i) => (
													<span key={m + i} style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
														{i > 0 && <span className="ar">→</span>}
														<span className="m">{m}</span>
													</span>
												))}
											</span>
										</div>
									</div>
									<div className="co-kv">
										<div className="co-kv-k">{ct("职责")}</div>
										<div className="co-kv-v" style={{ display: "block", lineHeight: 1.55, color: "var(--fg-70)", fontSize: 12 }}>
											{current.purpose || "尚未填写"}
										</div>
									</div>
									<div className="co-sub-head">
										<span className="grow">{ct("全局记忆")}</span>
										<button className="co-btn is-ghost is-sm" onClick={() => setInspectorTab("memory")}>
											查看
										</button>
									</div>
									<div className="co-hint">
										{memory ? `${memory.facts.length} 条事实 · ${memory.topics.length} 个主题 · 归档 ${memory.archived}` : "读取中…"}
									</div>
								</>
							)}

							{inspectorTab === "memory" && (
								<>
									{(memory?.facts ?? []).map((f, i) => (
										<div className="co-fact" key={f + i}>
											<span style={{ color: "var(--fg-30)" }}>·</span>
											<span className="txt">{f.replace(/^- /, "")}</span>
											<button className="co-btn is-ghost is-sm del" title={ct("删除")} onClick={() => void removeMemory(i)}>
												<MIcon name="close" size={11} />
											</button>
										</div>
									))}
									{memory && memory.facts.length === 0 && <div className="co-hint">{ct("还没有记忆，边做边学。")}</div>}
									<div className="co-mem-add">
										<input
											value={memDraft}
											placeholder={ct("让他记住一件事…")}
											onChange={(e) => setMemDraft(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === "Enter") void addMemory();
											}}
										/>
										<button className="co-btn is-sm" onClick={() => void addMemory()}>
											记下
										</button>
									</div>
									{memory && memory.topics.length > 0 && (
										<>
											<div className="co-sub-head">{ct("主题文件")}</div>
											{memory.topics.map((t) => (
												<div className="co-fact" key={t}>
													<span style={{ color: "var(--fg-30)" }}>·</span>
													<span className="txt" style={{ fontFamily: "var(--font-mono)", fontSize: 11.5 }}>
														memory/topics/{t}
													</span>
												</div>
											))}
										</>
									)}
									<div className="co-hint" style={{ marginTop: 14, lineHeight: 1.55 }}>
										记忆跟着员工走，不跟着会话走 —— 私聊、群聊里学到的都会落在这里。
									</div>
								</>
							)}

							{inspectorTab === "runs" && (
								<div className="co-hint">{ct("任务视图=该员工的回合记录（群聊/私聊都在这里落账）。")}</div>
							)}
						</div>
					</aside>
				)}
			</div>

			{addToRoom && (
				<div className="co-scrim" onClick={(ev) => ev.target === ev.currentTarget && setAddToRoom(null)}>
					<div className="co-sheet narrow">
						<div className="co-sheet-head">
							<div className="co-sheet-title">{ct("拉进群聊")}</div>
							<div className="co-sheet-sub">{ct("选一个群，把他加进去。")}</div>
						</div>
						<div className="co-sheet-body" style={{ overflowY: "auto", padding: "0 12px 10px" }}>
							{addToRoom.rooms.map((r) => (
								<button
									key={r.id}
									className="co-pick"
									onClick={async () => {
										try {
											await companyApi.updateRoom(r.id, { employeeIds: [...r.employee_ids, addToRoom.employeeId] });
											setAddToRoom(null);
											setToast(ct("已加入群聊"));
											void load();
										} catch (err) {
											setToast(`加入失败：${String(err)}`);
										}
									}}
								>
									<MIcon name="group" size={16} />
									<span className="txt">
										<span className="n">{r.title}</span>
										<br />
										<span className="s">
											{r.employee_ids.length} {ct("位员工")}
										</span>
									</span>
								</button>
							))}
						</div>
						<div className="co-sheet-foot">
							<button className="co-btn" onClick={() => setAddToRoom(null)}>
								{ct("取消")}
							</button>
						</div>
					</div>
				</div>
			)}

			{newGroup && (
				<div className="co-scrim" onClick={(ev) => ev.target === ev.currentTarget && setNewGroup(null)}>
					<div className="co-sheet narrow">
						<div className="co-sheet-head">
							<div className="co-sheet-title">{ct("发起群聊")}</div>
							<div className="co-sheet-sub">{ct("勾选要拉进来的员工。群里 @ 到谁，谁就用自己的全局记忆作答。")}</div>
						</div>
						<div className="co-sheet-body" style={{ overflowY: "auto", padding: "0 12px 10px" }}>
							{employees.map((e) => {
								const on = newGroup.picked.includes(e.id);
								return (
									<button
										key={e.id}
										className="co-pick"
										onClick={() =>
											setNewGroup((g) =>
												g
													? { picked: on ? g.picked.filter((x) => x !== e.id) : [...g.picked, e.id] }
													: g,
											)
										}
									>
										<Avatar avatar={e.avatar} name={e.name} size="s28" />
										<span className="txt">
											<span className="n">{e.name}</span>
											<br />
											<span className="s">{e.role}</span>
										</span>
										<span className={`co-check${on ? " on" : ""}`}>
											<MIcon name="check" size={11} />
										</span>
									</button>
								);
							})}
						</div>
						<div className="co-sheet-foot">
							<button className="co-btn" onClick={() => setNewGroup(null)}>
								取消
							</button>
							<button
								className="co-btn is-primary"
								disabled={newGroup.picked.length === 0}
								onClick={async () => {
									try {
										const picked = employees.filter((e) => newGroup.picked.includes(e.id));
										const room = await companyApi.createRoom({
											kind: "group",
											title: picked.length <= 2 ? picked.map((p) => p.name).join(" 和 ") : `${picked[0]?.name ?? "新"}的小队`,
											employeeIds: newGroup.picked,
										});
										setNewGroup(null);
										setRoomId(room.id);
										setPage("room");
										setToast(ct("群聊已创建"));
									} catch (err) {
										setToast(`创建失败：${String(err)}`);
									}
								}}
							>
								创建群聊（{newGroup.picked.length}）
							</button>
						</div>
					</div>
				</div>
			)}

			{editing && (
				<AvatarSheet
					initial={editing.employeeId ? employees.find((e) => e.id === editing.employeeId)?.avatar ?? randomAvatar() : draft.avatar}
					onCancel={() => setEditing(null)}
					onSave={async (avatar) => {
						if (editing.employeeId) {
							await companyApi.setAvatar(editing.employeeId, avatar);
							setToast(ct("头像已更新"));
							void load();
						} else {
							setDraft((d) => ({ ...d, avatar }));
						}
						setEditing(null);
					}}
				/>
			)}
		</div>
	);
}

/** 任务 tab：这个员工最近的回合（跨房间）。 */
function EmployeeRuns({ employeeId }: { employeeId: string }) {
	const revision = useAtomValue(companyRevisionAtom);
	const [turns, setTurns] = useState<Turn[]>([]);
	useEffect(() => {
		let live = true;
		void companyApi
			.listEmployeeTurns(employeeId)
			.then((list) => live && setTurns(list))
			.catch(() => live && setTurns([]));
		return () => {
			live = false;
		};
	}, [employeeId, revision]);

	if (turns.length === 0) return <div className="co-hint">{ct("还没跑过回合")}</div>;
	const tone = (st: Turn["status"]) =>
		st === "done" ? "var(--ok)" : st === "failed" ? "var(--err)" : st === "running" ? "var(--info)" : "var(--fg-50)";
	return (
		<>
			{turns.map((t) => (
				<div className="co-fact" key={t.id} style={{ alignItems: "center" }}>
					<span className="co-dot" style={{ background: tone(t.status), boxShadow: "none" }} />
					<span className="txt" style={{ lineHeight: 1.45 }}>
						{(t.output || t.error || t.status).slice(0, 60)}
					</span>
					<span style={{ fontSize: 11, color: "var(--fg-50)", whiteSpace: "nowrap" }}>
						{t.tool_count > 0 ? `${t.tool_count} ${ct("个工具")} · ` : ""}
						{t.duration_ms ? `${Math.round(t.duration_ms / 1000)}s` : t.status}
					</span>
				</div>
			))}
		</>
	);
}

function RoomCount() {
	const [n, setN] = useState(0);
	const revision = useAtomValue(companyRevisionAtom);
	useEffect(() => {
		void companyApi
			.listRooms()
			.then((rooms) => setN(rooms.filter((r) => r.kind === "group").length))
			.catch(() => setN(0));
	}, [revision]);
	return <>{n}</>;
}

const TEMPLATES = [
	{ name: "逆向分析师", role: "逆向 · 二进制分析", purpose: "静态还原加载器与协议栈，产出调用链、伪代码与关键常量。", models: "", hue: "#5b9bd5", icon: "data_object" },
	{ name: "协议工程师", role: "协议 · 加密还原", purpose: "把逆向结论落成可运行的协议实现，负责握手与重放验证。", models: "", hue: "#d99b5c", icon: "terminal" },
	{ name: "前端工程师", role: "前端 · React", purpose: "控制台与调试面板的界面实现，产出可直接跑的页面。", models: "", hue: "#d97b8a", icon: "build" },
	{ name: "风控对抗工程师", role: "对抗 · 环境伪装", purpose: "研究检测点，产出环境伪装与一致性方案。", models: "", hue: "#4fb3bf", icon: "shield_locked" },
	{ name: "采集后端工程师", role: "后端 · 采集管道", purpose: "维护采集管道、调度与落地存储。", models: "", hue: "#c69a72", icon: "insights" },
	{ name: "代码审计员", role: "审计 · 变更复核", purpose: "按清单审计改动，产出风险等级与修复建议。", models: "", hue: "#a78bc7", icon: "verified_user" },
];

/** DiceBear playground 式编辑器（31 风格 + 种子 + 背景 + 参数）。 */
function AvatarSheet({
	initial,
	onCancel,
	onSave,
}: {
	initial: AgentAvatar;
	onCancel: () => void;
	onSave: (a: AgentAvatar) => Promise<void> | void;
}) {
	const [draft, setDraft] = useState<AgentAvatar>(initial);
	const previewRef = useRef<string | null>(null);
	const [preview, setPreview] = useState<string | null>(avatarUriCached(initial));
	const [props, setProps] = useState<StyleProp[]>([]);

	// 换风格就换一套参数（每个 style 的 schema 不同）
	useEffect(() => {
		let live = true;
		void loadStyleProps(draft.style, draft.options ?? {}).then((list) => live && setProps(list));
		return () => {
			live = false;
		};
	}, [draft.style]);

	const setOpt = (prop: string, value: unknown) =>
		setDraft((d) => {
			const next = { ...(d.options ?? {}) };
			if (value === undefined || value === "") delete next[prop];
			else next[prop] = value;
			return { ...d, options: next };
		});

	useEffect(() => {
		let live = true;
		void buildAvatarUri(draft).then((u) => {
			if (live) {
				previewRef.current = u;
				setPreview(u);
			}
		});
		return () => {
			live = false;
		};
	}, [draft]);

	const bg = (draft.options?.backgroundColor as string[] | undefined)?.[0] ?? "transparent";

	return (
		<div className="co-scrim" onClick={(e) => e.target === e.currentTarget && onCancel()}>
			<div className="co-sheet">
				<div className="co-sheet-head">
					<div className="co-sheet-title">{ct("员工头像")}</div>
					<div className="co-sheet-sub">{ct("31 种风格 · 随机生成，也可以逐项调")}</div>
				</div>
				<div className="co-av-editor">
					<div className="co-av-styles">
						<div className="co-av-styles-head">
							<span>{ct("风格")}</span>
							<span>{AVATAR_STYLES.length}</span>
						</div>
						<div className="co-av-styles-list">
							{AVATAR_STYLES.map((style) => (
								<StyleRow
									key={style}
									style={style}
									seed={draft.seed}
									selected={draft.style === style}
									onPick={() => setDraft((d) => ({ ...d, style }))}
								/>
							))}
						</div>
					</div>
					<div className="co-av-main">
						<div className="co-av-preview">
							<span className="co-av s72">
								{preview ? <img src={preview} alt="" /> : ""}
							</span>
							<div className="co-av-preview-side">
								<div className="co-seed-row">
									<input
										value={draft.seed}
										spellCheck={false}
										onChange={(e) => setDraft((d) => ({ ...d, seed: e.target.value || "x" }))}
									/>
									<button
										className="co-btn is-sm"
										onClick={() =>
											setDraft((d) => ({ ...d, seed: Math.random().toString(36).slice(2, 8) }))
										}
									>
										换一个
									</button>
								</div>
								<div className="co-hint">{ct("种子决定随机结果 —— 同一颗种子永远是同一张脸")}</div>
							</div>
						</div>
						<div className="co-av-controls">
							<div className="co-opt" style={{ gridColumn: "1 / -1" }}>
								<label>{ct("背景色")}</label>
								<div className="co-swatches">
									{AVATAR_BG.map((c) => (
										<button
											key={c}
											className={`co-sw${c === "transparent" ? " transparent" : ""}${bg === c ? " on" : ""}`}
											style={c === "transparent" ? undefined : { background: `#${c}` }}
											onClick={() =>
												setDraft((d) => ({ ...d, options: { ...(d.options ?? {}), backgroundColor: [c] } }))
											}
										/>
									))}
								</div>
							</div>
							<div className="co-opt">
								<label>{ct("圆角")}</label>
								<input
									type="range"
									min={0}
									max={50}
									value={Number(draft.options?.radius ?? 50)}
									onChange={(e) => setDraft((d) => ({ ...d, options: { ...(d.options ?? {}), radius: Number(e.target.value) } }))}
								/>
							</div>
							<div className="co-opt">
								<label>{ct("缩放")}</label>
								<input
									type="range"
									min={60}
									max={150}
									value={Number(draft.options?.scale ?? 100)}
									onChange={(e) => setDraft((d) => ({ ...d, options: { ...(d.options ?? {}), scale: Number(e.target.value) } }))}
								/>
							</div>
							{props.map((it) => {
								if (it.kind === "enum") {
									return (
										<div className="co-opt" key={it.prop}>
											<label>{propLabel(it.prop)}</label>
											<select value={it.cur ?? ""} onChange={(e) => setOpt(it.prop, e.target.value ? [e.target.value] : undefined)}>
												<option value="">{ct("随机")}</option>
												{it.values.map((v) => (
													<option key={v} value={v}>
														{propValueLabel(v)}
													</option>
												))}
											</select>
										</div>
									);
								}
								if (it.kind === "color") {
									return (
										<div className="co-opt" key={it.prop}>
											<label>{propLabel(it.prop)}</label>
											<input
												type="color"
												value={`#${it.cur ?? "888888"}`}
												onChange={(e) => setOpt(it.prop, [e.target.value.replace(/^#/, "")])}
											/>
										</div>
									);
								}
								if (it.kind === "range") {
									return (
										<div className="co-opt" key={it.prop}>
											<label>
												{propLabel(it.prop)} <span style={{ color: "var(--fg-30)" }}>{String((draft.options ?? {})[it.prop] ?? it.cur)}</span>
											</label>
											<input
												type="range"
												min={it.min}
												max={it.max}
												value={Number((draft.options ?? {})[it.prop] ?? it.cur)}
												onChange={(e) => setOpt(it.prop, Number(e.target.value))}
											/>
										</div>
									);
								}
								return (
									<div className="co-opt" key={it.prop}>
										<label>{propLabel(it.prop)}</label>
										<select value={(draft.options ?? {})[it.prop] === true ? "1" : ""} onChange={(e) => setOpt(it.prop, e.target.value === "1" ? true : undefined)}>
											<option value="">{ct("否")}</option>
											<option value="1">{ct("是")}</option>
										</select>
									</div>
								);
							})}
							<div className="co-credit">
								头像由 DiceBear 生成 · 各风格授权见 dicebear.com/styles（CC0 / CC BY 4.0）
							</div>
						</div>
					</div>
				</div>
				<div className="co-sheet-foot">
					<button className="co-btn" onClick={onCancel}>
						取消
					</button>
					<button className="co-btn is-primary" onClick={() => void onSave(draft)}>
						完成
					</button>
				</div>
			</div>
		</div>
	);
}

function StyleRow({
	style,
	seed,
	selected,
	onPick,
}: {
	style: string;
	seed: string;
	selected: boolean;
	onPick: () => void;
}) {
	const [uri, setUri] = useState<string | null>(null);
	useEffect(() => {
		let live = true;
		void buildAvatarUri({ style, seed, options: {} }).then((u) => live && setUri(u));
		return () => {
			live = false;
		};
	}, [style, seed]);
	return (
		<button className={`co-av-style${selected ? " on" : ""}`} onClick={onPick}>
			<span className="co-av s24">{uri ? <img src={uri} alt="" /> : ""}</span>
			<span className="n">{style}</span>
		</button>
	);
}
