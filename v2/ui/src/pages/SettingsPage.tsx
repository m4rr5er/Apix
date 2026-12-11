// SettingsPage — the instrument panel's own controls. v2 settings are lean by
// design; every control here maps to a real persisted field, nothing decorative.
// State lives in atoms (shell-level) — the sidebar tree reads default_workspace_id
// for catch-all grouping, so the page never owns a private copy.
import { useEffect, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { loadSettingsAtom, projectsAtom, settingsAtom, updateSettingsAtom } from "../atoms";
import type { AppSettings } from "../bridge";

export function SettingsPage() {
  const settings = useAtomValue(settingsAtom);
  const projects = useAtomValue(projectsAtom);
  const loadSettings = useSetAtom(loadSettingsAtom);
  const updateSettings = useSetAtom(updateSettingsAtom);
  const [error, setError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);

  // Shell boot already loads settings; reload only if the atom is still empty
  // (direct page entry before shell effect settles).
  useEffect(() => {
    if (!settings) void loadSettings();
  }, [settings, loadSettings]);

  const update = async (patch: Partial<AppSettings>) => {
    try {
      await updateSettings(patch);
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1200);
    } catch (e) {
      setError(String(e));
    }
  };

  if (!settings) {
    return (
      <div className="page">
        <div className="state-block">
          <div className="state-spinner" />
          <div className="state-title">正在读取设置…</div>
        </div>
        {error && (
          <div className="state-block state-error">
            <div className="state-detail">{error}</div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="page">
      <header className="page-header">
        <h1 className="page-title">设置</h1>
        <div className="page-header-actions">
          <span className={`settings-saved fleet-mono${savedFlash ? " show" : ""}`}>已保存</span>
        </div>
      </header>

      <div className="settings-body">
        <section className="settings-section">
          <div className="settings-section-title">外观</div>
          <SettingRow label="主题" hint="黑白双主题——侧栏底栏的开关也可直接切换，切换时界面渐变过渡">
            <div className="settings-segmented">
              {["dark", "light"].map((t) => (
                <button key={t} className={`settings-seg${settings.theme === t ? " active" : ""}`} onClick={() => void update({ theme: t })}>
                  {t === "dark" ? "暗色" : "亮色"}
                </button>
              ))}
            </div>
          </SettingRow>
          <SettingRow label="字号" hint="拖动选择界面字号——小档更密、大档更舒展，全部页面联动">
            <div className="font-scale-slider">
              <input
                type="range"
                min={0}
                max={2}
                step={1}
                value={settings.font_scale === "small" ? 0 : settings.font_scale === "large" ? 2 : 1}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  void update({ font_scale: v === 0 ? "small" : v === 2 ? "large" : "medium" });
                }}
                aria-label="字号"
              />
              <div className="font-scale-marks">
                <span className={settings.font_scale === "small" ? "active" : ""}>小</span>
                <span className={!settings.font_scale || settings.font_scale === "medium" ? "active" : ""}>中</span>
                <span className={settings.font_scale === "large" ? "active" : ""}>大</span>
              </div>
            </div>
          </SettingRow>
        </section>

        <section className="settings-section">
          <div className="settings-section-title">工作区</div>
          <SettingRow label="默认工作区" hint="临时项目与不好分类的小项目的归宿——侧栏树中不属于任何工作区的会话归拢到这里，新建会话也默认落在这里">
            <select
              className="settings-select"
              value={settings.default_workspace_id}
              onChange={(e) => void update({ default_workspace_id: e.target.value })}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </SettingRow>
        </section>

        <section className="settings-section">
          <div className="settings-section-title">界面</div>
          <SettingRow
            label="数字员工模式"
            hint="开启：左侧是「数字员工」+ 活跃/消息/项目（群聊、私聊、全局记忆）。关闭：回到旧的「智能体 / 多智能体任务」界面。随时可切回，数据不丢。"
          >
            <div className="settings-segmented">
              {[
                [true, "开启"],
                [false, "关闭"],
              ].map(([v, label]) => (
                <button
                  key={String(v)}
                  className={`settings-seg${(settings.company_mode_enabled !== false) === v ? " active" : ""}`}
                  onClick={() => void update({ company_mode_enabled: v as boolean })}
                >
                  {label as string}
                </button>
              ))}
            </div>
          </SettingRow>
        </section>

        <section className="settings-section">
          <div className="settings-section-title">输入</div>
          <SettingRow label="发送快捷键" hint="Enter 发送或 Shift+Enter 发送">
            <div className="settings-segmented">
              {[
                ["enter-send", "Enter 发送"],
                ["shift-enter-send", "Shift+Enter 发送"],
              ].map(([v, label]) => (
                <button key={v} className={`settings-seg${settings.send_shortcut === v ? " active" : ""}`} onClick={() => void update({ send_shortcut: v })}>
                  {label}
                </button>
              ))}
            </div>
          </SettingRow>
        </section>

        <section className="settings-section">
          <div className="settings-section-title">运行时</div>
          <SettingRow label="会话空闲回收" hint="pi 进程空闲超过该时长自动休眠，会话文件可唤醒续聊">
            <div className="settings-number">
              <input
                type="number"
                className="settings-number-input fleet-mono"
                min={60}
                max={3600}
                step={60}
                value={settings.agent_idle_timeout_secs}
                onChange={(e) => void update({ agent_idle_timeout_secs: Math.max(60, Number(e.target.value) || 300) })}
              />
              <span className="settings-number-unit fleet-mono">秒</span>
            </div>
          </SettingRow>
        </section>

        <section className="settings-section">
          <div className="settings-section-title">关于</div>
          <div className="settings-about">
            <div className="settings-about-row">
              <span className="settings-about-label">Apix v2</span>
              <span className="fleet-mono settings-about-value">Tauri/Rust 重写</span>
            </div>
            <div className="settings-about-row">
              <span className="settings-about-label">迁移版本</span>
              <span className="fleet-mono settings-about-value">{settings.migration_version}</span>
            </div>
          </div>
        </section>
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
