// RosterPage — the personnel view: agent cards as staff files. NAME identity
// front and center; role anchors surface only when human-readable — uuid roles
// are machinery noise and never render directly.
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useAtom } from "jotai";
import { listen } from "@tauri-apps/api/event";
import { MIcon } from "../components/MIcon";
import { rosterTabAtom } from "../atoms";
import { bridge, type AgentProfile } from "../bridge";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface AgentModelRef {
  provider: string;
  modelId: string;
  thinkingLevel?: string;
}

interface FleetAgent {
  id: string;
  name: string;
  description?: string;
  role: string;
  systemPrompt: string;
  modelChain: AgentModelRef[];
  permissionProfile: string;
  builtin: boolean;
  stats: { tasks: number; succeeded: number; lastActiveAt?: number };
  createdAt: number;
  updatedAt: number;
}

interface FleetTeam {
  id: string;
  name: string;
  roles: string[];
  modelChain?: AgentModelRef[];
}

export function RosterPage() {
  const [agents, setAgents] = useState<FleetAgent[]>([]);
  const [teams, setTeams] = useState<FleetTeam[]>([]);
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [editing, setEditing] = useState<Partial<FleetAgent> | null>(null);
  const [editingTeam, setEditingTeam] = useState<Partial<FleetTeam> | null>(null);
  const [modelConfigFor, setModelConfigFor] = useState<AgentProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useAtom(rosterTabAtom);

  const load = useCallback(async () => {
    try {
      const [a, t, p] = await Promise.all([
        invoke<FleetAgent[]>("fleet_list_agents"),
        invoke<FleetTeam[]>("fleet_list_teams"),
        bridge.agentProfilesList().catch(() => ({ agents: [] as AgentProfile[] })),
      ]);
      setAgents(a);
      setTeams(t);
      setProfiles(p.agents);
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // 女娲 writes the archive mid-conversation — the backend watcher fires and
    // the roster refreshes within a breath, exactly as her contract promises.
    const unlisten = listen("agents://changed", () => void load());
    // 女娲 writes the archive straight to disk from a pi session — no IPC, so no
    // event ever fires. A quiet poll keeps the roster honest without a watcher.
    const timer = window.setInterval(() => void load(), 8000);
    return () => {
      window.clearInterval(timer);
      void unlisten.then((f) => f());
    };
  }, [load]);

  // reserve — agents whose role no team claims; they render in the quiet
  // block below the battalions, visually subordinate by design
  const teamed = new Set(teams.flatMap((t) => t.roles));
  const reserve = agents.filter((a) => !teamed.has(a.role));

  return (
    <div className="page">
      <header className="page-header roster-header">
        <div className="roster-tabs" role="tablist">
          {(
            [
              { id: "agents", label: "智能体" },
              { id: "teams", label: "团队" },
            ] as const
          ).map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={`roster-tab${tab === t.id ? " roster-tab-active" : ""}`} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="page-header-actions">
          <span className="page-meta">{profiles.length > 0 ? `${profiles.length} 个智能体` : ""}</span>
        </div>
      </header>

      {/* tab 1: the persona archive — a card opens that agent's fleet model
          configuration. Chat identity is never decided here: whatever the
          composer shows is what the conversation runs on. */}
      {tab === "agents" && (
        <div className="roster-body">
          {profiles.length > 0 && (
            <div className="profile-grid">
              {profiles.map((p) => (
                <ProfileCard key={p.id} profile={p} onOpen={() => setModelConfigFor(p)} />
              ))}
            </div>
          )}
          {!loading && profiles.length === 0 && (
            <div className="state-block">
              <div className="state-title">暂无智能体</div>
              <div className="state-detail">在任意会话输入框的 + 菜单里绑定「女娲」为身份——描述你想要的智能体，她会铸造并写入档案。</div>
            </div>
          )}
        </div>
      )}


      {/* tab 2: teams as the protagonist — each team is a battalion panel,
          members are dense rows inside the unit; unassigned agents fall to
          the reserve block below. the hierarchy is the message. */}
      {tab === "teams" && (
        <div className="roster-body">
          <section className="roster-section-head roster-section-head-flush">
            <div className="roster-section-label">团队编制</div>
            <div className="roster-section-actions">
              <button className="btn btn-ghost" onClick={() => setEditing({})}>
                + 调度智能体
              </button>
              <button className="btn btn-primary" onClick={() => setEditingTeam({})}>
                新建团队
              </button>
            </div>
          </section>

          {error && (
            <div className="state-block state-error">
              <div className="state-title">加载失败</div>
              <div className="state-detail">{error}</div>
            </div>
          )}

          {!error && loading && (
            <div className="state-block">
              <div className="state-spinner" />
              <div className="state-title">加载中…</div>
            </div>
          )}

          {!error && !loading && agents.length === 0 && (
            <div className="state-block">
              <div className="state-title">暂无调度智能体</div>
              <div className="state-detail">创建后，多智能体任务即可按角色自动调度——在此定义角色、system prompt 与模型链。</div>
            </div>
          )}

          {!error && !loading && agents.length > 0 && teams.length === 0 && (
            <div className="state-block">
              <div className="state-title">暂无团队</div>
              <div className="state-detail">团队是调度的分组约束——把智能体编入团队，任务即可按团队整体指派。点击右上角「新建团队」开始。</div>
            </div>
          )}

          <div className="team-list">
            {teams.map((t, i) => (
              <TeamCard
                key={t.id}
                team={t}
                agents={agents}
                index={i}
                onEdit={() => setEditingTeam(t)}
                onDisband={() => {
                  if (!window.confirm("解散团队 " + t.name + "？成员保留，仅解除编制。")) return;
                  void invoke("fleet_delete_team", { teamId: t.id }).then(() => void load());
                }}
                onEditAgent={(a) => setEditing(a)}
                onDeleteAgent={(a) => void invoke("fleet_delete_agent", { agentId: a.id }).then(() => void load())}
              />
            ))}
          </div>

          {reserve.length > 0 && (
            <section className="reserve-block">
              <div className="reserve-head">
                <span className="reserve-label">未编入</span>
                <span className="reserve-hint">预备役——不参与团队整体指派，可单独调度或编入团队</span>
              </div>
              <div className="reserve-rows">
                {reserve.map((a) => (
                  <MemberRow
                    key={a.id}
                    agent={a}
                    onEdit={() => setEditing(a)}
                    onDelete={
                      a.builtin
                        ? undefined
                        : () => void invoke("fleet_delete_agent", { agentId: a.id }).then(() => void load())
                    }
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {modelConfigFor && (
        <AgentModelPanel profile={modelConfigFor} onClose={() => setModelConfigFor(null)} />
      )}
      {editingTeam !== null && (
        <TeamForm
          initial={editingTeam}
          agents={agents}
          onClose={() => setEditingTeam(null)}
          onSaved={() => {
            setEditingTeam(null);
            void load();
          }}
        />
      )}
      {editing !== null && (
        <AgentForm
          initial={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

function TeamForm({ initial, agents, onClose, onSaved }: { initial: Partial<FleetTeam>; agents: FleetAgent[]; onClose: () => void; onSaved: () => void }) {
  const isNew = !initial.id;
  const [name, setName] = useState(initial.name ?? "");
  const [roles, setRoles] = useState<string[]>(initial.roles ?? []);
  const [chainRows, setChainRows] = useState<string[]>(
    (initial.modelChain ?? []).map((m) => `${m.provider}/${m.modelId}`),
  );
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const toggle = (role: string) => setRoles((prev) => (prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]));

  const save = async () => {
    if (!name.trim()) {
      setFormError("团队名为必填");
      return;
    }
    if (roles.length === 0) {
      setFormError("至少编入一名角色");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const modelChain = chainRows
        .map((row) => row.trim())
        .filter(Boolean)
        .map((row) => {
          const cut = row.indexOf("/");
          return cut === -1
            ? { provider: row, modelId: "" }
            : { provider: row.slice(0, cut).trim(), modelId: row.slice(cut + 1).trim() };
        })
        .filter((m) => m.provider && m.modelId);
      await invoke("fleet_upsert_team", { id: initial.id ?? "", name: name.trim(), roles, modelChain });
      onSaved();
    } catch (e) {
      setFormError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fleet-form-overlay" onClick={onClose}>
      <div className="fleet-form" onClick={(e) => e.stopPropagation()}>
        <div className="fleet-form-head">
          <div className="fleet-form-title">{isNew ? "新建团队" : "编辑团队"}</div>
          <div className="fleet-form-sub">团队是调度的分组约束——任务可按团队整体指派</div>
        </div>
        <label className="fleet-form-label">
          <span className="fleet-form-label-text">团队名</span>
          <input className="fleet-form-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="数据采集小队" autoFocus />
        </label>
        <div className="fleet-form-label">
          <span className="fleet-form-label-text">
            成员<span className="fleet-form-hint">点击编入/移出，已选 {roles.length} 名</span>
          </span>
          <div className="team-role-picker">
            {agents.map((a) => {
              const on = roles.includes(a.role);
              return (
                <button key={a.role} type="button" className={"team-role-chip" + (on ? " active" : "")} data-tip={`${a.name}\n调度角色：${a.role}`} onClick={() => toggle(a.role)}>
                  <span className="team-role-chip-check" aria-hidden>
                    <MIcon name="check" size={11} />
                  </span>
                  {a.name || a.role}
                </button>
              );
            })}
            {agents.length === 0 && <span className="team-role-empty">暂无智能体——请先创建</span>}
          </div>
        </div>
        <div className="fleet-form-section">团队模型链（可选）</div>
        <div className="fleet-form-label">
          <span className="fleet-form-label-text">
            优先级<span className="fleet-form-hint">按此团队整体指派任务时生效；留空则用任务默认链</span>
          </span>
          <div className="model-chain-editor">
            {chainRows.map((row, i) => (
              <div className="model-chain-row" key={i}>
                <span className="model-chain-order fleet-mono" aria-hidden>{i + 1}</span>
                <input
                  className="fleet-form-input fleet-mono model-chain-input"
                  value={row}
                  onChange={(e) => setChainRows((prev) => prev.map((r, idx) => (idx === i ? e.target.value : r)))}
                  placeholder="qoder/DeepSeek-Flash"
                />
                <button
                  type="button"
                  className="model-chain-remove"
                  data-tip="移除此级"
                  onClick={() => setChainRows((prev) => prev.filter((_, idx) => idx !== i))}
                >
                  <MIcon name="close" size={12} />
                </button>
              </div>
            ))}
            <button type="button" className="btn btn-ghost model-chain-add" onClick={() => setChainRows((prev) => [...prev, ""])}>
              <MIcon name="add" size={13} /> 添加一级
            </button>
          </div>
        </div>

        {formError && <div className="action-error">{formError}</div>}
        <div className="fleet-form-actions">
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            放弃
          </button>
          <button className="btn btn-primary" onClick={() => void save()} disabled={busy}>
            {busy ? "保存中…" : isNew ? "创建团队" : "保存团队"}
          </button>
        </div>
      </div>
    </div>
  );
}

function AgentForm({ initial, onClose, onSaved }: { initial: Partial<FleetAgent>; onClose: () => void; onSaved: () => void }) {
  const isNew = !initial.id;
  const [name, setName] = useState(initial.name ?? "");
  const [role, setRole] = useState(initial.role ?? "");
  const [description, setDescription] = useState(initial.description ?? "");
  const [systemPrompt, setSystemPrompt] = useState(initial.systemPrompt ?? "");
  // model chain as structured rows — priority reads top to bottom, no syntax to learn
  const [chainRows, setChainRows] = useState<string[]>(() => {
    const rows = (initial.modelChain ?? []).map((m) => `${m.provider}/${m.modelId}`);
    return rows.length > 0 ? rows : [""];
  });
  const [permissionProfile, setPermissionProfile] = useState(initial.permissionProfile ?? "standard");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const setRow = (i: number, value: string) => setChainRows((rows) => rows.map((r, j) => (j === i ? value : r)));
  const removeRow = (i: number) => setChainRows((rows) => (rows.length > 1 ? rows.filter((_, j) => j !== i) : rows));

  const save = async () => {
    if (!name.trim() || !role.trim()) {
      setFormError("代号与角色为必填");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const chain = chainRows
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const slash = line.indexOf("/");
          return slash > 0 ? { provider: line.slice(0, slash), modelId: line.slice(slash + 1) } : { provider: "qoder", modelId: line };
        });
      await invoke("fleet_upsert_agent", {
        agent: {
          id: initial.id ?? "",
          name: name.trim(),
          role: role.trim(),
          description: description.trim(),
          systemPrompt,
          modelChain: chain,
          permissionProfile,
        },
      });
      onSaved();
    } catch (e) {
      setFormError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fleet-form-overlay" onClick={onClose}>
      <div className="fleet-form" onClick={(e) => e.stopPropagation()}>
        <div className="fleet-form-head">
          <div className="fleet-form-title">{isNew ? "新建智能体" : `编辑智能体——${initial.name}`}</div>
          <div className="fleet-form-sub">定义身份、模型链与系统提示词——创建后即可参与多智能体任务调度</div>
        </div>

        <div className="fleet-form-section">身份</div>
        <label className="fleet-form-label">
          <span className="fleet-form-label-text">
            名称<span className="fleet-form-hint">人读的名字，卡片与团队都显示它</span>
          </span>
          <input className="fleet-form-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="协议分析助手" autoFocus />
        </label>
        <label className="fleet-form-label">
          <span className="fleet-form-label-text">
            角色<span className="fleet-form-hint">调度时按角色分配子任务，全局唯一，建议英文短横线式</span>
          </span>
          <input className="fleet-form-input fleet-mono" value={role} onChange={(e) => setRole(e.target.value)} placeholder="protocol-engineer" />
        </label>
        <label className="fleet-form-label">
          <span className="fleet-form-label-text">
            简介<span className="fleet-form-hint">一句话职责，卡片副标题</span>
          </span>
          <input className="fleet-form-input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="一句话职责" />
        </label>

        <div className="fleet-form-section">能力</div>
        <div className="fleet-form-label">
          <span className="fleet-form-label-text">
            模型链<span className="fleet-form-hint">provider/model，上行优先，失败逐级回退</span>
          </span>
          <div className="model-chain-editor">
            {chainRows.map((row, i) => (
              <div className="model-chain-row" key={i}>
                <span className="model-chain-order fleet-mono" aria-hidden>
                  {i + 1}
                </span>
                <input className="fleet-form-input fleet-mono model-chain-input" value={row} onChange={(e) => setRow(i, e.target.value)} placeholder="qoder/Fast" />
                <button type="button" className="model-chain-remove" data-tip="移除此级" onClick={() => removeRow(i)} disabled={chainRows.length <= 1}>
                  <MIcon name="close" size={12} />
                </button>
              </div>
            ))}
            <button type="button" className="btn btn-ghost model-chain-add" onClick={() => setChainRows((rows) => [...rows, ""])}>
              <MIcon name="add" size={13} /> 添加回退级
            </button>
          </div>
        </div>
        <label className="fleet-form-label">
          <span className="fleet-form-label-text">
            权限档<span className="fleet-form-hint">如 standard / default</span>
          </span>
          <input className="fleet-form-input fleet-mono" value={permissionProfile} onChange={(e) => setPermissionProfile(e.target.value)} />
        </label>

        <div className="fleet-form-section">系统提示词</div>
        <label className="fleet-form-label">
          <span className="fleet-form-label-text">
            System Prompt<span className="fleet-form-hint">行为与人格定义，调度时注入</span>
          </span>
          <textarea className="fleet-form-textarea" rows={6} value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)} placeholder="你是……" />
        </label>

        {formError && <div className="action-error">{formError}</div>}
        <div className="fleet-form-actions">
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            放弃
          </button>
          <button className="btn btn-primary" onClick={() => void save()} disabled={busy}>
            {busy ? "保存中…" : isNew ? "创建" : "保存"}
          </button>
        </div>
      </div>
    </div>
  );
}

// Persona archive card — icon + name + description. Clicking opens this
// agent's fleet model configuration: the card configures how the agent runs in
// multi-agent tasks, never how the chat behaves.
function ProfileCard({ profile, onOpen }: { profile: AgentProfile & { builtin?: boolean }; onOpen: () => void }) {
  const usage = parseInt(profile.usageCount ?? "0", 10) || 0;
  return (
    <div
      className="profile-card"
      role="button"
      tabIndex={0}
      data-tip={`配置「${profile.name}」的多智能体任务模型`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="profile-card-head">
        <span className="profile-roundel" aria-hidden>
          {profile.icon?.trim() || profile.name.trim().charAt(0) || "?"}
        </span>
        <span className="profile-titling">
          <span className="profile-name" data-tip={profile.name}>
            {profile.name}
          </span>
          <span className="profile-subline">
            {profile.builtin === true && <span className="profile-builtin-tag">内置</span>}
            {usage > 0 && <span className="profile-usage">已用 {usage} 次</span>}
          </span>
        </span>
        <span className="profile-go" aria-hidden>
          <MIcon name="chevron_right" size={14} />
        </span>
      </div>
      {profile.description && <div className="profile-desc">{profile.description}</div>}
    </div>
  );
}


// AgentModelPanel — the fleet model chain for one agent: ordered preference,
// first entry preferred, later entries are failover targets. Three strikes per
// model before the next one takes over (operator doctrine A). This panel never
// touches chat: the composer's model is the conversation's model.
const MODEL_PRESETS = [
  { provider: "qoder", modelId: "DeepSeek-Flash", label: "Qoder · DeepSeek-Flash" },
  { provider: "AI-VBV", modelId: "deepseek-v4.1-flash-1017", label: "AI-VBV · deepseek flash" },
];

function AgentModelPanel({ profile, onClose }: { profile: AgentProfile; onClose: () => void }) {
  const [rows, setRows] = useState<string[]>([]);
  const [setDefault, setSetDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const config = await bridge.fleetModelsGet();
        if (cancelled) return;
        const own = config.agents?.[profile.id] ?? [];
        const chain = own.length > 0 ? own : (config.defaultChain?.length ? config.defaultChain : (config.productDefaultChain ?? []));
        setRows(chain.map((m) => `${m.provider}/${m.modelId}`));
      } catch (e) {
        if (!cancelled) setError(String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [profile.id]);

  const setRow = (index: number, value: string) => setRows((prev) => prev.map((row, i) => (i === index ? value : row)));
  const removeRow = (index: number) => setRows((prev) => prev.filter((_, i) => i !== index));
  const moveRow = (index: number, delta: number) => setRows((prev) => {
    const next = [...prev];
    const target = index + delta;
    if (target < 0 || target >= next.length) return prev;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const chain = rows
        .map((row) => row.trim())
        .filter(Boolean)
        .map((row) => {
          const cut = row.indexOf("/");
          return cut === -1
            ? { provider: row, modelId: "" }
            : { provider: row.slice(0, cut).trim(), modelId: row.slice(cut + 1).trim() };
        })
        .filter((m) => m.provider && m.modelId);
      if (chain.length === 0) {
        setError("至少保留一级模型——空链会让任务无处运行");
        return;
      }
      await bridge.fleetModelsSave(profile.id, chain, setDefault, profile.name);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fleet-form-overlay" onClick={onClose}>
      <div className="fleet-form" onClick={(e) => e.stopPropagation()}>
        <div className="fleet-form-head">
          <div className="fleet-form-title">多智能体模型配置——{profile.name}</div>
          <div className="fleet-form-sub">
            只作用于多智能体任务；聊天会话仍用输入框里选的模型
          </div>
        </div>

        <div className="fleet-form-section">模型链</div>
        <div className="fleet-form-label">
          <span className="fleet-form-label-text">
            优先级<span className="fleet-form-hint">上行优先；同一模型连续失败 3 次才切下一级</span>
          </span>
          {loading ? (
            <div className="fleet-form-hint">读取配置…</div>
          ) : (
            <div className="model-chain-editor">
              {rows.map((row, i) => (
                <div className="model-chain-row" key={i}>
                  <span className="model-chain-order fleet-mono" aria-hidden>{i + 1}</span>
                  <input
                    className="fleet-form-input fleet-mono model-chain-input"
                    value={row}
                    onChange={(e) => setRow(i, e.target.value)}
                    placeholder="qoder/DeepSeek-Flash"
                  />
                  <button type="button" className="model-chain-remove" data-tip="上移" onClick={() => moveRow(i, -1)} disabled={i === 0}>
                    <MIcon name="unfold_less" size={12} />
                  </button>
                  <button type="button" className="model-chain-remove" data-tip="下移" onClick={() => moveRow(i, 1)} disabled={i === rows.length - 1}>
                    <MIcon name="unfold_more" size={12} />
                  </button>
                  <button type="button" className="model-chain-remove" data-tip="移除此级" onClick={() => removeRow(i)} disabled={rows.length <= 1}>
                    <MIcon name="close" size={12} />
                  </button>
                </div>
              ))}
              <button type="button" className="btn btn-ghost model-chain-add" onClick={() => setRows((prev) => [...prev, ""])}>
                <MIcon name="add" size={13} /> 添加回退级
              </button>
              <div className="model-chain-presets">
                {MODEL_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    className="model-chain-preset"
                    onClick={() => setRows((prev) => [...prev, `${preset.provider}/${preset.modelId}`])}
                  >
                    + {preset.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <label className="fleet-form-check">
          <input type="checkbox" checked={setDefault} onChange={(e) => setSetDefault(e.target.checked)} />
          <span>同时设为多智能体任务的默认链（未指定智能体的任务走它）</span>
        </label>

        {error && <div className="action-error">{error}</div>}
        <div className="fleet-form-actions">
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>取消</button>
          <button className="btn btn-primary" onClick={() => void save()} disabled={busy || loading}>
            {busy ? "保存中…" : "保存配置"}
          </button>
        </div>
      </div>
    </div>
  );
}

// TeamCard — the battalion panel. The team is the protagonist: its name is
// the headline, its battle record is aggregated across members into the
// unit's own statistics, and members render as dense rows inside the roster
// — line items subordinate to the whole, never cards of their own.
function TeamCard({
  team,
  agents,
  index,
  onEdit,
  onDisband,
  onEditAgent,
  onDeleteAgent,
}: {
  team: FleetTeam;
  agents: FleetAgent[];
  index: number;
  onEdit: () => void;
  onDisband: () => void;
  onEditAgent: (a: FleetAgent) => void;
  onDeleteAgent: (a: FleetAgent) => void;
}) {
  const members = team.roles.map((r) => ({ role: r, agent: agents.find((a) => a.role === r) }));
  const present = members.flatMap((m) => (m.agent ? [m.agent] : []));
  const tasks = present.reduce((s, a) => s + a.stats.tasks, 0);
  const delivered = present.reduce((s, a) => s + a.stats.succeeded, 0);
  const rate = tasks > 0 ? Math.round((delivered / tasks) * 100) : null;
  return (
    <div className="team-card" style={{ animationDelay: `${Math.min(index * 70, 280)}ms` }}>
      <div className="team-card-head" onClick={onEdit} data-tip="点击编辑团队——编入/移出成员">
        <div className="team-identity">
          <span className="team-card-name">{team.name}</span>
          <span className="team-card-count">{members.length} 名成员</span>
        </div>
        <div className="team-agg">
          <div className="team-agg-item">
            <span className="team-agg-value fleet-mono">{tasks}</span>
            <span className="team-agg-label">任务</span>
          </div>
          <div className="team-agg-item">
            <span className="team-agg-value fleet-mono">{delivered}</span>
            <span className="team-agg-label">交付</span>
          </div>
          <div className="team-agg-item">
            <span className="team-agg-value fleet-mono">{rate !== null ? `${rate}%` : "—"}</span>
            <span className="team-agg-label">成功率</span>
          </div>
        </div>
        <div className="team-card-actions" onClick={(e) => e.stopPropagation()}>
          <button className="team-action" onClick={onEdit} data-tip="编辑团队——编入/移出成员">
            编辑
          </button>
          <button className="team-action team-action-danger" onClick={onDisband} data-tip="解散团队——成员保留，仅解除编制">
            解散
          </button>
        </div>
      </div>
      <div className="team-members">
        {members.map(({ role, agent }, i) =>
          agent ? (
            <MemberRow
              key={`${role}-${i}`}
              agent={agent}
              onEdit={() => onEditAgent(agent)}
              onDelete={agent.builtin ? undefined : () => onDeleteAgent(agent)}
            />
          ) : (
            <div key={`${role}-${i}`} className="member-row member-row-missing">
              <span className="member-name member-name-missing fleet-mono">{UUID_RE.test(role) ? `${role.slice(0, 8)}…` : role}</span>
              <span className="member-missing-note">该角色无对应智能体——可能已被删除</span>
            </div>
          ),
        )}
      </div>
    </div>
  );
}

// MemberRow — one line in the roster: dense, tabular, quiet. The member's
// full depth (model chain, system prompt) lives behind 编辑; the row only
// answers who they are, what they do, and how they've performed.
function MemberRow({ agent, onEdit, onDelete }: { agent: FleetAgent; onEdit?: () => void; onDelete?: () => void }) {
  const rate = agent.stats.tasks > 0 ? Math.round((agent.stats.succeeded / agent.stats.tasks) * 100) : null;
  const roleHuman = !UUID_RE.test(agent.role);
  return (
    <div className="member-row">
      <span className="member-identity">
        <span className="member-name-line">
          <span className="member-name" data-tip={agent.name || agent.role}>
            {agent.name || agent.role}
          </span>
          {agent.builtin && <span className="member-builtin fleet-mono">内置</span>}
        </span>
        {roleHuman && agent.name ? (
          <span className="member-role fleet-mono" data-tip={`调度角色：${agent.role}`}>
            {agent.role}
          </span>
        ) : null}
      </span>
      <span className="member-desc" data-tip={agent.description}>
        {agent.description}
      </span>
      <span className="member-stats fleet-mono" data-tip={`${agent.stats.tasks} 任务 / ${agent.stats.succeeded} 交付`}>
        {agent.stats.tasks > 0 ? `${agent.stats.tasks}/${agent.stats.succeeded}` : "—"}
      </span>
      <span className="member-rate fleet-mono">{rate !== null ? `${rate}%` : ""}</span>
      <span className="member-actions">
        {onEdit && (
          <button className="member-action" onClick={onEdit} data-tip="编辑——修改名称/提示词/模型链">
            编辑
          </button>
        )}
        {onDelete && (
          <button
            className="member-action member-action-danger"
            data-tip="删除——不再参与调度，历史任务记录保留"
            onClick={() => {
              if (window.confirm(`删除 ${agent.name}？历史任务记录保留，但不再参与调度。`)) onDelete();
            }}
          >
            删除
          </button>
        )}
      </span>
    </div>
  );
}
