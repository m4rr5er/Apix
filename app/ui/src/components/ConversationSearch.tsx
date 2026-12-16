import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import { createPortal } from "react-dom";
import { useAtomValue, useSetAtom } from "jotai";
import { currentRoomIdAtom, openSessionAtom, pageAtom, sessionsAtom, sidebarTabAtom } from "../atoms";
import { bridge, type ScannedSession } from "../bridge";
import { companyApi } from "../company";
import { useT } from "../i18n";
import { MIcon } from "./MIcon";
import { readableSnippet, searchReady } from "./conversationSearchPolicy";
import "./conversationSearch.css";

type SessionHit = { id: string; path: string; snippet: string; matches: number };
type RoomHit = { room_id: string; room_title: string; message_id: string; seq: number; author_kind: string; author_id: string | null; snippet: string; created_at: number };

export function ConversationSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
	const t = useT();
	const sessions = useAtomValue(sessionsAtom);
	const setActive = useSetAtom(openSessionAtom);
	const setRoomId = useSetAtom(currentRoomIdAtom);
	const setSidebarTab = useSetAtom(sidebarTabAtom);
	const setPage = useSetAtom(pageAtom);
	const [query, setQuery] = useState("");
	const [sessionHits, setSessionHits] = useState<SessionHit[]>([]);
	const [roomHits, setRoomHits] = useState<RoomHit[]>([]);
	const [loading, setLoading] = useState(false);
	const [failed, setFailed] = useState(false);
	const inputRef = useRef<HTMLInputElement>(null);
	const ticket = useRef(0);

	const sessionMeta = useMemo(() => {
		const map = new Map<string, ScannedSession>();
		for (const s of sessions) {
			map.set(s.id, s);
			if (s.path) map.set(s.path, s);
		}
		return map;
	}, [sessions]);

	useEffect(() => {
		if (!open) return;
		setQuery("");
		setSessionHits([]);
		setRoomHits([]);
		setFailed(false);
		const focus = window.setTimeout(() => inputRef.current?.focus(), 30);
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				onClose();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => {
			window.clearTimeout(focus);
			window.removeEventListener("keydown", onKey);
		};
	}, [open, onClose]);

	useEffect(() => {
		if (!open) return;
		const q = searchReady(query);
		const mine = ++ticket.current;
		if (!q) {
			setSessionHits([]);
			setRoomHits([]);
			setLoading(false);
			setFailed(false);
			return;
		}
		setLoading(true);
		setFailed(false);
		const timer = window.setTimeout(() => {
			void Promise.allSettled([bridge.sessionsSearch(null, q), companyApi.searchMessages(q)]).then(([sessionsResult, roomsResult]) => {
				if (mine !== ticket.current) return;
				if (sessionsResult.status === "fulfilled") setSessionHits(sessionsResult.value);
				if (roomsResult.status === "fulfilled") setRoomHits(roomsResult.value);
				setFailed(sessionsResult.status === "rejected" && roomsResult.status === "rejected");
				setLoading(false);
			});
		}, 220);
		return () => window.clearTimeout(timer);
	}, [query, open]);

	if (!open) return null;

	const openSessionHit = async (hit: SessionHit) => {
		onClose();
		let session = sessionMeta.get(hit.id) ?? sessionMeta.get(hit.path);
		if (!session) {
			session = (await bridge.sessionsScanOne(hit.path).catch(() => null)) ?? undefined;
		}
		if (!session) return;
		setActive(session);
		setPage("sessions");
	};
	const openRoomHit = (hit: RoomHit) => {
		onClose();
		setRoomId(hit.room_id);
		setSidebarTab("messages");
		setPage("room");
	};

	const visibleSessionHits = sessionHits.filter((hit) => {
		const meta = sessionMeta.get(hit.id) ?? sessionMeta.get(hit.path);
		return !!meta && !meta.legacy_internal;
	});
	const ready = searchReady(query);
	const empty = !!ready && !loading && !failed && visibleSessionHits.length === 0 && roomHits.length === 0;
	let body: JSX.Element;
	if (!ready) {
		body = <div className="conv-search-state">{t("输入至少 2 个字符搜索对话内容")}</div>;
	} else if (loading) {
		body = <div className="conv-search-state">{t("搜索中…")}</div>;
	} else if (failed) {
		body = <div className="conv-search-state is-error">{t("搜索失败，请重试")}</div>;
	} else if (empty) {
		body = <div className="conv-search-state">{t("没有匹配的对话内容")}</div>;
	} else {
		body = (
			<div className="conv-search-results">
				{visibleSessionHits.length > 0 && (
					<section className="conv-search-group">
						<div className="conv-search-group-label">{t("普通会话")}</div>
						{visibleSessionHits.slice(0, 20).map((hit) => {
							const meta = sessionMeta.get(hit.id) ?? sessionMeta.get(hit.path);
							const title = meta?.custom_title?.trim() || meta?.first_user_text?.trim() || hit.id.slice(0, 10);
							return (
								<button key={hit.path || hit.id} className="conv-search-hit" onClick={() => void openSessionHit(hit)}>
									<span className="conv-search-hit-icon">
										<MIcon name="forum" size={17} />
									</span>
									<span className="conv-search-hit-main">
										<span className="conv-search-hit-title">{title}</span>
										<span className="conv-search-hit-snippet">{readableSnippet(hit.snippet)}</span>
									</span>
									<span className="conv-search-hit-meta">{hit.matches}</span>
								</button>
							);
						})}
					</section>
				)}
				{roomHits.length > 0 && (
					<section className="conv-search-group">
						<div className="conv-search-group-label">{t("员工会话")}</div>
						{roomHits.slice(0, 20).map((hit) => (
							<button key={hit.message_id} className="conv-search-hit" onClick={() => openRoomHit(hit)}>
								<span className="conv-search-hit-icon">
									<MIcon name="forum" size={17} />
								</span>
								<span className="conv-search-hit-main">
									<span className="conv-search-hit-title">{hit.room_title}</span>
									<span className="conv-search-hit-snippet">{readableSnippet(hit.snippet)}</span>
								</span>
							</button>
						))}
					</section>
				)}
			</div>
		);
	}

	return createPortal(
		<div
			className="conv-search-overlay"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
		>
			<section className="conv-search-panel" role="dialog" aria-modal="true" aria-label={t("搜索对话内容")}>
				<div className="conv-search-field">
					<MIcon name="search" size={18} />
					<input
						ref={inputRef}
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder={t("搜索对话内容")}
						aria-label={t("搜索对话内容")}
						spellCheck={false}
					/>
					<button className="conv-search-close" aria-label={t("关闭")} data-tip={t("关闭")} onClick={onClose}>
						<MIcon name="close" size={17} />
					</button>
				</div>
				{body}
			</section>
		</div>,
		document.body,
	);
}
