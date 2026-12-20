import { useEffect, useRef, useState, type ReactNode, type ButtonHTMLAttributes } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { settingsAtom, toastAtom } from "../atoms";
import { bridge, type ArsenalSkill } from "../bridge";
import { ct } from "../companyCopy";
import { companyApi, type Employee } from "../company";
import { MIcon } from "../components/MIcon";
import { configuredModels, isLeader, reorder, skillOptions } from "./staffPolicy";
import { EmployeeDetailsFolder } from "./EmployeeDetailsFolder";
import "./staff.css";

export function B({ i, t, c = "", children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { i?: string; t?: string; c?: string }) {
	return (
		<button type="button" className={c + (!children ? " icon" : "")} title={t} aria-label={t} {...props}>
			{i && <MIcon name={i} size={17} />}
			{children}
		</button>
	);
}
export function Search({ value, change, placeholder = ct("搜索员工或技能") }: { value: string; change: (s: string) => void; placeholder?: string }) {
	return (
		<label className="search">
			<MIcon name="search" />
			<input type="search" placeholder={placeholder} value={value} onChange={(e) => change(e.target.value)} />
		</label>
	);
}
export type Close = () => void;
/** Native dialog confines keyboard focus and closes the top layer on Escape. */
export function Sheet({
	name,
	children,
	yes,
	save,
	off,
	close,
	wide = false,
}: {
	name: string;
	children: ReactNode;
	yes?: string;
	save?: () => Promise<unknown>;
	off?: boolean;
	close: Close;
	wide?: boolean;
}) {
	const ref = useRef<HTMLDialogElement>(null),
		[busy, setBusy] = useState(false),
		[error, setError] = useState("");
	useEffect(() => {
		const el = ref.current!;
		el.showModal();
		return () => el.close();
	}, []);
	async function submit() {
		if (!save || busy || off) return;
		setBusy(true);
		try {
			await save();
			close();
		} catch (e) {
			setError(String(e));
			setBusy(false);
		}
	}
	return (
		<dialog
			aria-label={name}
			className={"staff-dialog " + (wide ? "wide" : "")}
			ref={ref}
			onCancel={(e) => {
				e.preventDefault();
				if (!busy) close();
			}}
			onClick={(e) => {
				if (e.target === ref.current && !busy) close();
			}}
		>
			<div className="sheet">
				<header>
					<h2>{name}</h2>
					<B t={ct("关闭")} i="close" disabled={busy} onClick={close} />
				</header>
				<div className="sheetbody" inert={busy}>{children}</div>
				{error && (
					<p className="red" role="alert">
						{error}
					</p>
				)}
				{save && (
					<footer>
						<B c="outline" i="close" disabled={busy} onClick={close}>
							{ct("取消")}
						</B>
						<B c="primary" i="check" disabled={off || busy} onClick={() => void submit()}>
							{busy ? ct("保存中…") : yes || ct("保存")}
						</B>
					</footer>
				)}
			</div>
		</dialog>
	);
}
export function ModelRows({ items, set, open, leader }: { leader?:boolean; items: string[]; set?: (a: string[]) => void; open?: Close }) {
	const [target, mark] = useState<number | null>(null);
	return (
		<div className="chain">
			{!items.length &&
				(set ? (
					<small>{ct(leader?"请选择规划模型":"跟随默认模型")}</small>
				) : (
					<B c="surface" onClick={open}>
						{ct(leader?"请选择规划模型":"跟随默认模型")}
					</B>
				))}
			{items.map((key, i) => {
				const body = (
					<>
						<div className="grow cut" title={key}>
							<strong>{key.slice(key.indexOf("/") + 1)}</strong>
							<small>{key.split("/")[0]}</small>
						</div>
						<span className="number">{i + 1}</span>
					</>
				);
				return set ? (
					<div key={key} className={"model " + (target === i ? "target" : "")}>
						<B
							i="drag_indicator"
							c="handle"
							t={ct("拖动或按上下键排序")}
							onKeyDown={(e) => {
								if (e.key === "ArrowDown" || e.key === "ArrowUp") {
									e.preventDefault();
									set(reorder(items, i, i + (e.key === "ArrowUp" ? -1 : 1)));
								}
							}}
							onPointerDown={(e) => {
								if (e.button !== 0) return;
								e.currentTarget.setPointerCapture(e.pointerId);
								mark(i);
							}}
							onPointerMove={(e) => {
								if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
								const rows = Array.from(e.currentTarget.parentElement!.parentElement!.children);
								const index = rows.findIndex((el) => el.getBoundingClientRect().bottom >= e.clientY);
								mark(index < 0 ? items.length - 1 : index);
							}}
							onLostPointerCapture={() => mark(null)}
							onPointerUp={() => {
								if (target !== null) set(reorder(items, i, target));
								mark(null);
							}}
						/>
						{body}
						<B t={ct("移除模型")} i="close" onClick={() => set(items.filter((x) => x !== key))} />
					</div>
				) : (
					<B key={key} c="model" onClick={open}>
						{body}
					</B>
				);
			})}
		</div>
	);
}
export function ChainConfig({ p, close }: { p: Employee; close: Close }) {
	const [items, set] = useState(() => [...new Set(p.model_chain)]),
		[query, search] = useState(""),
		[open, toggle] = useState(p.model_chain[0]?.split("/")[0] ?? ""),
		[groups, load] = useState<ReturnType<typeof configuredModels>>(),
		[error, fail] = useState("");
	const toast = useSetAtom(toastAtom),
		hidden = useAtomValue(settingsAtom)?.hidden_models;
	useEffect(() => {
		let live = true;
		void bridge
			.providersList()
			.then((snapshot) => {
				if (live) {
					const list = configuredModels(snapshot, hidden ?? []);
					load(list);
					toggle((current) => (list.some((g) => g.provider === current) ? current : (list[0]?.provider ?? "")));
				}
			})
			.catch((e) => live && fail(String(e)));
		return () => {
			live = false;
		};
	}, [hidden]);
	const hits = groups?.map((g) => ({ ...g, keys: g.keys.filter((id) => id.toLowerCase().includes(query.trim().toLowerCase())) })).filter((g) => g.keys.length);
	async function save() {
		await companyApi.patchProfile(p.id, { model_chain: items });
		let count = 0;
		// Only a concrete model reference can be sent to an already-running pi session.
		if (!isLeader(p) && items[0] && items[0] !== p.model_chain[0]) {
			const rooms = await companyApi.listRooms(true).catch(() => []);
			const results = await Promise.allSettled(
				rooms.filter((r) => r.employee_ids.includes(p.id)).map((r) => bridge.piSetModel(`company-${r.id}-${p.id}`, items[0])),
			);
			count = results.filter((r) => r.status === "fulfilled").length;
		}
		toast(count ? `${ct("模型链已保存并热更新")} · ${count}` : items.length ? ct("模型链已保存") : ct("新会话将跟随默认模型"));
	}
	return (
		<Sheet name={p.name + " · " + ct("模型链")} wide close={close} save={save} off={isLeader(p) && !items.length} yes={ct(isLeader(p)?"保存":"保存并热更新")}>
			<div className="columns">
				<div>
					<h3>{ct("调用顺序")}</h3>
					<p>{ct(isLeader(p)?"负责人使用首个模型，仅规划与沟通。":"拖动调整顺序，清空后新会话跟随默认模型。")}</p>
					<ModelRows leader={isLeader(p)} items={items} set={set} />
				</div>
				<div>
					<h3>{ct("添加模型")}</h3>
					<Search value={query} change={search} placeholder={ct("搜索模型或供应商")} />
					{error || (!groups ? ct("加载中…") : !hits?.length ? ct("没有匹配的模型") : null)}
					{hits?.map(({ provider, keys }) => {
						const show = !!query || provider === open;
						return (
							<div key={provider}>
								<B
									c="area"
									i={show ? "expand_more" : "chevron_right"}
									onClick={() => {
										toggle(show ? "" : provider);
										search("");
									}}
								>
									{provider}
									<small>{keys.length}</small>
								</B>
								{show &&
									keys.map((key) => (
										<B key={key} c="area option" disabled={items.includes(key)} onClick={() => set([...items, key])}>
											{key.slice(provider.length + 1)}
											<small>{items.includes(key) ? ct("已添加") : "＋"}</small>
										</B>
									))}
							</div>
						);
					})}
				</div>
			</div>
		</Sheet>
	);
}
export function SkillConfig({ p, close }: { p: Employee; close: Close }) {
	const [catalog, setCatalog] = useState<ArsenalSkill[]>(),
		[skills, set] = useState(p.skills),
		[q, search] = useState(""),
		[error, fail] = useState("");
	useEffect(() => {
		let live = true;
		void bridge
			.arsenalScan()
			.then((res) => live && setCatalog(res.skills))
			.catch((e) => live && fail(String(e)));
		return () => {
			live = false;
		};
	}, []);
	const options = skillOptions(p.skills, catalog ?? []).filter(({ id, skill }) =>
		[id, skill?.name, skill?.description].join(" ").toLowerCase().includes(q.toLowerCase()),
	);
	return (
		<Sheet name={p.name + " · Skills"} close={close} off={!catalog} save={() => companyApi.patchProfile(p.id, { skills })}>
			<Search value={q} change={search} placeholder={ct("搜索技能")} />
			{error || (!catalog ? ct("加载中…") : !options.length ? ct("没有可用的技能") : null)}
			{options.map(({ id, skill }) => {
				const chosen = skills.includes(id);
				return (
					<B
						key={id}
						c="area"
						disabled={!skill?.enabled && !chosen}
						i={chosen ? "check_circle" : "radio_button_unchecked"}
						onClick={() => set(chosen ? skills.filter((s) => s !== id) : [...skills, id])}
					>
						<div className="grow">
							<b>{id}</b>
							<small>{skill?.enabled ? skill.description : ct("未安装或已停用")}</small>
						</div>
					</B>
				);
			})}
		</Sheet>
	);
}
export function Details({ p, close, edit = false }: { p: Employee; close: Close; edit?: boolean }) {
	if (!edit) return <EmployeeDetailsFolder p={p} close={close} />;
	return <DetailsEditor p={p} close={close} />;
}

function DetailsEditor({ p, close }: { p: Employee; close: Close }) {
	const [draft, set] = useState({ name: p.name, role: p.role, purpose: p.purpose, system_prompt: p.system_prompt });
	const fields = { name: ct("姓名"), role: ct("岗位"), purpose: ct("岗位职责"), system_prompt: ct("人格提示词") };
	return (
		<Sheet
			name={ct("编辑员工")}
			close={close}
			off={!draft.name.trim()}
			save={() => companyApi.patchProfile(p.id,p.builtin && isLeader(p) ? {system_prompt:draft.system_prompt}:draft)}
		>
			{(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
				<label className="field" key={k}>
					<b>{fields[k]}</b>
					{p.builtin && k!=="system_prompt" ? (
						<p>{p[k] || "—"}</p>
					) : k === "name" || k === "role" ? (
						<input maxLength={k === "name" ? 80 : 160} value={draft[k]} onChange={(e) => set({ ...draft, [k]: e.target.value })} />
					) : (
						<textarea
							rows={k === "purpose" ? 3 : 7}
							maxLength={k === "purpose" ? 4000 : 8000}
							value={draft[k]}
							onChange={(e) => set({ ...draft, [k]: e.target.value })}
						/>
					)}
				</label>
			))}
		</Sheet>
	);
}
