import { useEffect, useState } from "react";
import { useAtom } from "jotai";
import { sidebarCollapsedAtom } from "../atoms";
import { useT } from "../i18n";
import { MIcon } from "./MIcon";
import { ConversationSearch } from "./ConversationSearch";

/** Titlebar leading actions: collapse/expand the sidebar rail and open global chat search. */
export function TitleBarActions() {
	const t = useT();
	const [collapsed, setCollapsed] = useAtom(sidebarCollapsedAtom);
	const [searchOpen, setSearchOpen] = useState(false);
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
				e.preventDefault();
				setSearchOpen((v) => !v);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);
	const label = collapsed ? t("展开左侧栏") : t("收起左侧栏");
	return (
		<>
			<div className="titlebar-actions">
				<button
					className="titlebar-action"
					data-tip={`${label} (Ctrl+B)`}
					aria-label={label}
					aria-expanded={!collapsed}
					onClick={() => setCollapsed(!collapsed)}
				>
					<MIcon name={collapsed ? "left_panel_open" : "left_panel_close"} size={18} />
				</button>
				<button
					className="titlebar-action"
					data-tip={`${t("搜索对话内容")} (Ctrl+K)`}
					aria-label={t("搜索对话内容")}
					onClick={() => setSearchOpen(true)}
				>
					<MIcon name="search" size={18} />
				</button>
			</div>
			<ConversationSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
		</>
	);
}
