import { createPortal } from "react-dom";
import { Choice } from "../components/ui-shadcn/choice";
import { Input } from "../components/ui-shadcn/input";
import { samplePortrait, rollPortrait } from "../roomAppearance";
import { makeThumbnail } from "./thumbnail";
import "../workbench/utilities.css";
import { useRef, useState, useEffect } from "react";
import {
	type AgentAvatar,
	AVATAR_BG,
	AVATAR_STYLES,
	buildAvatarUri,
	avatarUriCached,
	loadStyleProps,
	propLabel,
	propValueLabel,
	type StyleProp,
} from "../company";
import { MIcon } from "../components/MIcon";
import { ct } from "../companyCopy";
export function AvatarSheet({
	initial,
	onCancel,
	onSave,
}: {
	initial: AgentAvatar;
	onCancel: () => void;
	onSave: (a: AgentAvatar) => Promise<void> | void;
}) {
	const [draft, change] = useState<AgentAvatar>(initial);
	const [error, fail] = useState("");
	const [reading, read] = useState(false);
	const [shuffleAll, setShuffleAll] = useState(false);
	const file = useRef<HTMLInputElement>(null);
	const upload = draft.style === "upload";
	function setDraft(next: AgentAvatar | ((d: AgentAvatar) => AgentAvatar)) {
		fail("");
		change(next);
	}
	async function choose(image: File) {
		read(true);
		fail("");
		try {
			const data = await makeThumbnail(image, 128);
			setDraft({ style: "upload", seed: "local", options: { image: data } });
		} catch (e) {
			fail(
				e instanceof Error && e.message === ct("请选择 10 MB 以内的 PNG、JPG 或 WebP 图片") ? e.message : ct("无法读取图片，请换一张重试"),
			);
		} finally {
			read(false);
		}
	}
	useEffect(() => {
		document.querySelector(".co-av-styles-list [aria-pressed=true]")?.scrollIntoView({ block: "nearest" });
	}, [draft.style]);
	const [saving, setSaving] = useState(false);
	const [preview, setPreview] = useState<string | null>(avatarUriCached(initial));
	const [props, setProps] = useState<StyleProp[]>([]);

	// 换风格就换一套参数（每个 style 的 schema 不同）
	useEffect(() => {
		let live = true;
		if (upload) {
			setProps([]);
			return;
		}
		void loadStyleProps(draft.style, draft.options ?? {})
			.then((list) => live && setProps(list))
			.catch(() => {
				if (live) setProps([]);
			});
		return () => {
			live = false;
		};
	}, [draft.style, draft.options, upload]);

	const setOpt = (prop: string, value: unknown) =>
		setDraft((d) => {
			const next = { ...(d.options ?? {}) };
			if (value === undefined || value === "") delete next[prop];
			else next[prop] = value;
			return { ...d, options: next };
		});

	useEffect(() => {
		let live = true;
		setPreview(avatarUriCached(draft));
		void buildAvatarUri(draft)
			.catch(() => null)
			.then((u) => {
				if (live) {
					setPreview(u);
					if (!u) fail(ct("头像预览失败"));
				}
			});
		return () => {
			live = false;
		};
	}, [draft]);

	const bg = (draft.options?.backgroundColor as string[] | undefined)?.[0] ?? "transparent";

	return createPortal(
		<div className="co-scrim workbench-scope" onClick={(e) => !saving && e.target === e.currentTarget && onCancel()}>
			<div className="co-sheet h-[min(660px,88vh)] max-w-[96vw]" role="dialog" aria-label={ct("员工头像")}>
				<div className="co-sheet-head">
					<div className="co-sheet-title">{ct("员工头像")}</div>
					<div className="co-sheet-sub">{ct("31 种风格 · 随机生成，也可以逐项调")}</div>
				</div>
				<div className="co-av-editor" inert={reading || saving}>
					<div className="co-av-styles max-[700px]:w-[64px] max-[700px]:basis-[64px]">
						<div className="co-av-styles-head">
							<span>{ct("风格")}</span>
							<span>{AVATAR_STYLES.length}</span>
						</div>
						<div className="co-av-styles-list overflow-x-hidden">
							{AVATAR_STYLES.map((style) => (
								<StyleRow
									key={style}
									style={style}
									selected={draft.style === style}
									onPick={() => {
										if (style !== draft.style) setDraft({ style, seed: upload ? "Apix" : draft.seed, options: {} });
									}}
								/>
							))}
						</div>
					</div>
					<div className="co-av-main">
						<div className="co-av-preview">
							<span className="co-av s72">{preview ? <img src={preview} alt="" /> : ""}</span>
							<div className="co-av-preview-side">
								<div className="flex flex-wrap items-center gap-2">
									<Input
										ref={file}
										hidden
										type="file"
										accept="image/png,image/jpeg,image/webp"
										onChange={(e) => {
											const f = e.target.files?.[0];
											e.target.value = "";
											if (f) void choose(f);
										}}
									/>
									<button className="co-btn border-edge text-mark" onClick={() => file.current?.click()}>
										<MIcon name="add" />
										{ct(reading ? "读取中…" : "上传头像")}
									</button>
									{upload ? (
										<button className="co-btn" onClick={() => setDraft(rollPortrait(draft, AVATAR_STYLES, true))}>
											{ct("全部随机")}
										</button>
									) : (
										<div className="flex items-center gap-2">
											<button
												className="co-btn"
												title={ct("全部随机切换种类，同类随机保留当前种类")}
												onClick={() => setDraft(rollPortrait(draft, AVATAR_STYLES, shuffleAll))}
											>
												{ct("换一个")}
											</button>
											<div role="group" aria-label={ct("随机范围")} className="flex rounded-lg bg-muted p-0.5">
												{[false, true].map((all) => (
													<button
														key={String(all)}
														className="rounded-md px-2 py-1 text-caption text-secondary aria-pressed:bg-paper aria-pressed:text-ink"
														aria-pressed={shuffleAll === all}
														onClick={() => {
															setShuffleAll(all);
															setDraft(rollPortrait(draft, AVATAR_STYLES, all));
														}}
													>
														{ct(all ? "全部随机" : "同类随机")}
													</button>
												))}
											</div>
										</div>
									)}
								</div>
								{!upload && (
									<div className="co-seed-row">
										<span className="text-caption text-dim">{ct("种子")}</span>
										<Input
											aria-label={ct("种子")}
											value={draft.seed}
											spellCheck={false}
											onChange={(e) => setDraft({ ...draft, seed: e.target.value })}
										/>
									</div>
								)}
								{error && (
									<span role="alert" className="text-caption text-danger">
										{error}
									</span>
								)}
							</div>
						</div>
						{upload ? (
							<div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-auto p-4 text-caption text-secondary">
								{preview && <img className="h-32 w-32" style={{ borderRadius: "var(--radius-avatar)" }} src={preview} alt="" />}
								{ct("图片居中裁成正方形，仅保存在本机。")}
							</div>
						) : (
							<div className="co-av-controls max-[580px]:grid-cols-1">
								<div className="co-opt" style={{ gridColumn: "1 / -1" }}>
									<label>{ct("背景色")}</label>
									<div className="co-swatches">
										{AVATAR_BG.map((c) => (
											<button
												key={c}
												aria-label={ct("背景色") + " " + c}
												aria-pressed={bg === c}
												className={`co-sw${c === "transparent" ? " transparent" : ""}${bg === c ? " on" : ""}`}
												style={c === "transparent" ? undefined : { background: `#${c}` }}
												onClick={() => setDraft((d) => ({ ...d, options: { ...(d.options ?? {}), backgroundColor: [c] } }))}
											/>
										))}
									</div>
								</div>
								<div className="co-opt">
									<label>{ct("圆角")}</label>
									<Input
										type="range"
										min={0}
										max={50}
										value={Number(draft.options?.radius ?? 50)}
										onChange={(e) => setDraft((d) => ({ ...d, options: { ...(d.options ?? {}), radius: Number(e.target.value) } }))}
									/>
								</div>
								<div className="co-opt">
									<label>{ct("缩放")}</label>
									<Input
										type="range"
										min={60}
										max={150}
										value={Number(draft.options?.scale ?? 100)}
										onChange={(e) => setDraft((d) => ({ ...d, options: { ...(d.options ?? {}), scale: Number(e.target.value) } }))}
									/>
								</div>
								{props.map((it) => {
									if (it.kind === "enum") {
										return (
											<div className="co-opt" key={it.prop}>
												<label>{ct(propLabel(it.prop))}</label>
												<Choice
													label={ct(propLabel(it.prop))}
													value={it.cur ?? ""}
													items={[{ value: "", label: ct("随机") }, ...it.values.map((v) => ({ value: v, label: propValueLabel(v) }))]}
													onChange={(v) => setOpt(it.prop, v ? [v] : undefined)}
												/>
											</div>
										);
									}
									if (it.kind === "color") {
										return (
											<div className="co-opt" key={it.prop}>
												<label>{ct(propLabel(it.prop))}</label>
												<Input
													type="color"
													value={`#${it.cur ?? "888888"}`}
													onChange={(e) => setOpt(it.prop, [e.target.value.replace(/^#/, "")])}
												/>
											</div>
										);
									}
									if (it.kind === "range") {
										return (
											<div className="co-opt" key={it.prop}>
												<label>
													{ct(propLabel(it.prop))}{" "}
													<span style={{ color: "var(--fg-30)" }}>{String((draft.options ?? {})[it.prop] ?? it.cur)}</span>
												</label>
												<Input
													type="range"
													min={it.min}
													max={it.max}
													value={Number((draft.options ?? {})[it.prop] ?? it.cur)}
													onChange={(e) => setOpt(it.prop, Number(e.target.value))}
												/>
											</div>
										);
									}
									return (
										<div className="co-opt" key={it.prop}>
											<label>{ct(propLabel(it.prop))}</label>
											<Choice
												label={ct(propLabel(it.prop))}
												value={it.cur ? "1" : ""}
												items={[
													{ value: "", label: ct("否") },
													{ value: "1", label: ct("是") },
												]}
												onChange={(v) => setOpt(it.prop, v === "1")}
											/>
										</div>
									);
								})}
								<div className="co-credit">{ct("头像由 DiceBear 生成 · 各风格授权见 dicebear.com/styles（CC0 / CC BY 4.0）")}</div>
							</div>
						)}
					</div>
				</div>
				<div className="co-sheet-foot">
					<button className="co-btn" disabled={saving} onClick={onCancel}>
						{ct("取消")}
					</button>
					<button
						className="co-btn is-primary"
						disabled={saving || reading || !!error || !preview}
						onClick={async () => {
							setSaving(true);
							try {
								await onSave(draft);
							} finally {
								setSaving(false);
							}
						}}
					>
						{ct("完成")}
					</button>
				</div>
			</div>
		</div>,
		document.body,
	);
}

function StyleRow({ style, selected, onPick }: { style: string; selected: boolean; onPick: () => void }) {
	const [uri, setUri] = useState<string | null>(null);
	useEffect(() => {
		let live = true;
		void buildAvatarUri(samplePortrait(style))
			.then((u) => live && setUri(u))
			.catch(() => undefined);
		return () => {
			live = false;
		};
	}, [style]);
	return (
		<button
			title={style}
			aria-pressed={selected}
			className={`co-av-style flex justify-start gap-2 text-left aria-pressed:bg-muted${selected ? " on" : ""}`}
			onClick={onPick}
		>
			<span className="co-av s24">{uri ? <img src={uri} alt="" /> : ""}</span>
			<span className="n min-w-0 flex-1 max-[700px]:hidden">{style}</span>
		</button>
	);
}
