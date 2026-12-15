import { useEffect, useState } from "react";
import type { Employee } from "../company";
import { ct } from "../companyCopy";
import { Input } from "../components/ui-shadcn/input";
import { workApi } from "./api";
import type { BoardPlan } from "./policy";
import { type UsageReport, summarizeUsage, usageLimit } from "./usagePolicy";

const kinds: Record<string, string> = {
	chat: "员工会话",
	image: "读图",
	leader: "负责人私聊",
	intake: "群内受理",
	planning: "规划建议",
	work: "任务执行",
	help: "协调求助",
	peer: "同事答疑",
	review: "独立文本复核",
	rebuild: "文字重建",
	resume: "压缩后续作",
	compact: "上下文压缩",
	warm: "缓存保温",
	retry: "模型重试",
};
const number = (n: number) => n.toLocaleString();
const price = (n: number | null) => (n ? (n < 0.0001 ? "< $0.0001" : `$${n.toFixed(4)}`) : ct("金额未知"));

function Breakdown({ report, people }: { report: UsageReport; people: Employee[] }) {
	const s = summarizeUsage(report);
	if (!s.reports && !s.unknown) return <p>{ct("暂无模型用量记录")}</p>;
	const miss = report.miss;
	return (
		<>
			<div className="my-2 grid grid-cols-2 gap-2 border-0 border-y border-solid border-edge py-3">
				{(
					[
						["普通输入", s.input],
						["模型输出", s.output],
						["缓存读取", s.read],
						["缓存写入", s.write],
					] as const
				).map(([label, n]) => (
					<div key={label}>
						{ct(label)} <b className="block text-body text-ink">{s.known ? number(n) : "—"}</b>
					</div>
				))}
			</div>
			<p>
				{ct("工作缓存读份额")} · {s.share == null ? "—" : `${(s.share * 100).toFixed(1)}%`}
			</p>
			<p>{ct("读取占全部输入的比例，不含保温和压缩。")}</p>
			<p className="mt-2 text-ink">
				{ct("已知估算费用")} · {price(s.usd)}
			</p>
			<p>{ct("按 SDK 价目估算，不是账单。仅统计启用记录后的已知用量。")}</p>
			{(s.unpriced > 0 || s.unknown > 0) && (
				<p className="mt-2 text-ink">
					{ct("用量未知或待回执")} {s.unknown} · {ct("金额未知")} {s.unpriced}
				</p>
			)}
			<div className="my-3 grid grid-cols-[1fr_auto_auto] gap-x-2 gap-y-1 text-right">
				<span className="text-left">{ct("用量来源")}</span>
				<span>{ct("回执数")}</span>
				<span>Token</span>
				{report.groups
					.filter((g) => g.reports)
					.map((g) => (
						<div key={g.kind} className="contents">
							<span className="text-left text-ink">{ct(kinds[g.kind] ?? "其他")}</span>
							<span>{g.reports}</span>
							<span>{g.known ? number(g.input + g.read + g.write + g.output) : "—"}</span>
						</div>
					))}
			</div>
			{report.people.length > 0 && (
				<details className="my-2">
					<summary className="cursor-pointer text-ink">{ct("按员工查看已知用量")}</summary>
					{report.people.map((row) => (
						<div key={row.employee} className="mt-1 flex flex-wrap gap-x-2">
							<span className="mr-auto truncate">{people.find((e) => e.id === row.employee)?.name ?? ct("历史成员")}</span>
							<span>{row.tokens == null ? "—" : number(row.tokens)} Token</span>
							<span>
								{price(row.usd)}
								{row.usd && row.unpriced > 0 ? " + ?" : ""}
							</span>
						</div>
					))}
					{report.people.length === 32 && <p>{ct("最多展示 32 位员工")}</p>}
				</details>
			)}
			{s.failed > 0 && (
				<p>
					{ct("含失败或中止回执")} · {s.failed}
				</p>
			)}
			{miss && (
				<p className="my-2 border-0 border-l-2 border-solid border-edge pl-2">
					{ct("最近较大缓存缺口估算")} · {number(miss.tokens)} Token
					<br />
					{new Date(miss.at).toLocaleString()}
					{miss.changed ? ` · ${ct("模型或供应商变化")}` : miss.gap >= 300000 ? ` · ${ct("请求间隔")} ${Math.round(miss.gap / 60000)} min` : ""}
					<br />
					{ct("仅供排查，不是额外扣费。")}
				</p>
			)}
		</>
	);
}
function Reminder({ room, limit, reload }: { room: string; limit: number; reload: () => void }) {
	const [draft, set] = useState(String(limit)),
		[saving, busy] = useState(false),
		[error, fail] = useState(false);
	const value = usageLimit(draft);
	return (
		<form
			className="mt-3 border-0 border-t border-solid border-edge pt-3"
			onSubmit={async (e) => {
				e.preventDefault();
				if (saving || value === null || value === limit) return;
				busy(true);
				fail(false);
				try {
					await workApi.usageLimit(room, limit, value);
					reload();
				} catch {
					fail(true);
				} finally {
					busy(false);
				}
			}}
		>
			<label className="block text-ink">
				{ct("本会话累计 Token 提醒")}
				<Input className="field my-1 w-full" inputMode="numeric" value={draft} disabled={saving} aria-invalid={value === null} onChange={(e) => set(e.target.value)} />
			</label>
			<div className="flex items-center justify-between gap-2">
				<span>{ct("0 关闭。仅提醒，不会停止派工。")}</span>
				<button type="submit" disabled={saving || value === null || value === limit} className="co-btn is-sm shrink-0">
					{ct("保存提醒")}
				</button>
			</div>
			{value === null && <p role="alert">{ct("请输入 0 到 10 亿的整数")}</p>}
			{error && <p role="alert">{ct("保存失败，请刷新后重试")}</p>}
		</form>
	);
}

/** Mounted by room ID. Read only native aggregates; never wake a session for usage. */
export function Usage({ room, plans, archived, people }: { room: string; plans: BoardPlan[]; archived: boolean; people: Employee[] }) {
	const [scope, select] = useState(""),
		[revision, bump] = useState(0),
		[failed, fail] = useState(false);
	const [data, set] = useState<{ scope: string; report: UsageReport } | null>(null);
	const reload = () => bump((v) => v + 1);
	useEffect(() => workApi.observeUsage(room, reload), [room]);
	useEffect(() => {
		let live = true;
		fail(false);
		void workApi
			.usage(room, scope || null)
			.then((report) => {
				if (live) set({ scope, report });
			})
			.catch(() => {
				if (live) fail(true);
			});
		return () => {
			live = false;
		};
	}, [room, scope, revision]);
	const report = data?.scope === scope ? data.report : null;
	const s = report && summarizeUsage(report);
	return (
		<details
			className="mb-3 border-0 border-b border-solid border-edge pb-3 text-caption text-secondary tabular-nums"
			onToggle={(e) => {
				if (e.currentTarget.open) reload();
			}}
		>
			<summary className="cursor-pointer text-ink">
				{ct(scope ? "任务用量" : "模型用量")} · {failed ? ct("读取失败") : s?.known ? `${s.unknown ? "≥ " : ""}${number(s.total)} Token` : s ? "—" : "…"}
				{!failed && !scope && s?.alert && (
					<strong className="ml-2 text-gold" role="status">
						{ct("已达到提醒值")}
					</strong>
				)}
			</summary>
			<div className="mt-3 flex gap-2">
				<select aria-label={ct("统计范围")} className="field min-w-0 flex-1 text-ink" value={scope} onChange={(e) => select(e.target.value)}>
					<option value="">{ct("本会话全部记录")}</option>
					{plans.map((p) => (
						<option key={p.plan.id} value={p.plan.id}>
							{p.plan.goal}
						</option>
					))}
				</select>
				<button type="button" className="co-btn is-sm" onClick={reload}>
					{ct("刷新用量")}
				</button>
			</div>
			{scope && <p className="mt-2">{ct("含各版本和返工，不含立项前的规划。")}</p>}
			{failed ? (
				<p role="alert">{ct("用量暂不可用，请刷新重试")}</p>
			) : report ? (
				<>
					<Breakdown report={report} people={people} />
					{!archived && !scope && <Reminder key={report.limit} room={room} limit={report.limit} reload={reload} />}
				</>
			) : (
				<p role="status">{ct("正在读取用量…")}</p>
			)}
		</details>
	);
}
