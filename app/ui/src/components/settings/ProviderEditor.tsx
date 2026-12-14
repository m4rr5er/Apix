import { useMemo, useState, useEffect, useRef } from "react";
import { bridge, type FetchedModel, type ModelItem, type ProviderInfo, type ProviderSaveInput } from "../../bridge";
import { MIcon } from '../MIcon';
import { useT } from "../../i18n";
import { ProviderConnectionForm, type ProviderCompatDraft } from "./ProviderConnectionForm";
import { FetchedModelCombobox } from "./FetchedModelCombobox";
import { ModelsTable } from "./ModelsTable";
import { buildProviderSaveInput, readProviderUserAgent, resolveInitialReasoningContentReplay } from "./lib/providerDraft";
import { isValidProviderName } from "./lib/providerName";
import { buildModelsFromFetchedSelection } from "./lib/modelsUtils";
import { resolveModelSpecFromCatalog } from "./lib/piAiCatalog";
import { applyAdaptiveTemplateReset, applyModelPatches, computeModelSpecPatches, mergeAdaptiveModelTemplate } from "./lib/modelSpecAutoFill";
import { countSelectedModelIndexes, invertModelIndexes, removeSelectedModelIndexes, selectAllModelIndexes, toggleAllModelIndexes, toggleModelIndex } from "./lib/modelBatchSelection";
import { getModelUserAgentOverride, readModelOverrides, setModelUserAgentOverride } from "./lib/providerHeaders";
import { withModelThinkingLevelEnabled } from "./lib/thinkingLevels";

type Notice = { kind: "ok" | "error"; text: string } | null;

function cloneModels(models: ModelItem[] | undefined): ModelItem[] {
  return (models ?? []).map((model) => ({
    ...model,
    ...(model.input ? { input: [...model.input] } : {}),
    ...(model.thinkingLevelMap ? { thinkingLevelMap: { ...model.thinkingLevelMap } } : {}),
    ...(model.cost ? { cost: { ...model.cost, ...(model.cost.tiers ? { tiers: model.cost.tiers.map((tier) => ({ ...tier })) } : {}) } } : {}),
  }));
}

/** In-tab add/edit wizard. The draft stays local until Save, then one provider_save commits it. */
export function ProviderEditor(props: {
  original?: ProviderInfo;
  existingNames: string[];
  initialHiddenIds: string[];
  onBack: () => void;
  onDirty: () => void;
  onSave: (input: ProviderSaveInput, hiddenModelIds: string[]) => Promise<void>;
}) {
  const { original } = props;
  const t = useT();
  const editName = original?.name ?? "";
  const [name, setName] = useState(original?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(original?.baseUrl ?? "");
  const [api, setApi] = useState(original?.api ?? "");
  const [apiKey, setApiKeyState] = useState("");
  const [apiKeyTouched, setApiKeyTouched] = useState(false);
  const [userAgent, setUserAgentState] = useState(readProviderUserAgent(original));
  const [userAgentTouched, setUserAgentTouched] = useState(false);
  const [compat, setCompat] = useState<ProviderCompatDraft>({
    supportsDeveloperRole: original?.compat?.supportsDeveloperRole ?? false,
    supportsReasoningEffort: original?.compat?.supportsReasoningEffort ?? false,
    requiresReasoningContentOnAssistantMessages: resolveInitialReasoningContentReplay(original),
    supportsStrictMode: original?.compat?.supportsStrictMode,
  });
  const [models, setModels] = useState<ModelItem[]>(() => cloneModels(original?.models));
  const [modelOverrides, setModelOverrides] = useState<Record<string, Record<string, unknown>>>(() => readModelOverrides(original?.modelOverrides) ?? {});
  const [hiddenModelIds, setHiddenModelIds] = useState<string[]>(() => [...props.initialHiddenIds]);
  const [fetchedModels, setFetchedModels] = useState<FetchedModel[] | null>(null);
  const [selectedFetchedIds, setSelectedFetchedIds] = useState<string[]>([]);
  const [fetching, setFetching] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIndexes, setSelectedIndexes] = useState<Set<number>>(new Set());
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [resettingKey, setResettingKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  const revision=useRef(0);
  const previous=useRef<unknown[]>([]);
  useEffect(()=>{
    const fields=[name,baseUrl,api,apiKey,userAgent,compat,models,modelOverrides,hiddenModelIds,apiKeyTouched,userAgentTouched];
    if(previous.current.length && fields.some((v,i)=>v!==previous.current[i])){revision.current++;props.onDirty()}
    previous.current=fields;
  },[name,baseUrl,api,apiKey,userAgent,compat,models,modelOverrides,hiddenModelIds,apiKeyTouched,userAgentTouched]);
  useEffect(()=>{setFetchedModels(null);setSelectedFetchedIds([])},[baseUrl,api,apiKey]);
  const trimmedName = name.trim();
  const nameValid = isValidProviderName(trimmedName);
  const duplicate = trimmedName !== editName && props.existingNames.includes(trimmedName);
  const endpointChanged=!!original?.hasKey&&(original.baseUrl??'').trim()!==baseUrl.trim();
  const canSave = nameValid && !duplicate && !saving && (!endpointChanged||!!apiKey.trim());
  const rowKey = (index: number) => models[index]?.id || `row-${index}`;
  const existingModelIds = useMemo(() => models.map((model) => model.id), [models]);

  const setApiKey = (value: string) => {
    setApiKeyState(value);
    setApiKeyTouched(value.length>0);
  };
  const setUserAgent = (value: string) => {
    setUserAgentState(value);
    setUserAgentTouched(true);
  };
  const modelIdAt = (index: number) => models[index]?.id ?? "";
  const specFor = (modelId: string, modelName?: string) => resolveModelSpecFromCatalog({ providerName: trimmedName || editName || "draft", modelId, modelName });

  const handleFetchModels = async () => {
    if (!baseUrl.trim() || !apiKey.trim()) {
      setNotice({ kind: "error", text: t("请先填写 Base URL 和 API Key") });
      return;
    }
    const request=revision.current;
    setFetching(true);
    setNotice(null);
    try {
      const result = await bridge.providerFetchModels({ baseUrl: baseUrl.trim(), apiKey: apiKey.trim(), api: api || undefined });
      if(request!==revision.current)return;
      setFetchedModels(result);
      setSelectedFetchedIds([]);
      if (result.length === 0) setNotice({ kind: "error", text: t("接口返回了空模型列表") });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setFetching(false);
    }
  };

  const saveSelectedFetched = () => {
    if (!fetchedModels || selectedFetchedIds.length === 0) return;
    const baseModels = buildModelsFromFetchedSelection(fetchedModels, selectedFetchedIds, models);
    if (baseModels.length === 0) {
      setNotice({ kind: "error", text: t("所选模型已全部配置") });
      return;
    }
    let filled = 0;
    const nextModels = baseModels.map((model) => {
      const spec = specFor(model.id, model.name);
      const patches = computeModelSpecPatches(model, spec);
      if (patches.length > 0) filled += 1;
      return applyModelPatches(model, patches);
    });
    setFocusKey(nextModels[0]?.id || `row-${models.length}`);
    setModels((previous) => [...previous, ...nextModels]);
    setSelectedFetchedIds([]);
    setNotice({ kind: "ok", text: filled > 0 ? t("已添加模型，并按目录补全能力") : t("已添加所选模型") });
  };

  const resetModel = async (index: number) => {
    const model = models[index];
    if (!model?.id) return;
    const key = rowKey(index);
    const request=revision.current;
    setResettingKey(key);
    try {
      let listing: FetchedModel | undefined;
      if (baseUrl.trim() && apiKey.trim()) {
        try {
          const result = await bridge.providerFetchModels({ baseUrl: baseUrl.trim(), apiKey: apiKey.trim(), api: api || undefined });
          listing = result.find((item) => item.id === model.id);
        } catch {
          // catalog-only reset is still useful; endpoint failures are non-fatal here
        }
      }
      const spec = specFor(model.id, model.name);
      if(request!==revision.current)return;
      const template = mergeAdaptiveModelTemplate(listing, spec, model.id);
      const next = applyAdaptiveTemplateReset(model, template);
      setModels((previous) => previous.map((item, i) => (i === index ? next : item)));
      setNotice({ kind: "ok", text: template.matchedId ? `${t("已重置为自适应")}: ${template.matchedId}` : t("已按可用信息重置") });
    } finally {
      setResettingKey(null);
    }
  };

  const blurAutoFill = (index: number, modelId: string) => {
    const trimmed = modelId.trim();
    const model = models[index];
    if (!trimmed || !model) return;
    const spec = specFor(trimmed, model.name);
    const patches = computeModelSpecPatches(model, spec);
    if (patches.length === 0) return;
    setModels((previous) => previous.map((item, i) => (i === index ? applyModelPatches(item, patches) : item)));
    if (spec?.matchedId) setNotice({ kind: "ok", text: `${t("已按目录补全")}: ${spec.matchedId}` });
  };

  const renameRowSettings = (index: number, value: unknown) => {
    const previousId = modelIdAt(index);
    const nextId = typeof value === "string" ? value : "";
    if (!previousId || !nextId || previousId === nextId) return;
    setModelOverrides((previous) => {
      if (!(previousId in previous)) return previous;
      const next = { ...previous, [nextId]: previous[previousId] };
      delete next[previousId];
      return next;
    });
    setHiddenModelIds((previous) => previous.map((id) => (id === previousId ? nextId : id)));
  };

  const updateModelUserAgent = (index: number, value: string) => {
    const modelId = modelIdAt(index);
    if (!modelId) return;
    setModelOverrides((previous) => setModelUserAgentOverride(previous, modelId, value) ?? {});
  };

  const toggleHidden = (index: number) => {
    const modelId = modelIdAt(index);
    if (!modelId) return;
    setHiddenModelIds((previous) => (previous.includes(modelId) ? previous.filter((id) => id !== modelId) : [...previous, modelId]));
  };

  const clearBatch = () => {
    setBatchMode(false);
    setSelectedIndexes(new Set());
  };

  const submit = async () => {
    if (!canSave) return;
    setSaving(true);
    setNotice(null);
    try {
      const input = buildProviderSaveInput(
        {
          name: trimmedName,
          baseUrl,
          api,
          apiKey,
          userAgent,
          compat,
          models,
          modelOverrides,
          hiddenModelIds,
        },
        { apiKeyTouched, userAgentTouched },
        original,
      );
      await props.onSave(input, hiddenModelIds.filter((id) => models.some((model) => model.id === id)));
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : String(error) });
      setSaving(false);
    }
  };

  return (
    <div className="provider-editor">
      <div className="provider-editor-head">
        <button type="button" className="btn btn-ghost pv-icon-btn" onClick={props.onBack} data-tip={t("返回")}><MIcon name="arrow_back"/></button>
        <div>
          <div className="settings-section-title">{original ? t("编辑供应商") : t("添加供应商")}</div>
          <div className="pv-muted-text">{t("连接、模型与兼容性在保存时一次写入")}</div>
        </div>
      </div>

      <div className="provider-editor-body">
        <label className="pv-field">
          <span className="pv-label">{t("供应商名称")}</span>
          <span className="pv-control">
            <input value={name} autoFocus={!original} onChange={(event) => setName(event.target.value)} placeholder="openai / deepseek / my-relay" spellCheck={false} />
          </span>
          {trimmedName && !nameValid ? <span className="pv-error-text">{t("名称不能为空，且不能包含路径分隔符、控制字符或 ..")}</span> : null}
          {duplicate ? <span className="pv-error-text">{t("供应商名称已存在")}</span> : null}
        </label>

        <ProviderConnectionForm
          baseUrl={baseUrl}
          api={api}
          apiKey={apiKey}
          userAgent={userAgent}
          editHasKey={Boolean(original?.hasKey)}
          onChangeBaseUrl={value=>{setBaseUrl(value);setApiKey("")}}
          onChangeApi={setApi}
          onChangeApiKey={setApiKey}
          onChangeUserAgent={setUserAgent}
          compat={compat}
          onChangeCompat={setCompat}
        />

        {endpointChanged&&!apiKey.trim()&&<div className="pv-notice error">{t('更改服务地址后，请重新填写密钥。')}</div>}
        <div className="pv-model-section">
          <div className="pv-model-toolbar">
            <div className="pv-model-title">
              <strong>{t("模型列表")}</strong>
              {batchMode ? <span className="pv-count-badge">{countSelectedModelIndexes(selectedIndexes, models.length)} / {models.length}</span> : null}
            </div>
            <div className="pv-toolbar-actions">
              <button type="button" className="btn" onClick={() => {
                setFocusKey(`row-${models.length}`);
                setModels((previous) => [...previous, { id: "", name: "" }]);
              }}>{t("手动添加")}</button>
              <button type="button" className="btn" disabled={fetching || !baseUrl.trim() || !apiKey.trim()} onClick={() => void handleFetchModels()}>
                {fetching ? t("获取中…") : t("获取模型")}
              </button>
              <button type="button" className={`btn${batchMode ? "" : " btn-danger-ghost"}`} disabled={models.length === 0} onClick={() => (batchMode ? clearBatch() : setBatchMode(true))}>
                {batchMode ? t("取消") : t("批量删除")}
              </button>
              {batchMode ? (
                <>
                  <button type="button" className="btn btn-ghost" onClick={() => setSelectedIndexes(selectAllModelIndexes(models.length))}>{t("全选")}</button>
                  <button type="button" className="btn btn-ghost" onClick={() => setSelectedIndexes(invertModelIndexes(selectedIndexes, models.length))}>{t("反选")}</button>
                  <button type="button" className="btn btn-ghost" onClick={() => setSelectedIndexes(new Set())}>{t("清除选择")}</button>
                  <button type="button" className="btn btn-danger" disabled={countSelectedModelIndexes(selectedIndexes, models.length) === 0} onClick={() => {
                    setModels((previous) => removeSelectedModelIndexes(previous, selectedIndexes));
                    clearBatch();
                  }}>
                    {t("删除选中")} ({countSelectedModelIndexes(selectedIndexes, models.length)})
                  </button>
                </>
              ) : null}
            </div>
          </div>

          {fetchedModels && fetchedModels.length > 0 ? (
            <div className="pv-fetch-panel">
              <FetchedModelCombobox models={fetchedModels} value={selectedFetchedIds} existingModelIds={existingModelIds} onChange={setSelectedFetchedIds} />
              <div className="pv-panel-actions">
                <button type="button" className="btn btn-primary" disabled={selectedFetchedIds.length === 0} onClick={saveSelectedFetched}>{t("添加所选模型")}</button>
              </div>
            </div>
          ) : null}
          {notice ? <div className={`pv-notice ${notice.kind}`}>{notice.text}</div> : null}

          <ModelsTable
            models={models}
            onUpdateModel={(index, field, value) => {
              if (field === "id") renameRowSettings(index, value);
              setModels((previous) => previous.map((item, i) => (i === index ? { ...item, [field]: value } : item)));
            }}
            onUpdateModelThinkingLevel={(index, level, enabled) => {
              setModels((previous) => previous.map((item, i) => {
                if (i !== index) return item;
                const nextMap = withModelThinkingLevelEnabled(item.thinkingLevelMap, level, enabled);
                const next: ModelItem = { ...item, reasoning: enabled ? true : item.reasoning };
                if (nextMap) next.thinkingLevelMap = nextMap;
                else delete next.thinkingLevelMap;
                return next;
              }));
              if (enabled) setCompat((previous) => ({ ...previous, supportsReasoningEffort: true }));
            }}
            onDeleteModel={(index) => {
              clearBatch();
              setModels((previous) => previous.filter((_, i) => i !== index));
            }}
            onMoveModel={(index, direction) => {
              setModels((previous) => {
                const target = direction === "up" ? index - 1 : index + 1;
                if (target < 0 || target >= previous.length) return previous;
                const next = [...previous];
                const [moved] = next.splice(index, 1);
                next.splice(target, 0, moved);
                return next;
              });
            }}
            onHideModel={toggleHidden}
            getModelHidden={(index) => hiddenModelIds.includes(modelIdAt(index))}
            onUpdateModelUserAgent={updateModelUserAgent}
            getModelUserAgentOverride={(index) => getModelUserAgentOverride(modelOverrides, modelIdAt(index))}
            onResetModel={(index) => void resetModel(index)}
            resettingModelKey={resettingKey}
            getRowKey={rowKey}
            onBlurAutoFill={blurAutoFill}
            batchMode={batchMode}
            selectedIndexes={selectedIndexes}
            onToggleSelectIndex={(index) => setSelectedIndexes((current) => toggleModelIndex(current, index))}
            onToggleAll={(total) => setSelectedIndexes((current) => toggleAllModelIndexes(current, total))}
            focusModelKey={focusKey}
            onFocusHandled={() => setFocusKey(null)}
          />
          {hiddenModelIds.some((id) => models.some((model) => model.id === id)) ? (
            <div className="pv-hidden-models">
              <span>{t("已隐藏模型")}</span>
              {hiddenModelIds.filter((id) => models.some((model) => model.id === id)).map((id) => {
                const model = models.find((item) => item.id === id);
                return (
                  <button key={id} type="button" className="pv-chip" data-tip={t("恢复显示")} onClick={() => setHiddenModelIds((previous) => previous.filter((entry) => entry !== id))}>
                    <span className="pv-chip-name">{model?.name && model.name !== id ? `${model.name} (${id})` : id}</span>
                    <span className="pv-chip-badge">↩</span>
                  </button>
                );
              })}
            </div>
          ) : null}
          <div className="pv-muted-text pv-table-hint">{t("模型 ID/名称失焦会按内置目录补全空能力字段；隐藏只影响 Apix 界面，不删除配置")}</div>
        </div>
      </div>

      <div className="provider-editor-footer">
        <button type="button" className="btn" onClick={props.onBack}>{t("取消")}</button>
        <button type="button" className="btn btn-primary" disabled={!canSave} onClick={() => void submit()}>
          {saving ? t("保存中…") : original ? t("保存") : t("添加供应商")}
        </button>
      </div>
    </div>
  );
}
