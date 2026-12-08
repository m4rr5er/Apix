// ArsenalPage — extensions center. Layout is a 1:1 port of the approved demo
// (frontend_demo.html): same element order, same pixel metrics, same states.
// Only two things changed — the typeface rides Apix tokens and the light
// grays are mapped onto the dark elevation ladder. skills are live data;
// mcp and connections are drawn surfaces whose data channels land later.
import { useEffect, useMemo, useState } from "react";
import { bridge, type ArsenalScan } from "../bridge";
import { MIcon } from "../components/MIcon";

type ArsenalTab = "skills" | "mcp" | "connections";

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

const TABS: { id: ArsenalTab; label: string; icon: string }[] = [
  { id: "skills", label: "技能", icon: "extension" },
  { id: "mcp", label: "MCP", icon: "hub" },
  { id: "connections", label: "外部连接", icon: "apps" },
];

const PLACEHOLDERS: Record<ArsenalTab, string> = {
  skills: "搜索技能名称、触发词或描述...",
  mcp: "搜索 MCP 服务名称、命令或工具...",
  connections: "搜索外部渠道（如：微信、飞书、Telegram）...",
};

type McpStatus = "connected" | "disconnected" | "error";

/* demo's server roster — kept verbatim so the surface reads exactly like the
   approved design; the stats line marks it as 示例 until the mcp channel lands */
const MCP_SAMPLES: {
  id: string;
  name: string;
  transport: string;
  command: string;
  status: McpStatus;
  toolsCount: number;
  latency: string;
  description: string;
  tools: string[];
}[] = [
  {
    id: "mcp-1",
    name: "filesystem-workspace",
    transport: "stdio",
    command: "npx -y @modelcontextprotocol/server-filesystem /workspace",
    status: "connected",
    toolsCount: 11,
    latency: "12ms",
    description: "提供沙箱工作区内的安全文件读写、目录树检索、正则内容搜索与文件移动能力。",
    tools: ["read_file", "write_file", "edit_file", "list_directory", "search_files"],
  },
  {
    id: "mcp-2",
    name: "github-enterprise",
    transport: "stdio",
    command: "npx -y @modelcontextprotocol/server-github",
    status: "connected",
    toolsCount: 18,
    latency: "145ms",
    description: "连接 GitHub API，支持检索仓库代码、创建 Pull Request、审查 Issue 评论及触发 Actions 工作流。",
    tools: ["create_pull_request", "get_issue", "push_files", "search_code"],
  },
  {
    id: "mcp-3",
    name: "postgres-readonly-db",
    transport: "sse",
    command: "http://10.0.12.8:8090/sse",
    status: "disconnected",
    toolsCount: 4,
    latency: "-",
    description: "只读连接测试环境 PostgreSQL 数据库，允许智能体查询表结构 Schema 并执行只读 SQL 诊断。",
    tools: ["query", "list_tables", "describe_table"],
  },
  {
    id: "mcp-4",
    name: "puppeteer-browser",
    transport: "stdio",
    command: "npx -y @modelcontextprotocol/server-puppeteer",
    status: "error",
    toolsCount: 7,
    latency: "Err",
    description: "无头浏览器自动化工具，支持页面截图、DOM 元素抓取及前端 E2E 交互验证（当前缺少 Chromium 依赖）。",
    tools: ["puppeteer_navigate", "puppeteer_screenshot", "puppeteer_click"],
  },
];

const MCP_STATUS: Record<McpStatus, { tone: string; label: string }> = {
  connected: { tone: "is-ok", label: "已连接" },
  disconnected: { tone: "is-idle", label: "未连接" },
  error: { tone: "is-err", label: "连接异常" },
};

/* brand marks keep their real geometry — identity at scan speed; only the
   tile tint is retuned for the dark surface */
const CHANNELS = [
  {
    id: "feishu",
    name: "飞书 (Feishu / Lark)",
    category: "企业协作",
    hue: "#3370ff",
    connected: true,
    account: "研发效能助手 Bot",
    description: "支持飞书群聊 @机器人 触发多智能体任务、审批卡片交互及文档自动同步。",
    path: "M3.5 4.5L13.2 2.2c.6-.1 1.1.3 1.1.9v5.4l5.4 3.2c.5.3.6 1 .1 1.4l-8.6 8.3c-.5.5-1.3.2-1.4-.5l-.8-5.6-5.5-3.4c-.5-.3-.5-1.1 0-1.4l5-3.1V5.4c0-.5-.4-.9-1-.9z",
  },
  {
    id: "wechat",
    name: "微信 / 企业微信",
    category: "即时通讯",
    hue: "#07c160",
    connected: true,
    account: "APIX 个人助手 (WeChat)",
    description: "通过企业微信应用或微信个人号协议桥接，随时随地在手机端下发代码修改与巡检指令。",
    path: "M8.5 4C4.9 4 2 6.4 2 9.4c0 1.7.9 3.2 2.4 4.2l-.6 1.9 2.2-1.1c.8.2 1.6.4 2.5.4.3 0 .6 0 .9-.1-.2-.6-.3-1.2-.3-1.8 0-3.1 2.9-5.6 6.5-5.6.4 0 .8 0 1.2.1C16.1 5.4 12.6 4 8.5 4zm7.1 4.6c-3 0-5.4 2.1-5.4 4.6s2.4 4.6 5.4 4.6c.7 0 1.4-.1 2-.3l1.8.9-.5-1.6c1.2-.9 1.9-2.1 1.9-3.6 0-2.5-2.4-4.6-5.2-4.6z",
  },
  {
    id: "telegram",
    name: "Telegram Bot",
    category: "海外通讯",
    hue: "#229ed9",
    connected: false,
    account: "",
    description: "接入 Telegram Bot API，支持私聊、群组 Topic 分流、流式打字机输出以及文件附件互传。",
    path: "M20.665 3.717l-17.73 6.837c-1.21.486-1.203 1.161-.222 1.462l4.552 1.42 10.532-6.645c.498-.303.953-.14.579.192l-8.533 7.701h-.002l.002.001-.314 4.692c.46 0 .663-.211.921-.46l2.211-2.15 4.599 3.397c.848.467 1.457.227 1.668-.785l3.019-14.228c.309-1.239-.473-1.8-1.282-1.434z",
  },
  {
    id: "qq",
    name: "QQ 机器人 / OneBot",
    category: "即时通讯",
    hue: "#12b7f5",
    connected: false,
    account: "",
    description: "兼容 QQ 官方开放平台及 OneBot v11 协议标准，支持频道消息、群聊指令响应与富文本卡片。",
    path: "M12 2C7.8 2 5 5.1 5 9.3c0 1.4.3 2.7.8 3.8-.9 1.1-1.5 2.4-1.5 3.4 0 .9.6 1.3 1.3.9.5-.3 1.1-.8 1.6-1.4 1.3 1 3 1.6 4.8 1.6s3.5-.6 4.8-1.6c.5.6 1.1 1.1 1.6 1.4.7.4 1.3 0 1.3-.9 0-1-.6-2.3-1.5-3.4.5-1.1.8-2.4.8-3.8C19 5.1 16.2 2 12 2z",
  },
  {
    id: "dingtalk",
    name: "钉钉 (DingTalk)",
    category: "企业协作",
    hue: "#1e88f5",
    connected: false,
    account: "",
    description: "使用钉钉 Stream 模式免公网 IP 接入内部群机器人，支持代码构建通知与互动式任务派发。",
    path: "M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm4.8 8.3l-2.3 5.4h1.7l-3.7 4.8.9-3.6H11l1.6-4.1-3.4 1.1 1.7-5.6 6.6-1.5-.7 3.5z",
  },
  {
    id: "discord",
    name: "Discord Bot",
    category: "开发者社区",
    hue: "#5865f2",
    connected: false,
    account: "",
    description: "接入 Discord 服务器频道与 Thread 子区，适合开源团队协作调试与自动化 Issue 处理。",
    path: "M19.27 5.33C17.94 4.71 16.5 4.26 15 4a.09.09 0 0 0-.07.03c-.18.33-.39.76-.53 1.09a16.09 16.09 0 0 0-4.8 0c-.14-.34-.35-.76-.54-1.09-.01-.02-.04-.03-.07-.03-1.5.26-2.93.71-4.27 1.33-.01 0-.02.01-.03.02-2.72 4.07-3.47 8.03-3.1 11.95 0 .02.01.04.03.05 1.8 1.32 3.53 2.12 5.24 2.65.03.01.06 0 .07-.02.4-.55.76-1.13 1.07-1.74.02-.04 0-.08-.04-.09-.57-.22-1.11-.48-1.64-.78-.04-.02-.04-.08-.01-.11.11-.08.22-.17.33-.25.02-.02.05-.02.07-.01 3.44 1.57 7.15 1.57 10.55 0 .02-.01.05-.01.07.01.11.09.22.17.33.26.04.03.04.09-.01.11-.52.31-1.07.56-1.64.78-.04.01-.05.06-.04.09.32.61.68 1.19 1.07 1.74.03.02.06.03.09.02 1.72-.53 3.45-1.33 5.25-2.65.02-.01.03-.03.03-.05.44-4.53-.73-8.46-3.1-11.95-.01-.01-.02-.02-.04-.02z",
  },
];

export function ArsenalPage() {
  const [scan, setScan] = useState<ArsenalScan | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<ArsenalTab>("skills");
  const [query, setQuery] = useState("");
  const [skillFilter, setSkillFilter] = useState<"all" | "builtin" | "mine">("all");
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const [modal, setModal] = useState<{ title: string; body: string } | null>(null);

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

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2200);
    return () => window.clearTimeout(t);
  }, [toast]);

  const notify = (text: string) => setToast({ id: Date.now(), text });

  const q = query.trim().toLowerCase();

  const skills = useMemo(() => {
    if (!scan) return [];
    const matched = q
      ? scan.skills.filter((s) =>
        s.name.toLowerCase().includes(q)
        || s.description.toLowerCase().includes(q)
        || (s.whenToUse ?? "").toLowerCase().includes(q),
      )
      : scan.skills;
    // product skills lead (they are the inventory's baseline), operator skills
    // follow; within each band alphabetical keeps re-scans from shuffling rows
    return [...matched].sort(
      (a, b) => Number(b.builtin) - Number(a.builtin) || a.dirName.localeCompare(b.dirName),
    );
  }, [scan, q]);

  const builtinSkills = useMemo(() => skills.filter((s) => s.builtin), [skills]);
  const mineSkills = useMemo(() => skills.filter((s) => !s.builtin), [skills]);
  const skillGroups = useMemo(() => {
    const groups: { key: string; label: string; items: typeof skills }[] = [];
    if (skillFilter !== "mine" && builtinSkills.length) {
      groups.push({ key: "builtin", label: `内置技能 · ${builtinSkills.length}`, items: builtinSkills });
    }
    if (skillFilter !== "builtin" && mineSkills.length) {
      groups.push({ key: "mine", label: `我的技能 · ${mineSkills.length}`, items: mineSkills });
    }
    return groups;
  }, [skillFilter, builtinSkills, mineSkills]);

  const mcps = useMemo(
    () => (q
      ? MCP_SAMPLES.filter((m) => m.name.includes(q) || m.command.includes(q) || m.description.toLowerCase().includes(q))
      : MCP_SAMPLES),
    [q],
  );

  const channels = useMemo(
    () => (q
      ? CHANNELS.filter((c) => c.name.toLowerCase().includes(q) || c.category.includes(q) || c.description.toLowerCase().includes(q))
      : CHANNELS),
    [q],
  );

  const stats = (() => {
    if (tab === "skills") {
      if (!scan) return "";
      const on = scan.skills.filter((s) => s.enabled).length;
      return `${scan.skills.length} 技能 · ${on} 已启用 · ${scan.packages.length} 扩展包`;
    }
    if (tab === "mcp") {
      const linked = MCP_SAMPLES.filter((m) => m.status === "connected").length;
      const tools = MCP_SAMPLES.reduce((acc, m) => acc + (m.status === "connected" ? m.toolsCount : 0), 0);
      return `${MCP_SAMPLES.length} 服务 · ${linked} 已连接 · ${tools} 可用工具 · 示例`;
    }
    const linked = CHANNELS.filter((c) => c.connected).length;
    return `${CHANNELS.length} 支持渠道 · ${linked} 已接入 · 示例`;
  })();

  const comingSoon = (title: string, body: string) => setModal({ title, body });

  return (
    <div className="x-page">
      <header className="x-head">
        <nav className="x-tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              className={`x-tab${tab === t.id ? " is-active" : ""}`}
              onClick={() => {
                setTab(t.id);
                setQuery("");
              }}
            >
              <MIcon name={t.icon} size={16} />
              <span>{t.label}</span>
              {tab === t.id && <span className="x-tab-underline" />}
            </button>
          ))}
        </nav>
        <span className="x-stats">{stats}</span>
      </header>

      <main className="x-main">
        <div className="x-inner">
          <div className="x-toolbar">
            <div className="x-search">
              <MIcon name="search" size={16} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={PLACEHOLDERS[tab]}
                spellCheck={false}
              />
            </div>

            <div className="x-actions">
              {tab === "skills" && (
                <>
                  <button
                    className="x-btn"
                    onClick={() => comingSoon("导入本地技能", "从本地文件夹或 .skill 压缩包解析 SKILL.md 并安装——导入通道尚未接线，本轮只还原界面结构。")}
                  >
                    <MIcon name="folder_open" size={14} />
                    <span>导入本地技能</span>
                  </button>
                  <button
                    className="x-btn x-btn-primary"
                    onClick={() => comingSoon("新建技能", "手写一份 SKILL.md 并落进技能目录——创建通道尚未接线，本轮只还原界面结构。")}
                  >
                    <MIcon name="add" size={14} />
                    <span>新建技能</span>
                  </button>
                </>
              )}
              {tab === "mcp" && (
                <>
                  <button className="x-btn" onClick={() => notify("MCP 数据通道尚未接线——示例服务器不会真的重连")}>
                    <MIcon name="history" size={14} />
                    <span>重连全部</span>
                  </button>
                  <button
                    className="x-btn x-btn-primary"
                    onClick={() => comingSoon("添加 MCP Server", "配置 stdio 命令或 SSE 地址并写入 ~/.pi/agent/mcp.json——配置通道尚未接线，本轮只还原界面结构。")}
                  >
                    <MIcon name="add" size={14} />
                    <span>添加 MCP Server</span>
                  </button>
                </>
              )}
              {tab === "connections" && (
                <button className="x-btn" onClick={() => notify("已复制全局 Webhook 回调地址到剪贴板")}>
                  <MIcon name="content_copy" size={14} />
                  <span>复制回调 URL</span>
                </button>
              )}
            </div>
          </div>

          {loading && tab === "skills" && <div className="x-empty"><div className="x-empty-title">正在盘点技能…</div></div>}
          {error && tab === "skills" && (
            <div className="x-empty"><div className="x-empty-title">扫描失败</div><div className="x-empty-blurb">{error}</div></div>
          )}

          {tab === "skills" && !loading && !error && (
            <>
              <div className="x-filter" role="group" aria-label="技能来源过滤">
                {([
                  ["all", "全部", skills.length],
                  ["builtin", "内置", builtinSkills.length],
                  ["mine", "我的", mineSkills.length],
                ] as const).map(([id, label, count]) => (
                  <button
                    key={id}
                    className={`x-filter-btn${skillFilter === id ? " is-active" : ""}`}
                    onClick={() => setSkillFilter(id)}
                  >
                    {label}
                    <span className="x-filter-count">{count}</span>
                  </button>
                ))}
              </div>
              <section className="x-list">
                {skills.length === 0 && (
                  <div className="x-empty">
                    <div className="x-empty-title">未找到匹配的技能</div>
                    <div className="x-empty-blurb">你可以尝试更换搜索关键词，或点击右上角创建一个新的 SKILL.md</div>
                  </div>
                )}
                {skillGroups.map((group) => (
                  <div key={group.key} className="x-group-block">
                    {skillFilter === "all" && <div className="x-group">{group.label}</div>}
                    {group.items.map((skill) => (
                      <div key={skill.dirName} className={`x-card${skill.enabled ? "" : " is-off"}`}>
                        <div className="x-skill-head">
                          <div className="x-skill-left">
                            <div className="x-tile-24"><MIcon name="extension" size={14} /></div>
                            <span className="x-skill-name">{skill.name}</span>
                            {skill.builtin && <span className="x-badge is-builtin">内置</span>}
                          </div>
                          <div className="x-skill-right">
                            <button className="x-src-btn" onClick={() => notify(`查看源码通道尚未接线：${skill.name}`)}>
                              <MIcon name="article" size={14} />
                              <span>源码</span>
                            </button>
                            <span className="x-size">{formatSize(skill.sizeBytes)}</span>
                            {/* product skills are infrastructure — no switch: turning
                                one off breaks the internal features that depend on it */}
                            {!skill.builtin && (
                              <button
                                role="switch"
                                aria-checked={skill.enabled}
                                className={`x-switch${skill.enabled ? " is-on" : ""}`}
                                onClick={() => notify(`启停开关尚未接线：${skill.name}`)}
                              >
                                <span className="x-switch-knob" />
                              </button>
                            )}
                          </div>
                        </div>
                        <p className="x-skill-desc">{skill.description || skill.whenToUse || "（这份技能没有描述）"}</p>
                      </div>
                    ))}
                  </div>
                ))}
              </section>
            </>
          )}

          {tab === "mcp" && (
            <section className="x-list x-list-mcp">
              {mcps.length === 0 && (
                <div className="x-empty">
                  <div className="x-empty-title">未找到匹配的 MCP 服务</div>
                  <div className="x-empty-blurb">点击右上角「添加 MCP Server」配置 stdio 或 SSE 协议服务</div>
                </div>
              )}
              {mcps.map((mcp) => {
                const st = MCP_STATUS[mcp.status];
                return (
                  <div key={mcp.id} className="x-card">
                    <div className="x-mcp-head">
                      <div className="x-mcp-ident">
                        <div className="x-tile-28"><MIcon name="hub" size={16} /></div>
                        <div className="x-mcp-name-row">
                          <span className="x-mcp-name">{mcp.name}</span>
                          <span className="x-transport">{mcp.transport}</span>
                          <span className={`x-status ${st.tone}`}>
                            <span className="x-dot" />
                            {st.label}
                          </span>
                        </div>
                      </div>
                      <div className="x-mcp-meta">
                        <span className="x-mcp-meta-text">{mcp.toolsCount} 个工具 · 延迟 {mcp.latency}</span>
                        <button className="x-mcp-toggle" onClick={() => notify("MCP 连接通道尚未接线")}>
                          {mcp.status === "connected" ? "断开" : "连接"}
                        </button>
                        <button className="x-icon-btn" title="配置参数" onClick={() => comingSoon("配置 MCP Server", "编辑传输方式、命令、环境变量与超时策略——配置通道尚未接线。")}>
                          <MIcon name="settings" size={16} />
                        </button>
                      </div>
                    </div>
                    <p className="x-mcp-desc">{mcp.description}</p>
                    <div className="x-mcp-foot">
                      <code className="x-code">$ {mcp.command}</code>
                      <div className="x-tool-chips">
                        {mcp.tools.map((t) => <span key={t} className="x-tool-chip">{t}</span>)}
                      </div>
                    </div>
                  </div>
                );
              })}
            </section>
          )}

          {tab === "connections" && (
            <section>
              <div className="x-banner">
                <div className="x-banner-left">
                  <div className="x-banner-icon"><MIcon name="hub" size={16} /></div>
                  <div>
                    <div className="x-banner-title">Webhook 统一网关规划中</div>
                    <div className="x-banner-blurb">支持将当前 Apix 智能体无缝绑定至企业 IM 机器人或外部消息平台</div>
                  </div>
                </div>
                <div className="x-banner-pill">
                  <span className="x-pulse-dot" />
                  <span>通道设计中</span>
                </div>
              </div>

              <div className="x-grid">
                {channels.length === 0 && (
                  <div className="x-empty x-empty-full">
                    <div className="x-empty-title">未找到匹配的外部连接渠道</div>
                    <div className="x-empty-blurb">请尝试搜索 微信、飞书、Telegram 或 QQ</div>
                  </div>
                )}
                {channels.map((c) => (
                  <div key={c.id} className={`x-card x-conn-card${c.connected ? " is-linked" : ""}`}>
                    <div>
                      <div className="x-conn-top">
                        <div className="x-conn-brand">
                          <div
                            className="x-conn-tile"
                            style={{
                              background: `color-mix(in srgb, ${c.hue} 16%, transparent)`,
                              borderColor: `color-mix(in srgb, ${c.hue} 32%, transparent)`,
                              color: `color-mix(in srgb, ${c.hue} 55%, white)`,
                            }}
                          >
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d={c.path} /></svg>
                          </div>
                          <div>
                            <h4 className="x-conn-name">{c.name}</h4>
                            <span className="x-conn-cat">{c.category}</span>
                          </div>
                        </div>
                        {c.connected ? (
                          <span className="x-status is-ok"><span className="x-dot" />已接入</span>
                        ) : (
                          <span className="x-status is-idle">未配置</span>
                        )}
                      </div>
                      <p className="x-conn-desc">{c.description}</p>
                    </div>
                    <div className="x-conn-foot">
                      <div className="x-conn-account">
                        {c.connected ? <strong>{c.account || "默认机器人实例"}</strong> : <span>点击右侧完成凭证绑定</span>}
                      </div>
                      <button
                        className={`x-btn-sm${c.connected ? " x-btn-sm-soft" : " x-btn-sm-primary"}`}
                        onClick={() => comingSoon(c.connected ? "管理配置" : "立即接入", `${c.name} 的凭证绑定与事件订阅尚未接线——本轮只还原界面结构，接入能力后续补上。`)}
                      >
                        {c.connected ? "管理配置" : "立即接入"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </main>

      {modal && (
        <div className="x-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setModal(null); }}>
          <div className="x-modal">
            <div className="x-modal-head">
              <div className="x-modal-title-wrap">
                <span className="x-modal-icon"><MIcon name="extension" size={14} /></span>
                <h3 className="x-modal-title">{modal.title}</h3>
              </div>
              <button className="x-icon-btn" onClick={() => setModal(null)}><MIcon name="close" size={16} /></button>
            </div>
            <div className="x-modal-body">{modal.body}</div>
            <div className="x-modal-foot">
              <button className="x-btn" onClick={() => setModal(null)}>取消</button>
              <button className="x-btn x-btn-primary" onClick={() => setModal(null)}>知道了</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="x-toasts"><div className="x-toast">{toast.text}</div></div>}
    </div>
  );
}
