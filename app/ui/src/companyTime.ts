/** Locale-aware relative time formatting for employee and room activity. */
export function relativeTime(ms: number | null, tr: (s: string) => string = (s) => s): string {
	if (!ms) return "";
	const diff = Date.now() - ms;
	if (diff < 60_000) return tr("刚刚");
	if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} ${tr("分钟前")}`;
	if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} ${tr("小时前")}`;
	return `${Math.floor(diff / 86_400_000)} ${tr("天前")}`;
}
