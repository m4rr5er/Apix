import { useEffect, useState } from "react";
import { useAtomValue } from "jotai";
import { listen } from "@tauri-apps/api/event";
import { Blocks, Network, LayoutGrid, RefreshCw, LoaderCircle } from "lucide-react";
import { bridge, type ArsenalSkill } from "../bridge";
import { companyApi, type Employee } from "../company";
import { employeesRevisionAtom } from "../atoms";
import { useT } from "../i18n";
import { Center } from "../extensions/state";
import { ext, type Channels, type Service, type Report } from "../extensions/api";
import { visibleTools, assigned, platforms } from "../extensions/policy";
import { Skills } from "../extensions/Skills";
import { Mcp } from "../extensions/Mcp";
import { Connections } from "../extensions/Channels";
import { B, Note, row, small } from "../extensions/Controls";
import "../extensions/center.css";

/** Keep tab counts live without starting MCP processes when the user browses the inventory. */
export function ArsenalPage() {
	const t = useT(),
		employeeRevision = useAtomValue(employeesRevisionAtom);
	const [tab, select] = useState(0),
		[revision, bump] = useState(0),
		[errors, fail] = useState<string[]>([]),
		[ready, setReady] = useState(false),
		[message, notify] = useState("");
	const [skills, setSkills] = useState<ArsenalSkill[]>([]),
		[people, setPeople] = useState<Employee[]>([]),
		[servers, setServers] = useState<Service[]>([]),
		[reports, setReports] = useState<Record<string, Report>>({});
	const [channels, setChannels] = useState<Channels>({ routes: {}, inbox: [], listening: false });
	const reload = () => bump((r) => r + 1);
	useEffect(() => {
		let live = true;
		const pending = listen("arsenal://channels", () => {
			if (live) reload();
		});
		void pending.catch((e) => notify(String(e)));
		return () => {
			live = false;
			void pending.then((un) => un()).catch(() => {});
		};
	}, []);
	useEffect(() => {
		let live = true;
		void Promise.allSettled([bridge.arsenalScan(), companyApi.listEmployees(), ext.servers(), ext.channels()]).then((results) => {
			if (!live) return;
			const [scan, staff, services, routes] = results;
			if (scan.status === "fulfilled") setSkills(scan.value.skills);
			if (staff.status === "fulfilled") setPeople(staff.value);
			if (services.status === "fulfilled") {
				setServers(services.value);
				setReports((prev) =>
					Object.fromEntries(
						services.value.flatMap((s) => (prev[s.name] && servers.some((x) => x.name === s.name && x.version === s.version) ? [[s.name, prev[s.name]]] : [])),
					),
				);
			}
			if (routes.status === "fulfilled") setChannels(routes.value);
			fail(results.map((result) => (result.status === "rejected" ? String(result.reason) : "")));
			setReady(true);
		});
		return () => {
			live = false;
		};
	}, [revision, employeeRevision]);
	useEffect(() => {
		if (!message) return;
		const timer = window.setTimeout(() => notify(""), 2800);
		return () => window.clearTimeout(timer);
	}, [message]);
	useEffect(() => {
		function key(e: KeyboardEvent) {
			if (!e.altKey || !["1", "2", "3"].includes(e.key) || document.querySelector("dialog[open]")) return;
			e.preventDefault();
			select(+e.key - 1);
		}
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	}, []);
	const on = skills.filter((s) => s.enabled),
		used = people.filter((p) => on.some((s) => assigned(s, p.skills))).length,
		connected = servers.filter((s) => reports[s.name]?.state === "connected" && s.enabled),
		tools = servers.reduce((n, s) => n + visibleTools(s, reports[s.name]).length, 0);
	const counts = [skills.length, servers.length, platforms.length];
	const notes = [
		`${t("已启用")} ${on.length} ${t("个技能")} · ${t("使用员工")} ${used}`,
		`${t("已启用")} ${servers.filter((s) => s.enabled).length} · ${t("已连接")} ${connected.length} · ${t("可用工具")} ${tools}`,
		`${t("已启用路由")} ${Object.values(channels.routes).filter((r) => r.enabled).length} · ${t("待处理消息")} ${channels.inbox.length}`,
	];
	const error = errors[[0, 2, 3][tab]] || (tab !== 1 && errors[1]) || "";
	return (
		<Center.Provider value={{ people, skills, servers, reports, setReports, channels, errors, reload, notify }}>
			<div id="extension-center">
				<div className="mx-auto flex min-h-0 w-full max-w-[1352px] flex-1 flex-col px-[clamp(20px,3vw,52px)] pt-8 text-ink max-[1080px]:px-5">
					<section className="relative flex min-h-0 flex-1 flex-col">
						<div className="mb-5 shrink-0 pr-72">
							<h1 className="text-[26px] font-semibold leading-9 tracking-tight">{t("扩展中心")}</h1>
							<div className="mt-1 truncate text-control text-dim">{ready ? notes[tab] : t("加载中…")}</div>
						</div>
						<nav role="tablist" className="flex h-12 shrink-0 items-center gap-7 border-0 border-b border-solid border-edge">
							{["Skills", "MCP", "外部连接"].map((name, i) => {
								const Icon = [Blocks, Network, LayoutGrid][i];
								return (
									<button
										key={i}
										role="tab"
										aria-selected={tab === i}
										onClick={() => select(i)}
										className={
											row +
											" h-12 border-0 border-b-2 border-solid text-body " +
											(tab === i ? "border-ink font-semibold" : "border-transparent text-secondary hover:text-ink")
										}
									>
										<Icon size={17} />
										{t(name)}
										<span className="rounded-md bg-[var(--ex-input)] px-1.5 text-caption font-normal text-secondary">{counts[i]}</span>
									</button>
								);
							})}
							<span className="flex-1" />
							<B
								icon={RefreshCw}
								label={t("刷新")}
								onClick={() => {
									reload();
									notify(t("正在刷新…"));
								}}
							/>
						</nav>
						{!ready ? (
							<div className="grid flex-1 place-content-center">
								<LoaderCircle className="animate-spin" />
							</div>
						) : error ? (
							<div className="py-6">
								<Note bad>{error}</Note>
								<B onClick={reload} icon={RefreshCw}>
									{t("重试")}
								</B>
							</div>
						) : tab === 0 ? (
							<Skills />
						) : tab === 1 ? (
							<Mcp />
						) : (
							<Connections />
						)}
					</section>
				</div>
				{message && (
					<div
						role="status"
						className="pointer-events-none fixed bottom-7 right-7 z-[250] max-w-lg break-words rounded-lg bg-accent px-4 py-2 text-control text-inverse"
					>
						{message}
					</div>
				)}
			</div>
		</Center.Provider>
	);
}
