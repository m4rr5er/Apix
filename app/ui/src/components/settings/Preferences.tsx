import { useState, useEffect, type ReactNode } from "react";
import { useAtomValue } from "jotai";
import { bridge, type ProvidersSnapshot, type UsageReport } from "../../bridge";
import { settingsAtom, projectsAtom } from "../../atoms";
import { useT } from "../../i18n";
import { MIcon } from "../MIcon";
import { configureDrafts, draftPolicyAtom } from "../DraftRecovery";
import { NotebookLocation } from "./NotebookLocation";
import { Confirm, Head, Notice, Pick, Row, Section, Seg, Switch, useCenter } from "./kit";
import { pages, type Page } from "./pages";
import { type Field, allowed, recentUsageDays, usageCostLabel } from "./policy";
import { terms } from "./search";
import brand from "../../../../src-tauri/icons/icon.ico";

const intro: Partial<Record<Page, string>> = {
	models: "选择新对话的默认模型。不会切换运行中的会话。",
	usage: "本机记录的费用仅供参考，不等于供应商账单。",
	chat: "这些偏好影响你的输入方式和聊天记录。",
	staff: "管理数字员工的工作方式与默认边界。",
	workspace: "管理新会话的位置和版本保护。不会自动提交或发布。",
	notes: "笔记保存在本机，不自动共享给数字员工。",
	general: "选择 Apix 的启动、退出与界面语言。",
	appearance: "调整桌面工作台的主题、字号和信息密度。",
	keys: "常用操作与输入方式。",
	safety: "查看操作授权和本机数据保护。",
	data: "管理本机的会话、归档、草稿与运行时。",
	about: "应用版本、更新与本机环境。",
};
function Usage() {
	const t = useT(),
		[usage, set] = useState<UsageReport>(),
		[failed, fail] = useState(false);
	useEffect(() => {
		let live = true;
		void bridge
			.usageScan(30)
			.then((v) => {
				if (live) set(v);
			})
			.catch(() => {
				if (live) fail(true);
			});
		return () => {
			live = false;
		};
	}, []);
	const spark = recentUsageDays(usage?.days ?? []);
	const peak = Math.max(0.0001, ...spark.map((d) => d.cost));
	return (
		<>
			<div className="box metrics" data-setting="cost">
				<div>
					<small>{t("最近 30 天预估费用")}</small>
					<strong>{usage ? usageCostLabel(usage.totals.cost) : failed ? t("读取失败") : "…"}</strong>
					<small>
						{usage && usage.totals.turns} {t("轮对话")}
					</small>
				</div>
				<div className="spark">
					{spark.map((d) => (
						<i key={d.day} title={d.day + " · " + usageCostLabel(d.cost)} style={{ height: Math.max(2, (64 * d.cost) / peak) }} />
					))}
				</div>
			</div>
			<Section title={t("提醒与限制")}>
				<Row title={t("月度预算提醒")} desc={t("未接通供应商账单。")}>
					<span className="locked">{t("暂不可用")}</span>
				</Row>
				<Row title={t("单任务派工上限")} desc={t("在工作台按任务设置，派工次数不等于实际模型费用。")} />
			</Section>
		</>
	);
}
function Recovery() {
	const t = useT(),
		policy = useAtomValue(draftPolicyAtom),
		[ask, confirm] = useState(false),
		{ lock, toast } = useCenter();
	async function apply(v: boolean) {
		confirm(false);
		lock(true);
		try {
			await configureDrafts(v);
		} catch {
			toast(t("草稿保存失败，请检查本地存储。"));
		} finally {
			lock(false);
		}
	}
	return (
		<>
			<Row title={t("在本机恢复草稿")} id="draft" desc={t("立即生效。只保存在本机，不自动发送。关闭会清除聊天草稿。")}>
				<Switch disabled={!policy} value={!!policy?.enabled} label={t("在本机恢复草稿")} on={(v) => (v ? void apply(true) : confirm(true))} />
			</Row>
			{ask && (
				<Confirm title={t("确认清除本机已保存的全部草稿？")} desc={t("设置草稿不受影响。")} cancel={() => confirm(false)}>
					<button className="btn" onClick={() => confirm(false)}>
						{t("取消")}
					</button>
					<button className="btn red" onClick={() => apply(false)}>
						{t("确认关闭")}
					</button>
				</Confirm>
			)}
		</>
	);
}
export function Preferences({ page, snapshot }: { page: Page; snapshot: ProvidersSnapshot | null }) {
	const t = useT(),
		{ go, values: v, change: set, target } = useCenter(),
		settings = useAtomValue(settingsAtom),
		projects = useAtomValue(projectsAtom),
		[appVersion, setAppVersion] = useState("0.1.0");
	useEffect(() => {
		let live = true;
		void bridge
			.appVersion()
			.then((v) => {
				if (live) setAppVersion(v);
			})
			.catch(() => {});
		return () => {
			live = false;
		};
	}, []);
	const title = (id: string) => t(terms.find((x) => x[1] === id)?.[2] || id);
	const field = (id: Field, desc = "", options?: string[]) => {
		const label = title(id),
			on = (value: string | boolean) => set(id, value);
		return (
			<Row key={id} title={label} desc={t(desc)} id={id}>
				{options ? (
					<Seg value={options[allowed[id]?.indexOf(String(v[id])) ?? 0]} items={options} on={(x) => on(allowed[id]?.[options.indexOf(x)] || "")} />
				) : (
					<Switch label={label} value={!!v[id]} on={on} />
				)}
			</Row>
		);
	};
	const section = (title: string, children: ReactNode) => <Section title={t(title)}>{children}</Section>;
	const fixed = (id: string, desc: string, status = "始终开启") => (
		<Row id={id} title={title(id)} desc={t(desc)}>
			<span className="locked">
				<MIcon name="lock" />
				{t(status)}
			</span>
		</Row>
	);
	const jump = (key: string, page: Page, id = "") => (
		<Row title={t(key)}>
			<button className="btn" onClick={() => go(page, id)}>
				{t("前往设置")}
				<MIcon name="chevron_right" />
			</button>
		</Row>
	);
	const models = [
		...new Set([
			...(snapshot?.providers.flatMap((p) => p.models.map((m) => p.name + "/" + m.id)) || []),
			...(snapshot?.qoder.models.map((m) => (m.provider || "qoder") + "/" + m.id) || []),
		]),
	].filter((m) => !settings?.hidden_models?.includes(m));
	const value = String(v.model);
	const actual = pages.find((p) => p.id === page);
	return (
		<>
			<Head title={t(actual?.title || "")} sub={t(intro[page] || "")} />
			{page === "general" && (
				<>
					{section(
						"启动与退出",
						<>
							{field("autostart", "登录 Windows 时启动 Apix。")}
							{field("close_behavior", "选择托盘后，正在执行的任务仍会继续。", ["退出应用", "最小化到托盘"])}
							{fixed("exit", "检查运行中的会话、待确认操作与未保存内容。")}
						</>,
					)}
					{section("语言", field("language", "保存后切换界面语言。", ["简体中文", "English"]))}
				</>
			)}
			{page === "appearance" && (
				<>
					<Section title={t("主题")} plain>
						<div data-setting="theme" className={"themes " + (target === "theme" ? "hit" : "")}>
							{["light", "dark", "system"].map((theme, i) => (
								<button key={theme} aria-pressed={v.theme === theme} onClick={() => set("theme", theme)}>
									<div className={"mini m" + i}>
										<span />
										<i />
										<i />
										<i />
										<b />
									</div>
									<div className="miniCaption">
										{t(["浅色", "深色", "跟随系统"][i])}
										{v.theme === theme && <MIcon name="check_circle" size={16} />}
									</div>
								</button>
							))}
						</div>
					</Section>
					{section(
						"显示",
						<>
							{field("font_scale", "保存后应用到工作台。", ["小", "标准", "大"])}
							{field("compact", "缩小设置行间距。")}
							{field("motion", "减少设置中的动画。")}
						</>,
					)}
				</>
			)}
			{page === "models" && (
				<>
					{section(
						"默认选择",
						<>
							<Row id="model" title={title("model")} desc={t("与项目聊天输入框共享选择。")}>
								<Pick
									label={title("model")}
									items={[{ label: t("自动"), value: "" }, ...[...new Set([value, ...models])].filter(Boolean).map((value) => ({ value, label: value }))]}
									value={value}
									on={(x) => set("model", x)}
								/>
							</Row>
							<Row id="thinking" title={title("thinking")} desc={t("仅支持推理的模型生效。")}>
								<Pick
									label={title("thinking")}
									items={(allowed.thinking || []).map((value, i) => ({ value, label: t(["自动", "关闭", "最低", "低", "中", "高", "最高"][i]) }))}
									value={String(v.thinking)}
									on={(x) => set("thinking", x)}
								/>
							</Row>
						</>,
					)}
					{section("故障处理", <Row title={t("模型不可用时自动切换")} desc={t("仅在受管任务中单独开启，不跨供应商。")} />)}
					<Notice>{t("已有员工使用各自的模型链，不因默认设置改变而换模型。")}</Notice>
				</>
			)}
			{page === "usage" && <Usage />}
			{page === "chat" &&
				section(
					"输入与编辑",
					<>
						{field("send_shortcut", "另一个组合键用于换行。", ["Enter", "Shift + Enter"])}
						<Recovery />
						{field("timestamps", "显示员工会话中的消息时间。")}
					</>,
				)}
			{page === "staff" &&
				section(
					"质量与记忆",
					<>
						{field("boundary_constraint", "仅处理明确交代的内容，对新建会话生效。")}
						<Row title={t("员工与群聊")} desc={t("在群聊设置中调整负责人、称呼、接力和并发上限。")} />
						<Row title={t("独立复核")} desc={t("在任务工作台中选择复核人。")} />
					</>,
				)}
			{page === "workspace" &&
				section(
					"工作区",
					<>
						<Row title={title("default_workspace_id")} id="default_workspace_id">
							<Pick
								label={title("default_workspace_id")}
								items={projects.filter((p) => !p.archived).map((p) => ({ value: p.id, label: p.name }))}
								value={String(v.default_workspace_id)}
								on={(v) => set("default_workspace_id", v)}
							/>
						</Row>
						<Row title={title("tree")} id="tree" desc={t("在项目工作台中确认创建。")} />
						{fixed("snapshot", "此项保护不可关闭。")}
						<Row title={title("workWidth")} id="workWidth" desc={t("右侧面板仍可随时拖动。")}>
							<Pick
								label={title("workWidth")}
								value={String(v.workWidth)}
								items={(allowed.workWidth || []).map((value, i) => ({ value, label: t(["自动", "紧凑 · 340", "标准 · 396", "宽松 · 460"][i]) }))}
								on={(value) => set("workWidth", value)}
							/>
						</Row>
					</>,
				)}
			{page === "notes" && (
				<>
					<div data-setting="path" className={"box pref-book " + (target === "path" ? "hit" : "")}>
						<NotebookLocation />
					</div>
					{section(
						"阅读与编辑",
						<>
							{field("wide", "在大屏幕上使用更宽的编辑区域。")}
							{field("outline", "按标题快速定位段落。")}
							{fixed("自动保存", "写入冲突时停止覆盖并提示处理。")}
						</>,
					)}
				</>
			)}
			{page === "keys" &&
				section(
					"常用操作",
					<>
						{[
							["sidebar", "Ctrl + B"],
							["search", "Ctrl + K"],
							["apply", "Ctrl + S"],
						].map(([k, key]) => (
							<Row key={k} id={k} title={title(k)}>
								<kbd className="key">{key}</kbd>
							</Row>
						))}
						{jump("发送与换行", "chat", "send_shortcut")}
					</>,
				)}
			{page === "safety" &&
				section(
					"操作授权",
					<>
						<Row title={title("approval")} id="approval" desc={t("文件、命令与外部连接沿用当前工具权限和审批规则。")} />
						{fixed("hr", "招聘工具仅供 HR，会先核对老板指令。", "仅 HR 会话")}
						{fixed("隐藏凭据", "密钥和授权状态不写入设置草稿。")}
						{jump("会话草稿", "chat", "draft")}
					</>,
				)}
			{page === "data" &&
				section(
					"存储位置",
					<>
						{fixed("local", "模型请求可能发往你选择的供应商。", "本机 · ApixData")}
						{jump("笔记本文件夹", "notes", "path")}
						{jump("会话草稿", "chat", "draft")}
						<Row title={t("已归档的内容")} desc={t("查看或恢复消息、项目会话和工作区。")}>
							<button className="btn" onClick={() => go("archive")}>
								{t("归档管理")}
								<MIcon name="chevron_right" />
							</button>
						</Row>
					</>,
				)}
			{page === "about" && (
				<>
					<div className="box about">
						<img src={brand} alt="" />
						<div className="grow">
							<h2>
								Apix <span className="pill">v{appVersion}</span>
							</h2>
							<p>{t("你的数字员工团队，就在桌面上。")}</p>
						</div>
						<button className="btn" onClick={() => go("updates")}>
							{t("更新与运行时")}
						</button>
					</div>
					{section(
						"本机环境",
						<>
							<Row title={t("桌面应用")}>Apix v{appVersion} · Windows · Tauri</Row>
							{jump("pi 运行时", "updates", "pi")}
						</>,
					)}
				</>
			)}
		</>
	);
}
