import { useEffect, useRef, useState } from "react";
import { isLeader } from "../pages/staffPolicy";
import { useSetAtom } from "jotai";
import {
	ArrowUpFromLine,
	Plus,
	Star,
	Ellipsis,
	Users,
	Code,
	Copy,
	NotebookPen,
	ChartColumn,
	Palette,
	Workflow,
	Globe,
	FileText,
	Trash2,
	Pencil,
	Compass,
	FolderOpen,
} from "lucide-react";
import { useT } from "../i18n";
import { arsenalRevisionAtom } from "../atoms";
import { Input } from "../components/ui-shadcn/input";
import type { ArsenalSkill as Skill } from "../bridge";
import { Avatar } from "../components/RoomPortrait";
import { B, Field, CheckRow, Dialog, Empty, FilterBar, Logo, Note, Tabs, Toggle, box, code, desc, field, grid, row, small, title, useFilter } from "./Controls";
import { useCenter } from "./state";
import { ext } from "./api";
import { classify, assigned, includes, categories, parseSkill, skillSource, toggle, tones } from "./policy";

const glyphs = [NotebookPen, Palette, ChartColumn, FileText, Code, Globe];
function SkillLogo({ s }: { s: Skill }) {
	const i = classify(s);
	return <Logo glyph={s.dirName.includes("diagram") ? Workflow : glyphs[i]} tone={tones[i]} />;
}
const templates = [
	[
		"meeting-notes",
		"会议纪要",
		"从会议转写中整理决策、负责人和待办事项。",
		"区分已确认决定和待讨论事项。输出会议摘要、决定清单和行动表，标注责任人和截止日；未提供的信息不要推测。",
	],
	["weekly-report", "产品周报", "根据工作记录总结本周进展和下周计划。", "按项目整理进度、完成事项、风险与下周计划，保留原始数据，列出待确认事项。"],
	["research-outline", "访谈提纲", "根据调研目标设计访谈问题。", "先确认研究对象和目标，再按背景、具体经历、困难和改进建议生成开放式问题，避免诱导。"],
];
type Form = { mode: "new" | "import" | "edit" | "copy"; skill?: Skill; text?: string };
export function Skills() {
	const { skills, people, notify, reload } = useCenter(),
		t = useT(),
		f = useFilter(),
		bump = useSetAtom(arsenalRevisionAtom);
	const [favorites, fav] = useState<string[]>(() => {
		try {
			const stored = JSON.parse(localStorage.getItem("apix.favoriteSkills") || "[]");
			if (Array.isArray(stored)) return stored;
		} catch {}
		return [];
	});
	const [detail, open] = useState<{ id: string; tab: number }>(),
		[form, edit] = useState<Form>(),
		[remove, ask] = useState<Skill>(),
		[discover, market] = useState(false),
		[busy, setBusy] = useState("");
	const filtered = [
		skills,
		skills.filter((s) => s.enabled),
		skills.filter((s) => !s.enabled),
		skills.filter((s) => favorites.includes(s.dirName)),
		skills.filter((s) => s.builtin),
	];
	const list = filtered[f.filter].filter(
		(s) => (f.cat === "全部分类" || categories[classify(s)] === f.cat) && includes([s.dirName, s.name, s.description, s.whenToUse], f.query),
	);
	if (f.sort === "名称 A–Z") list.sort((a, b) => a.name.localeCompare(b.name));
	else if (f.sort === "启用优先") list.sort((a, b) => Number(b.enabled) - Number(a.enabled));
	const selected = skills.find((s) => s.dirName === detail?.id);
	function changed() {
		bump((x) => x + 1);
		reload();
		notify(t("已保存，新会话生效"));
	}
	async function flip(s: Skill) {
		if (busy || s.builtin) return;
		setBusy(s.dirName);
		try {
			await ext.skill(s.dirName, { action: "toggle", enabled: !s.enabled });
			changed();
		} catch (e) {
			notify(String(e));
		} finally {
			setBusy("");
		}
	}
	function favorite(s: Skill) {
		const next = toggle(favorites, s.dirName);
		fav(next);
		localStorage.setItem("apix.favoriteSkills", JSON.stringify(next));
	}
	return (
		<>
			<div className={row + " absolute right-0 top-0"}>
				<B kind="outline" icon={ArrowUpFromLine} onClick={() => edit({ mode: "import" })}>
					{t("导入技能")}
				</B>
				<B icon={Plus} kind="primary" onClick={() => edit({ mode: "new" })}>
					{t("新建技能")}
				</B>
			</div>
			<div className="absolute right-10 top-[84px]">
				<B icon={Compass} onClick={() => market(true)}>
					{t("发现技能")}
				</B>
			</div>
			<FilterBar
				f={f}
				filters={["全部", "已启用", "已停用", "收藏", "内置"].map((k, i) => [k, filtered[i].length])}
				categories={categories}
				sorts={["启用优先"]}
				placeholder="搜索名称、描述或触发词"
			/>
			<div className="min-h-0 flex-1 overflow-auto pb-6 pr-1">
				{!list.length ? (
					<Empty clear={f.clear} />
				) : (
					<div className={f.list ? "grid" : grid}>
						{list.map((s) => {
							const star = favorites.includes(s.dirName),
								count = people.filter((p) => assigned(s, p.skills)).length;
							return (
								<article
									key={s.dirName}
									className={
										"group relative flex min-w-0 cursor-pointer gap-4 hover:border-[var(--line-strong)] " +
										(f.list ? "items-center border-0 border-b border-solid border-edge py-4" : box + " flex-col p-5")
									}
								>
									<div className={row + (f.list ? " w-[34%] min-w-52" : "")}>
										<SkillLogo s={s} />
										<button className="min-w-0 flex-1 text-left after:absolute after:inset-0" onClick={() => open({ id: s.dirName, tab: 0 })}>
											<span className={title + " block truncate"}>{s.name}</span>
											<span className={small + " block truncate font-mono"}>{s.name === s.dirName ? "/skill:" + s.dirName : s.dirName}</span>
										</button>
										<button
											aria-label={t(star ? "取消收藏" : "收藏")}
											className={"relative z-[1] p-1 " + (star ? "text-gold" : "text-dim opacity-0 group-hover:opacity-100 focus:opacity-100")}
											onClick={() => favorite(s)}
										>
											<Star size={15} fill={star ? "currentColor" : "none"} />
										</button>
										<B className="relative z-[1] text-dim" label={t("更多操作")} icon={Ellipsis} onClick={() => open({ id: s.dirName, tab: 0 })} />
									</div>
									<p className={desc + " line-clamp-2 flex-1 " + (f.list ? "" : "min-h-12")}>{t(s.description) || t(s.whenToUse) || t("暂无说明")}</p>
									<div className={row + " relative z-[1] " + (f.list ? "min-w-44" : "")}>
										<span className="rounded bg-[var(--ex-input)] px-2 py-0.5 text-caption text-secondary">{t(s.builtin ? "内置" : "本地")}</span>
										<small className={small}>{t(categories[classify(s)])}</small>
										<B className="text-dim" icon={Users} label={t("分配员工")} onClick={() => open({ id: s.dirName, tab: 2 })}>
											{String(count)}
										</B>
										<div className="flex-1" />
										<Toggle
											value={s.enabled}
											disabled={s.builtin || !!busy}
											label={t(s.builtin ? "内置技能始终启用" : s.enabled ? "停用" : "启用") + " " + s.name}
											change={() => void flip(s)}
										/>
									</div>
								</article>
							);
						})}
					</div>
				)}
			</div>
			{selected && detail && (
				<SkillDetails key={selected.dirName} s={selected} tab={detail.tab} edit={edit} remove={() => ask(selected)} close={() => open(undefined)} />
			)}
			{form && (
				<SkillForm
					form={form}
					close={() => edit(undefined)}
					done={() => {
						open(undefined);
						market(false);
						f.clear();
						changed();
					}}
				/>
			)}
			{remove && (
				<Dialog
					heading={t("移除技能") + " · " + remove.name}
					close={() => ask(undefined)}
					red
					yes={t("确认移除")}
					save={async () => {
						await ext.skill(remove.dirName, { action: "remove" });
						open(undefined);
						if (favorites.includes(remove.dirName)) favorite(remove);
						changed();
					}}
				>
					<p className={desc}>{t("整个目录将移入 skills-trash，员工的技能偏好会保留。")}</p>
				</Dialog>
			)}
			{discover && (
				<Dialog heading={t("发现技能")} close={() => market(false)}>
					<Note>{t("选择一个本地模板，在创建前可检查和编辑源码。")}</Note>
					{templates.map(([id, name, detail, body]) => (
						<div className={row} key={id}>
							<Logo glyph={FileText} tone="blue" />
							<div className="min-w-0 flex-1">
								<b>{t(name)}</b>
								<p className={small}>{t(detail)}</p>
							</div>
							<B
								kind="outline"
								disabled={skills.some((s) => s.dirName === id)}
								onClick={() => {
									market(false);
									edit({ mode: "import", text: skillSource(id, t(detail), "", "# " + t(name) + "\n\n" + t(body)) });
								}}
							>
								{t(skills.some((s) => s.dirName === id) ? "已安装" : "使用模板")}
							</B>
						</div>
					))}
				</Dialog>
			)}
		</>
	);
}

function SkillDetails({ s, tab, edit, remove, close }: { s: Skill; tab: number; edit: (form: Form) => void; remove: () => void; close: () => void }) {
	const { people, reload, notify } = useCenter(),
		t = useT(),
		[index, set] = useState(tab),
		[source, read] = useState(""),
		[error, fail] = useState(""),
		[q, search] = useState("");
	const [ids, pick] = useState(() => people.filter((p) => assigned(s, p.skills)).map((p) => p.id));
	useEffect(() => {
		let live = true;
		void ext
			.skill(s.dirName, { action: "read" })
			.then((body) => live && read(body))
			.catch((e) => live && fail(String(e)));
		return () => {
			live = false;
		};
	}, [s.dirName]);
	return (
		<Dialog
			drawer
			heading={s.name}
			close={close}
			yes={t("保存分配")}
			save={
				index === 2
					? async () => {
							await ext.assign(
								s.dirName,
								people.filter((e) => !e.builtin && !isLeader(e) && ids.includes(e.id)).map((p) => p.id),
							);
							reload();
							notify(t("分配已更新"));
						}
					: undefined
			}
		>
			<div className={row}>
				<SkillLogo s={s} />
				<div className="min-w-0">
					<code className="break-all text-control">{s.dirName}</code>
					<small className={small + " block"}>
						{t(s.enabled ? "已启用" : "已停用")} · {(s.sizeBytes / 1024).toFixed(1)} KB
					</small>
				</div>
			</div>
			<Tabs items={[t("概览"), t("源码"), t("使用员工") + " · " + ids.length]} index={index} on={set} />
			{index === 0 ? (
				<>
					<b>{t("技能说明")}</b>
					<p className={desc}>{t(s.description) || "—"}</p>
					<b>{t("触发条件")}</b>
					<p className={desc}>{t(s.whenToUse) || t("根据技能说明匹配")}</p>
					<b>{t("位置")}</b>
					<pre className={code}>{s.path}</pre>
					<div className={row + " flex-wrap"}>
						<B icon={Copy} kind="outline" disabled={!source} onClick={() => edit({ mode: "copy", skill: s, text: source })}>
							{t("创建副本")}
						</B>
						{!s.builtin && (
							<>
								<B icon={Pencil} kind="outline" disabled={!source} onClick={() => edit({ mode: "edit", skill: s, text: source })}>
									{t("编辑技能")}
								</B>
								<B icon={Trash2} className="text-danger" onClick={remove}>
									{t("移除技能")}
								</B>
							</>
						)}
					</div>
				</>
			) : index === 1 ? (
				<>
					<div className={row + " justify-between"}>
						<b>SKILL.md</b>
						<B
							icon={Copy}
							disabled={!source}
							onClick={() =>
								void navigator.clipboard
									.writeText(source)
									.then(() => notify(t("已复制")))
									.catch((e) => notify(String(e)))
							}
						>
							{t("复制源码")}
						</B>
					</div>
					<pre className={code + " select-text"}>{source || t("加载中…")}</pre>
				</>
			) : (
				<>
					<Field name={t("使用员工")} placeholder={t("搜索员工")} value={q} set={search} />
					{!s.enabled && <Note>{t("启用技能后生效")}</Note>}
					<div>
						{people
							.filter((p) => includes([p.name, p.role], q))
							.map((p) => (
								<CheckRow key={p.id} label={p.name} on={ids.includes(p.id)} disabled={p.builtin || isLeader(p)} change={() => pick(toggle(ids, p.id))}>
									<small className={small}>{p.builtin ? t("内置") : p.role}</small>
									<Avatar avatar={p.avatar} name={p.name} size="s28" />
								</CheckRow>
							))}
					</div>
				</>
			)}
			{error && <Note bad>{error}</Note>}
		</Dialog>
	);
}
function SkillForm({ form, close, done }: { form: Form; close: () => void; done: () => void }) {
	const t = useT(),
		input = useRef<HTMLInputElement>(null),
		editing = form.mode === "edit";
	const [name, id] = useState(""),
		[description, describe] = useState(""),
		[trigger, when] = useState(""),
		[body, write] = useState(""),
		[error, fail] = useState(""),
		[preview, view] = useState(false);
	const [raw, source] = useState(() => (form.mode === "copy" ? form.text?.replace(/^name:.*$/m, `name: ${form.skill?.dirName}-copy`) || "" : form.text || ""));
	const text = form.mode === "new" ? skillSource(name, description, trigger, body) : raw;
	async function load(f?: File) {
		if (!f) return;
		fail("");
		if (f.size > 524288 || !f.name.toLowerCase().endsWith(".md")) return fail(t("请选择 512 KB 以内的 Markdown 文件"));
		try {
			source((await f.text()).replace(/^\uFEFF/, ""));
		} catch (e) {
			fail(String(e));
		}
	}
	return (
		<Dialog
			heading={t(editing ? "编辑技能" : form.mode === "import" ? "导入技能" : "新建技能")}
			close={close}
			yes={t(editing ? "保存修改" : "确认安装")}
			save={async () => {
				const data = parseSkill(text);
				if (!data.id || !data.description || !data.body.trim()) throw Error(t("请填写标识符、说明和执行内容"));
				await ext.skill(
					editing ? form.skill!.dirName : data.id,
					editing ? { action: "edit", original: form.text!, body: text } : { action: "create", body: text },
				);
				done();
			}}
		>
			{form.mode === "import" && (
				<>
					<Input
						type="file"
						ref={input}
						hidden
						accept=".md"
						onChange={(e) => {
							void load(e.target.files?.[0]);
							e.target.value = "";
						}}
					/>
					<button
						className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-edge bg-rail p-5"
						onDragOver={(e) => e.preventDefault()}
						onDrop={(e) => {
							e.preventDefault();
							void load(e.dataTransfer.files[0]);
						}}
						onClick={() => input.current?.click()}
					>
						<FolderOpen size={18} />
						{t("选择 SKILL.md")}
					</button>
				</>
			)}
			{form.mode === "new" && <Tabs items={[t("填写信息"), t("源码预览")]} index={Number(preview)} on={(i) => view(Boolean(i))} />}
			{form.mode === "new" && !preview ? (
				<>
					<Field name={t("技能标识符")} placeholder="weekly-report" value={name} set={id} />
					<Field name={t("技能说明")} value={description} set={describe} />
					<Field name={t("触发条件")} value={trigger} set={when} />
					<Field multi name={t("执行内容")} value={body} set={write} />
				</>
			) : (
				<textarea
					className={field + " min-h-64 resize-y font-mono"}
					aria-label="SKILL.md"
					readOnly={preview}
					value={text}
					onChange={(e) => source(e.target.value)}
				/>
			)}
			{error && <Note bad>{error}</Note>}
			<Note>{t("仅写入 SKILL.md，不会复制附属脚本或资源。请确认内容可信。")}</Note>
		</Dialog>
	);
}
