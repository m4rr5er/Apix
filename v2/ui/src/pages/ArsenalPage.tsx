// ArsenalPage — the extensions center: what pi carries into battle, split by
// domain. skills are the rich inventory surface; mcp and external connections
// are designed roadmap surfaces — an honest placeholder beats a dead end.
import { useEffect, useState } from "react";
import { bridge, type ArsenalScan } from "../bridge";
import { MIcon } from "../components/MIcon";

type ArsenalTab = "skills" | "mcp" | "bridges";

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

const TABS: { id: ArsenalTab; label: string; icon: string }[] = [
  { id: "skills", label: "技能", icon: "extension" },
  { id: "mcp", label: "MCP", icon: "hub" },
  { id: "bridges", label: "外部连接", icon: "apps" },
];

/* the bridge roster — brand initials inside neutral tiles: disciplined
   restraint beats toy-brand color noise, and the coming chip carries the state */
const BRIDGE_SERVICES = [
  { id: "wechat", name: "微信", initial: "微", blurb: "消息收发、文件传输、群自动化" },
  { id: "qq", name: "QQ", initial: "Q", blurb: "机器人会话、群消息、通知推送" },
  { id: "telegram", name: "Telegram", initial: "T", blurb: "Bot API、频道、群组桥接" },
  { id: "feishu", name: "飞书", initial: "飞", blurb: "企业消息、多维表格、审批流" },
  { id: "dingtalk", name: "钉钉", initial: "钉", blurb: "工作通知、群机器人、待办" },
  { id: "slack", name: "Slack", initial: "S", blurb: "频道消息、工作区自动化" },
];

export function ArsenalPage() {
  const [scan, setScan] = useState<ArsenalScan | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<ArsenalTab>("skills");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const result = await bridge.arsenalScan();
        if (!cancelled) setScan(result);
      } catch (e) {
        if (!cancelled) setError(String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="page">
      <header className="page-header roster-header">
        <nav className="roster-tabs" aria-label="扩展中心分类">
          {TABS.map((t) => (
            <button
              key={t.id}
              className={`roster-tab arsenal-tab${tab === t.id ? " roster-tab-active" : ""}`}
              onClick={() => setTab(t.id)}
            >
              <MIcon name={t.icon} size={14} />
              {t.label}
            </button>
          ))}
        </nav>
        <div className="page-header-actions">
          {scan && tab === "skills" && (
            <span className="page-meta">
              {scan.skills.length} 技能 · {scan.prompts.length} 提示词 · {scan.packages.length} 扩展包
            </span>
          )}
        </div>
      </header>

      {loading && (
        <div className="state-block">
          <div className="state-spinner" />
          <div className="state-title">正在盘点军火库…</div>
        </div>
      )}
      {error && (
        <div className="state-block state-error">
          <div className="state-title">扫描失败</div>
          <div className="state-detail">{error}</div>
        </div>
      )}

      {scan && tab === "skills" && (
        <div className="arsenal-scroll">
          <section className="arsenal-section">
            {scan.skills.length === 0 && <div className="arsenal-empty">pi 的技能目录为空——技能是 agent 的战术手册。</div>}
            <div className="arsenal-skills">
              {scan.skills.map((skill) => (
                <div key={skill.dirName} className={`arsenal-skill${skill.enabled ? "" : " is-disabled"}`}>
                  <div className="arsenal-skill-head">
                    <span className="arsenal-skill-glyph"><MIcon name="extension" size={13} /></span>
                    <span className="arsenal-skill-name">{skill.name}</span>
                    {!skill.enabled && <span className="fleet-chip tone-blocked">已禁用</span>}
                    {skill.builtin && <span className="fleet-chip tone-ok">内置</span>}
                    <span className="arsenal-skill-size fleet-mono">{formatSize(skill.sizeBytes)}</span>
                  </div>
                  {skill.description && <div className="arsenal-skill-desc">{skill.description}</div>}
                  {skill.whenToUse && (
                    <div className="arsenal-skill-when">
                      <span className="arsenal-when-label">何时启用</span>
                      {skill.whenToUse}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>

          {scan.prompts.length > 0 && (
            <section className="arsenal-section">
              <h2 className="arsenal-section-title">提示词模板</h2>
              {scan.prompts.map((prompt) => (
                <div key={prompt.path} className="arsenal-row">
                  <span className="arsenal-row-name">{prompt.name}</span>
                  <span className="arsenal-row-meta fleet-mono">{formatSize(prompt.sizeBytes)}</span>
                </div>
              ))}
            </section>
          )}

          {scan.packages.length > 0 && (
            <section className="arsenal-section">
              <h2 className="arsenal-section-title">扩展包</h2>
              {scan.packages.map((spec) => (
                <div key={spec} className="arsenal-row">
                  <span className="arsenal-row-name fleet-mono">{spec}</span>
                </div>
              ))}
            </section>
          )}
        </div>
      )}

      {scan && tab === "mcp" && (
        <div className="arsenal-scroll">
          <div className="arsenal-forge-empty">
            <span className="arsenal-forge-empty-icon"><MIcon name="hub" size={22} /></span>
            <div className="arsenal-forge-empty-title">MCP 服务器管理即将上线</div>
            <div className="arsenal-forge-empty-detail">
              这里将列出 pi 已连接的 MCP 服务器——传输方式、工具面、健康状态一目了然。
              <br />
              现在想让 agent 接入 MCP，直接在会话里说「加个 MCP」，apix-mcp-author 技能会全程代办。
            </div>
          </div>
        </div>
      )}

      {scan && tab === "bridges" && (
        <div className="arsenal-scroll">
          <div className="arsenal-bridges-intro">
            把会话能力接到日常通讯工具——在手机上也能指挥 agent 干活。以下通道正在排期，先睹为快：
          </div>
          <div className="arsenal-bridges">
            {BRIDGE_SERVICES.map((svc) => (
              <div key={svc.id} className="arsenal-bridge">
                <span className="arsenal-bridge-tile" aria-hidden>{svc.initial}</span>
                <div className="arsenal-bridge-body">
                  <div className="arsenal-bridge-name">{svc.name}</div>
                  <div className="arsenal-bridge-blurb">{svc.blurb}</div>
                </div>
                <span className="arsenal-bridge-chip">即将上线</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
