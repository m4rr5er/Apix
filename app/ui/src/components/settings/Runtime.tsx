import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { bridge, type AppUpdateReport, type RuntimeReport } from "../../bridge";
import { settingsAtom, toastAtom } from "../../atoms";
import { useT } from "../../i18n";
import { MIcon } from "../MIcon";
import { Confirm, Head, Notice, Pick, Row, Section, Switch, useCenter } from "./kit";
import { brands } from "./brands";
import appLogo from "../../../../src-tauri/icons/icon.ico";

const routes: Record<string, string> = { auto: "智能选择", direct: "官方直连", proxy: "系统代理", mirror: "npm 镜像" };
// Automatic checks are opt-in. No background installation or session changes.
export function AutoCheck() {
	const settings = useAtomValue(settingsAtom),
		autoPi = !!settings?.autoPi,
		autoApp = !!settings?.autoApp,
		route = settings?.route || "auto",
		toast = useSetAtom(toastAtom),
		t = useT();
	useEffect(() => {
		if (!autoPi && !autoApp) return;
		let live = true;
		const check = () => {
			if (autoPi)
				void bridge
					.runtimeStatus(route, true)
					.then((r) => {
						if (live && r.newer) toast(t("pi 有可用更新") + " · " + r.latest);
					})
					.catch(() => {});
			if (autoApp)
				void bridge
					.appUpdateCheck(route, true)
					.then((r) => {
						if (live && r.newer && r.latest) toast(t("Apix 有可用更新") + " · " + r.latest);
					})
					.catch(() => {});
		};
		const start = setTimeout(check, 20000),
			timer = setInterval(check, 86400000);
		return () => {
			live = false;
			clearTimeout(start);
			clearInterval(timer);
		};
	}, [autoPi, autoApp, route, toast]);
	return null;
}
export function Runtime({ network }: { network: boolean }) {
	const [ask, confirm] = useState(false),
		[installing, start] = useState(false),
		[message, report] = useState("");
	const t = useT(),
		{ values, change, go, lock } = useCenter(),
		[status, set] = useState<RuntimeReport>(),
		[pending, wait] = useState(true),
		[error, fail] = useState(false),
		[online, checked] = useState(false),
		[instructions, help] = useState(false),
		[appVersion, setAppVersion] = useState("0.1.1"),
		[appStatus, setAppStatus] = useState<AppUpdateReport>(),
		[appChecking, setAppChecking] = useState(false),
		[appError, setAppError] = useState(""),
		[nodeChoosing, setNodeChoosing] = useState(false),
		id = useRef(0);
	const ticket = useRef("");
	const policy = String(values.route);
	const candidate = status?.lines.filter((l) => l.route !== "mirror" && l.version === status.latest && l.ms !== null).sort((a, b) => (a.ms ?? 0) - (b.ms ?? 0))[0];
	async function install() {
		confirm(false);
		if (!candidate || !status?.latest || installing) return;
		lock(true);
		start(true);
		report("");
		try {
			ticket.current = crypto.randomUUID();
			await bridge.runtimeInstall(candidate.route, status.latest, status.installed, ticket.current);
			const verified = await bridge.runtimeStatus(policy, false);
			if (verified.installed !== status.latest || verified.invalid) throw Error("verification");
			set(verified);
			checked(false);
			report(t("独立运行时已就绪。下次启动 Apix 时使用。"));
		} catch (e) {
			report(
				t(
					String(e) === "cancelled"
						? "已取消安装，当前运行时未改变。"
						: String(e) === "busy"
							? "仍有任务运行或工作状态不明，请稍后重试。"
							: String(e) === "integrity"
								? "校验失败，未切换运行时。"
								: String(e) === "node"
									? "未找到受支持的本机 Node 与 npm。"
									: "安装未完成，请重新检查版本和网络。",
				),
			);
		} finally {
			start(false);
			lock(false);
		}
	}
	async function chooseNode() {
		if (nodeChoosing || installing) return;
		setNodeChoosing(true);
		try {
			const picked = await bridge.runtimePickNodeFolder();
			if (picked) {
				await check(false);
				report(t("已选择 Node：") + " " + picked);
			}
		} catch (e) {
			const code = String(e);
			report(
				t(
					code.includes("node.exe not found")
						? "所选文件夹中没有找到 node.exe。"
						: code.includes("npm not found")
							? "所选文件夹中没有找到 npm。"
							: "无法使用所选 Node 文件夹。",
				),
			);
		} finally {
			setNodeChoosing(false);
		}
	}
	async function checkApp() {
		if (appChecking) return;
		setAppChecking(true);
		setAppError("");
		try {
			setAppStatus(await bridge.appUpdateCheck(policy, true));
		} catch {
			setAppError(t("无法连接 GitHub Releases，请检查网络或代理。"));
		} finally {
			setAppChecking(false);
		}
	}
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
	async function check(remote: boolean) {
		const request = ++id.current;
		report("");
		wait(true);
		fail(false);
		checked(remote);
		help(false);
		try {
			const r = await bridge.runtimeStatus(policy, remote);
			if (id.current === request) set(r);
		} catch {
			if (id.current === request) fail(true);
		} finally {
			if (id.current === request) wait(false);
		}
	}
	useEffect(() => {
		set(undefined);
		void check(false);
		return () => {
			id.current++;
		};
	}, [policy]);
	const local = error || status?.invalid ? t("检测异常") : status?.installed ? "pi " + status.installed : status ? t("未检测到 pi") : t("正在检测…");
	const appReleaseUrl = appStatus?.download || appStatus?.url;
	const feedback = error ? (
		<Notice warn>{t("检测异常")}</Notice>
	) : (
		online &&
		!pending &&
		status &&
		(status.latest ? (
			<div className="feedback done">
				<MIcon name="check_circle" />
				{t(routes[status.selected || "auto"])} · {t("可用版本")} {status.latest}
				{status.newer ? " · " + t("有可用更新") : ""}
			</div>
		) : (
			<Notice warn>{t("所选线路不可用，请检查网络或更换策略。")}</Notice>
		))
	);
	const action = (
		<button className="btn" disabled={pending} onClick={() => check(true)}>
			<MIcon name="refresh" />
			{t(pending ? "正在检测…" : network ? "重新测速" : "检查更新")}
		</button>
	);
	if (network)
		return (
			<div className="up">
				<Head title={t("网络与下载")} sub={t("仅用于 pi 检测与下载，不修改系统代理或模型请求。")}>
					{action}
				</Head>
				<Section title={t("线路偏好")}>
					<Row id="route" title={t("下载策略")} desc={t("智能选择比较响应时间。指定来源时不切换。")}>
						<Pick
							label={t("下载策略")}
							items={Object.entries(routes).map(([value, name]) => ({ value, label: t(name) }))}
							value={policy}
							on={(v) => change("route", v)}
						/>
					</Row>
				</Section>
				<Section title="pi · npm">
					{Object.entries(routes)
						.slice(1)
						.map(([key, name]) => {
							const line = status?.lines.find((l) => l.route === key);
							return (
								<div className="line" key={key}>
									<MIcon name={key === "direct" ? "public" : key === "mirror" ? "database" : "wifi"} size={19} />
									<div className="grow">
										<b>{t(name)}</b>
										<small>{key === "mirror" ? "registry.npmmirror.com" : "registry.npmjs.org"}</small>
									</div>
									{status?.selected === key && <span className="pill best">{t("已选择")}</span>}
									<span className="speed">
										{line?.ms != null ? line.ms + " ms" : t(line ? "不可用" : policy !== "auto" && policy !== key ? "未参与" : "未测速")}
									</span>
								</div>
							);
						})}
				</Section>
				{feedback}
				<Notice>{t("仅检查固定官方来源的版本元数据。代理使用 Windows 系统代理，未配置时仅直连。")}</Notice>
			</div>
		);
	return (
		<div className="up">
			<Head title={t("更新与运行时")} sub={t("检查应用和 pi 运行时。自动检查仅通知，不会安装或重启。")} />
			<div className="componentcard box" data-setting="app">
				<div className="componentTop">
					<div className="appicon apix">
						<img src={appLogo} alt="" />
					</div>
					<div className="grow">
						<div className="componentName">
							<h2>Apix</h2>
							<span className="pill">v{appVersion}</span>
						</div>
						<small>GitHub Releases · m4rr5er/Apix</small>
					</div>
					<button className="btn" disabled={appChecking} onClick={() => void checkApp()}>
						<MIcon name="refresh" />
						{t(appChecking ? "正在检测…" : "检查更新")}
					</button>
				</div>
				{appStatus && (
					<div className="feedback done">
						<MIcon name={appStatus.newer ? "system_update_alt" : "check_circle"} />
						{appStatus.newer
							? `${t("发现新版本")} · v${appStatus.latest}`
							: `${t("当前已是最新版本")} · v${appStatus.current}`}
					</div>
				)}
				{appError && <Notice warn>{appError}</Notice>}
				{appStatus?.newer && appReleaseUrl && (
					<button
						className="btn primary pref-note"
						onClick={() => void bridge.appOpenRelease(appReleaseUrl).catch(() => setAppError(t("检测失败，请稍后重试。")))}
					>
						<MIcon name="download" />
						{t(appStatus.download ? "下载安装包" : "查看发布")} · v{appStatus.latest}
					</button>
				)}
				<Row title={t("自动检查 Apix 更新")} desc={t("启动后及每 24 小时检查一次，仅通知。")}>
					<Switch label={t("自动检查 Apix 更新")} value={!!values.autoApp} on={(v) => change("autoApp", v)} />
				</Row>
			</div>
			<div className="componentcard box" data-setting="pi">
				<div className="componentTop">
					<div className="appicon pi">
						<img src={brands.pi} alt="pi" />
					</div>
					<div className="grow">
						<div className="componentName">
							<h2>{t("pi 运行时")}</h2>
							<span className="pill">{local}</span>
						</div>
						<small>@earendil-works/pi-coding-agent</small>
					</div>
					{action}
				</div>
				<Row title={t("Node / npm")} desc={t("用于运行 pi 运行时。自动查找 PATH、标准目录、nvm 与全局 npm。")}>
					<div className="row">
						{!installing && (!status || !status.node || !status.npm || !status.installed) && (
							<button className="plain" disabled={nodeChoosing} onClick={() => void chooseNode()}>
								<MIcon name="folder_open" />
								{t(nodeChoosing ? "正在检测…" : "选择 Node 文件夹")}
							</button>
						)}
						<span className={"pill" + (status?.node ? " best" : "")}>
							Node · {status ? (status.node ? t("已找到") : t("未找到")) : "…"}
						</span>
						<span className={"pill" + (status?.npm ? " best" : "")}>
							npm · {status ? (status.npm ? t("已找到") : t("未找到")) : "…"}
						</span>
					</div>
				</Row>
				<Row title={t("自动检查 pi 更新")} desc={t("启动后及每 24 小时检查一次，仅通知。")}>
					<Switch label={t("自动检查 pi 更新")} value={!!values.autoPi} on={(v) => change("autoPi", v)} />
				</Row>
				<Row title={t("网络与下载")} desc={t(routes[policy])}>
					<button className="plain" onClick={() => go("network")}>
						{t("配置线路")}
						<MIcon name="chevron_right" />
					</button>
				</Row>
			</div>
			{feedback}
			{installing ? (
				createPortal(
					<div className="pref-progress" role="status">
						<span>{t("正在核对版本、下载和验证独立运行时…")}</span>
						<button onClick={() => void bridge.runtimeCancel(ticket.current).catch(() => report(t("取消失败")))}>{t("取消安装")}</button>
					</div>,
					document.body,
				)
			) : online && !error && !pending && status?.latest && !status.invalid && (status.newer || !status.installed) ? (
				candidate ? (
					<button className="btn primary pref-note" onClick={() => confirm(true)}>
						{t(status.installed ? "升级 pi" : "安装 pi")} · {status.latest}
					</button>
				) : (
					<Notice>{t("镜像仅供查询。请使用官方直连或系统代理进行校验和安装。")}</Notice>
				)
			) : null}
			{status && !status.host && <Notice warn>{t("应用安装资源缺失，请使用完整安装包重新安装。")}</Notice>}
			{message && <Notice>{message}</Notice>}
			{ask && candidate && (
				<Confirm
					title={t("确认安装独立运行时？") + " · " + status?.latest}
					desc={t(routes[candidate.route]) + " · " + t("从官方 npm 获取并校验，安装到 Apix 专用目录。不会改动全局 pi 或重启应用。")}
					cancel={() => confirm(false)}
				>
					<button className="btn" onClick={() => confirm(false)}>
						{t("取消")}
					</button>
					<button className="btn primary" onClick={install}>
						{t("确认安装")}
					</button>
				</Confirm>
			)}
			<button className="link pref-note" onClick={() => help(!instructions)}>
				{t("安装与升级说明")}
			</button>
			{instructions && (
				<Notice>
					{t("安装或升级前，请先结束任务并退出使用 pi 的应用。请按官方 npm 指引操作，完成后重新检测。此页面不会替换正在使用的运行时。")}
					<br />
					<code>npm install -g @earendil-works/pi-coding-agent</code>
				</Notice>
			)}
			<Section title={t("运行时")}>
				<Row id="agent_idle_timeout_secs" title={t("会话空闲回收")} desc={t("单位为秒，范围 60–3600。")}>
					<input
						type="number"
						min={60}
						max={3600}
						step={60}
						aria-label={t("会话空闲回收")}
						value={Number(values.agent_idle_timeout_secs) || ""}
						onChange={(e) => change("agent_idle_timeout_secs", Number(e.target.value))}
					/>
				</Row>
			</Section>
		</div>
	);
}
