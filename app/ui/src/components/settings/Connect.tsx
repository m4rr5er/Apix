import { useEffect, useRef, useState } from "react";
import { bridge, type ProviderSaveInput } from "../../bridge";
import { useT } from "../../i18n";
import { MIcon } from "../MIcon";
import { API_TYPE_LABELS, PROVIDER_API_OPTIONS } from "./lib/providerHeaders";
import { buildModelsFromFetchedSelection } from "./lib/modelsUtils";
import { isValidProviderName } from "./lib/providerName";
import { directory, relays } from "./directory";
import { connection, type Connection } from "./connection";
import { endpoint, protocol, matches } from "./policy";
import { Confirm, Head, Icon, Logo, Notice, Pick, Section, useCenter } from "./kit";

export function Connect({ draft: d, set, done, names }: { draft: Connection; set: (d: Connection | null) => void; done: () => void; names: string[] }) {
	const t = useT(),
		{ busy, lock } = useCenter(),
		[advanced, expand] = useState(false),
		[visible, reveal] = useState(false),
		[manual, input] = useState(""),
		[filter, find] = useState(""),
		[error, fail] = useState(""),
		[waiting, wait] = useState(false),
		[cancel, ask] = useState(false),
		[replacement, replace] = useState(""),
		seq = useRef(0);
	const official = directory.find((c) => c.name === d.source),
		qoder = official?.logo === "qoder",
		url = endpoint(d.url),
		api = d.api || protocol(d.url);
	const duplicate = names.includes(d.name.trim());
	const token = d.secret.trim();
	const ready = !!token && (qoder || !!url) && d.name.trim() !== token && !d.ids.includes(token);
	useEffect(
		() => () => {
			seq.current++;
		},
		[],
	);
	function patch(p: Partial<Connection>) {
		const addressChanged = (p.url !== undefined && p.url !== d.url && !!d.url) || (p.api !== undefined && p.api !== d.api);
		const identityChanged = addressChanged || (p.secret !== undefined && !!d.secret && d.choices.some((m) => m.name != null));
		seq.current++;
		wait(false);
		fail("");
		set({ ...d, ...p, ...(identityChanged ? { choices: [], ids: [] } : {}), ...(addressChanged ? { secret: "" } : {}) });
	}
	const list = d.choices.filter((m) => matches(filter, m.id, m.name || ""));
	async function fetchList() {
		if (!ready || waiting || busy) return;
		const id = ++seq.current;
		fail("");
		wait(true);
		try {
			const rows = await bridge.providerFetchModels({ baseUrl: d.url.trim(), apiKey: token, api });
			if (id !== seq.current) return;
			if (!rows.length) throw Error("empty");
			set({ ...d, choices: rows, ids: d.ids.filter((v) => rows.some((r) => r.id === v)) });
		} catch (e) {
			if (id === seq.current)
				fail(
					t(
						String(e).includes("401")
							? "凭据无效，请重新填写。"
							: String(e).includes("timed out")
								? "连接超时，请核对地址。"
								: "未获取到模型。请检查服务地址和协议，或手动添加模型 ID。",
					),
				);
		} finally {
			if (id === seq.current) wait(false);
		}
	}
	async function submit() {
		if (!ready || busy || waiting || d.name.trim() === token || d.ids.includes(token)) return;
		lock(true);
		fail("");
		try {
			if (qoder) {
				const status = await bridge.qoderSetup(token);
				if (!status.ok) throw Error("setup");
			} else {
				if (!isValidProviderName(d.name) || duplicate || !d.ids.length) return;
				const models = buildModelsFromFetchedSelection(d.choices, d.ids, []);
				if (!models.length) return;
				const value: ProviderSaveInput = { name: d.name.trim(), apiKey: token, baseUrl: d.url.trim(), api, models, userAgent: d.agent.trim() || undefined };
				await bridge.providerSave(value);
			}
			set(null);
			done();
		} catch {
			fail(t("未能保存接入，请核对配置后重试。"));
		} finally {
			lock(false);
		}
	}
	function add() {
		const id = manual.trim();
		if (!id || id.length > 256 || /\s/.test(id)) return;
		patch({ ids: [...new Set([...d.ids, id])], choices: d.choices.some((m) => m.id === id) ? d.choices : [...d.choices, { id }] });
		input("");
		find("");
	}
	return (
		<>
			<Head title={official ? t(official.name) : t("添加第三方中转")} sub={official ? t(official.plan) : t("填写服务地址与密钥，获取模型后勾选需要的项目。")} />
			{!official && (
				<div className="templates">
					{relays.map(([label, id], i) => (
						<button
							key={id}
							className={d.source === label || (!i && d.source === "relay") ? "chosen" : ""}
							onClick={() => {
								if (d.source === label || (!i && d.source === "relay")) return;
								if (d.secret || d.url !== connection(d.source).url || d.ids.length || d.agent || d.name !== connection(d.source).name) {
									replace(label);
									return;
								}
								set(connection(label));
							}}
						>
							<Logo name={id} />
							{t(label)}
						</button>
					))}
				</div>
			)}
			{official && (
				<div className="authbox">
					<Logo name={official.logo} />
					<div className="grow">
						<b>{t(official.method)}</b>
						<small>{t(qoder ? "保存 PAT 时，pi 可能安装官方接入所需的 Qoder 扩展。" : "请核对官方接口与套餐权限。网页会员不等于 API 额度。")}</small>
					</div>
				</div>
			)}
			{!qoder && (
				<label className="field">
					<b>{t("服务地址")}</b>
					<div className="inlineinput">
						<input
							aria-label={t("服务地址")}
							value={d.url}
							autoComplete="off"
							placeholder="https://api.example.com/v1"
							onChange={(e) => patch({ url: e.target.value })}
						/>
					</div>
					<small>{t("使用 HTTPS 或本机回环地址。更改地址或协议后需重新提供密钥。")}</small>
				</label>
			)}
			<div className="field">
				<b>{qoder ? "Personal Access Token" : t("API 密钥")}</b>
				<div className="inlineinput">
					<input
						aria-label={qoder ? "Personal Access Token" : t("API 密钥")}
						type={visible ? "text" : "password"}
						value={d.secret}
						autoComplete="off"
						onChange={(e) => patch({ secret: e.target.value })}
					/>
					<Icon name={visible ? "visibility_off" : "visibility"} label={t(visible ? "隐藏密钥" : "显示密钥")} click={() => reveal(!visible)} />
				</div>
			</div>
			{!qoder && (
				<>
					<div className="adv">
						<button className="plain" aria-expanded={advanced} onClick={() => expand(!advanced)}>
							<MIcon name={advanced ? "expand_less" : "expand_more"} />
							{t("更多选项")}
						</button>
						<button className="btn" disabled={!ready || waiting} onClick={fetchList}>
							{t(waiting ? "正在获取…" : "获取模型")}
						</button>
					</div>
					{advanced && (
						<div className="advanced">
							<div className="field">
								<b>{t("协议")}</b>
								<Pick
									label={t("协议")}
									items={[
										{ value: "", label: t("自动识别") + " · " + API_TYPE_LABELS[protocol(d.url)] },
										...PROVIDER_API_OPTIONS.map((value) => ({ value, label: API_TYPE_LABELS[value] || value })),
									]}
									value={d.api}
									on={(api) => patch({ api })}
								/>
							</div>
							<label className="field">
								<b>User-Agent</b>
								<input value={d.agent} onChange={(e) => patch({ agent: e.target.value })} />
							</label>
						</div>
					)}
					<Section
						title={t("选择模型") + " · " + d.ids.length}
						plain
						right={
							list.length > 0 ? (
								<button
									className="link"
									onClick={() =>
										patch({
											ids: list.every((x) => d.ids.includes(x.id))
												? d.ids.filter((id) => !list.some((r) => r.id === id))
												: [...new Set([...d.ids, ...list.map((x) => x.id)])],
										})
									}
								>
									{t("切换全选")}
								</button>
							) : null
						}
					>
						{d.choices.length > 6 && (
							<div className="finder">
								<MIcon name="search" />
								<input value={filter} onChange={(e) => find(e.target.value)} placeholder={t("搜索模型")} />
							</div>
						)}
						{!!list.length && (
							<div className="box pref-models">
								{list.map((m) => (
									<button
										key={m.id}
										className="modelitem"
										role="checkbox"
										aria-checked={d.ids.includes(m.id)}
										onClick={() => patch({ ids: d.ids.includes(m.id) ? d.ids.filter((k) => k !== m.id) : [...d.ids, m.id] })}
									>
										<span className="checkbox">{d.ids.includes(m.id) && <MIcon name="check" />}</span>
										{m.id}
									</button>
								))}
							</div>
						)}
						<div className="manual">
							<div className="inlineinput grow">
								<input
									value={manual}
									placeholder={t("手动添加模型 ID")}
									onKeyDown={(e) => {
										if (e.key === "Enter" && !e.nativeEvent.isComposing) add();
									}}
									onChange={(e) => input(e.target.value)}
								/>
							</div>
							<button className="btn" disabled={!manual.trim() || waiting} onClick={add}>
								{t("添加")}
							</button>
						</div>
					</Section>
					<label className="field">
						<b>{t("供应商名称")}</b>
						<input value={d.name} onChange={(e) => patch({ name: e.target.value })} />
						{d.name && !isValidProviderName(d.name) && <small>{t("名称不能为空，且不能包含路径分隔符、控制字符或 ..")}</small>}
						{duplicate && <small>{t("供应商名称已存在")}</small>}
					</label>
				</>
			)}
			{error && <Notice warn>{error}</Notice>}
			<div className="pref-actions">
				<button className="btn danger" onClick={() => ask(true)}>
					{t("删除草稿")}
				</button>
				<button
					className="btn primary"
					onClick={submit}
					disabled={!ready || waiting || busy || (!qoder && (!d.ids.length || !isValidProviderName(d.name) || duplicate))}
				>
					{t(qoder ? "保存并获取模型" : "保存接入")}
				</button>
			</div>
			{replacement && (
				<Confirm title={t("替换当前接入草稿？")} desc={t("此操作不能撤销。")} cancel={() => replace("")}>
					<button className="btn" onClick={() => replace("")}>
						{t("取消")}
					</button>
					<button
						className="btn red"
						onClick={() => {
							set(connection(replacement));
							replace("");
						}}
					>
						{t("替换")}
					</button>
				</Confirm>
			)}
			{cancel && (
				<Confirm title={t("删除草稿？")} desc={t("此操作不能撤销。")} cancel={() => ask(false)}>
					<button className="btn" onClick={() => ask(false)}>
						{t("取消")}
					</button>
					<button
						className="btn red"
						onClick={() => {
							set(null);
							done();
						}}
					>
						{t("确认删除")}
					</button>
				</Confirm>
			)}
		</>
	);
}
