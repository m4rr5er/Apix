import { useState, useEffect } from "react";
import { GitHubAuthors } from "./GitHubAuthors";
import type { AuthorRegistry } from "./api";
import { useSetAtom } from "jotai";
import { Activity, Plus, Webhook, Copy, Settings, Link2Off, Send, Undo2, Trash2, Plug } from "lucide-react";
import { currentRoomIdAtom, pageAtom, roomDraftsAtom } from "../atoms";
import { companyApi } from "../company";
import { useT } from "../i18n";
import {
	B,
	CheckRow,
	Dialog,
	Empty,
	Field,
	FilterBar,
	Logo,
	Note,
	Status,
	Tabs,
	Toggle,
	box,
	code,
	desc,
	grid,
	row,
	small,
	title,
	useFilter,
	item,
} from "./Controls";
import { useCenter } from "./state";
import { ext, type Route, type Delivery } from "./api";
import { events, platforms, includes, toggle, type Platform } from "./policy";
const detail: Record<string, string> = {
	feishu: "将飞书私聊、群聊提及或审批提醒交给指定员工。",
	wechat: "从企业应用转入内部通知和任务消息。",
	dingtalk: "接收钉钉群机器人的提及和项目进展。",
	telegram: "将私聊和群组消息转入员工会话草稿。",
	discord: "将社区频道提问交给负责该频道的员工。",
	qq: "接收 QQ 群与频道里的机器人消息。",
	slack: "接收工作区频道消息和讨论提醒。",
	github: "管理建群时的 Git 提交身份，或配置 Issue 与 Pull Request 消息路由。",
	webhook: "使用本机 HTTP 回调接收自定义业务事件。",
};
function Brand({ p }: { p: Platform }) {
	return <Logo brand={p.id} glyph={Webhook} tone={p.tone} />;
}
export function Connections() {
	const { channels, people, notify, reload } = useCenter(),
		t = useT(),
		f = useFilter();
	const [selected, open] = useState<Platform>(),
		[edit, configure] = useState<Platform>(),
		[pick, choose] = useState(false),
		[remove, ask] = useState<Platform>(),
		[webhook, show] = useState(false);
	const [registry, authors] = useState<AuthorRegistry>(),
		[identity, manage] = useState(false);
	useEffect(() => {
		let live = true;
		void ext
			.githubAuthors()
			.then((value) => {
				if (live) authors((prev) => (prev && prev.revision > value.revision ? prev : value));
			})
			.catch(() => {});
		return () => {
			live = false;
		};
	}, [identity]);
	const githubCount = registry?.profiles.length ?? 0;
	const route = (p: Platform) => channels.routes[p.id];
	const groups = [platforms, platforms.filter((p) => route(p)?.enabled), platforms.filter((p) => !route(p)), platforms.filter((p) => route(p) && !route(p).enabled)];
	const list = groups[f.filter].filter(
		(p) =>
			(f.cat === "全部分类" || p.category === f.cat) &&
			includes(
				[p.id, p.name, t(p.name), route(p)?.account || "", t(detail[p.id]), ...(p.id === "github" ? (registry?.profiles.map((x) => x.login) ?? []) : [])],
				f.query,
			),
	);
	if (f.sort === "名称 A–Z") list.sort((a, b) => a.name.localeCompare(b.name));
	else if (f.sort === "启用优先") list.sort((a, b) => Number(!!route(b)?.enabled) - Number(!!route(a)?.enabled));
	return (
		<>
			<div className={row + " absolute right-0 top-0"}>
				<B icon={Webhook} kind="outline" onClick={() => show(true)}>
					{t("全局 Webhook")}
				</B>
				<B kind="primary" icon={Plus} onClick={() => choose(true)}>
					{t("接入渠道")}
				</B>
			</div>
			<FilterBar
				f={f}
				placeholder="搜索渠道或账号"
				filters={["全部", "已启用", "未配置", "已暂停"].map((s, i) => [s, groups[i].length])}
				categories={[...new Set(platforms.map((p) => p.category))]}
				sorts={["启用优先"]}
			/>
			<section className="min-h-0 flex-1 overflow-auto pb-5 pr-1">
				<div className="mb-4">
					<Note>{t("本地桥接模式：第三方平台需自备适配器。启用代表路由已配置，不表示已登录平台。外部消息需确认后发送。")}</Note>
				</div>
				{!list.length ? (
					<Empty clear={f.clear} />
				) : (
					<div className={f.list ? "grid" : grid}>
						{list.map((p) => {
							const r = route(p),
								count = channels.inbox.filter((m) => m.channel === p.id).length;
							return (
								<article
									key={p.id}
									className={
										"relative flex min-w-0 gap-4 hover:border-[var(--line-strong)] " +
										(f.list ? "items-center border-0 border-b border-solid border-edge py-4" : box + " flex-col p-5")
									}
								>
									<div className={row + (f.list ? " w-1/3" : "")}>
										<Brand p={p} />
										<button className="min-w-0 flex-1 text-left after:absolute after:inset-0" onClick={() => open(p)}>
											<b className={title + " block truncate"}>
												{t(p.name)}
												{count > 0 && ` · ${count}`}
											</b>
											<small className={small}>{t(p.category)}</small>
										</button>
										{r && <Status text={t(r.enabled ? "已启用" : "已暂停")} ok={r.enabled} />}
									</div>
									<p className={desc + " line-clamp-2 flex-1 " + (f.list ? "" : "min-h-12")}>{t(detail[p.id])}</p>
									<div className={row + " relative " + (f.list ? "w-48" : "")}>
										{p.id === "github" ? (
											<>
												<B kind="outline" onClick={() => manage(true)}>
													{t("提交身份")}
													{githubCount > 0 ? " · " + githubCount : ""}
												</B>
												<B onClick={() => open(p)}>{t("消息路由")}</B>
											</>
										) : (
											<>
												<span className={small + " flex-1 truncate"}>{r?.account || t("尚未接入")}</span>
												<B kind="outline" icon={r ? Settings : Plus} onClick={() => (r ? open(p) : configure(p))}>
													{t(r ? "管理" : "接入")}
												</B>
											</>
										)}
									</div>
								</article>
							);
						})}
					</div>
				)}
			</section>
			{pick && (
				<Dialog heading={t("选择接入渠道")} close={() => choose(false)}>
					{groups[2].map((p) => (
						<button
							key={p.id}
							className={row}
							onClick={() => {
								choose(false);
								if (p.id === "github") open(p);
								else configure(p);
							}}
						>
							<Brand p={p} />
							{t(p.name)}
						</button>
					))}
					{!groups[2].length && t("全部已配置")}
				</Dialog>
			)}
			{selected && (
				<ChannelDetails
					p={selected}
					r={route(selected)}
					close={() => open(undefined)}
					edit={() => configure(selected)}
					disconnect={() => ask(selected)}
					manageIdentity={() => manage(true)}
					githubCount={githubCount}
					webhook={() => show(true)}
				/>
			)}
			{identity && <GitHubAuthors registry={registry} updated={authors} close={() => manage(false)} />}
			{edit && (
				<RouteForm
					p={edit}
					r={route(edit)}
					close={() => configure(undefined)}
					done={() => {
						open(edit);
						reload();
						f.clear();
					}}
				/>
			)}
			{remove && (
				<Dialog
					heading={t("断开连接") + " · " + t(remove.name)}
					close={() => ask(undefined)}
					red
					yes={t("确认移除")}
					save={async () => {
						await ext.route(remove.id, null);
						open(undefined);
						reload();
					}}
				>
					<p>{t("将移除此路由并清空对应的待处理消息。")}</p>
				</Dialog>
			)}
			{webhook && (
				<Dialog heading={t("全局 Webhook")} close={() => show(false)}>
					<Note>{t("仅限本机适配器。每次启动会生成新地址，请勿分享。使用 POST 和 application/json 发送以下格式。")}</Note>
					<pre className={code}>
						{JSON.stringify(
							{ channel: selected?.id || platforms.find((p) => route(p)?.enabled)?.id || "webhook", event: "mention", text: t("请整理今天的工作进展。") },
							null,
							2,
						)}
					</pre>
					<p className={small}>
						{platforms
							.filter((p) => route(p)?.enabled)
							.map((p) => p.id + ": " + route(p).events.join(", "))
							.join(" · ")}
					</p>
					{channels.listening ? (
						<B
							icon={Copy}
							kind="outline"
							onClick={() =>
								void ext
									.url()
									.then((url) => navigator.clipboard.writeText(url))
									.then(() => {
										show(false);
										notify(t("已复制"));
									})
									.catch((e) => notify(String(e)))
							}
						>
							{t("复制本地回调地址")}
						</B>
					) : (
						<p>{t("请先启用一个渠道。")}</p>
					)}
				</Dialog>
			)}
		</>
	);
}
function RouteForm({ p, r, close, done }: { p: Platform; r?: Route; close: () => void; done: () => void }) {
	const { people } = useCenter(),
		t = useT();
	const [step, go] = useState(r ? 1 : 0),
		[account, set] = useState(r?.account || ""),
		[owner, assign] = useState(r?.owner || ""),
		[subscriptions, change] = useState(r?.events || ["mention"]);
	return (
		<Dialog
			heading={t(p.name) + " · " + t("本地路由")}
			close={close}
			back={step ? () => go(0) : undefined}
			save={
				step
					? async () => {
							await ext.route(p.id, { account: account.trim(), owner, events: subscriptions, enabled: true });
							done();
						}
					: undefined
			}
			off={!account.trim() || !people.some((e) => e.id === owner) || !subscriptions.length}
			yes={t("保存并启用")}
		>
			<Tabs
				items={[t("账号"), t("消息路由")]}
				index={step}
				on={(i) => {
					if (!i || account.trim()) go(i);
				}}
			/>
			{step === 0 ? (
				<>
					<Field name={t("账号显示名称")} placeholder={t("例如：产品研发助手")} value={account} set={set} />
					<Note>{t("此处只配置本地路由，不采集平台密码或令牌。")}</Note>
					<B kind="primary" disabled={!account.trim()} onClick={() => go(1)}>
						{t("下一步")}
					</B>
				</>
			) : (
				<>
					<b>{t("默认负责员工")}</b>
					<div className="max-h-48 overflow-y-auto">
						{people.map((e) => (
							<CheckRow key={e.id} label={e.name} on={owner === e.id} change={() => assign(e.id)}>
								<small className={small}>{e.role}</small>
							</CheckRow>
						))}
					</div>
					<b>{t("订阅事件")}</b>
					<div>
						{Object.entries(events).map(([id, label]) => (
							<CheckRow key={id} label={t(label)} on={subscriptions.includes(id)} change={() => change(toggle(subscriptions, id))} />
						))}
					</div>
					<Note>{t("启用后，Apix 会在本机监听回调。消息只在本次运行期间保留。")}</Note>
				</>
			)}
		</Dialog>
	);
}
function ChannelDetails({
	p,
	r,
	edit,
	disconnect,
	webhook,
	manageIdentity,
	githubCount,
	close,
}: {
	p: Platform;
	r?: Route;
	edit: () => void;
	disconnect: () => void;
	webhook: () => void;
	manageIdentity: () => void;
	githubCount: number;
	close: () => void;
}) {
	const { people, channels, reload, notify } = useCenter(),
		t = useT(),
		[tab, set] = useState(0),
		[test, send] = useState(false),
		[message, input] = useState(t("请整理今天的工作进展。"));
	const page = useSetAtom(pageAtom),
		room = useSetAtom(currentRoomIdAtom),
		draft = useSetAtom(roomDraftsAtom);
	const inbox = channels.inbox.filter((e) => e.channel === p.id);
	async function route(text: string, id: string) {
		const person = people.find((e) => e.id === id);
		if (!person) throw Error(t("员工已移除"));
		const rooms = await companyApi.listRooms();
		const dm =
			rooms.find((x) => x.kind === "dm" && x.employee_ids[0] === id) ?? (await companyApi.createRoom({ kind: "dm", title: person.name, employeeIds: [id] }));
		const content = `[${t("外部消息")} · ${t(p.name)}]\n${text}`;
		draft((prev) => ({ ...prev, [dm.id]: prev[dm.id] ? prev[dm.id] + "\n" + content : content }));
		room(dm.id);
		page("room");
	}
	return (
		<Dialog drawer heading={t(p.name)} close={close}>
			<div className={row}>
				<Brand p={p} />
				<p className={desc}>{t(detail[p.id])}</p>
			</div>
			<Tabs items={[t("连接详情"), t("待处理消息") + " · " + inbox.length]} index={tab} on={set} />
			{tab === 0 ? (
				<>
					{p.id === "github" && (
						<div className={box + " grid gap-3 p-4"}>
							<b>
								{t("Git 提交身份")} · {githubCount}
							</b>
							<p className={desc}>{t("无需设置消息路由，保存后即可在新群聊中选择。")}</p>
							<B kind="outline" onClick={manageIdentity}>
								{t("管理提交身份")}
							</B>
						</div>
					)}
					{r && (
						<>
							<div className={row + " justify-between"}>
								<b>{r.account}</b>
								<Toggle
									label={t("接收消息")}
									value={r.enabled}
									change={() =>
										void ext
											.route(p.id, { ...r, enabled: !r.enabled })
											.then(reload)
											.catch((e) => notify(String(e)))
									}
								/>
							</div>
							<p>
								{t("默认负责员工")} · {people.find((e) => e.id === r.owner)?.name ?? t("员工已移除")}
							</p>
							<b>{t("订阅事件")}</b>
							<p className={desc}>{r.events.map((k) => t(events[k])).join(" · ")}</p>
							<B kind="outline" icon={Send} disabled={!r.enabled} onClick={() => send(true)}>
								{t("测试消息路由")}
							</B>
							<B icon={Webhook} kind="outline" onClick={webhook}>
								{t("全局 Webhook")}
							</B>
						</>
					)}
					<div className={row + " justify-end"}>
						{r && (
							<B className="text-danger" icon={Link2Off} onClick={disconnect}>
								{t("断开连接")}
							</B>
						)}
						<B kind="primary" icon={Plug} onClick={edit}>
							{t(r ? "修改配置" : p.id === "github" ? "配置消息路由" : "接入渠道")}
						</B>
					</div>
				</>
			) : (
				<>
					{!inbox.length && <p className={desc}>{t("暂无消息")}</p>}
					{inbox.map((m) => (
						<div className={box + " p-4"} key={m.id}>
							<span className={small}>
								{t(events[m.event])} · {new Date(m.time).toLocaleString()} → {people.find((x) => x.id === m.owner)?.name}
							</span>
							<pre className={code + " my-3"}>{m.text}</pre>
							<div className={row}>
								<B kind="outline" icon={Send} onClick={() => void route(m.text, m.owner).catch((e) => notify(String(e)))}>
									{t("填入私聊草稿")}
								</B>
								<B
									icon={Trash2}
									onClick={() =>
										void ext
											.dismiss(m.id)
											.then(reload)
											.catch((e) => notify(String(e)))
									}
								>
									{t("移除")}
								</B>
							</div>
						</div>
					))}
				</>
			)}
			{r && test && (
				<Dialog heading={t("测试消息路由")} close={() => send(false)} off={!message.trim()} save={() => route(message, r.owner)} yes={t("填入私聊草稿")}>
					<Field name={t("消息内容")} value={message} set={input} multi />
					<Note>{t("仅填入员工私聊草稿，不会自动发送。")}</Note>
				</Dialog>
			)}
		</Dialog>
	);
}
