import { lazy, Suspense, useEffect, useState, useRef } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { settingsAtom, updateSettingsAtom } from "../../atoms";
import { bridge, type ProviderInfo, type ProvidersSnapshot, type ProviderSaveInput } from "../../bridge";
import { useT } from "../../i18n";
import { MIcon } from "../MIcon";
import { directory } from "./directory";
import { connection, type Connection } from "./connection";
import { endpoint, matches } from "./policy";
import { Confirm, Head, Logo, Notice, Row, Section, Seg, useCenter } from "./kit";
import { Connect } from "./Connect";
import { QoderModelsTable } from "./QoderModels";
import { pickProviderHiddenIds, replaceProviderHiddenIds, sameHiddenModelEntries } from "./lib/hiddenModels";

const Editor = lazy(() => import("./ProviderEditor").then((m) => ({ default: m.ProviderEditor })));
function identify(provider: ProviderInfo) {
	const host = endpoint(provider.baseUrl || "")?.hostname;
	return directory.find((c) => c.url && endpoint(c.url)?.hostname === host);
}
export function ModelTab({
	snapshot,
	reload,
	error,
	draft,
	setDraft,
	view,
	show,
	dirty,
	mark,
}: {
	snapshot: ProvidersSnapshot | null;
	reload: () => void;
	error: boolean;
	draft: Connection | null;
	setDraft: (v: Connection | null) => void;
	view: string;
	show: (v: string) => void;
	dirty: boolean;
	mark: (v: boolean) => void;
}) {
	const t = useT(),
		{ go, busy, lock, toast } = useCenter(),
		settings = useAtomValue(settingsAtom),
		write = useSetAtom(updateSettingsAtom);
	const [filter, select] = useState("全部"),
		[query, find] = useState(""),
		[remove, ask] = useState<ProviderInfo>(),
		[replace, switchTo] = useState(""),
		[edit, choose] = useState<ProviderInfo>(),
		[refreshing, refresh] = useState(false),
		[qoder, setQoder] = useState<ProvidersSnapshot["qoder"]>();
	const providers = snapshot?.providers ?? [],
		names = providers.map((c) => c.name),
		service = view.startsWith("service:") ? directory[Number(view.slice(8))] : undefined;
	const current = qoder ?? snapshot?.qoder,
		revision = useRef(0);
	useEffect(() => {
		setQoder(undefined);
		refresh(false);
		if (!snapshot?.qoder.configured) return;
		const id = ++revision.current;
		void bridge
			.qoderStatus(false)
			.then((q) => {
				if (id === revision.current) setQoder(q);
			})
			.catch(() => {});
		return () => {
			revision.current++;
		};
	}, [snapshot]);
	const start = (source: string) => {
		if (draft && draft.source !== source) {
			switchTo(source);
			return;
		}
		setDraft(draft ?? connection(source));
		show("connect");
	};
	async function persist(from: string, to: string, ids: string[]) {
		const next = replaceProviderHiddenIds(settings?.hidden_models, from, to, ids);
		if (!sameHiddenModelEntries(settings?.hidden_models ?? [], next)) await write({ hidden_models: next });
	}
	async function save(input: ProviderSaveInput, ids: string[]) {
		lock(true);
		try {
			await bridge.providerSave(input);
			try {
				await persist(input.originalName || "", input.name, ids);
			} catch {
				toast(t("供应商已保存，隐藏偏好未保存。"));
			}
			mark(false);
			choose(undefined);
			show("");
			reload();
		} finally {
			lock(false);
		}
	}
	async function erase(row: ProviderInfo) {
		lock(true);
		ask(undefined);
		try {
			await bridge.providerDelete(row.name);
			show("");
			reload();
			try {
				await persist(row.name, "", []);
			} catch {
				toast(t("隐藏偏好未保存。"));
			}
		} catch {
			toast(t("删除失败，请重试。"));
		} finally {
			lock(false);
		}
	}
	const count = providers.length + Number(!!current?.configured);
	const list = providers.filter(
		(p) =>
			(!["第三方中转", "官方服务"].includes(filter) || (identify(p) ? "官方服务" : "第三方中转") === filter) && matches(query, p.name, ...p.models.map((m) => m.id)),
	);
	const detail = view.startsWith("detail:") ? providers.find((p) => p.name === view.slice(7)) : undefined;
	const qVisible = current?.configured && filter !== "第三方中转" && matches(query, "Qoder", ...current.models.map((m) => m.id));
	const openEditor = (provider?: ProviderInfo) => {
		if (dirty) {
			show("edit");
			return;
		}
		choose(provider);
		show("edit");
	};
	const guide = service?.method === "授权说明" || view === "help";
	const products = directory.filter(
		(c) =>
			(filter === "全部" || filter === c.region || filter === c.method || (filter === "官方套餐" && ["套餐密钥", "访问令牌"].includes(c.method))) &&
			matches(query, c.name, c.alias, c.plan, t(c.method)),
	);
	useEffect(() => {
		if (view === "") {
			select("全部");
			find("");
		}
	}, [view]);
	const back = () => {
		select("全部");
		find("");
		show("");
	};
	return (
		<>
			{error && (
				<Notice warn>
					{t("无法读取供应商")}{" "}
					<button className="link" onClick={reload}>
						{t("重试")}
					</button>
				</Notice>
			)}
			{view === "connect" && draft ? (
				<Connect
					key={draft.source}
					names={names}
					draft={draft}
					set={setDraft}
					done={() => {
						back();
						reload();
					}}
				/>
			) : view === "official" ? (
				<>
					<Head title={t("官方订阅与服务")} sub={t("选择已有的服务。应用会员、编程套餐和开发者 API 的权益并不通用。")} />
					<div className="finder big">
						<MIcon name="search" />
						<input value={query} placeholder={t("搜索平台，如 Codex、智谱、Kimi…")} onChange={(e) => find(e.target.value)} />
					</div>
					<div className="filters">
						<Seg items={["全部", "国内", "海外", "官方套餐", "开发者 API", "授权说明"]} value={filter} on={select} />
						<small>
							{products.length} / {directory.length}
						</small>
					</div>
					<div className="products">
						{products.map((c) => (
							<button className="product" key={c.name} onClick={() => (c.method === "授权说明" ? show("service:" + directory.indexOf(c)) : start(c.name))}>
								<Logo name={c.logo} />
								<div className="grow">
									<b>{t(c.name)}</b>
									<small>{t(c.plan)}</small>
								</div>
								<span className="method">{t(c.method)}</span>
								<MIcon name="chevron_right" />
							</button>
						))}
					</div>
					{!products.length && <div className="empty">{t("没有匹配的服务")}</div>}
				</>
			) : guide ? (
				<>
					<Head title={service ? t(service.name) : t("如何选择接入方式？")} sub={t(service?.plan || "按服务商提供的授权方式选择。")} />
					<Notice warn>{t("网页会员不等于 API 授权。请核对官方支持的第三方接入方式，不要提供网页登录资料。")}</Notice>
					<Section title={t("接入方式")}>
						<Row title={t("开发者 API")} desc={t("已有服务地址和独立密钥？费用与会员分开。")}>
							<button className="btn" onClick={() => start("relay")}>
								{t("配置 API")}
							</button>
						</Row>
						<Row title={t("官方订阅与服务")} desc={t("Qoder 支持官方 PAT。其他账号授权暂未接通。")}>
							<button className="btn" onClick={() => show("official")}>
								{t("浏览平台")}
							</button>
						</Row>
					</Section>
				</>
			) : service ? (
				<>
					<Head title={t(service.name)} sub={t(service.plan)} />
					<button className="btn primary" onClick={() => start(service.name)}>
						{t("配置接入")}
					</button>
				</>
			) : detail ? (
				<>
					<Head title={detail.name} sub={detail.api || t("默认 API")}>
						<button className="btn" disabled={dirty && edit?.name !== detail.name} onClick={() => openEditor(detail)}>
							{t("编辑")}
						</button>
					</Head>
					<Section title={t("模型列表")}>
						{detail.models.map((m) => (
							<Row key={m.id} title={m.name || m.id} desc={m.id}>
								{settings?.hidden_models?.includes(detail.name + "/" + m.id) && <small>{t("已隐藏")}</small>}
							</Row>
						))}
					</Section>
					<button className="btn danger" disabled={dirty} onClick={() => ask(detail)}>
						{t("删除供应商")}
					</button>
				</>
			) : view === "qoder" ? (
				<>
					<Head title="Qoder" sub={t("访问令牌")}>
						<button className="btn" onClick={() => start("Qoder")}>
							{t("更新凭据")}
						</button>
					</Head>
					<button
						className="btn"
						disabled={refreshing}
						onClick={async () => {
							const id = ++revision.current;
							refresh(true);
							try {
								const status = await bridge.qoderStatus(true);
								if (id === revision.current) setQoder(status);
							} catch {
								if (id === revision.current) toast(t("更新失败"));
							} finally {
								if (id === revision.current) refresh(false);
							}
						}}
					>
						{t("更新模型列表")}
					</button>
					<QoderModelsTable models={current?.models ?? []} refreshing={refreshing} epoch={0} />
				</>
			) : view === "edit" ? null : (
				<>
					<Head title={t("模型接入")} sub={t("连接订阅账号或 API 服务，统一管理团队可用的模型。")} />
					<div className="paths">
						{[true, false].map((official) => (
							<button
								className="path"
								key={String(official)}
								onClick={() => {
									if (official) {
										select("全部");
										find("");
										show("official");
									} else start("relay");
								}}
							>
								<div className="logoRow">
									{(official ? ["openai", "claude", "gemini", "qwen"] : ["openrouter", "siliconcloud", "aihubmix", "router"]).map((id) => (
										<Logo key={id} name={id} />
									))}
									{official && <span className="logo count">+{directory.length - 4}</span>}
								</div>
								<h2>{t(official ? "官方订阅" : "第三方中转")}</h2>
								<p>{t(official ? "使用官方账号、套餐或 API 接入。" : "填入服务地址与密钥，自动识别模型。")}</p>
								<span className="action">
									{t(official ? "浏览平台" : "添加中转")}
									<MIcon name="arrow_forward" size={16} />
								</span>
							</button>
						))}
					</div>
					{(draft || dirty) && (
						<div className="resume">
							<MIcon name="edit_note" />
							<div className="grow">
								<b>{t("待完成的接入")}</b>
								<small>{draft?.name || edit?.name || t("未命名中转")}</small>
							</div>
							<button className="btn" onClick={() => go("drafts")}>
								{t("继续配置")}
							</button>
						</div>
					)}
					<Section
						plain
						title={
							<>
								{t("已接入")} <em>{count}</em>
							</>
						}
						right={<Seg items={["全部", "官方服务", "第三方中转"]} value={filter} on={select} />}
					>
						{count > 4 && (
							<div className="finder">
								<MIcon name="search" />
								<input placeholder={t("搜索服务或模型")} value={query} onChange={(e) => find(e.target.value)} />
							</div>
						)}
						<div className="box connections">
							{qVisible && (
								<button className="connection" onClick={() => show("qoder")}>
									<Logo name="qoder" />
									<b className="grow">Qoder</b>
									<span className="modelsCount">
										{current.models.length} {t("个模型")}
									</span>
									<span className="pill positive">
										<i />
										{t("已配置")}
									</span>
									<MIcon name="chevron_right" />
								</button>
							)}
							{list.map((p) => (
								<button className="connection" key={p.name} onClick={() => show("detail:" + p.name)}>
									<Logo name={identify(p)?.logo ?? "router"} />
									<div className="grow">
										<b>{p.name}</b>
										<small>
											{p.api || t("默认 API")} · {endpoint(p.baseUrl || "")?.hostname}
										</small>
									</div>
									<span className="modelsCount">
										{p.models.length} {t("个模型")}
									</span>
									<span className={"pill " + (p.hasKey ? "positive" : "")}>
										<i />
										{t(p.hasKey ? "密钥已配置" : "无密钥")}
									</span>
									<MIcon name="chevron_right" />
								</button>
							))}
							{!qVisible && !list.length && (
								<div className="empty">{t(!snapshot && !error ? "正在读取供应商…" : count ? "没有匹配的服务" : "尚未配置自定义供应商")}</div>
							)}
						</div>
					</Section>
					<div className="endlink">
						<button onClick={() => go("models")}>
							<MIcon name="route" />
							{t("模型与路由")}
							<MIcon name="chevron_right" />
						</button>
						<button onClick={() => openEditor()}>{t(dirty ? "继续高级编辑" : "高级配置")}</button>
						<button onClick={() => show("help")}>
							<MIcon name="help" />
							{t("如何选择接入方式？")}
						</button>
					</div>
				</>
			)}
			{(view === "edit" || dirty) && (
				<div hidden={view !== "edit"} className="pref-editor">
					<Suspense fallback={t("正在读取供应商…")}>
						<Editor
							key={edit?.name ?? ""}
							original={edit}
							existingNames={names}
							initialHiddenIds={pickProviderHiddenIds(settings?.hidden_models, edit?.name ?? "")}
							onDirty={() => mark(true)}
							onSave={save}
							onBack={back}
						/>
					</Suspense>
				</div>
			)}
			{replace && (
				<Confirm title={t("替换当前接入草稿？")} desc={t("此操作不能撤销。")} cancel={() => switchTo("")}>
					<button className="btn" onClick={() => switchTo("")}>
						{t("取消")}
					</button>
					<button
						className="btn red"
						onClick={() => {
							setDraft(connection(replace));
							switchTo("");
							show("connect");
						}}
					>
						{t("替换")}
					</button>
				</Confirm>
			)}
			{remove && (
				<Confirm title={t("删除供应商") + " · " + remove.name} desc={t("此操作不能撤销。")} cancel={() => ask(undefined)}>
					<button className="btn" onClick={() => ask(undefined)}>
						{t("取消")}
					</button>
					<button className="btn red" disabled={busy} onClick={() => erase(remove)}>
						{t("确认删除")}
					</button>
				</Confirm>
			)}
		</>
	);
}
