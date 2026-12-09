# Apix v2 多智能体任务（Fleet）功能文档

> 状态：v2 已落地骨架与主链路，可用性缺口集中在"可观测 / 可控制 / 可恢复"三面。
> 本文既是功能说明，也是缺口台账——每一条断言都附代码位置，便于后续逐项销账。
> 更新纪律：修完一条就把对应条目移入"已验证可用"，不留"已修复"注记。

---

## 1. 定位与边界

多智能体任务（Fleet）解决的是**一句需求 → 一张 DAG 分工 → 多个会话并行执行 → 机器+主控双重验收 → 产物落地**这一整条链路。

| 维度 | 聊天会话 | 多智能体任务 |
|---|---|---|
| 执行者 | 单个 pi 会话 | 主控（leader）+ N 个工人（worker）会话 |
| 模型来源 | composer 里选的模型 | `fleet-models.json` 的模型链（per-agent / 任务默认） |
| 产物位置 | 项目目录（直接改） | 独立 workspace 目录（git 版本化，不回灌项目） |
| 验收 | 人看 | check 节点机器验收 + 主控证据验收 |
| 身份 | composer 绑定 chip | 调度智能体（fleet agent，按 role 匹配） |

**边界**：leader 无工具、只做 JSON 决策；worker 有完整工具面、只做自己节点；两者都跑在同一个 pi-host 进程里（每会话 2-3MB 边际内存）。

---

## 2. 架构

### 2.1 模块

| 模块 | 职责 |
|---|---|
| `core/fleet/types.rs` | 全部领域类型：任务/子任务/事件/计划卡/智能体/团队/设置 |
| `core/fleet/orchestrator.rs` | 状态机与调度：tick、派工、check、返工、会诊、验收、恢复 |
| `core/fleet/service.rs` | 装配层：CRUD + clarify/plan/review 驱动循环 + worker 结算 |
| `core/fleet/leader.rs` | 主控运行时：模型端口 + 链式故障转移 + 协议纠错重试 |
| `core/fleet/leader_port.rs` | 主控模型端口实现（pi-host 会话，300s 超时） |
| `core/fleet/leader_prompt.rs` | 主控提示词与输出契约（澄清/规划/验收/会诊） |
| `core/fleet/plan.rs` | 计划卡结构校验（节点 id/角色/brief/产物/依赖） |
| `core/fleet/worker.rs` | 工人提示词组装、事件分类、看门狗参数 |
| `core/fleet/pihost_worker.rs` | 工人执行面：spawn/abort、静默与硬超时扫描、结算 |
| `core/fleet/store.rs` | SQLite 持久化（tasks/subtasks/events/artifacts/budget/playbooks/agents/teams/leases） |
| `core/fleet/workspace.rs` | 每任务 git 工作区（init + checkpoint） |
| `core/fleet/check_runner.rs` | check 节点命令执行与输出截断 |
| `core/fleet/review_evidence.rs` | 验收证据采集（工作区文件清单与摘要） |
| `core/fleet/models.rs` | 模型链配置（per-agent + 默认 + 产品默认） |

### 2.2 进程模型

```
Tauri main process
 ├─ pi-host (单进程多路复用)
 │    ├─ leader 会话（无工具，systemPrompt=输出契约）
 │    └─ worker 会话 × N（有工具，systemPrompt=角色设定+派工单）
 ├─ fleet service（tick 驱动状态机）
 └─ SQLite（fleet.db）
```

### 2.3 状态机

任务：`intake → clarify → plan → awaiting-plan-approval → dispatch → monitor → review → (done | awaiting-deliverable-approval) → done`，旁路 `paused / canceled / failed`。

子任务：`queued → blocked → running → (done | rework | failed | skipped | consulting)`。

### 2.4 关键参数（当前实际生效值）

| 参数 | 值 | 位置 |
|---|---|---|
| 主控调用超时 | 300s | `leader_port.rs:30` |
| 工人静默超时 | 15min | `worker.rs:9` |
| 工人硬超时 | `timeoutMinutes` 或 静默×8 | `worker.rs:238` |
| 子任务自动重试 | 2 次 | `orchestrator.rs:90` |
| 租约 TTL | 5min（**从不续期**） | `orchestrator.rs:107` |
| 并发上限 | 计划卡 `budget.concurrencyCap`，缺省 **u32::MAX** | `orchestrator.rs:249` |
| 模型故障转移 | 单模型连续失败 3 次切下一级 | `leader.rs` / `pihost_worker.rs` |

---

## 3. 端到端流程

1. **建任务**：`fleet_create_task(projectId, title, intake, agentIds?)` → 状态 `intake`，初始化 workspace（git init）。
2. **澄清**：战争房间自动 `fleet_step_clarify` → 主控要么提问（写入 clarify_log），要么判定 `ready`（产出 goal/deliverables/boundary）并**自动进入规划**。
3. **规划**：主控输出计划卡（节点/角色/brief/依赖/预期产物/check 命令/预算/consent）→ `validate_plan_card` 结构校验 → 进入 `awaiting-plan-approval`。
4. **批准**：人工批准 → `approve_plan` → `dispatch`；可带理由驳回，主控重新规划。
5. **调度**：`tick` 按依赖就绪 + 并发上限派工；`check` 节点直接机器执行。
6. **执行**：工人会话按模型链 spawn（失败逐级回退）；事件心跳续活；静默/硬超时结算失败。
7. **结算**：`handle_worker_done` → 成本落账 → 成功则收集预期产物 → `complete_subtask` → 重新 tick。
8. **验收**：全部节点 done/skipped → `review` → 自动 `run_review`（证据=工作区文件 + check 输出）→ 通过 / 返工 / 判定不可能。
9. **交付**：通过 → 直接 `done`（**注意：见缺口 #7，"待批交付"状态不可达**）。

---

## 4. 模型与故障转移

### 4.1 配置

`<userData>/fleet-models.json`：

```json
{
  "defaultChain": [
    { "provider": "qoder", "modelId": "DeepSeek-Flash" },
    { "provider": "AI-VBV", "modelId": "deepseek-v4.1-flash-1017" }
  ],
  "agents": { "<agentId>": [ { "provider": "...", "modelId": "..." } ] }
}
```

解析优先级：**任务 agentIds 命中链 → 任务默认链 → 产品默认链**（`models.rs:resolve_chain`）。永不为空。

### 4.2 故障转移（方案 A）

单模型连续 3 次失败才切下一级；全链失败时错误里带完整轨迹。leader 与 worker spawn 两侧都覆盖。

### 4.3 缺口

- 切换**不写事件**：`ModelFailover` 类型与 UI 标签都在，实际只打 stderr。
- `FleetSettings.model_failover_threshold` 是死字段（值硬编码为 3）。
- 曾经的"轻活/重活分档"（A8）被单链取代：澄清/规划/验收现在同一模型，规划质量与成本无法分别调。
- 链只按 agent 维度配置，**没有按节点/按阶段**（`model_chain_override` 永远 None）。

---

## 5. 信息共享与同步（重点）

### 5.1 现在共享什么

| 通道 | 内容 | 时机 |
|---|---|---|
| 工作区目录 | 所有工人写同一个 `workspace_dir` | 全程 |
| 上游产物 | **仅路径列表**（`orchestrator.rs:upstream_artifacts_for`） | spawn 时一次性快照 |
| 任务目标 | `understanding.goal` 一句 | spawn 时 |
| 授权 | `consent`（网络出站/高危动作） | spawn 时 |
| 角色设定 | agent.systemPrompt | spawn 时（作为 systemPrompt，抗压缩） |
| 返工原因 | `result_summary` 以"返工原因"开头时注入 | 返工时 |

### 5.2 现在不共享什么

- **产物内容与摘要**：只给路径，工人得自己去读；依赖方的 `result_summary` 完全不传。
- **兄弟节点进度**：并行节点互相不可见（谁改了什么、改到哪一步）。
- **deliverables / boundary**：`understanding` 只传 goal，交付物清单与"不做什么"没进工人提示词 → 越界风险。
- **运行时消息**：工人无法向主控提问，主控也无法中途给工人追加指令（会诊只从 check 连败触发，且是主控单方决策）。
- **共享黑板/草稿区**：没有 blackboard、没有约定文件（只有可选的 `worklog.md` 被观测，不强制）。

### 5.3 结构性风险

1. **并发写同一文件无协调**：两个节点同改一个文件 = 后写覆盖，且不会报错。
2. **一次性快照**：上游在 spawn 之后新增的产物，下游永远看不到（除非重跑）。
3. **靠约定不靠契约**：产物格式、命名、目录结构全靠提示词里的"预期产物"，没有 schema 校验（check 节点是唯一的机器闸门，但可选）。
4. **回滚粒度粗**：workspace 有 git checkpoint，但返工只重跑节点，不回滚到某 checkpoint。

**结论**：当前是"**共享文件系统 + 一次性快照注入**"，不是真正的"运行时信息同步"。跨节点协作强度越高（改同一批文件、需要互相等），越容易出问题。

---

## 6. 自学习（重点）

### 6.1 现在有什么

| 机制 | 实现 | 生效点 |
|---|---|---|
| 预案沉淀（playbook） | 验收通过时把计划卡 JSON 存库（按 goal 去重） | `service.rs:303-318` |
| 预案复用 | 规划时注入最近 5 条计划的骨架 | `service.rs:259` |
| 智能体计数 | `stats.tasks` / `stats.succeeded` 自增 | `orchestrator.rs:283,527` |
| 智能体铸造 | 女娲按对话创建 persona（提示词层） | 会话侧 |

### 6.2 缺什么

1. **预案使用次数不自增**：`use_count` 只在插入时写 0/1，从不递增 → 无法按"真的有用"排序，复用价值无法评估。
2. **失败教训不沉淀**：返工原因、check 失败输出、会诊结论都只进事件流水，不进任何"经验库"；下次同类任务会重犯。
3. **`knowledge_dir` 只存不读**：智能体档案里的知识目录从未注入工人提示词 → 没有"角色专属记忆"。
4. **没有能力画像**：只有 tasks/succeeded 两个计数，没有按角色/按任务类型的成功率、平均返工次数、耗时 → 规划时无法"按擅长程度派活"。
5. **没有用户偏好记忆**：你的驳回理由、澄清偏好、验收口味不沉淀，每次从零开始问。
6. **没有技能进化**：智能体的 systemPrompt 不会因为表现差而被修订（女娲只在铸造时写一次）。
7. **没有评测回路**：没有离线回放/对比（同一 intake 换模型/换提示词跑一遍），无法判断"改进了没有"。

**结论**：目前只有"**计划骨架记忆**"这一层最浅的自学习，且因为 `use_count` 不自增，连"哪个预案更好用"都学不到。角色能力、失败教训、用户偏好三层完全空白。

---

## 7. 编排框架问题（按严重度）

### P0 —— 会直接导致"任务失控/卡死/烧钱"

| # | 问题 | 证据 | 后果 |
|---|---|---|---|
| 1 | 取消/暂停不中止在跑的工人 | `orchestrator.rs:682-716` 只改状态，不调 `abort_worker` | 取消后 token 继续烧到自然结束 |
| 2 | 崩溃恢复未接线 | `orchestrator.rs:717 recover()` 零调用点 | 重启后 Running 节点永久卡死 |
| 3 | 并发缺省无上限 | `orchestrator.rs:249-254` 缺省 `u32::MAX`；`default_concurrency_cap` 死字段 | 大计划一次起 N 个会话，内存爆 |
| 4 | 预算只有账本没有闸 | `budget_totals()` 零调用；`maxCostUsd/maxTokens` 死字段 | 超预算不停任务 |
| 5 | 工人权限档不生效 | `permission_profile` 只存不读；spawn `tools=None, boundary=false` | 工人拿全工具面，档案权限形同虚设 |
| 6 | 澄清上限未执行 | `clarify_capped()` 零调用 | 主控可无限追问，永不进规划 |
| 7 | 租约从不续期 | 全仓无 `renew_lease` | 5 分钟后租约恒过期；配合 #2 使恢复逻辑无意义 |

### P1 —— 语义断链

| # | 问题 | 证据 |
|---|---|---|
| 8 | "待批交付"状态不可达；`deliver()` 无 IPC | `orchestrator.rs:576` |
| 9 | resume 一律回 Dispatch（暂停在 Review 会被拉回调度） | `orchestrator.rs:692-698` |
| 10 | 返工无上限（`max_rework_rounds` 死字段） | `types.rs:106` |
| 11 | 模型切换不落账（`ModelFailover` 从不发射） | `leader.rs` / `pihost_worker.rs` |
| 12 | 工人空闲回收未实现（`WorkerSlept/Woke` 从不发射，`worker_idle_ttl_ms` 死字段） | `types.rs:102` |
| 13 | 逐动作审批流不存在（`ApprovalRequested` 从不发射） | `types.rs:100` |
| 14 | spawn 失败把节点留在 Running（错误从 tick 冒泡，节点无结算） | `orchestrator.rs:279` |
| 15 | 无任务级互斥：tick 从 6 处并发调用，读-改-写无锁 | `orchestrator.rs` 多处 |
| 16 | 事件全量加载、无分页（`list_events_after` 无 IPC） | `store.rs:list_events` |

### P2 —— 体验与工程

| # | 问题 |
|---|---|
| 17 | 主控无工具、单次调用、只有结构校验，没有第二意见/批判者角色 |
| 18 | 计划卡不能按节点换模型（`model_chain_override` 永远 None） |
| 19 | 团队只有 roles，无团队级模型/预算/模板 |
| 20 | persona 与调度智能体两套存储（现靠同名镜像补丁） |
| 21 | 任务列表只增不减（无归档/删除） |
| 22 | 无完成通知（切走页面即错过） |
| 23 | 无单节点重跑（只有 skip） |
| 24 | 产物不回灌项目（workspace 独立） |
| 25 | agent stats 无 failed 计数 → 成功率虚高 |
| 26 | FleetPage 全中文硬编码，未接 i18n |
| 27 | `leader_persona` 永远 None，主控人格无入口 |

---

## 8. 已验证可用（不要重复怀疑）

- 澄清→规划→批准→调度→验收主链路（56 个 fleet 单元测试通过）
- DAG 依赖、返工、自动重试（2 次）、check 机器验收、会诊
- 失败节点会让任务进入 `failed`（`orchestrator.rs:304-311`）
- 工人会话在完成/中止/超时时都被销毁（无泄漏）
- 计划角色校验（`unknown-role` 拒绝）
- 模型链 + 3 strikes 故障转移（本轮新增）
- 事件流水、车道视图、计划卡、暂停/恢复/取消/跳过（状态层面）
- 侧栏"团队"列表实时刷新与按团队归属（本轮修复）
- 工人 systemPrompt 走真 system prompt（抗压缩）

---

## 9. 里程碑建议

**M1 安全与正确性**：#1 取消杀工人、#2 恢复接线、#3 并发读设置、#4 预算闸门、#5 权限档、#6 澄清上限、#7 租约续期

**M2 可观测与可控**：工人会话落盘并可从车道点开、产物面板、用量面板、#8 交付闸门、#16 事件分页

**M3 信息同步升级**：产物摘要注入（不只路径）、deliverables/boundary 进提示词、并发写协调（节点声明写入范围）、可选黑板文件

**M4 自学习**：#2 失败教训库、预案 `use_count` 与效果评估、能力画像进规划、knowledge_dir 注入、评测回放

---

## 10. 代码索引

| 关注点 | 位置 |
|---|---|
| 状态机与调度 | `v2/src-tauri/src/core/fleet/orchestrator.rs` |
| 装配与驱动循环 | `v2/src-tauri/src/core/fleet/service.rs` |
| 主控提示词/契约 | `v2/src-tauri/src/core/fleet/leader_prompt.rs` |
| 工人提示词 | `v2/src-tauri/src/core/fleet/worker.rs:build_worker_prompt` |
| 工人执行面 | `v2/src-tauri/src/core/fleet/pihost_worker.rs` |
| 持久化表结构 | `v2/src-tauri/src/core/fleet/store.rs` |
| 模型链 | `v2/src-tauri/src/core/fleet/models.rs` |
| IPC 命令 | `v2/src-tauri/src/ipc.rs`（fleet_*） |
| 战争房间 UI | `v2/ui/src/pages/FleetPage.tsx` |
| 智能体/团队 UI | `v2/ui/src/pages/RosterPage.tsx` |
| 侧栏团队列表 | `v2/ui/src/components/Sidebar.tsx:TeamsList` |

---

## 11. 参考实现：Raven 与 Harness² 的可借鉴机制

两个外部项目（2026）都在解决"让 agent 系统自我改进"，但形态不同：一个是平台，一个是论文级框架。对 Apix 的价值在于**方法论**，不在代码。

### 11.1 Raven（EverMind-AI，Apache-2.0）

**是什么**：harness-of-harnesses，面向递归自我改进（RSI）的多智能体平台。Host Agent 生成 DAG 并调度专家 agent，内置 `evolver/` 做 harness 自进化，EverOS 做跨会话记忆，另有多智能体轨迹瀑布视图与编排基准（Node F1 / Edge F1 / 偏序准确率）。

**值得抄的四个机制**：

1. **evolver 漏斗纪律**：便宜筛选（K=1 小任务集）→ 幸存者 K=3 确认 → 三道闸门（有足够有效测量 / 补丁真的被执行 beacon / 与基线的配对显著性）→ 只提升通过者。候选补丁以 **git commit** 形式存在，可回滚、可审计。
2. **WHY / WHERE 分类**：每轮只针对一两个**失败原因类**（如"未验证就收工"）和明确的**代码位置**。我们现在返工原因是一段自由文本，无法聚合统计。
3. **密封测试集**：测试集评分存在决策路径读不到的地方，只在最后开封一次——防止"对着测试集调参"的自欺。
4. **轨迹瀑布**：整场 run → 单步的可视化，正好对应我们"工人会话不可见"的缺口。

**不要抄**：它的平台层（EverOS、桌面端、docker、自己的 agent 栈）。那是另一个产品，与我们重叠且更重。

### 11.2 Harness²（google-research，Apache-2.0）

**是什么**：把"harness"定义为模型周围的系统（提示词、工具、记忆、技能、编排），并做两级递归优化，模型权重固定。

**核心结构**：

- **八个可编辑组件**：system prompt / guardrails / memory / tool guidance / subagents / skills / scripts / plugins。
- **任务级递归**：Propose–Probe–Compose——提出编辑、在同一任务上探测效果、用**行为对比**（不是 ground truth）合成改进版。
- **进化级递归**：把采纳的 harness 与**有证据支撑的教训**写进一个持久的"改进 harness"，指导后续任务。
- **两种扩展方式**：parallel（宽探索）与 sequential（深精修），`--k` 控制预算。

**对我们的直接意义**：它给了我们一份"**到底该改什么**"的清单。我们现在的自学习只会沉淀"计划骨架"（playbook），而真正的可进化面是上面八项——其中 **guardrails（= 我们的 permission_profile）** 和 **memory（= 我们的 knowledge_dir）** 在我们代码里都是**只存不读的死字段**。

**不要抄**：它的 Python/uv 基准设施（JobBench / LAB / WorkBuddy-Bench）与 OpenCode/Codex 执行器——我们有自己的 fleet 与 pi-host，只需要它的**评价范式**。

### 11.3 映射到我们的缺口

| 我们的缺口（§6） | 借鉴机制 | 最小落地形态 |
|---|---|---|
| 失败教训不沉淀 | Raven WHY 分类 + Harness² 教训库 | 子任务失败/返工加结构化 `failureClass` + `evidenceRef`；教训按"组件 × 触发条件"入库，注入 leader/worker 提示词并限 token 预算 |
| 预案只有骨架、无效果评估 | Raven 漏斗（筛选→确认→闸门） | 预案记录 `useCount` + 采纳后的 check 通过率/返工数；低效预案自动降权 |
| 无评测回路 | Raven 密封测试 + Harness² 对比法 | 用历史任务做迷你基准：同 intake 跑候选 harness，k=1 筛选、k=3 确认；闸门=有效运行/候选真的生效/配对显著 |
| 能力画像空白 | Raven 编排基准指标 | 从事件流水派生：按角色统计 check 通过率、返工率、平均耗时、token 成本 |
| 工人不可见 | Raven 轨迹瀑布 | 工人会话落盘 + 车道点击展开到 step 级时间线 |
| `knowledge_dir` / `permission_profile` 死字段 | Harness² 组件清单 | 分别接进工人 systemPrompt 与 spawn 的 tools/boundary |

### 11.4 落地顺序（重要）

**先做 §9 的 M1，再谈进化。** 理由很硬：RSI 循环靠"大量试验 + 可重复测量"成立，而我们的底座现在**取消不生效、崩溃不恢复、并发无上限**——在这样的底座上跑几十轮试验，得到的是噪声和账单，不是改进。

建议顺序：M1（安全正确性）→ M2（可观测：轨迹瀑布 + 产物/用量面板）→ M3.5（定义可进化面：八组件清单落到配置结构）→ M4（失败分类 → 教训库 → 迷你基准 → 采纳闸门）。

### 11.5 成本现实

Raven 自己给了数据：一轮真实进化的成本**主要来自被测 agent 的评估**（冷启动 train×K，加上每个幸存候选约一整轮 train×K），循环自身 LLM 调用只占小头。换算到我们：一个 6 节点任务 × k=3 × 10 个候选 ≈ 180 次 worker 会话。**没有预算闸门（缺口 #4）之前不要开这个循环。**

---

## 12. 产品与架构层缺口（补充审计）

§7 的 27 条是"照着已有代码找洞"。本节补的是**换一个提问方式**才会暴露的问题：如果把 fleet 当产品交付，还差什么。

### 12.1 交付路径是断的

| 缺口 | 证据 | 后果 |
|---|---|---|
| workspace 成果**不回灌项目** | 全仓无 `merge_workspace` / `apply_to_project` | 任务跑完，成果躺在一个隐藏目录里，用户拿不到 |
| 无 diff 评审界面 | 无相关 IPC/UI | 无法在合入前看"改了哪些文件、改了什么" |
| 无任务归档/删除 | 全仓无 `delete_task` | 任务列表只增不减，一年后不可用 |
| 产物无浏览/下载 | `list_artifacts` 无 IPC | 只能去文件管理器里翻目录 |

**这是"最终版"的第一否决项**：一个任务系统跑完不交付，等于没跑完。

### 12.2 进程级单点

| 缺口 | 证据 | 后果 |
|---|---|---|
| 全部 worker 跑在**同一个 pi-host 进程** | `pihost_worker.rs` 复用单 host | 一次 OOM/崩溃，所有任务的工人同时失联 |
| **HostExited 无人订阅**（fleet 侧） | `HostExited` 仅 `ipc.rs:1347` 事件桥消费 | 崩溃后子任务永远停在 Running，不失败不重试 |
| **无自动重启** | `pihost` 无 respawn 逻辑 | 崩溃即终局，需手动重启应用 |
| **无全局并发上限** | 无 `global_concurrency` / `max_tasks` | N 个任务 × 无上限并发 = 内存雪崩 |
| 无任务队列/公平调度 | tick 各自为战 | 后来的任务可能饿死先来的 |

### 12.3 安全边界缺失（unattended 场景最致命）

| 缺口 | 证据 | 后果 |
|---|---|---|
| 工人 spawn 传 `tools=None, boundary=false` | `pihost_worker.rs` | 工人拿**完整工具面**，且不追加范围纪律 |
| `permission_profile` 只存不读 | 全仓 0 处消费 | 档案里配的权限档形同虚设 |
| 无逐动作审批 | `ApprovalRequested` 从不发射 | 高危命令无人工闸门 |
| consent 只在计划批准时一次性授权 | `approve_plan` = 签名 | 之后工人做什么都在授权内，无二次确认 |
| 无路径 jail | 工人 cwd=workspace，但工具无限制 | 理论上可写出工作区 |

### 12.4 产品完整性

- 建任务只支持"标题 + 需求 + 选一个智能体"：**无模板、无附件、无定时/触发**
- **无完成通知**（切走页面即错过）
- **无跨项目任务视图**（`list_tasks(project_id)`，侧栏按项目聚合）
- **团队只有 roles**：无团队级模型链、无团队预算、无模板导入导出
- **persona 与调度智能体双存储**（现靠同名镜像）
- **无 i18n**（FleetPage 全中文硬编码）
- 无"任务复制/重跑整单"（只有单节点 skip）

### 12.5 工程底座

- fleet.db **无 schema 版本号**（`PRAGMA table_info` 探测式迁移），跨版本演进会脆
- 事件表**无界增长**，无快照/归档
- **无端到端测试**：有 56 个单元测试 + mock 端口，但没有"真 pi-host 跑通一个小任务"的 e2e，也没有 chaos（杀 host / 杀 worker）
- **无指标与追踪**：token/耗时/成功率只有零散事件，无聚合指标、无 trace 关联

### 12.6 "最终版"的判定标准（DoD）

一个多智能体任务功能可以称为最终版，需要同时满足：

1. **交付闭环**：成果可 diff 评审 → 一键回灌项目 / 导出 → 任务可归档
2. **可靠性**：取消即停、崩溃可恢复、单任务失败不拖垮其它任务、重启后状态一致
3. **安全**：权限档生效、高危动作有闸门、工人不可越界写、consent 可中途收紧
4. **可观测**：每个工人可点开看轨迹、产物可见、成本可见、失败有归类
5. **可控成本**：并发与预算有硬闸，超限即停
6. **可进化**：失败归类 → 教训沉淀 → 采纳有闸门（§11）

当前满足度：1 缺 90%、2 缺 70%、3 缺 85%、4 缺 80%、5 缺 100%、6 缺 95%。

### 12.7 明确不做（防止无限扩张）

- 不做 EverOS 级跨会话长期记忆（超出产品范围）
- 不做自建基准套件（用历史任务做迷你基准即可）
- 不做 IM 平台接入（外部连接 tab 只是占位，不在此轮）
- 不做多机分布式调度（单机多进程足够）

---

## 13. 实现进度（M0–M4 落地记录）

> 本轮按 §9 路线把 M0–M4 的主干落地。每条都带"验收方式"，未完成的明确列在 13.6。

### 13.1 M0 安全边界（已落地）

| 项 | 实现 | 验收 |
|---|---|---|
| 工人权限档生效 | `core/fleet/policy.rs` 注入 `fleet-worker` 档（workspace 限定写入、危险 bash 不弹窗、敏感文件拒绝），spawn 前写 `sessionLevels[fw-*]`，settle/abort/spawn 失败三条路径都清理 | `cargo test --lib fleet` 中 policy 三条测试 |
| 范围纪律 | 工人 spawn `boundary=true` | 代码可见 |
| 高危不挂 5 分钟 | `fw-` 会话的 security ask 立即 deny 并记 `ApprovalRequested` | 事件流水出现"审批请求" |
| 并发硬上限 | settings `fleet.concurrencyDefault`（3）/`maxConcurrentTasks`（2），全局 worker 预算 = 两者乘积；`tick` 超限不派工 | 大计划不再一次起 N 个会话 |

### 13.2 M1 正确性（已落地）

| 项 | 实现 |
|---|---|
| 取消/暂停真停工人 | `cancel_task`/`pause_task` 改 async，`abort_live_workers` 逐个 abort 并释放租约 |
| 崩溃恢复 | 启动 `recover_orphans()` 把 Running 全部重排队；`HostExited` 事件把在跑节点按失败结算；pi-host 本身由 `ensure_host()` 惰性重启 |
| 预算闸门 | `tick` 前置检查 tokens/duration，超限 → `BudgetWarning` + 暂停任务 |
| 澄清上限 | 达上限不再追问，直接用 intake 组 understanding 进规划 |
| 租约续期 | 60s 心跳 `renew_lease` |
| spawn 失败 | 不再留 Running：记一次重试并结束本轮调度 |
| 故障转移落账 | leader 与 worker 切换模型都写 `ModelFailover` 事件 |
| resume 语义 | 全部节点终态 → 回 Review，否则回 Dispatch |

### 13.3 M2 交付闭环（已落地，13.6 有未做项）

- 产物 / 用量 / 变更三块面板在战争房间顶部（`DeliveryPanel`）
- 工作区 diff（基线为首个提交）可展开补丁
- **回灌项目**：先 dry-run 出计划 → 确认执行；项目侧文件与基线不一致判冲突并跳过；被覆盖文件备份到 `<userData>/fleet-apply-backup/<taskId>/`
- 任务删除（台账级联删除，工作区目录保留）
- 交付闸门：`settings.fleet.requireDeliverableApproval=true` 时验收通过停在 `awaiting-deliverable-approval`，界面出「确认交付」

### 13.4 M3 信息同步（已落地主干）

- 工人提示词新增：交付物、边界、上游结论（依赖节点 result_summary 截断 200 字）
- 计划节点可选 `writeScope`，校验越界路径，落库时折进 brief（工人看到"只允许改动这些路径"）
- 工人必须写 `handoff.md`（结论 / 接口 / 未决项），下游可直读

### 13.5 M4 自学习（已落地主干）

- `FailureClass` 七分类 + 关键词派生，失败与返工都入库（`failures` 表，按角色可统计）
- 验收驳回理由自动沉淀为 lesson（`lessons` 表），工人 spawn 时注入本角色 + 通用教训各取前 3 条（走 system prompt，抗压缩）
- 预案 `use_count` 真正自增，`list_playbooks_limited` 改为按使用次数 + 时间排序
- 角色失败分布查询 `failure_classes_by_role`（能力画像原料）

### 13.6 补齐记录（原"仍未做"项已全部落地）

| 项 | 实现 |
|---|---|
| 工人会话可在界面点开 | subtasks 新增 `session_file` 列；spawn 从 pi-host 返回里取 `sessionFile` 落库；车道卡片出「会话」按钮，`sessions_scan_one` 扫单个文件后用现有会话详情页打开 |
| 教训注入 leader 规划 | `draft_plan` 增 `lessons` 参数，`build_plan_prompt` 出「历史教训」段（最多 5 条） |
| 并行写冲突预警 | 每节点 spawn 时记 `base_sha`，结算时算自身改动文件 → `FilesChanged` 事件；与同任务其它节点改动取交集 → `ScopeConflict` 事件（车道与流水可见） |
| 教训采纳计数 | `lesson_injections` 记录注入；任务**零返工通过**时 `adopted_count += 1`，排序真正反映"帮上忙" |
| 预案效果化 | 注入时只记 `playbook_injections`，**计划被批准**才 `use_count += 1`；排序按使用次数 + 时间 |
| 回灌健壮性 | 基线比对改字节级（二进制安全）；unix 保留可执行位；相同内容视为已同步不误报冲突；git 路径关闭引号 |
| 结算幂等 | `handle_worker_done` 只处理 Running/Consulting，HostExited 与工人终态双到达不再多扣重试 |
| 任务重跑 | `fleet_clone_task` + 战争房间「重跑」按钮（同 intake/编制，新台账，旧任务留作对比基线） |
| 团队级模型链 | `FleetTeam.model_chain` + 团队表单链编辑器；任务按团队指派时团队链优先于任务默认链 |

### 13.7 第二轮补齐（原"仍未做"与自检残留）

| 项 | 实现 |
|---|---|
| 每任务 tick 串行化 | 进程级 per-task 守卫，嵌套调用直接跳过（不会死锁），并发结算不再交错读改写 |
| 返工上限 | `maxReworkRounds`（默认 3）：超限转主控会诊而不是盲目重试；设置页可调 |
| 事件分页 | `fleet_list_events_paged(afterId, limit)`，战争房间只取最近 600 条，不再全量重读 |
| 单节点重试 | 失败/跳过/返工节点可人工「重试」→ 重新排队并立即调度 |
| 智能体失败计数 | 终态失败累加 `failed`，成功率不再虚高 |
| 任务归档 | `archived` 标记 + 归档按钮（台账与工作区保留，只从看板隐藏） |
| 完成通知 | 任务转 done/failed 时弹全局 toast（不必守着页面） |
| 多智能体设置页 | 设置 → 运行时新增：并发、并行任务上限、返工上限、工人高危动作（拒绝/转人工）、交付确认、主控人格 |
| 逐动作审批可选 | `workerApprovalMode = "ask"` 时工人触发安全询问转人工审批层，不再一律拒绝 |
| 主控人格 | `leaderPersona` 设置实时生效（设置 > 启动配置） |
| 计划卡按节点换模型 | 计划卡每个工人节点可填 `provider/modelId`，批准后落到该子任务的模型链 |
| schema 版本 | `PRAGMA user_version = 1`，后续迁移可按代际分支 |
| 回灌字节级 + 可执行位 | 已在前一轮完成（见 13.6） |

### 13.8 明确不做（决策，不是遗漏）

| 项 | 原因 |
|---|---|
| 迷你基准 / 密封测试集 | 研究级设施，需要稳定评测预算；先让日常任务跑稳 |
| 团队模板导入导出 | 与模板市场一起做才有意义 |
| 成本定价（cost_est 恒为 0） | 缺各供应商定价表；token 计量已完整 |
| 任务模板 / 附件 / 定时触发 | 属任务创建体验的下一层，不影响执行正确性 |
| FleetPage 全量 i18n | 需先把文案抽成字典键，独立一轮做；其余页面已 i18n |
| persona 与调度智能体合并存储 | 已用同名镜像打通；合并涉及迁移风险，留作架构重构 |
| 工人空闲回收（TTL） | 工人是"一节点一进程"，结算即销毁，TTL 无适用场景 |
| 运行中收紧 consent | 已在计划批准时一次性授权；中途收紧需重开会话，收益低于复杂度 |

### 13.9 本轮验证

- `cargo test --lib fleet`：**66 passed**
- `npx tsc --noEmit`：0 错误
- 安装包构建成功（未安装——运行中的 Apix 未被触碰）
