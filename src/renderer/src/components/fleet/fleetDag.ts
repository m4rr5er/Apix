/**
 * DAG 拓扑分层：最长路径分层法——无依赖的节点在第 1 层，其余 = 最深依赖层 + 1。
 * 同层节点即可并行执行——计划审批与执行看板共用同一分层，串并行结构两端一致。
 * 防御：缺失依赖按不存在处理（当作无依赖），环用迭代上限截断（输入来自 LLM，不作信任假设）。
 */
export function computeDagLayers(nodes: { id: string; deps: string[] }[]): Map<string, number> {
	const ids = new Set(nodes.map((n) => n.id));
	const depMap = new Map(nodes.map((n) => [n.id, n.deps.filter((d) => ids.has(d))]));
	const layers = new Map<string, number>();
	// 迭代收敛：每轮至少定型一个节点，否则剩余按环处理统一落最后一层
	let remaining = [...ids];
	let guard = nodes.length + 2;
	while (remaining.length > 0 && guard > 0) {
		guard -= 1;
		const next: string[] = [];
		for (const id of remaining) {
			const deps = depMap.get(id) ?? [];
			if (deps.every((d) => layers.has(d))) {
				layers.set(id, deps.length === 0 ? 1 : Math.max(...deps.map((d) => layers.get(d) ?? 0)) + 1);
			} else {
				next.push(id);
			}
		}
		if (next.length === remaining.length) {
			// 环：剩余全部压到当前最大层之后，保证渲染不崩
			const fallback = Math.max(0, ...layers.values()) + 1;
			for (const id of next) layers.set(id, fallback);
			break;
		}
		remaining = next;
	}
	return layers;
}

/** 分层分组：layer → 该层节点 id 列表（按传入顺序保序）。 */
export function groupByLayer<T extends { id: string; deps: string[] }>(nodes: T[]): { layer: number; items: T[] }[] {
	const layers = computeDagLayers(nodes);
	const groups = new Map<number, T[]>();
	for (const n of nodes) {
		const layer = layers.get(n.id) ?? 1;
		const list = groups.get(layer) ?? [];
		list.push(n);
		groups.set(layer, list);
	}
	return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([layer, items]) => ({ layer, items }));
}
