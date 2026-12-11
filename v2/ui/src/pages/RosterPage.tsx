// RosterPage — 1:1 port of the demo's 智能体 / 团队 pages. Markup and classes
// follow apix_demo.html; data is real (personas, fleet agents, teams, chains).
import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { bridge, type AgentProfile, type FleetModelRef } from "../bridge";

interface FleetAgent {
  id: string;
  name: string;
  role: string;
  description?: string;
  modelChain?: FleetModelRef[];
  builtin?: boolean;
}

interface FleetTeam {
  id: string;
  name: string;
  roles: string[];
  modelChain?: FleetModelRef[];
}

const CHAIN_FALLBACK: FleetModelRef[] = [
  { provider: "qoder", modelId: "DeepSeek-Flash" },
  { provider: "AI-VBV", modelId: "deepseek-v4.1-flash-1017" },
];

const chainText = (chain?: FleetModelRef[]) =>
  (chain && chain.length ? chain : CHAIN_FALLBACK).map((m) => `${m.provider}/${m.modelId}`).join(" → ");

export function RosterPage() {
  const [tab, setTab] = useState<"agents" | "teams">("agents");
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [agents, setAgents] = useState<FleetAgent[]>([]);
  const [teams, setTeams] = useState<FleetTeam[]>([]);
  const [chains, setChains] = useState<Record<string, FleetModelRef[]>>({});
  const [defaultChain, setDefaultChain] = useState<FleetModelRef[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);

  const [editing, setEditing] = useState<AgentProfile | null>(null);
  const [editChain, setEditChain] = useState<string[]>([]);
  const [editDefault, setEditDefault] = useState(false);
  const [editBusy, setEditBusy] = useState(false);

  const [teamForm, setTeamForm] = useState<{ id?: string } | null>(null);
  const [teamName, setTeamName] = useState("");
  const [teamMembers, setTeamMembers] = useState<Set<string>>(new Set());
  const [teamChain, setTeamChain] = useState("");
  const [teamBusy, setTeamBusy] = useState(false);

  const showToast = useCallback((text: string) => setToast(text), []);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2400);
    return () => window.clearTimeout(t);
  }, [toast]);

  const load = useCallback(async () => {
    try {
      const [profileList, agentList, teamList, models] = await Promise.all([
        bridge.agentProfilesList().catch(() => ({ agents: [] as AgentProfile[] })),
        invoke<FleetAgent[]>("fleet_list_agents").catch(() => []),
        invoke<FleetTeam[]>("fleet_list_teams").catch(() => []),
        bridge.fleetModelsGet().catch(() => null),
      ]);
      setProfiles(profileList.agents ?? []);
      setAgents(agentList);
      setTeams(teamList);
      if (models) {
        setChains(models.agents ?? {});
        setDefaultChain(models.defaultChain ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  // 事件驱动而不是 8 秒轮询：主进程任何 fleet/agent 变更都会发 `fleet://changed`，
  // 收到再重取即可。窗口失焦时轮询纯属白烧 IO（这个页面以前一直这么干）。
  useEffect(() => {
    void load();
    let un: (() => void) | undefined;
    let live = true;
    void listen("fleet://changed", () => {
      if (live) void load();
    }).then((fn) => {
      un = fn;
    });
    // 兜底：页面可见时每 60 秒对一次（防止漏事件），不可见时完全不跑
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 60_000);
    return () => {
      live = false;
      window.clearInterval(timer);
      un?.();
    };
  }, [load]);

  const openAgent = (profile: AgentProfile) => {
    const chain = chains[profile.id] ?? defaultChain;
    setEditing(profile);
    setEditChain(
      (chain.length ? chain : CHAIN_FALLBACK).map(
        (m) => `${m.provider}/${m.modelId}${m.thinkingLevel ? `@${m.thinkingLevel}` : ""}`,
      ),
    );
    setEditDefault(false);
  };

  const moveChain = (idx: number, dir: number) => {
    setEditChain((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const removeChain = (idx: number) => {
    if (editChain.length <= 1) {
      showToast("至少保留一条可用模型链");
      return;
    }
    setEditChain((prev) => prev.filter((_, i) => i !== idx));
  };

  const saveAgent = async () => {
    if (!editing) return;
    setEditBusy(true);
    try {
      const chain = editChain
        .map((row) => row.trim())
        .filter(Boolean)
        .map((row) => {
          const [spec, level] = row.split("@");
          const cut = spec.indexOf("/");
          const thinkingLevel = level?.trim() || undefined;
          return cut === -1
            ? { provider: spec.trim(), modelId: "", thinkingLevel }
            : { provider: spec.slice(0, cut).trim(), modelId: spec.slice(cut + 1).trim(), thinkingLevel };
        })
        .filter((m) => m.provider && m.modelId);
      if (!chain.length) {
        showToast("至少保留一条可用模型链");
        return;
      }
      await bridge.fleetModelsSave(editing.id, chain, editDefault, editing.name);
      setEditing(null);
      await load();
      showToast("已保存智能体模型回退链配置");
    } catch (e) {
      showToast(String(e));
    } finally {
      setEditBusy(false);
    }
  };

  const openTeamForm = (team?: FleetTeam) => {
    setTeamForm({ id: team?.id });
    setTeamName(team?.name ?? "");
    setTeamMembers(new Set(team ? agents.filter((a) => team.roles.includes(a.role)).map((a) => a.id) : []));
    setTeamChain(team?.modelChain?.length ? `${team.modelChain[0].provider}/${team.modelChain[0].modelId}` : "");
  };

  const saveTeam = async () => {
    if (teamBusy) return;
    setTeamBusy(true);
    try {
      const selected = agents.filter((a) => teamMembers.has(a.id));
      const roles = [...new Set(selected.map((a) => a.role))];
      if (!teamName.trim()) {
        showToast("团队名为必填");
        return;
      }
      if (!roles.length) {
        showToast("至少编入一名角色");
        return;
      }
      const spec = teamChain.trim();
      const modelChain = spec
        ? (() => {
            const cut = spec.indexOf("/");
            return cut === -1 ? [] : [{ provider: spec.slice(0, cut).trim(), modelId: spec.slice(cut + 1).trim() }];
          })()
        : [];
      await invoke("fleet_upsert_team", { id: teamForm?.id ?? "", name: teamName.trim(), roles, modelChain });
      setTeamForm(null);
      await load();
      showToast(`已保存团队：${teamName.trim()}`);
    } catch (e) {
      showToast(String(e));
    } finally {
      setTeamBusy(false);
    }
  };

  const disbandTeam = async (team: FleetTeam) => {
    try {
      await invoke("fleet_delete_team", { teamId: team.id });
      await load();
      showToast("已解散团队，成员已归入预备队");
    } catch (e) {
      showToast(String(e));
    }
  };

  const teamMembersOf = (team: FleetTeam) => agents.filter((a) => team.roles.includes(a.role));
  const inTeam = useMemo(() => new Set(teams.flatMap((t) => teamMembersOf(t).map((a) => a.id))), [teams, agents]);
  const reserve = agents.filter((a) => !inTeam.has(a.id));

  return (
    <div className="fleet-demo flex h-full min-h-0 flex-col">
      <div className="flex-1 overflow-y-auto p-6">
        {tab === "agents" ? (
          <div className="max-w-[1040px] mx-auto space-y-4">
            <div className="flex items-center justify-between pb-3 border-b b-subtle">
              <div className="flex items-center gap-4">
                <button className="fs-16 font-semibold text-[var(--fd-fg-100)] border-b-2 border-[var(--fd-fg-100)] pb-1">智能体</button>
                <button className="fs-16 font-medium text-[var(--fd-fg-50)] hover:text-[var(--fd-fg-100)] pb-1" onClick={() => setTab("teams")}>团队</button>
              </div>
              <span className="fs-12 text-[var(--fd-fg-50)]">{profiles.length} 个智能体</span>
            </div>

            <div className="px-3 py-2 surf-card border b-subtle rounded flex items-center justify-between fs-12 text-[var(--fd-fg-70)]">
              <span>提示：此处配置各角色在「多智能体任务」中的专属模型回退链；普通单聊会话仍遵循对话输入框所选模型。</span>
              <span className="font-mono-code fs-11 text-[var(--fd-fg-50)]">点击卡片编辑模型链</span>
            </div>

            {loading && profiles.length === 0 && (
              <div className="flex items-center gap-2.5 py-6">
                <div className="w-4 h-4 border-2 border-[var(--fd-fg-100)]/20 border-t-[var(--fd-fg-100)] rounded-full spinner-ring" />
                <span className="fs-13 text-[var(--fd-fg-70)]">正在加载智能体…</span>
              </div>
            )}

            <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))" }}>
              {profiles.map((p) => {
                const builtin = (p as AgentProfile & { builtin?: boolean }).builtin === true;
                const used = parseInt(p.usageCount ?? "0", 10) || 0;
                return (
                  <div key={p.id} onClick={() => openAgent(p)} className="surf-card border b-subtle rounded p-4 surf-hover cursor-pointer space-y-2.5 flex flex-col justify-between">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-7 h-7 rounded-full bg-[var(--fd-bg-3)] border b-subtle flex items-center justify-center fs-14 shrink-0">
                            {p.icon?.trim() || p.name.trim().charAt(0) || "?"}
                          </span>
                          <span className="fs-14 font-semibold text-[var(--fd-fg-100)] truncate">{p.name}</span>
                          <span className={`px-1.5 py-0.5 rounded fs-11 shrink-0 ${builtin ? "bg-[var(--fd-soft)] text-[var(--fd-fg-50)]" : "bg-[var(--fd-info-soft)] text-[var(--fd-info)]"}`}>
                            {builtin ? "内置" : "自定义"}
                          </span>
                        </div>
                        <span className="fs-11 text-[var(--fd-fg-50)] shrink-0">已用 {used} 次</span>
                      </div>
                      <p className="fs-12 text-[var(--fd-fg-70)] line-clamp-2">{p.description || "（暂无描述）"}</p>
                    </div>
                    <div className="pt-2 border-t b-subtle flex items-center justify-between fs-11 font-mono-code text-[var(--fd-fg-50)]">
                      <span className="truncate">{chainText(chains[p.id] ?? defaultChain)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="max-w-[1040px] mx-auto space-y-5">
            <div className="flex items-center justify-between pb-3 border-b b-subtle">
              <div className="flex items-center gap-4">
                <button className="fs-16 font-medium text-[var(--fd-fg-50)] hover:text-[var(--fd-fg-100)] pb-1" onClick={() => setTab("agents")}>智能体</button>
                <button className="fs-16 font-semibold text-[var(--fd-fg-100)] border-b-2 border-[var(--fd-fg-100)] pb-1">团队</button>
              </div>
              <button className="btn-primary px-3 py-1.5 fs-13 flex items-center gap-1.5" onClick={() => openTeamForm()}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
                <span>新建团队</span>
              </button>
            </div>

            <div className="space-y-4">
              {teams.length === 0 && (
                <div className="surf-card border b-subtle rounded p-6 text-center">
                  <div className="fs-13 font-medium text-[var(--fd-fg-100)]">还没有团队</div>
                  <div className="fs-12 text-[var(--fd-fg-50)] mt-1">把智能体编成团队后，可以按团队整体指派任务并使用团队模型链。</div>
                </div>
              )}
              {teams.map((team) => {
                const members = teamMembersOf(team);
                return (
                  <div key={team.id} className="surf-card border b-subtle rounded overflow-hidden">
                    <div className="px-4 py-3 border-b b-subtle flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3 cursor-pointer group" onClick={() => openTeamForm(team)}>
                        <h3 className="fs-14 font-semibold text-[var(--fd-fg-100)] group-hover:underline">{team.name}</h3>
                        <span className="fs-12 text-[var(--fd-fg-50)]">· {members.length} 名成员</span>
                        <span className="px-2 py-0.5 rounded bg-[var(--fd-bg-0)] border b-subtle fs-11 font-mono-code text-[var(--fd-fg-70)]">
                          {team.modelChain?.length ? `团队链 ${chainText(team.modelChain)}` : "团队链：跟随任务默认"}
                        </span>
                      </div>
                      <button className="btn-danger px-2.5 py-1 fs-12" onClick={() => void disbandTeam(team)}>解散</button>
                    </div>

                    <div className="divide-y divide-[var(--fd-line)]">
                      {members.length === 0 && <div className="px-4 py-3 fs-12 text-[var(--fd-fg-50)]">该团队暂无对应角色的智能体</div>}
                      {members.map((m) => (
                        <div key={m.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 surf-hover">
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="px-1.5 py-0.5 rounded fs-11 bg-[var(--fd-soft)] text-[var(--fd-fg-70)]">{m.role}</span>
                            <span className="fs-13 font-medium text-[var(--fd-fg-100)]">{m.name}</span>
                            <span className="fs-11 font-mono-code text-[var(--fd-fg-50)] truncate">{chainText(m.modelChain)}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <button className="fs-11 text-[var(--fd-fg-70)] hover:text-[var(--fd-fg-100)]" onClick={() => openTeamForm(team)}>编辑</button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="pt-3 border-t b-subtle space-y-2">
              <div className="flex items-center justify-between">
                <span className="fs-13 font-medium text-[var(--fd-fg-100)]">预备队</span>
                <span className="fs-11 text-[var(--fd-fg-50)]">未编入团队的智能体，可随时指派或编入新团队</span>
              </div>
              <div className="surf-card border b-subtle rounded divide-y divide-[var(--fd-line)]">
                {reserve.length === 0 ? (
                  <div className="px-4 py-3 fs-12 text-[var(--fd-fg-50)]">当前所有智能体均已编入团队</div>
                ) : (
                  reserve.map((a) => (
                    <div key={a.id} className="px-4 py-2.5 flex items-center justify-between gap-3 surf-hover">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="fs-13 font-medium text-[var(--fd-fg-100)]">{a.name}</span>
                        <span className="fs-11 text-[var(--fd-fg-50)]">{a.role}</span>
                        <span className="fs-11 font-mono-code text-[var(--fd-fg-50)] hidden sm:inline truncate">{chainText(a.modelChain)}</span>
                      </div>
                      <button className="btn-secondary px-2.5 py-1 fs-11" onClick={() => openTeamForm()}>编入团队</button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={(e) => { if (e.target === e.currentTarget) setEditing(null); }}>
          <div className="surf-card border b-strong rounded w-full max-w-lg shadow-2xl overflow-hidden">
            <div className="p-4 border-b b-subtle">
              <h3 className="fs-16 font-semibold text-[var(--fd-fg-100)]">多智能体模型配置——{editing.name}</h3>
              <p className="fs-12 text-[var(--fd-fg-50)] mt-1">只作用于多智能体任务；聊天会话仍用输入框里选的模型</p>
            </div>

            <div className="p-4 space-y-4">
              <div className="space-y-2">
                <div className="fs-12 text-[var(--fd-fg-70)]">模型回退链（按优先级从上到下尝试；可用 <span className="font-mono-code">provider/model@high</span> 指定思考等级）</div>
                <div className="space-y-2">
                  {editChain.map((model, idx) => (
                    <div key={`${model}-${idx}`} className="flex items-center justify-between gap-2 p-2 bg-[var(--fd-bg-0)] border b-subtle rounded">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="fs-11 font-mono-code text-[var(--fd-fg-50)] w-4">{idx + 1}</span>
                        <input
                          className="bg-transparent outline-none fs-12 font-mono-code text-[var(--fd-fg-100)] truncate w-full"
                          value={model}
                          onChange={(e) => setEditChain((prev) => prev.map((m, i) => (i === idx ? e.target.value : m)))}
                        />
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button className="px-1.5 py-0.5 fs-11 text-[var(--fd-fg-50)] hover:text-[var(--fd-fg-100)] border b-subtle rounded" onClick={() => moveChain(idx, -1)}>上移</button>
                        <button className="px-1.5 py-0.5 fs-11 text-[var(--fd-fg-50)] hover:text-[var(--fd-fg-100)] border b-subtle rounded" onClick={() => moveChain(idx, 1)}>下移</button>
                        <button className="px-1.5 py-0.5 fs-11 text-[var(--fd-err)] border border-[var(--fd-err-line)] rounded" onClick={() => removeChain(idx)}>移除</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t b-subtle">
                <div className="flex items-center justify-between">
                  <button
                    className="btn-secondary px-2.5 py-1 fs-12 flex items-center gap-1"
                    onClick={() => setEditChain((prev) => [...prev, "AI-VBV/deepseek-v4.1-flash-1017"])}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <line x1="12" y1="5" x2="12" y2="19" />
                      <line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                    <span>添加回退级</span>
                  </button>
                  <span className="fs-11 text-[var(--fd-fg-50)]">快速填入预设：</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button className="px-2.5 py-1 fs-11 font-mono-code surf-canvas border b-subtle rounded text-[var(--fd-fg-70)] surf-hover" onClick={() => setEditChain((prev) => [...prev, "qoder/DeepSeek-Flash"])}>
                    Qoder · DeepSeek-Flash
                  </button>
                  <button className="px-2.5 py-1 fs-11 font-mono-code surf-canvas border b-subtle rounded text-[var(--fd-fg-70)] surf-hover" onClick={() => setEditChain((prev) => [...prev, "AI-VBV/deepseek-v4.1-flash-1017"])}>
                    AI-VBV · deepseek flash
                  </button>
                </div>
              </div>

              <label className="flex items-center gap-2 pt-2 border-t b-subtle cursor-pointer">
                <input type="checkbox" className="accent-[var(--fd-fg-100)] w-3.5 h-3.5" checked={editDefault} onChange={(e) => setEditDefault(e.target.checked)} />
                <span className="fs-12 text-[var(--fd-fg-100)]">同时设为多智能体任务的默认链（未指定智能体的任务走它）</span>
              </label>
            </div>

            <div className="px-4 py-3 bg-[var(--fd-bg-1)] border-t b-subtle flex items-center justify-end gap-2">
              <button className="btn-secondary px-3 py-1.5 fs-12" onClick={() => setEditing(null)}>取消</button>
              <button className="btn-primary px-3 py-1.5 fs-12" disabled={editBusy} onClick={() => void saveAgent()}>{editBusy ? "保存中…" : "保存配置"}</button>
            </div>
          </div>
        </div>
      )}

      {teamForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={(e) => { if (e.target === e.currentTarget) setTeamForm(null); }}>
          <div className="surf-card border b-strong rounded w-full max-w-lg shadow-2xl overflow-hidden">
            <div className="p-4 border-b b-subtle">
              <h3 className="fs-16 font-semibold text-[var(--fd-fg-100)]">{teamForm.id ? "编辑团队" : "新建团队"}</h3>
            </div>

            <div className="p-4 space-y-4">
              <div>
                <label className="block fs-12 text-[var(--fd-fg-70)] mb-1">团队名</label>
                <input className="apix-input w-full px-3 py-1.5 fs-13" placeholder="例如：核心架构攻坚组" value={teamName} onChange={(e) => setTeamName(e.target.value)} />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="fs-12 text-[var(--fd-fg-70)]">成员 chips</label>
                  <span className="fs-11 text-[var(--fd-fg-50)]">已选 {teamMembers.size} 名</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {agents.map((a) => {
                    const active = teamMembers.has(a.id);
                    return (
                      <button
                        key={a.id}
                        type="button"
                        className={`px-2.5 py-1 rounded fs-12 border ${active ? "bg-[var(--fd-bg-3)] border-[var(--fd-line-strong)] text-[var(--fd-fg-100)]" : "bg-[var(--fd-bg-0)] b-subtle text-[var(--fd-fg-50)]"}`}
                        onClick={() =>
                          setTeamMembers((prev) => {
                            const next = new Set(prev);
                            if (next.has(a.id)) next.delete(a.id);
                            else next.add(a.id);
                            return next;
                          })
                        }
                      >
                        {a.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t b-subtle">
                <div>
                  <div className="fs-12 text-[var(--fd-fg-70)]">团队模型链（可选）</div>
                  <div className="fs-11 text-[var(--fd-fg-50)]">按此团队整体指派任务时生效；留空则用任务默认链</div>
                </div>
                <input
                  className="apix-input w-full px-3 py-1.5 fs-12 font-mono-code"
                  placeholder="留空则用任务默认链，或输入 provider/modelId"
                  value={teamChain}
                  onChange={(e) => setTeamChain(e.target.value)}
                />
              </div>
            </div>

            <div className="px-4 py-3 bg-[var(--fd-bg-1)] border-t b-subtle flex items-center justify-end gap-2">
              <button className="btn-secondary px-3 py-1.5 fs-12" onClick={() => setTeamForm(null)}>取消</button>
              <button className="btn-primary px-3 py-1.5 fs-12" disabled={teamBusy} onClick={() => void saveTeam()}>{teamBusy ? "保存中…" : "保存"}</button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-4 right-4 z-50 pointer-events-none">
          <div className="surf-card border b-strong rounded px-3.5 py-2.5 shadow-xl flex items-center gap-2.5 t-base">
            <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[var(--fd-info)]" />
            <span className="fs-12 text-[var(--fd-fg-100)]">{toast}</span>
          </div>
        </div>
      )}
    </div>
  );
}
