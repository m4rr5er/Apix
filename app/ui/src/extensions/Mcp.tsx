import { useState } from "react";
import { Plus, Power, RefreshCw, Ellipsis, Server, Trash2, Pencil, CheckCheck, Settings2 } from "lucide-react";
import { useT } from "../i18n";
import { B, Dialog, Empty, Field, FilterBar, Logo, Note, Status, Tabs, Toggle, box, code, desc, row, small, title, useFilter, item } from "./Controls";
import { useCenter } from "./state";
import { ext, type Service, type Report, type Change } from "./api";
import { includes, status, visibleTools } from "./policy";
import { brands } from "./brands";

type Mutation = { s: Service; change: Change };
function ServiceIcon({ s }: { s: Service }) {
	const brand = Object.keys(brands).find((b) => s.name.toLowerCase().includes(b));
	return <Logo glyph={Server} brand={brand} tone={brand === "github" ? "slate" : s.transport === "HTTP" ? "blue" : "amber"} />;
}
function ServerStatus({ s, r }: { s: Service; r?: Report }) {
	const t = useT(),
		key = status(s, r);
	return <Status ok={key === "已连接"} bad={key === "连接异常" || key === "需要登录"} text={t(key)} />;
}
export function Mcp() {
	const { servers, reports, setReports, notify, reload } = useCenter(),
		f = useFilter(),
		t = useT();
	const [selected, open] = useState(""),
		[form, edit] = useState<Service | null>(),
		[test, check] = useState(false),
		[pending, confirm] = useState<Mutation>();
	const [busy, wait] = useState(false),
		[time, stamp] = useState("");
	const current = servers.find((s) => s.name === selected);
	const filters = ["全部", "已连接", "未检测", "已停用", "连接异常"];
	const byState = (s: Service, i: number) => {
		const key = status(s, reports[s.name]);
		return !i || filters[i] === key || (i === 4 && key === "需要登录");
	};
	const list = servers.filter((s) => byState(s, f.filter) && includes([s.name, s.description, s.target, ...(reports[s.name]?.tools ?? s.tools)], f.query));
	if (f.sort === "名称 A–Z") list.sort((a, b) => a.name.localeCompare(b.name));
	else if (f.sort === "启用优先") list.sort((a, b) => Number(b.enabled) - Number(a.enabled));
	function changed() {
		open("");
		setReports({});
		stamp("");
		reload();
		notify(t("已保存，新会话生效"));
	}
	async function update(s: Service, change: Change) {
		await ext.change(s.name, s.version, change);
		changed();
	}
	function enable(s: Service) {
		confirm({ s, change: { action: "enable", enabled: !s.enabled } });
	}
	return (
		<>
			<div className={row + " absolute right-0 top-0"}>
				<B icon={RefreshCw} kind="outline" disabled={busy || !servers.some((s) => s.enabled)} onClick={() => check(true)}>
					{t(busy ? "检测中…" : "检测全部")}
				</B>
				<B icon={Plus} kind="primary" onClick={() => edit(null)}>
					{t("添加服务")}
				</B>
			</div>
			<FilterBar
				f={f}
				placeholder="搜索服务或工具"
				sorts={["启用优先"]}
				filters={filters.map((label, i) => [label, servers.filter((s) => byState(s, i)).length])}
			/>
			<section className="min-h-0 flex-1 overflow-auto pb-6 pr-1">
				{!servers.length ? (
					<div className="grid justify-items-center gap-4 py-20 text-dim">
						<Server size={34} />
						{t("还没有配置 MCP 服务")}
						<B kind="outline" onClick={() => edit(null)}>
							{t("添加服务")}
						</B>
					</div>
				) : !list.length ? (
					<Empty clear={f.clear} />
				) : (
					<div className={box + " overflow-x-auto"}>
						<div className="min-w-[650px]">
							<div className="grid grid-cols-[minmax(170px,2.1fr)_1fr_.9fr_.8fr_100px] gap-3 bg-[var(--ex-input)] px-5 py-3 text-caption text-dim">
								{["服务名称", "连接状态", "传输方式", "可用工具", "操作"].map((k) => (
									<span key={k}>{t(k)}</span>
								))}
							</div>
							{list.map((s) => {
								const r = Object.hasOwn(reports, s.name) ? reports[s.name] : undefined;
								return (
									<div
										key={s.name}
										className="relative grid min-h-20 grid-cols-[minmax(170px,2.1fr)_1fr_.9fr_.8fr_100px] items-center gap-3 border-0 border-t border-solid border-edge px-5 py-4 hover:bg-[var(--ex-hover)]"
									>
										<div className={row}>
											<ServiceIcon s={s} />
											<button className="min-w-0 text-left after:absolute after:inset-0" onClick={() => open(s.name)}>
												<b className="block truncate">{s.name}</b>
												<small className={small + " block truncate"}>{s.description || s.target}</small>
											</button>
										</div>
										<ServerStatus s={s} r={r} />
										<span>
											<code className="rounded bg-[var(--ex-input)] px-2 py-1 text-caption text-secondary">{s.transport}</code>
										</span>
										<span className="text-control">{r?.state === "connected" ? `${visibleTools(s, r).length} / ${r.tools.length}` : "—"}</span>
										<div className={row + " relative"}>
											<B kind="outline" disabled={busy} onClick={() => enable(s)}>
												{t(s.enabled ? "停用" : "启用")}
											</B>
											<B label={t("服务操作")} icon={Ellipsis} onClick={() => open(s.name)} />
										</div>
									</div>
								);
							})}
						</div>
					</div>
				)}
				<p className={small + " mt-4"}>
					{time && t("上次检测") + " " + time + " · "}
					{t("全局 MCP 配置。检测结果是一次性快照，配置变更将在新会话中生效。")}
				</p>
			</section>
			{current && (
				<ServerPanel
					key={current.version}
					s={current}
					check={() => check(true)}
					edit={() => edit(current)}
					mutate={(change) => confirm({ s: current, change })}
					close={() => open("")}
				/>
			)}
			{form !== undefined && <Config s={form} close={() => edit(undefined)} changed={changed} />}
			{pending && (
				<Dialog
					heading={pending.s.name}
					red={pending.change.action === "remove"}
					close={() => confirm(undefined)}
					save={() => update(pending.s, pending.change)}
					yes={t("确定")}
				>
					<p>
						{t(
							pending.change.action === "remove"
								? "从全局配置中移除此服务？"
								: pending.change.action === "enable"
									? pending.change.enabled
										? "启用后，pi 将在新会话启动时运行此服务。请确认来源可信。"
										: "停用此服务？现有会话不受影响。"
									: "更新工具可见性？更改将在新会话生效。",
						)}
					</p>
				</Dialog>
			)}
			{test && (
				<Dialog
					heading={t("检测全部服务")}
					close={() => check(false)}
					yes={t("开始检测")}
					save={async () => {
						wait(true);
						try {
							const rows = await ext.check();
							setReports(Object.fromEntries(rows.map((r) => [r.name, r])));
							stamp(new Date().toLocaleTimeString());
							notify(t("检测完成"));
						} finally {
							wait(false);
						}
					}}
				>
					<Note>{t("pi 将启动所有已启用的本地服务并连接远程服务，读取可用工具后关闭检测连接。仅在信任配置时继续。")}</Note>
					<pre className={code}>
						{servers
							.filter((s) => s.enabled)
							.map((s) => s.name + " · " + s.transport)
							.join("\n")}
					</pre>
				</Dialog>
			)}
		</>
	);
}
function ServerPanel({ s, check, edit, mutate, close }: { s: Service; check: () => void; edit: () => void; mutate: (c: Change) => void; close: () => void }) {
	const { reports } = useCenter(),
		t = useT(),
		[tab, set] = useState(0),
		[q, search] = useState("");
	const r = Object.hasOwn(reports, s.name) ? reports[s.name] : undefined,
		tools = r?.tools || [],
		allowed = visibleTools(s, r);
	return (
		<Dialog drawer heading={s.name} close={close}>
			<div className={row}>
				<ServiceIcon s={s} />
				<ServerStatus s={s} r={r} />
			</div>
			<Tabs items={[t("概览"), t("工具清单") + " · " + tools.length, t("检测记录")]} index={tab} on={set} />
			{tab === 0 ? (
				<>
					<p className={desc}>{s.description || t("暂无说明")}</p>
					<div className={item}>
						{t("传输方式")}
						<code className="ml-auto">{s.transport}</code>
					</div>
					<div className={item}>
						{t("默认可见性")}
						<code className="ml-auto">{s.exposure}</code>
					</div>
					<pre className={code}>{s.target}</pre>
					<small className={small}>{t("仅显示程序名或服务来源。参数、请求头和认证信息不在这里展示。")}</small>
					<div className={row + " flex-wrap"}>
						<B icon={Pencil} kind="outline" onClick={edit}>
							{t("编辑配置")}
						</B>
						<B icon={Power} kind="outline" onClick={() => mutate({ action: "enable", enabled: !s.enabled })}>
							{t(s.enabled ? "停用" : "启用")}
						</B>
						<B icon={Trash2} className="text-danger" onClick={() => mutate({ action: "remove" })}>
							{t("移除服务")}
						</B>
					</div>
				</>
			) : tab === 1 ? (
				<>
					<Field name={t("搜索工具名称")} value={q} set={search} />
					{!!tools.length && (
						<div className={row}>
							<B icon={CheckCheck} onClick={() => mutate({ action: "tools", names: tools, enabled: allowed.length !== tools.length })}>
								{t(allowed.length === tools.length ? "全部停用" : "全部启用")}
							</B>
						</div>
					)}
					{tools
						.filter((n) => includes([n], q))
						.map((n) => (
							<div className={item} key={n}>
								<Settings2 size={16} />
								<code className="min-w-0 flex-1 break-all text-caption">{n}</code>
								<Toggle label={n} value={allowed.includes(n)} change={() => mutate({ action: "tools", names: [n], enabled: !allowed.includes(n) })} />
							</div>
						))}
					{!tools.length && <Note>{t("请启用服务并检测后查看工具。")}</Note>}
				</>
			) : (
				<>
					<b>{t("最近一次检测")}</b>
					<ServerStatus s={s} r={r} />
					<p className={desc}>
						{t("工具清单")} · {tools.length}
					</p>
					{r?.state === "needs-auth" && <pre className={code}>pi mcp login {s.name}</pre>}
				</>
			)}
			<B kind="primary" icon={RefreshCw} disabled={!s.enabled} onClick={check}>
				{t("检测全部")}
			</B>
		</Dialog>
	);
}
function Config({ s, close, changed }: { s: Service | null; close: () => void; changed: () => void }) {
	const t = useT(),
		[name, id] = useState(s?.name || ""),
		[transport, mode] = useState(s?.transport || "stdio"),
		[target, set] = useState(""),
		[args, params] = useState(""),
		[desc, describe] = useState(s?.description || "");
	const local = transport === "stdio";
	async function save() {
		const argv =
			local && target.trim()
				? args
						.split("\n")
						.map((v) => v.trim())
						.filter(Boolean)
				: [];
		const common = { description: desc.trim(), args: argv };
		await ext.change(
			name.trim(),
			s?.version ?? null,
			s ? { action: "edit", ...common, target: target.trim() || null } : { action: "add", ...common, transport, target: target.trim() },
		);
		changed();
	}
	return (
		<Dialog heading={t(s ? "编辑配置" : "添加 MCP 服务")} close={close} off={!name.trim() || (!s && !target.trim())} save={save}>
			<Field name={t("服务名称")} disabled={!!s} value={name} set={id} placeholder="my-service" />
			{!s && (
				<Tabs
					items={["stdio", "HTTP"]}
					index={local ? 0 : 1}
					on={(i) => {
						mode(i ? "HTTP" : "stdio");
						set("");
					}}
				/>
			)}
			<Field name={t(local ? "可执行程序" : "服务地址")} placeholder={s ? t("留空保持不变") : local ? "node" : "https://…/mcp"} value={target} set={set} />
			{local && (!s || target) && <Field name={t("启动参数（每行一个）")} value={args} set={params} multi />}
			<Field name={t("描述（选填）")} value={desc} set={describe} />
			<Note>{t("新服务或更换地址后默认停用。请勿填写密钥。带认证的配置请使用 pi CLI 管理。")}</Note>
		</Dialog>
	);
}
