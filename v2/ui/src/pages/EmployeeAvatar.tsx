import { type CSSProperties, useRef, useState, useEffect } from "react";
import {
	type AgentAvatar,
	AVATAR_BG,
	AVATAR_STYLES,
	buildAvatarUri,
	avatarUriCached,
	loadStyleProps,
	propLabel,
	propValueLabel,
	randomAvatar,
	type StyleProp,
} from "../company";
import { MIcon } from "../components/MIcon";
import { ct } from "../companyCopy";
export function Avatar({ avatar, name, size = "s32", hue }: { avatar: AgentAvatar | null; name?: string; size?: string; hue?: string }) {
	const key = avatar ? `${avatar.style}|${avatar.seed}|${JSON.stringify(avatar.options ?? {})}` : "";
	const [uri, setUri] = useState<string | null>(() => avatarUriCached(avatar));
	useEffect(() => {
		let live = true;
		const cached = avatarUriCached(avatar);
		if (cached) {
			setUri(cached);
			return;
		}
		setUri(null);
		if (!avatar) return;
		void buildAvatarUri(avatar).then((u) => {
			if (live) setUri(u);
		});
		return () => {
			live = false;
		};
		// key 覆盖 style/seed/options 的全部变化
	}, [key, avatar]);
	return (
		<span className={`co-av ${size}`} style={{ "--hue": hue ?? "#8e8e93" } as CSSProperties}>
			{uri ? <img src={uri} alt="" draggable={false} /> : (name ?? "?").slice(0, 1)}
		</span>
	);
}

export function AvatarSheet({ initial, onCancel, onSave }: { initial: AgentAvatar; onCancel: () => void; onSave: (a: AgentAvatar) => Promise<void> | void }) {
	const [draft, setDraft] = useState<AgentAvatar>(initial);
	const previewRef = useRef<string | null>(null);
	const [preview, setPreview] = useState<string | null>(avatarUriCached(initial));
	const [props, setProps] = useState<StyleProp[]>([]);

	// 换风格就换一套参数（每个 style 的 schema 不同）
	useEffect(() => {
		let live = true;
		void loadStyleProps(draft.style, draft.options ?? {}).then((list) => live && setProps(list));
		return () => {
			live = false;
		};
	}, [draft.style]);

	const setOpt = (prop: string, value: unknown) =>
		setDraft((d) => {
			const next = { ...(d.options ?? {}) };
			if (value === undefined || value === "") delete next[prop];
			else next[prop] = value;
			return { ...d, options: next };
		});

	useEffect(() => {
		let live = true;
		void buildAvatarUri(draft).then((u) => {
			if (live) {
				previewRef.current = u;
				setPreview(u);
			}
		});
		return () => {
			live = false;
		};
	}, [draft]);

	const bg = (draft.options?.backgroundColor as string[] | undefined)?.[0] ?? "transparent";

	return (
		<div className="co-scrim" onClick={(e) => e.target === e.currentTarget && onCancel()}>
			<div className="co-sheet">
				<div className="co-sheet-head">
					<div className="co-sheet-title">{ct("员工头像")}</div>
					<div className="co-sheet-sub">{ct("31 种风格 · 随机生成，也可以逐项调")}</div>
				</div>
				<div className="co-av-editor">
					<div className="co-av-styles">
						<div className="co-av-styles-head">
							<span>{ct("风格")}</span>
							<span>{AVATAR_STYLES.length}</span>
						</div>
						<div className="co-av-styles-list">
							{AVATAR_STYLES.map((style) => (
								<StyleRow key={style} style={style} seed={draft.seed} selected={draft.style === style} onPick={() => setDraft((d) => ({ ...d, style }))} />
							))}
						</div>
					</div>
					<div className="co-av-main">
						<div className="co-av-preview">
							<span className="co-av s72">{preview ? <img src={preview} alt="" /> : ""}</span>
							<div className="co-av-preview-side">
								<div className="co-seed-row">
									<input value={draft.seed} spellCheck={false} onChange={(e) => setDraft((d) => ({ ...d, seed: e.target.value || "x" }))} />
									<button className="co-btn is-sm" onClick={() => setDraft((d) => ({ ...d, seed: Math.random().toString(36).slice(2, 8) }))}>
										换一个
									</button>
								</div>
								<div className="co-hint">{ct("种子决定随机结果 —— 同一颗种子永远是同一张脸")}</div>
							</div>
						</div>
						<div className="co-av-controls">
							<div className="co-opt" style={{ gridColumn: "1 / -1" }}>
								<label>{ct("背景色")}</label>
								<div className="co-swatches">
									{AVATAR_BG.map((c) => (
										<button
											key={c}
											className={`co-sw${c === "transparent" ? " transparent" : ""}${bg === c ? " on" : ""}`}
											style={c === "transparent" ? undefined : { background: `#${c}` }}
											onClick={() => setDraft((d) => ({ ...d, options: { ...(d.options ?? {}), backgroundColor: [c] } }))}
										/>
									))}
								</div>
							</div>
							<div className="co-opt">
								<label>{ct("圆角")}</label>
								<input
									type="range"
									min={0}
									max={50}
									value={Number(draft.options?.radius ?? 50)}
									onChange={(e) => setDraft((d) => ({ ...d, options: { ...(d.options ?? {}), radius: Number(e.target.value) } }))}
								/>
							</div>
							<div className="co-opt">
								<label>{ct("缩放")}</label>
								<input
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
											<label>{propLabel(it.prop)}</label>
											<select value={it.cur ?? ""} onChange={(e) => setOpt(it.prop, e.target.value ? [e.target.value] : undefined)}>
												<option value="">{ct("随机")}</option>
												{it.values.map((v) => (
													<option key={v} value={v}>
														{propValueLabel(v)}
													</option>
												))}
											</select>
										</div>
									);
								}
								if (it.kind === "color") {
									return (
										<div className="co-opt" key={it.prop}>
											<label>{propLabel(it.prop)}</label>
											<input type="color" value={`#${it.cur ?? "888888"}`} onChange={(e) => setOpt(it.prop, [e.target.value.replace(/^#/, "")])} />
										</div>
									);
								}
								if (it.kind === "range") {
									return (
										<div className="co-opt" key={it.prop}>
											<label>
												{propLabel(it.prop)} <span style={{ color: "var(--fg-30)" }}>{String((draft.options ?? {})[it.prop] ?? it.cur)}</span>
											</label>
											<input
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
										<label>{propLabel(it.prop)}</label>
										<select
											value={(draft.options ?? {})[it.prop] === true ? "1" : ""}
											onChange={(e) => setOpt(it.prop, e.target.value === "1" ? true : undefined)}
										>
											<option value="">{ct("否")}</option>
											<option value="1">{ct("是")}</option>
										</select>
									</div>
								);
							})}
							<div className="co-credit">头像由 DiceBear 生成 · 各风格授权见 dicebear.com/styles（CC0 / CC BY 4.0）</div>
						</div>
					</div>
				</div>
				<div className="co-sheet-foot">
					<button className="co-btn" onClick={onCancel}>
						取消
					</button>
					<button className="co-btn is-primary" onClick={() => void onSave(draft)}>
						完成
					</button>
				</div>
			</div>
		</div>
	);
}

function StyleRow({ style, seed, selected, onPick }: { style: string; seed: string; selected: boolean; onPick: () => void }) {
	const [uri, setUri] = useState<string | null>(null);
	useEffect(() => {
		let live = true;
		void buildAvatarUri({ style, seed, options: {} }).then((u) => live && setUri(u));
		return () => {
			live = false;
		};
	}, [style, seed]);
	return (
		<button className={`co-av-style${selected ? " on" : ""}`} onClick={onPick}>
			<span className="co-av s24">{uri ? <img src={uri} alt="" /> : ""}</span>
			<span className="n">{style}</span>
		</button>
	);
}
