// ArsenalPage — the extensions center. Anatomy follows the approved demo:
// underline tabs → search/toolbar strip → per-domain surfaces. skills are the
// live inventory; mcp and bridges are designed surfaces awaiting their data
// channels — every state an operator can land in is drawn, none is a blank.
import { useEffect, useMemo, useState } from "react";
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

/* brand tiles carry identity, not decoration — hue recognition is how the
   operator finds a service at scan speed, so real brand colors stay confined
   to the small tile while the card body rides theme neutrals */
const BRIDGE_SERVICES = [
  { id: "wechat", name: "微信", initial: "微", hue: "#2aae67", blurb: "消息收发、文件传输、群自动化" },
  { id: "qq", name: "QQ", initial: "Q", hue: "#12b7f5", blurb: "机器人会话、群消息、通知推送" },
  { id: "telegram", name: "Telegram", initial: "T", hue: "#2a9ef4", blurb: "Bot API、频道、群组桥接" },
  { id: "feishu", name: "飞书", initial: "飞", hue: "#3370ff", blurb: "企业消息、多维表格、审批流" },
  { id: "dingtalk", name: "钉钉", initial: "钉", hue: "#1e88f5", blurb: "工作通知、群机器人、待办" },
  { id: "slack", name: "Slack", initial: "S", hue: "#4a154b", blurb: "频道消息、工作区自动化" },
];

export function ArsenalPage() {
  const [scan, setScan] = useState<ArsenalScan | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<ArsenalTab>("skills");
  const [query, setQuery] = useState("");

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

  const filteredSkills = useMemo(() => {
    if (!scan) return [];
    const q = query.trim().toLowerCase();
    if (!q) return scan.skills;
    return scan.skills.filter((s) =>
      s.name.toLowerCase().includes(q)
      || s.description.toLowerCase().includes(q)
      || (s.whenToUse ?? "").toLowerCase().includes(q),
    );
  }, [scan, query]);

  const stats = scan ? `${scan.skills.length} 技能 · ${scan.prompts.length} 提示词 · ${scan.packages.length} 扩展包` : "";

  return (
    <div className="page arsenal-page">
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
          {stats && <span className="page-meta">{stats}</span>}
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

      {scan && (
        <div className="arsenal-scroll">
          {/* toolbar strip — search rides every tab, its scope follows the domain */}
          <div className="arsenal-toolbar">
            <div className="arsenal-search">
              <MIcon name="search" size={14} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tab === "skills" ? "搜索技能名称、触发词或描述…" : tab === "mcp" ? "搜索服务器或工具…" : "搜索平台…"}
                spellCheck={false}
              />
            </div>
          </div>

          {tab === "skills" && (
            <div className="arsenal-cardlist">
              {filteredSkills.length === 0 && (
                <div className="arsenal-empty">{query ? `没有匹配「${query}」的技能` : "pi 的技能目录为空——技能是 agent 的战术手册。"}</div>
              )}
              {filteredSkills.map((skill) => (
                <div key={skill.dirName} className={`ext-card${skill.enabled ? "" : " is-disabled"}`}>
                  <div className="ext-card-head">
                    <span className="ext-card-name">{skill.name}</span>
                    {skill.builtin && <span className="ext-badge tone-builtin">内置</span>}
                    {!skill.enabled && <span className="ext-badge tone-off">已禁用</span>}
                    <span className="ext-card-size fleet-mono">{formatSize(skill.sizeBytes)}</span>
                  </div>
                  {skill.description && <div className="ext-card-desc">{skill.description}</div>}
                  {skill.whenToUse && (
                    <div className="ext-card-foot">
                      <span className="ext-when-label">何时启用</span>
                      <span className="ext-when-text">{skill.whenToUse}</span>
                    </div>
                  )}
                </div>
              ))}

              {scan.prompts.length > 0 && (
                <>
                  <h2 className="arsenal-section-title">提示词模板</h2>
                  {scan.prompts.map((prompt) => (
                    <div key={prompt.path} className="arsenal-row">
                      <span className="arsenal-row-name">{prompt.name}</span>
                      <span className="arsenal-row-meta fleet-mono">{formatSize(prompt.sizeBytes)}</span>
                    </div>
                  ))}
                </>
              )}
              {scan.packages.length > 0 && (
                <>
                  <h2 className="arsenal-section-title">扩展包</h2>
                  {scan.packages.map((spec) => (
                    <div key={spec} className="arsenal-row">
                      <span className="arsenal-row-name fleet-mono">{spec}</span>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}

          {tab === "mcp" && (
            <div className="arsenal-cardlist">
              <div className="ext-card mcp-sample" aria-hidden>
                <div className="ext-card-head">
                  <span className="mcp-status is-connected" />
                  <span className="ext-card-name">filesystem-workspace</span>
                  <span className="ext-badge tone-transport">stdio</span>
                  <span className="ext-card-size fleet-mono">11 工具 · 12ms</span>
                </div>
                <div className="ext-card-desc">提供沙箱工作区内的安全文件读写、目录树检索与正则内容搜索。</div>
                <div className="ext-card-foot">
                  <span className="ext-when-label">工具面</span>
                  <span className="ext-when-text fleet-mono">read_file · write_file · list_directory · search_files</span>
                </div>
                <span className="mcp-sample-tag">示意</span>
              </div>
              <div className="arsenal-roadmap">
                <div className="arsenal-roadmap-item">
                  <MIcon name="hub" size={15} />
                  <div>
                    <div className="arsenal-roadmap-title">连接管理</div>
                    <div className="arsenal-roadmap-blurb">stdio / SSE 服务器一览，命令与传输方式透明</div>
                  </div>
                </div>
                <div className="arsenal-roadmap-item">
                  <MIcon name="extension" size={15} />
                  <div>
                    <div className="arsenal-roadmap-title">工具面清单</div>
                    <div className="arsenal-roadmap-blurb">每台服务器暴露了哪些工具，一行一个</div>
                  </div>
                </div>
                <div className="arsenal-roadmap-item">
                  <MIcon name="speed" size={15} />
                  <div>
                    <div className="arsenal-roadmap-title">健康状态</div>
                    <div className="arsenal-roadmap-blurb">连接延迟与失败原因，不再靠猜</div>
                  </div>
                </div>
              </div>
              <div className="arsenal-hintbar">
                <MIcon name="smart_toy" size={14} />
                <span>现在就想接入 MCP？在任意会话里说「加个 MCP」——apix-mcp-author 技能会全程代办。</span>
              </div>
            </div>
          )}

          {tab === "bridges" && (
            <>
              <div className="arsenal-gateway">
                <div className="arsenal-gateway-left">
                  <span className="arsenal-gateway-icon"><MIcon name="hub" size={15} /></span>
                  <div>
                    <div className="arsenal-gateway-title">消息桥接网关排期中</div>
                    <div className="arsenal-gateway-blurb">在手机上也能指挥 agent 干活——IM 机器人直抵会话能力</div>
                  </div>
                </div>
                <span className="arsenal-gateway-pill"><span className="arsenal-pulse" />通道设计中</span>
              </div>
              <div className="arsenal-bridges">
                {BRIDGE_SERVICES.filter((s) => !query.trim() || s.name.toLowerCase().includes(query.trim().toLowerCase())).map((svc) => (
                  <div key={svc.id} className="ext-card arsenal-bridge">
                    <span className="arsenal-bridge-tile" style={{ background: svc.hue }} aria-hidden>{svc.initial}</span>
                    <div className="arsenal-bridge-body">
                      <div className="arsenal-bridge-name">{svc.name}</div>
                      <div className="arsenal-bridge-blurb">{svc.blurb}</div>
                    </div>
                    <span className="arsenal-bridge-chip"><span className="arsenal-pulse" />即将上线</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
