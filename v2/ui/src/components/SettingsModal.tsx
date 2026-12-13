// SettingsModal — settings as a dialog, not a page (v1 parity). Left tab nav
// + right content; every control maps to a real persisted field, nothing
// decorative. i18n: strings flow through useT() — zh authored, en overlaid.
import { useEffect, useRef, useState } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { loadSettingsAtom, projectsAtom, settingsAtom, settingsOpenAtom, toastAtom, updateSettingsAtom } from "../atoms";
import type { AppSettings } from "../bridge";
import { useT } from "../i18n";
import { ModelTab } from "./settings/ModelTab";
import { NotebookLocation } from "./settings/NotebookLocation";
import { configureDrafts, draftPolicyAtom } from "./DraftRecovery";
import { ArchiveTab } from "./settings/ArchiveTab";

type TabId = "notebook" | "general" | "appearance" | "models" | "shortcuts" | "runtime" | "archive" | "about";

const TAB_KEYS: { id: TabId; label: string }[] = [
  { id: "general", label: "通用" },
  { id: "appearance", label: "外观" },
  { id: "notebook", label: "笔记本" },
  { id: "models", label: "模型" },
  { id: "shortcuts", label: "快捷键" },
  { id: "runtime", label: "运行时" },
  { id: "archive", label: "归档" },
  { id: "about", label: "关于" },
];

const LAST_TAB_KEY = "apix-settings-last-tab";

function loadLastTab(): TabId {
  try {
    const raw = localStorage.getItem(LAST_TAB_KEY);
    if (raw && TAB_KEYS.some((t) => t.id === raw)) return raw as TabId;
  } catch {
    /* storage blocked — default */
  }
  return "general";
}

export function SettingsModal() {
  const [open, setOpen] = useAtom(settingsOpenAtom);
  const settings = useAtomValue(settingsAtom);
  const projects = useAtomValue(projectsAtom);
  const loadSettings = useSetAtom(loadSettingsAtom);
  const updateSettings = useSetAtom(updateSettingsAtom);
  const [tab, setTab] = useState<TabId>(loadLastTab);
  const [error, setError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  const setToast = useSetAtom(toastAtom);
  const dirtyRef = useRef(false);
  const t = useT();
  const draftPolicy = useAtomValue(draftPolicyAtom);
  const [savingDrafts, setSavingDrafts] = useState(false);
  async function updateDraftPolicy(value:boolean){
    if(savingDrafts || !draftPolicy || draftPolicy.enabled===value)return;
    if(!value && !window.confirm(t("确认清除本机已保存的全部草稿？")))return;
    setSavingDrafts(true);
    try { await configureDrafts(value);dirtyRef.current=true; }
    catch {setError(t("草稿保存失败，请检查本地存储。"))}
    finally {setSavingDrafts(false)}
  }

  // Settings write through live on every control change; closing the modal after
  // any change earns the user a confirmation that nothing was lost in transit.
  const close = () => {
    if (dirtyRef.current) {
      setToast(t("设置更新已保存"));
      dirtyRef.current = false;
    }
    setOpen(false);
  };

  useEffect(() => {
    if (open && !settings) void loadSettings();
  }, [open, settings, loadSettings]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open) return null;

  const pickTab = (id: TabId) => {
    setTab(id);
    try {
      localStorage.setItem(LAST_TAB_KEY, id);
    } catch {
      /* non-fatal */
    }
  };

  const update = async (patch: Partial<AppSettings>) => {
    try {
      await updateSettings(patch);
      dirtyRef.current = true;
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1200);
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="sm-overlay" onClick={close}>
      <div className="sm-panel" onClick={(e) => e.stopPropagation()}>
        <nav className="sm-nav">
          <div className="sm-nav-title">{t("设置")}</div>
          {TAB_KEYS.map((tk) => (
            <button key={tk.id} className={`sm-nav-item${tab === tk.id ? " active" : ""}`} onClick={() => pickTab(tk.id)}>
              {t(tk.label)}
            </button>
          ))}
          <div className="sm-nav-spacer" />
          <span className={`settings-saved num-mono${savedFlash ? " show" : ""}`}>{t("已保存")}</span>
        </nav>
        <div className="sm-content">
          {!settings ? (
            <div className="state-block">
              <div className="state-spinner" />
              <div className="state-title">{t("正在读取设置…")}</div>
            </div>
          ) : (
            <>
              {error && <div className="state-detail">{error}</div>}

              {tab === "general" ? (
                <>
                  <section className="settings-section">
                    <div className="settings-section-title">{t("系统")}</div>
                    <SettingRow label={t("关闭按钮行为")} hint={t("退出直接关闭应用；最小化到托盘则隐藏窗口，会话任务在后台继续运行——托盘图标可唤回")}>
                      <div className="settings-segmented">
                        {[
                          ["quit", t("退出")],
                          ["tray", t("最小化到托盘")],
                        ].map(([v, label]) => (
                          <button key={v} className={`settings-seg${settings.close_behavior === v ? " active" : ""}`} onClick={() => void update({ close_behavior: v })}>
                            {label}
                          </button>
                        ))}
                      </div>
                    </SettingRow>
                    <SettingRow label={t("在本机恢复草稿")} hint={t("保存已建立会话的文字、图片和粘贴内容。仅在本机存储，不自动发送。关闭会清除已保存的草稿。")}>
                      <div className="settings-segmented">{[true,false].map(value=><button key={String(value)} type="button" className={"settings-seg"+(draftPolicy?.enabled===value?" active":"")} aria-pressed={draftPolicy?.enabled===value} disabled={savingDrafts||!draftPolicy} onClick={()=>void updateDraftPolicy(value)}>{t(value?"开":"关")}</button>)}</div>
                    </SettingRow>
                    <SettingRow label={t("开机自启动")} hint={t("登录系统时自动启动 Apix——agent 宿主类应用适合常驻")}>
                      <div className="settings-segmented">
                        {[
                          [true, t("开")],
                          [false, t("关")],
                        ].map(([v, label]) => (
                          <button key={String(v)} className={`settings-seg${settings.autostart === v ? " active" : ""}`} onClick={() => void update({ autostart: v as boolean })}>
                            {label}
                          </button>
                        ))}
                      </div>
                    </SettingRow>
                    <SettingRow label={t("语言")} hint={t("界面语言——切换后立即生效")}>
                      <div className="settings-segmented">
                        {[
                          ["zh", "简体中文"],
                          ["en", "English"],
                        ].map(([v, label]) => (
                          <button key={v} className={`settings-seg${(settings.language || "zh") === v ? " active" : ""}`} onClick={() => void update({ language: v })}>
                            {label}
                          </button>
                        ))}
                      </div>
                    </SettingRow>
                  </section>
                  <section className="settings-section">
                    <div className="settings-section-title">{t("工作区")}</div>
                    <SettingRow label={t("默认工作区")} hint={t("临时项目与不好分类的小项目的归宿——侧栏树中不属于任何工作区的会话归拢到这里，新建会话也默认落在这里")}>
                      <select className="settings-select" value={settings.default_workspace_id} onChange={(e) => void update({ default_workspace_id: e.target.value })}>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </SettingRow>
                  </section>
                  <section className="settings-section">
                    <div className="settings-section-title">{t("AI 行为")}</div>
                    <SettingRow label={t("严格任务边界")} hint={t("AI 不多做也不少做——不擅自重构优化顺手清理，不半途而废谎报完成。开放式创作场景可关闭——对新发起的会话生效")}>
                      <div className="settings-segmented">
                        {[
                          [true, t("开")],
                          [false, t("关")],
                        ].map(([v, label]) => (
                          <button key={String(v)} className={`settings-seg${settings.boundary_constraint === v ? " active" : ""}`} onClick={() => void update({ boundary_constraint: v as boolean })}>
                            {label}
                          </button>
                        ))}
                      </div>
                    </SettingRow>
                  </section>
                </>
              ) : null}

              {tab === "appearance" ? (
                <section className="settings-section">
                  <div className="settings-section-title">{t("外观")}</div>
                  <SettingRow label={t("主题")} hint={t("黑白双主题——侧栏底栏的开关也可直接切换，切换时界面渐变过渡")}>
                    <div className="settings-segmented">
                      {[
                        ["dark", t("深色")],
                        ["light", t("浅色")],
                      ].map(([v, label]) => (
                        <button key={v} className={`settings-seg${settings.theme === v ? " active" : ""}`} onClick={() => void update({ theme: v })}>
                          {label}
                        </button>
                      ))}
                    </div>
                  </SettingRow>
                  <SettingRow label={t("字号")} hint={t("拖动选择界面字号——小档更密、大档更舒展，全部页面联动")}>
                    <div className="font-scale-slider">
                      {(() => {
                        const pos = settings.font_scale === "small" ? 0 : settings.font_scale === "large" ? 2 : 1;
                        const applyPos = (v: number) => void update({ font_scale: v === 0 ? "small" : v === 2 ? "large" : "medium" });
                        return (
                          <>
                            <input
                              type="range"
                              min={0}
                              max={2}
                              step={1}
                              value={pos}
                              style={{ "--fill": `${(pos / 2) * 100}%` } as React.CSSProperties}
                              onChange={(e) => applyPos(Number(e.target.value))}
                              aria-label={t("字号")}
                            />
                            <div className="font-scale-marks">
                              {[t("小"), t("中"), t("大")].map((label, i) => (
                                <span key={label} className={pos === i || (i === 1 && !settings.font_scale) ? "active" : ""} onClick={() => applyPos(i)}>
                                  {label}
                                </span>
                              ))}
                            </div>
                          </>
                        );
                      })()}
                    </div>
                  </SettingRow>
                </section>
              ) : null}

              {tab === "notebook" && <NotebookLocation />}
              {tab === "models" ? <ModelTab /> : null}

              {tab === "shortcuts" ? (
                <section className="settings-section">
                  <div className="settings-section-title">{t("输入")}</div>
                  <div className="settings-row-label" style={{ marginBottom: 8 }}>{t("发送快捷键")}</div>
                  <div className="shortcut-cards">
                    {(
                      [
                        { value: "enter-send", sendKeys: ["Enter"], newlineKeys: ["Shift", "Enter"] },
                        { value: "shift-enter-send", sendKeys: ["Shift", "Enter"], newlineKeys: ["Enter"] },
                      ] as const
                    ).map((card) => (
                      <button
                        key={card.value}
                        type="button"
                        className={`shortcut-card${settings.send_shortcut === card.value ? " active" : ""}`}
                        onClick={() => void update({ send_shortcut: card.value })}
                      >
                        <span className="shortcut-card-row">
                          <span className="shortcut-keys">
                            {card.sendKeys.map((k, i) => (
                              <span key={k} className="shortcut-keys-group">
                                {i > 0 && <span className="shortcut-plus">+</span>}
                                <kbd className="keycap">{k}</kbd>
                              </span>
                            ))}
                          </span>
                          <span className="shortcut-action">{t("发送")}</span>
                        </span>
                        <span className="shortcut-card-row">
                          <span className="shortcut-keys">
                            {card.newlineKeys.map((k, i) => (
                              <span key={k} className="shortcut-keys-group">
                                {i > 0 && <span className="shortcut-plus">+</span>}
                                <kbd className="keycap">{k}</kbd>
                              </span>
                            ))}
                          </span>
                          <span className="shortcut-action">{t("换行")}</span>
                        </span>
                        <span className="shortcut-card-check" aria-hidden>{settings.send_shortcut === card.value ? "●" : "○"}</span>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              {tab === "runtime" ? (
                <section className="settings-section">
                  <div className="settings-section-title">{t("运行时")}</div>
                  <SettingRow label={t("会话空闲回收")} hint={t("pi 进程空闲超过该时长自动休眠，会话文件可唤醒续聊")}>
                    <div className="settings-number">
                      <input
                        type="number"
                        className="settings-number-input num-mono"
                        min={60}
                        max={3600}
                        step={60}
                        value={settings.agent_idle_timeout_secs}
                        onChange={(e) => void update({ agent_idle_timeout_secs: Math.max(60, Number(e.target.value) || 300) })}
                      />
                      <span className="settings-number-unit num-mono">{t("秒")}</span>
                    </div>
                  </SettingRow>
                </section>
              ) : null}

              {tab === "archive" ? <ArchiveTab /> : null}

              {tab === "about" ? (
                <section className="settings-section">
                  <div className="settings-section-title">{t("关于")}</div>
                  <div className="settings-about">
                    <div className="settings-about-row">
                      <span className="settings-about-label">Apix v2</span>
                      <span className="num-mono settings-about-value">{t("Tauri/Rust 重写")}</span>
                    </div>
                    <div className="settings-about-row">
                      <span className="settings-about-label">{t("迁移版本")}</span>
                      <span className="num-mono settings-about-value">{settings.migration_version}</span>
                    </div>
                  </div>
                </section>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function SettingRow({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <div className="settings-row-label">{label}</div>
        {hint && <div className="settings-row-hint">{hint}</div>}
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  );
}
