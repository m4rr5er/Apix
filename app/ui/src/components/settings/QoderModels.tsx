import type { ProvidersSnapshot } from "../../bridge";
import { useT } from "../../i18n";
function formatTokens(value: number | undefined): string {
	if (!value) return "—";
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 1)}M`;
	if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
	return String(value);
}

export function QoderModelsTable({ models, refreshing, epoch }: { models: ProvidersSnapshot["qoder"]["models"]; refreshing: boolean; epoch: number }) {
	const t = useT();
	return (
		<div className={`qoder-table-frame${refreshing ? " refreshing" : ""}`}>
			{refreshing ? <div className="qoder-refresh-veil" /> : null}
			<div className="qoder-table-wrap">
				<table className="qoder-table">
					<thead>
						<tr>
							<th>{t("模型 ID")}</th>
							<th className="num">{t("倍率")}</th>
							<th className="num">{t("上下文")}</th>
							<th className="num">{t("最大输出")}</th>
							<th className="center">{t("推理")}</th>
							<th className="center">{t("图片")}</th>
						</tr>
					</thead>
					<tbody key={epoch}>
						{models.map((model, idx) => (
							<tr key={`${model.provider ?? "qoder"}/${model.id}`} style={{ animationDelay: `${Math.min(idx * 24, 240)}ms` }}>
								<td>
									<div className="qoder-model-name">{model.name ?? model.id}</div>
									<div className="qoder-model-id">
										{model.provider ? `${model.provider}/` : ""}
										{model.id}
									</div>
								</td>
								<td
									className={`factor${model.priceFactor != null ? (model.priceFactor <= 0.6 ? " factor-low" : model.priceFactor >= 2 ? " factor-high" : " factor-mid") : ""}`}
								>
									{model.priceFactor != null ? `${model.priceFactor}×` : "—"}
								</td>
								<td className="num">{formatTokens(model.contextWindow)}</td>
								<td className="num">{formatTokens(model.maxTokens)}</td>
								<td className={`center${model.reasoning ? " cap-reasoning" : " cap-none"}`}>{model.reasoning ? "✓" : "—"}</td>
								<td className={`center${model.images || model.input?.includes("image") ? " cap-vision" : " cap-none"}`}>
									{model.images || model.input?.includes("image") ? "✓" : "—"}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}
