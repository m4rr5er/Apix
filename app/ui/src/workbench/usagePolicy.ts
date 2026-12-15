export type UsageGroup = {
	kind: string;
	reports: number;
	failed: number;
	known: number;
	priced: number;
	input: number;
	read: number;
	write: number;
	output: number;
	usd: number | null;
};
export type UsageReport = {
	groups: UsageGroup[];
	people: { employee: string; tokens: number | null; usd: number | null; unpriced: number }[];
	missing: number;
	miss: { tokens: number; gap: number; changed: boolean; at: number } | null;
	limit: number;
};
export function summarizeUsage(data: UsageReport) {
	const sum = (key: Exclude<keyof UsageGroup, "kind">) => data.groups.reduce((n, g) => n + (g[key] ?? 0), 0);
	const total = sum("input") + sum("read") + sum("write") + sum("output");
	// Warmers and summaries can cost money but aren't work cache hits.
	let prompt = 0,
		read = 0;
	for (const g of data.groups) {
		if (g.kind === "warm" || g.kind === "compact") continue;
		prompt += g.input + g.read + g.write;
		read += g.read;
	}
	return {
		total,
		known: sum("known"),
		failed: sum("failed"),
		reports: sum("reports"),
		unknown: data.missing + sum("reports") - sum("known"),
		unpriced: data.missing + sum("reports") - sum("priced"),
		usd: sum("priced") && sum("usd") > 0 ? sum("usd") : null,
		share: prompt ? read / prompt : null,
		input: sum("input"),
		read: sum("read"),
		write: sum("write"),
		output: sum("output"),
		alert: data.limit > 0 && total >= data.limit,
	};
}
export function usageLimit(text: string) {
	return /^(0|[1-9]\d{0,9})$/.test(text) && Number(text) <= 1_000_000_000 ? Number(text) : null;
}
