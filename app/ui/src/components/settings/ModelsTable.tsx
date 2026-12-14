import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ModelCost, ModelItem } from "../../bridge";
import { useT } from "../../i18n";
import { enabledModelThinkingLevels, formatModelThinkingLevelsSummary, MODEL_THINKING_LEVELS, modelThinkingLevelState, type ModelThinkingLevel } from "./lib/thinkingLevels";
import { countSelectedModelIndexes, getModelSelectionState } from "./lib/modelBatchSelection";
import { emptyTierDraft, normalizeTiers, toTierDrafts, type CostTierDraft } from "./lib/modelCostTiers";
import { getUserAgentOptions } from "./lib/userAgentPresets";

const KNOWN_MODEL_FIELDS = new Set(["id", "name", "api", "baseUrl", "reasoning", "thinkingLevelMap", "input", "cost", "contextWindow", "maxTokens", "headers", "compat"]);

export type ModelsTableProps = {
  models: ModelItem[];
  onUpdateModel: (index: number, field: string, value: unknown) => void;
  onUpdateModelThinkingLevel: (index: number, level: ModelThinkingLevel, enabled: boolean) => void;
  onDeleteModel: (index: number) => void;
  onMoveModel?: (index: number, direction: "up" | "down") => void;
  onHideModel?: (index: number) => void;
  getModelHidden?: (index: number) => boolean;
  onUpdateModelUserAgent?: (index: number, value: string) => void;
  getModelUserAgentOverride?: (index: number) => string;
  onResetModel?: (index: number) => void;
  resettingModelKey?: string | null;
  getRowKey?: (index: number) => string;
  onBlurAutoFill?: (index: number, modelId: string) => void;
  batchMode?: boolean;
  selectedIndexes?: ReadonlySet<number>;
  onToggleSelectIndex?: (index: number) => void;
  onToggleAll?: (total: number) => void;
  focusModelKey?: string | null;
  onFocusHandled?: () => void;
};

function TriStateCheckbox({ total, selected, onToggle, label }: { total: number; selected: ReadonlySet<number>; onToggle?: (total: number) => void; label: string }) {
  const ref = useRef<HTMLInputElement | null>(null);
  const state = getModelSelectionState(selected, total);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === "indeterminate";
  }, [state]);
  return <input ref={ref} type="checkbox" checked={state === "checked"} onChange={() => onToggle?.(total)} aria-label={label} />;
}

function CostPanel({ model, onChangeCost, t }: { model: ModelItem; onChangeCost: (cost: ModelCost | undefined) => void; t: (zh: string) => string }) {
  const [drafts, setDrafts] = useState<CostTierDraft[]>(() => toTierDrafts(model.cost?.tiers));
  const updateField = (field: "input" | "output" | "cacheRead" | "cacheWrite", raw: string) => {
    const next: ModelCost = { ...(model.cost ?? {}) };
    if (!raw.trim()) next[field] = 0;
    else {
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 0) return;
      next[field] = value;
    }
    onChangeCost(next);
  };
  const applyTiers = (nextDrafts: CostTierDraft[]) => {
    setDrafts(nextDrafts);
    const next: ModelCost = { ...(model.cost ?? {}) };
    const tiers = normalizeTiers(nextDrafts);
    if (tiers.length > 0) next.tiers = tiers;
    else delete next.tiers;
    onChangeCost(next);
  };
  const advanced = Object.keys(model).filter((key) => !KNOWN_MODEL_FIELDS.has(key));
  return (
    <div className="pv-subpanel">
      <div className="pv-cost-grid">
        {(
          [
            ["input", "输入 $/M"],
            ["output", "输出 $/M"],
            ["cacheRead", "缓存读 $/M"],
            ["cacheWrite", "缓存写 $/M"],
          ] as const
        ).map(([field, label]) => (
          <label key={field} className="pv-mini-field">
            <span>{t(label)}</span>
            <input type="number" min="0" step="any" value={model.cost?.[field] ?? 0} onChange={(event) => updateField(field, event.target.value)} />
          </label>
        ))}
      </div>
      <div className="pv-tier-head">
        <div>
          <strong>{t("梯度计费")}</strong>
          <span>{t("输入 token 超过阈值后整次请求按该档费率；多档取最高满足阈值")}</span>
        </div>
        <button type="button" className="btn" onClick={() => applyTiers([...drafts, emptyTierDraft()])}>
          {t("添加梯度")}
        </button>
      </div>
      {drafts.length > 0 ? (
        <div className="pv-tier-list">
          {drafts.map((draft, index) => (
            <div key={index} className="pv-tier-row">
              <label>
                <span>{t("阈值")}</span>
                <input type="number" min="0" step="any" placeholder="272000" value={draft.inputTokensAbove} onChange={(event) => applyTiers(drafts.map((d, i) => (i === index ? { ...d, inputTokensAbove: event.target.value } : d)))} />
              </label>
              {(["input", "output", "cacheRead", "cacheWrite"] as const).map((field) => (
                <label key={field}>
                  <span>{t(field === "input" ? "输入" : field === "output" ? "输出" : field === "cacheRead" ? "缓存读" : "缓存写")}</span>
                  <input type="number" min="0" step="any" value={draft[field]} onChange={(event) => applyTiers(drafts.map((d, i) => (i === index ? { ...d, [field]: event.target.value } : d)))} />
                </label>
              ))}
              <button type="button" className="btn btn-ghost pv-icon-btn danger" data-tip={t("删除梯度")} onClick={() => applyTiers(drafts.filter((_, i) => i !== index))}>
                ×
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="pv-empty-inline">{t("未配置梯度计费")}</div>
      )}
      {advanced.length > 0 ? <div className="pv-muted-text">{t("高级字段将原样保留")}: {advanced.join(", ")}</div> : null}
    </div>
  );
}

/** Editable model table: capabilities, thinking map, batch selection, UA overrides and tiered cost. */
export function ModelsTable(props: ModelsTableProps) {
  const { models, batchMode = false, selectedIndexes = new Set<number>() } = props;
  const t = useT();
  const getRowKey = props.getRowKey ?? ((index: number) => String(index));
  const idRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [panel, setPanel] = useState<{ index: number; kind: "thinking" | "ua" | "cost" } | null>(null);
  const uaListId = useRef(`pv-ua-${Math.random().toString(36).slice(2)}`).current;
  const uaOptions = getUserAgentOptions(t);
  const canUA = Boolean(props.onUpdateModelUserAgent && props.getModelUserAgentOverride);
  const columnCount = batchMode ? 8 : 7;

  useLayoutEffect(() => {
    if (!props.focusModelKey) return;
    const frame = window.requestAnimationFrame(() => {
      const input = idRefs.current[props.focusModelKey!];
      if (input) {
        input.focus();
        input.select();
        props.onFocusHandled?.();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [props.focusModelKey]);

  const togglePanel = (index: number, kind: "thinking" | "ua" | "cost") => {
    if (kind === "cost") {
      const model = models[index];
      if (model) {
        const next: ModelCost = { ...(model.cost ?? {}) };
        let changed = false;
        for (const field of ["input", "output", "cacheRead", "cacheWrite"] as const) {
          if (next[field] == null) {
            next[field] = 0;
            changed = true;
          }
        }
        if (changed) props.onUpdateModel(index, "cost", next);
      }
    }
    setPanel((current) => (current?.index === index && current.kind === kind ? null : { index, kind }));
  };

  return (
    <div className="pv-table-wrap">
      <table className="pv-models-table">
        <thead>
          <tr>
            {batchMode ? (
              <th className="pv-check-col">
                <TriStateCheckbox total={models.length} selected={selectedIndexes} onToggle={props.onToggleAll} label={t("全选模型")} />
              </th>
            ) : null}
            <th>{t("模型 ID")}</th>
            <th>{t("显示名称")}</th>
            <th>{t("上下文")}</th>
            <th>{t("最大输出")}</th>
            <th>{t("思考级别")}</th>
            <th>{t("能力")}</th>
            <th className="pv-actions-col">{t("操作")}</th>
          </tr>
        </thead>
        <tbody>
          {models.map((model, index) => {
            const rowKey = getRowKey(index);
            const thinkingOptions = MODEL_THINKING_LEVELS.map((level) => ({ level, state: modelThinkingLevelState(model, level) }));
            const enabled = enabledModelThinkingLevels(model);
            const summary = enabled.length > 0 ? formatModelThinkingLevelsSummary(enabled) : t("未设置");
            const hidden = props.getModelHidden?.(index) === true;
            const uaValue = canUA ? props.getModelUserAgentOverride!(index) : "";
            const panelOpen = (kind: "thinking" | "ua" | "cost") => panel?.index === index && panel.kind === kind;
            return (
              <Fragment key={rowKey}>
                <tr className={batchMode && selectedIndexes.has(index) ? "selected" : undefined}>
                  {batchMode ? (
                    <td className="pv-check-col">
                      <input type="checkbox" checked={selectedIndexes.has(index)} onChange={() => props.onToggleSelectIndex?.(index)} aria-label={t("选择模型")} />
                    </td>
                  ) : null}
                  <td>
                    <input
                      ref={(element) => {
                        idRefs.current[rowKey] = element;
                      }}
                      value={model.id}
                      onChange={(event) => props.onUpdateModel(index, "id", event.target.value)}
                      onBlur={(event) => props.onBlurAutoFill?.(index, event.target.value)}
                      placeholder="model-id"
                      spellCheck={false}
                    />
                  </td>
                  <td>
                    <input value={model.name ?? ""} onChange={(event) => props.onUpdateModel(index, "name", event.target.value)} onBlur={() => props.onBlurAutoFill?.(index, model.id)} placeholder={t("显示名称")} />
                  </td>
                  <td>
                    <input type="number" min="0" value={model.contextWindow ?? ""} onChange={(event) => props.onUpdateModel(index, "contextWindow", event.target.value ? Number(event.target.value) : undefined)} />
                  </td>
                  <td>
                    <input type="number" min="0" value={model.maxTokens ?? ""} onChange={(event) => props.onUpdateModel(index, "maxTokens", event.target.value ? Number(event.target.value) : undefined)} />
                  </td>
                  <td>
                    <button type="button" className={`pv-summary-btn${panelOpen("thinking") ? " active" : ""}`} onClick={() => togglePanel(index, "thinking")} data-tip={enabled.join(" / ") || summary}>
                      <span>{summary}</span>
                      <span>⌄</span>
                    </button>
                  </td>
                  <td>
                    <div className="pv-capabilities">
                      <label>
                        <input type="checkbox" checked={model.reasoning ?? false} onChange={(event) => props.onUpdateModel(index, "reasoning", event.target.checked)} />
                        <span>{t("推理")}</span>
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          checked={(model.input ?? []).includes("image")}
                          onChange={(event) => {
                            const base = model.input ?? ["text", "image"];
                            props.onUpdateModel(index, "input", event.target.checked ? [...new Set([...base, "text", "image"])] : ["text"]);
                          }}
                        />
                        <span>{t("图片")}</span>
                      </label>
                    </div>
                  </td>
                  <td>
                    <div className="pv-row-actions">
                      {props.onMoveModel ? (
                        <>
                          <button type="button" className="btn btn-ghost pv-icon-btn" disabled={index === 0} data-tip={t("上移")} onClick={() => props.onMoveModel!(index, "up")}>↑</button>
                          <button type="button" className="btn btn-ghost pv-icon-btn" disabled={index === models.length - 1} data-tip={t("下移")} onClick={() => props.onMoveModel!(index, "down")}>↓</button>
                        </>
                      ) : null}
                      {props.onHideModel ? (
                        <button type="button" className={`btn btn-ghost pv-icon-btn${hidden ? " active" : ""}`} data-tip={hidden ? t("恢复显示") : t("隐藏模型")} onClick={() => props.onHideModel!(index)}>
                          {hidden ? "◉" : "◎"}
                        </button>
                      ) : null}
                      {props.onResetModel ? (
                        <button type="button" className="btn btn-ghost pv-icon-btn" disabled={props.resettingModelKey === rowKey} data-tip={t("重置为自适应")} onClick={() => props.onResetModel!(index)}>
                          ⟳
                        </button>
                      ) : null}
                      {canUA ? (
                        <button type="button" className={`btn btn-ghost pv-icon-btn${uaValue ? " active" : ""}`} data-tip={uaValue ? `${t("逐模型 User-Agent")}: ${uaValue}` : t("逐模型 User-Agent")} onClick={() => togglePanel(index, "ua")}>
                          UA
                        </button>
                      ) : null}
                      <button type="button" className={`btn btn-ghost pv-icon-btn${panelOpen("cost") ? " active" : ""}`} data-tip={t("计费")} onClick={() => togglePanel(index, "cost")}>
                        $
                      </button>
                      <button type="button" className="btn btn-ghost pv-icon-btn danger" data-tip={t("删除模型")} onClick={() => props.onDeleteModel(index)}>
                        ×
                      </button>
                    </div>
                  </td>
                </tr>
                {panel?.index === index ? (
                  <tr className="pv-detail-row">
                    <td colSpan={columnCount}>
                      {panel.kind === "thinking" ? (
                        <div className="pv-subpanel">
                          <div className="pv-subpanel-title">{t("可用思考档位")}</div>
                          <div className="pv-thinking-grid">
                            {thinkingOptions.map(({ level, state }) => (
                              <label key={level} className="pv-check-row">
                                <input type="checkbox" checked={state.enabled} onChange={(event) => props.onUpdateModelThinkingLevel(index, level, event.target.checked)} />
                                <span className="pv-mono">{level}</span>
                                {state.wireValue ? <span className="pv-muted-text">→ {state.wireValue}</span> : null}
                              </label>
                            ))}
                          </div>
                          <div className="pv-muted-text">{t("勾选写入 thinkingLevelMap；xhigh/max 只有显式映射才存在")}</div>
                        </div>
                      ) : null}
                      {panel.kind === "ua" && canUA ? (
                        <div className="pv-subpanel">
                          <div className="pv-subpanel-title">{t("逐模型 User-Agent")}</div>
                          <div className="pv-ua-row">
                            <input list={uaListId} value={uaValue} onChange={(event) => props.onUpdateModelUserAgent!(index, event.target.value)} placeholder={t("继承供应商 User-Agent")} spellCheck={false} />
                            <datalist id={uaListId}>
                              {uaOptions.map((option) => (
                                <option key={`${option.group ?? "default"}-${option.value}`} value={option.value} label={option.label} />
                              ))}
                            </datalist>
                            {uaValue ? (
                              <button type="button" className="btn" onClick={() => props.onUpdateModelUserAgent!(index, "")}>{t("清除")}</button>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                      {panel.kind === "cost" ? <CostPanel key={`cost-${index}`} model={model} t={t} onChangeCost={(cost) => props.onUpdateModel(index, "cost", cost)} /> : null}
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
          {models.length === 0 ? (
            <tr>
              <td colSpan={columnCount} className="pv-empty-cell">{t("尚未配置模型——可手动添加或从 /models 获取")}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {batchMode ? <div className="pv-muted-text pv-batch-count">{t("已选")} {countSelectedModelIndexes(selectedIndexes, models.length)} / {models.length}</div> : null}
    </div>
  );
}
