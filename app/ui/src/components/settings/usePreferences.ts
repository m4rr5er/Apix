import { useState } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { coreNavCollapsedAtom, projectsAtom, updateSettingsAtom } from "../../atoms";
import { useT, translate } from "../../i18n";
import type { AppSettings } from "../../bridge";
import { readModelPref, readThinkingPref, MODEL_STORAGE_KEY, THINKING_STORAGE_KEY } from "../modelPref";
import { changed, decodeJournal, localRead, localWrite, journal, nativePatch, pageChanges, without, type Draft, type Values, type Field } from "./policy";
import { readConnection, remember, type Connection } from "./connection";
import type { Page } from "./pages";

export function usePreferences(settings: AppSettings, toast: (s: string) => void) {
	const t = useT(),
		write = useSetAtom(updateSettingsAtom),
		[menu, fold] = useAtom(coreNavCollapsedAtom),
		projects = useAtomValue(projectsAtom);
	const [draft, stage] = useState<Draft>(() => decodeJournal(localRead(journal))),
		[form, setForm] = useState(readConnection),
		[volatile, temporary] = useState(false),
		[busy, lock] = useState(false);
	const saved: Values = {
		autostart: settings.autostart,
		close_behavior: settings.close_behavior,
		language: settings.language,
		theme: settings.theme,
		font_scale: settings.font_scale,
		compact: !!settings.compact,
		motion: !!settings.motion,
		menu,
		send_shortcut: settings.send_shortcut,
		timestamps: localRead("apix.room.times") !== "0",
		wide: localRead("apix.note.width") === "wide",
		outline: localRead("apix.note.outline") === null ? innerWidth > 1120 : localRead("apix.note.outline") === "1",
		workWidth: ["340", "396", "460"].includes(localRead("apix.work.width") || "") ? localRead("apix.work.width") || "auto" : "auto",
		boundary_constraint: settings.boundary_constraint,
		default_workspace_id: settings.default_workspace_id,
		model: readModelPref(),
		thinking: readThinkingPref(),
		autoPi: !!settings.autoPi,
		agent_idle_timeout_secs: settings.agent_idle_timeout_secs,
		route: settings.route || "auto",
	};
	const values = { ...saved, ...draft },
		changes = changed(draft, saved);
	function persist(next: Draft, current: Connection | null) {
		const raw = JSON.stringify(next);
		const sanitized = JSON.stringify(decodeJournal(raw));
		const a = localWrite(journal, sanitized === "{}" ? null : sanitized),
			b = remember(current);
		temporary(!a || !b || changed(next, saved).length !== changed(decodeJournal(raw), saved).length);
	}
	function change(k: Field, value: string | boolean | number) {
		const next = value === saved[k] ? without(draft, [k]) : { ...draft, [k]: value };
		stage(next);
		persist(next, form);
	}
	function edit(next: Connection | null) {
		setForm(next);
		persist(draft, next);
	}
	function reset(page?: string) {
		const next = page ? without(draft, pageChanges(page, changes)) : {};
		stage(next);
		if (!page) setForm(null);
		persist(next, page ? form : null);
	}
	async function apply(page: Page) {
		if (busy) return;
		const list = pageChanges(page, changes);
		if (!list.length) return;
		if (page === "workspace" && !projects.some((p) => !p.archived && p.id === values.default_workspace_id)) return toast(t("工作区不可用"));
		if (
			page === "updates" &&
			(!Number.isInteger(values.agent_idle_timeout_secs) || Number(values.agent_idle_timeout_secs) < 60 || Number(values.agent_idle_timeout_secs) > 3600)
		)
			return toast(t("单位为秒，范围 60–3600。"));
		lock(true);
		try {
			const patch = nativePatch(page, values);
			if (Object.keys(patch).some((k) => list.some((key) => key === k))) await write(patch);
			if (list.includes("timestamps")) {
				if (!localWrite("apix.room.times", values.timestamps ? "1" : "0")) throw Error("storage");
				window.dispatchEvent(new Event("apix-room-times"));
			}
			if (list.includes("wide") && !localWrite("apix.note.width", values.wide ? "wide" : "standard")) throw Error("storage");
			if (list.includes("outline") && !localWrite("apix.note.outline", values.outline ? "1" : "0")) throw Error("storage");
			if (list.includes("workWidth")) {
				if (!localWrite("apix.work.width", values.workWidth === "auto" ? null : String(values.workWidth))) throw Error("storage");
				window.dispatchEvent(new Event("apix-work-width"));
			}
			if (list.includes("menu")) fold(!!values.menu);
			if (page === "models") {
				if (!localWrite(MODEL_STORAGE_KEY, String(values.model))) throw Error("storage");
				if (!localWrite(THINKING_STORAGE_KEY, String(values.thinking))) {
					localWrite(MODEL_STORAGE_KEY, String(saved.model));
					throw Error("storage");
				}
				window.dispatchEvent(new Event("apix-model-preferences"));
			}
			reset(page);
			toast(translate("设置更新已保存", page === "general" ? String(values.language) : settings.language));
		} catch {
			toast(t("保存失败，修改仍保留在草稿中。"));
		} finally {
			lock(false);
		}
	}
	return { values, changes, busy, lock, form, edit, volatile, change, apply, reset };
}
