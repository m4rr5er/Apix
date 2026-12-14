import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { settingsAtom, updateSettingsAtom } from "../../atoms";
import { bridge, type ProviderInfo, type ProvidersSnapshot, type ProviderSaveInput } from "../../bridge";
import { useT } from "../../i18n";
import { pickProviderHiddenIds, replaceProviderHiddenIds, sameHiddenModelEntries } from "./lib/hiddenModels";

// The editor carries the bundled pi-ai catalog (~1MB raw). Lazy-loading keeps the
// settings shell and provider list fast; the chunk is fetched only when editing.
const ProviderEditor = lazy(() => import("./ProviderEditor").then((module) => ({ default: module.ProviderEditor })));

type EditorView = { kind: "list" } | { kind: "add" } | { kind: "edit"; name: string };

function formatTokens(value: number | undefined): string {
  if (!value) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 1)}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
  return String(value);
}

function QoderModelsTable({ models, refreshing, epoch }: { models: ProvidersSnapshot["qoder"]["models"]; refreshing: boolean; epoch: number }) {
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
                <div className="qoder-model-id">{model.provider ? `${model.provider}/` : ""}{model.id}</div>
              </td>
              <td className={`factor${model.priceFactor != null ? model.priceFactor <= 0.6 ? " factor-low" : model.priceFactor >= 2 ? " factor-high" : " factor-mid" : ""}`}>{model.priceFactor != null ? `${model.priceFactor}×` : "—"}</td>
              <td className="num">{formatTokens(model.contextWindow)}</td>
              <td className="num">{formatTokens(model.maxTokens)}</td>
              <td className={`center${model.reasoning ? " cap-reasoning" : " cap-none"}`}>{model.reasoning ? "✓" : "—"}</td>
              <td className={`center${model.images || model.input?.includes("image") ? " cap-vision" : " cap-none"}`}>{model.images || model.input?.includes("image") ? "✓" : "—"}</td>
            </tr>
          ))}
        </tbody>
        </table>
      </div>
    </div>
  );
}

/** 模型 tab: Qoder first-class card + custom pi providers from models.json. */
export function ModelTab() {
  const t = useT();
  const settings = useAtomValue(settingsAtom);
  const updateSettings = useSetAtom(updateSettingsAtom);
  const [snapshot, setSnapshot] = useState<ProvidersSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<EditorView>({ kind: "list" });
  const [pat, setPat] = useState("");
  const [patDirty, setPatDirty] = useState(false);
  const [qoderBusy, setQoderBusy] = useState(false);
  const [qoderRefreshing, setQoderRefreshing] = useState(false);
  const [qoderEpoch, setQoderEpoch] = useState(0);
  const [qoderMessage, setQoderMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const reload = useCallback(async (qoderModels?: ProvidersSnapshot["qoder"]["models"]) => {
    setError(null);
    try {
      const next = await bridge.providersList();
      if (qoderModels && qoderModels.length > 0) next.qoder = { configured: true, models: qoderModels };
      setSnapshot(next);
      // providers_list deliberately avoids the slow qoder subprocess; when qoder
      // is configured, fill its models in the background via qoder_status — the
      // backend's fast path reads the extension cache, so this is near-instant
      // on repeat visits and only pays the subprocess once ever.
      if (next.qoder.configured) {
        void bridge
          .qoderStatus(false)
          .then((status) => {
            setSnapshot((current) => (current ? { ...current, qoder: status } : current));
          })
          .catch(() => {
            // keep the cheap configured/empty snapshot — a probe failure must not break the tab
          });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const hiddenModels = settings?.hidden_models ?? [];

  const persistHidden = async (savedProvider: string, finalProvider: string, ids: readonly string[]) => {
    if (!settings) return;
    const next = replaceProviderHiddenIds(settings.hidden_models, savedProvider, finalProvider, ids);
    if (!sameHiddenModelEntries(settings.hidden_models ?? [], next)) await updateSettings({ hidden_models: next });
  };

  const saveProvider = async (input: ProviderSaveInput, hiddenIds: string[]) => {
    await bridge.providerSave(input);
    await persistHidden(input.originalName ?? "", input.name, hiddenIds);
    await reload();
    setView({ kind: "list" });
  };

  const deleteProvider = async (provider: ProviderInfo) => {
    setDeleting(true);
    setError(null);
    try {
      await bridge.providerDelete(provider.name);
      await persistHidden(provider.name, "", []);
      await reload();
      setConfirmDelete(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDeleting(false);
    }
  };

  const setupQoder = async () => {
    if (!pat.trim()) return;
    setQoderBusy(true);
    setQoderMessage(null);
    try {
      const result = await bridge.qoderSetup(pat.trim());
      if (result.ok) {
        setPat("");
        setPatDirty(false);
        setQoderMessage({ kind: "ok", text: t("Qoder 已配置完成") });
        await reload(result.models);
      } else {
        setQoderMessage({ kind: "error", text: result.error || t("Qoder 配置失败") });
      }
    } catch (e) {
      setQoderMessage({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setQoderBusy(false);
    }
  };

  // Explicit model-list refresh: the ONLY path that pays the pi subprocess.
  // Rows stay visible under a shimmer veil while reloading — never a flash of
  // empty table — and re-enter with a stagger when fresh data lands.
  const refreshQoderModels = async () => {
    if (qoderRefreshing) return;
    setQoderRefreshing(true);
    try {
      const status = await bridge.qoderStatus(true);
      setSnapshot((current) => (current ? { ...current, qoder: status } : current));
      setQoderEpoch((n) => n + 1);
    } catch {
      // refresh failure keeps the existing rows — stale beats empty
    } finally {
      setQoderRefreshing(false);
    }
  };

  if (view.kind !== "list") {
    const original = view.kind === "edit" ? snapshot?.providers.find((provider) => provider.name === view.name) : undefined;
    if (view.kind === "edit" && !original) {
      return (
        <section className="settings-section">
          <div className="settings-section-title">{t("编辑供应商")}</div>
          <div className="state-detail">{loading ? t("正在读取供应商…") : t("供应商不存在或已被删除")}</div>
          <button type="button" className="btn" onClick={() => setView({ kind: "list" })}>{t("返回")}</button>
        </section>
      );
    }
    return (
      <Suspense fallback={<div className="state-block pv-loading"><div className="state-spinner" /><div className="state-title">{t("正在读取供应商…")}</div></div>}>
        <ProviderEditor
          key={view.kind === "edit" ? `edit-${view.name}` : "add-provider"}
          original={original}
          existingNames={(snapshot?.providers ?? []).map((provider) => provider.name)}
          initialHiddenIds={pickProviderHiddenIds(hiddenModels, original?.name ?? "")}
          onBack={() => setView({ kind: "list" })}
          onSave={saveProvider}
        />
      </Suspense>
    );
  }

  const qoder = snapshot?.qoder;
  return (
    <div className="model-tab">
      <section className="settings-section qoder-card">
        <div className="provider-card-head">
          <div>
            <div className="settings-section-title qoder-title-row">
              Qoder
              {qoder ? (
                <>
                  <span className={`qoder-status-dot${qoder.configured ? " ok" : " off"}`} />
                  <span className="qoder-status-text">{qoder.configured ? t("已配置") : t("未配置")}</span>
                </>
              ) : null}
            </div>
            <div className="settings-row-hint">{t("国际版 Qoder 模型服务——使用 Personal Access Token 配置，凭据写入 pi 的 auth.json")}</div>
          </div>
          {qoder?.configured ? (
            <button type="button" className="btn" disabled={qoderRefreshing} onClick={() => void refreshQoderModels()}>
              {qoderRefreshing ? t("更新中…") : t("更新模型列表")}
            </button>
          ) : null}
        </div>
        {qoder?.configured ? (
          <div className="qoder-status">
            <div className="pv-muted-text">{t("可用模型")}: {qoder.models.length}</div>
          </div>
        ) : null}
        <div className="qoder-setup">
          <input
            type="password"
            value={patDirty || !qoder?.configured ? pat : "••••••••••••••••"}
            onFocus={() => {
              if (!patDirty && qoder?.configured) {
                setPat("");
                setPatDirty(true);
              }
            }}
            onChange={(event) => {
              setPat(event.target.value);
              setPatDirty(true);
            }}
            placeholder={qoder?.configured ? t("输入新 PAT 以更新凭据") : "Personal Access Token"}
            autoComplete="off"
            spellCheck={false}
          />
          <button type="button" className="btn btn-primary" disabled={!pat.trim() || qoderBusy} onClick={() => void setupQoder()}>
            {qoderBusy ? t("配置中…") : qoder?.configured ? t("更新凭据") : t("保存并获取模型")}
          </button>
        </div>
        {qoderMessage ? <div className={`pv-notice ${qoderMessage.kind}`}>{qoderMessage.text}</div> : null}
        {qoder && qoder.models.length > 0 ? <QoderModelsTable models={qoder.models} refreshing={qoderRefreshing} epoch={qoderEpoch} /> : qoder?.configured ? <div className="pv-muted-text qoder-empty-models">{t("已配置，但暂未探测到模型")}</div> : null}
      </section>

      <section className="settings-section">
        <div className="provider-card-head">
          <div>
            <div className="settings-section-title">{t("自定义供应商")}</div>
            <div className="settings-row-hint">{t("直接读写 pi 的 models.json/auth.json；未知字段原样保留")}</div>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => setView({ kind: "add" })}>+ {t("添加供应商")}</button>
        </div>

        {error ? <div className="pv-notice error">{error}</div> : null}
        {loading ? (
          <div className="state-block pv-loading"><div className="state-spinner" /><div className="state-title">{t("正在读取供应商…")}</div></div>
        ) : snapshot && snapshot.providers.length > 0 ? (
          <div className="provider-list">
            {snapshot.providers.map((provider) => (
              <div key={provider.name} className="provider-list-row">
                <div className="provider-list-main">
                  <div className="provider-name-line">
                    <strong className="pv-mono">{provider.name}</strong>
                    <span className={`provider-status-badge${provider.hasKey ? " ok" : ""}`}>{provider.hasKey ? t("密钥已配置") : t("无密钥")}</span>
                  </div>
                  <div className="provider-meta">
                    <span>{provider.baseUrl || t("未设置 Base URL")}</span>
                    <span>{provider.api || t("默认 API")}</span>
                    <span>{provider.models.length} {t("个模型")}</span>
                  </div>
                </div>
                <div className="provider-list-actions">
                  <button type="button" className="btn" onClick={() => setView({ kind: "edit", name: provider.name })}>{t("编辑")}</button>
                  {confirmDelete === provider.name ? (
                    <>
                      <button type="button" className="btn btn-danger" disabled={deleting} onClick={() => void deleteProvider(provider)}>{deleting ? t("删除中…") : t("确认删除")}</button>
                      <button type="button" className="btn btn-ghost" disabled={deleting} onClick={() => setConfirmDelete(null)}>{t("取消")}</button>
                    </>
                  ) : (
                    <button type="button" className="btn btn-danger-ghost" onClick={() => setConfirmDelete(provider.name)}>{t("删除")}</button>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="provider-empty">
            <div>{t("尚未配置自定义供应商")}</div>
            <button type="button" className="btn" onClick={() => setView({ kind: "add" })}>{t("添加第一个供应商")}</button>
          </div>
        )}
      </section>
    </div>
  );
}
