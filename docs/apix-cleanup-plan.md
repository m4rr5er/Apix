# Apix 清理与重构计划

- 更新时间：2026-12-11
- 状态：**T1–T5、T7 已执行并验收；T6 已回退保留（原因见文末）**
- 原则：**用户只有一个人，没有兼容包袱**。不留迁移代码、不留废弃分支、不留"以后可能有用"的东西。
  唯一例外是**用户自己机器上已经存在的数据文件**——代码可以删，别人的历史数据不主动删。

---

## 0. 已完成（本批次，无需再做）

| 内容 | 说明 |
|---|---|
| 智能体（profile）系统 | 删 `RosterPage.tsx`(497 行)、`.roster-*` 18 个样式块、`.composer-agent-chip*`、`AgentProfile`/`agentProfilesList`/`agent_profiles_list`、`rosterTabAtom`、`useAgentSessionAtom`、i18n `"智能体"` 键 |
| `agent-profiles.json` 轮询 watcher | Rust 里每 1.2s stat 文件、emit 无人监听的 `agents://changed` → 整个删除 |
| 身份链路改为数字员工 | 绑定只存 `{employeeId, name}`；人格由 `employeeSpawnPrompt()` 在 spawn 时取（缓存未就绪时兜底「你是「名字」。」） |
| 输入框工具行 | 26px 一行同基线；图标统一 16px；分隔 1px 细线；发送/停止 26px；停止 = 谷歌 `stop` 实心方块 + 红底白块（含亮色主题修复） |
| 身份 pill + `+` 菜单 | `+` 菜单 = skills / 数字员工；绑定后工具行出现头像 + 名字 + hover ✕，placeholder 变「以「X」的身份回答…」 |

---

## 1. 依赖地图（决定"删什么、留什么"）

### 1.1 多智能体任务（fleet）

| 侧 | 体量 | 说明 |
|---|---|---|
| 后端 | `core/fleet/` **7849 行 / 15 文件** | orchestrator / leader / worker / store / workspace / policy / plan / review_evidence / check_runner / models / pihost_worker |
| IPC | **34 个 `fleet_*` 命令** | 任务 CRUD、澄清/规划/审批/评审、团队与 agent、模型链、预算、workspace diff / apply |
| 前端 | 直接页面 3 个 + 24 个文件有引用 | `FleetPage.tsx`(366) / `WarRoom.tsx` / `FlowEdges.tsx` / `fleet-demo.css`(35 规则) |
| 其他 | `fleet.db`（用户数据目录） | 代码删除后不再读写；**文件本身保留不删** |

### 1.2 必须保留的（fleet 名字但在服务别处）

| 保留项 | 位置 | 为什么不删 |
|---|---|---|
| `.fleet-mono` 工具类 | `app.css:1595` / `11413` | 全应用在用的等宽数字工具类（FileDrawer / UsagePage / SessionDetailPage / ArchiveTab / SecurityApprovalLayer 都在用）。**改名**为 `.num-mono` 以免留下"fleet"字样 |
| `SessionRecord.fleet_internal` 判定 | `core/sessions.rs:306` | 用户机器上可能还留着历史 fleet 内部会话（`.fleet` 工作区 / leader scratch）。留着这个过滤，否则老垃圾会话会出现在侧栏。**注释改成"历史遗留会话过滤"** |
| `SecurityApprovalLayer` | 只用到 `.fleet-mono` | 是 pi 工具级审批，与 fleet 无关 |
| 员工"模型链" | `company/types.rs` `model_chain` + 员工编辑 UI | 公司域自己的数据，不依赖 `fleet_models_*` |

### 1.3 v1（PiDeck / Electron）的智能体系统

| 侧 | 体量 | 纠缠点 |
|---|---|---|
| 后端 | `src/main/agents/` **124 KB / 10 文件** | `AgentProfileStore` / `AgentInvokeService`(一次性补全侧车) / `CompositeAgentGateway` / `agentBaseline`(台账+进化机制) / `builtinAgents` / `agentDistill*` / `agentPersonaInstruction` |
| IPC | `agentProfileIpc` / `agentInvokeIpc` / `agentDistillIpc` | 连同 `preload/index.ts` 白名单 |
| 调用方 | `src/main/ipc/sessionIpc.ts`（**发送时注入隐藏 `agentMessage`**）、`src/main/mcp/PiDeckMcpService.ts` / `piDeckMcpTools.ts`、`src/main/favorites/FavoritesStore.ts`、`src/main/fleet/FleetWorkerRuntime.ts` | 这些不是"页面"，是**发送链路**，删之前必须逐处确认替代路径 |
| 前端 | `renderer/src/components/agents/**`、`atoms/agent-atoms.ts`、`SelectionToolSettingsSection` | 智能体市场 / 蒸馏向导 / 划词工具 |
| 测试 | `tests/agentProfileStore.test.mjs`、`tests/agentMarketFilters.test.mjs` | 删实现就跟着删 |

> **注意**：v1 的 `agentBaseline`（工作台账 + 三层进化）在 v2 里已由 `company/memory.rs` + 群聊/接力承接；删 v1 时不要把这两套搞混。

---

## 2. 任务清单（按顺序做，逐个验收）

> 每个任务收尾都跑一遍 §3 的固定门禁；任何一个门禁红就停下修，不带红进入下一个任务。
> 每个任务一个 commit（用户明确说"提交"时才提交）。

### T1 · 死代码清扫（低风险，零行为变化）

- [ ] 删 `app.css` 里 `.agent-*` 共 **15 个类**（RosterPage 专用：卡片/统计/编辑删除按钮）
- [ ] 删 `.composer-actions`、`.composer-attachment*`(4)、`.composer-cascade`、`.composer-menu-right`、`.composer-menu-veil`、`.composer-model-tools`、`.composer-stats-refresh` 共 **10 个类**
- [ ] 删 `ui/src/components/WorkingMark.tsx`（22 行，0 引用）
- [ ] 删 `docs/apix-v2-*.md` 里已不存在的页面/文件描述（RosterPage、agent-profiles、智能体注入等段落）
- **验收**：`grep` 每个类名/文件 = 0 引用；`tsc`；`npm run build`
- **风险**：低。唯一注意：删 CSS 前逐个确认引用为 0（脚本化，不靠眼睛）

### T2 · 身份链路补测试（把本批改动钉死）

- [ ] 新增 `tests/apixV2EmployeeIdentity.test.mjs`，覆盖：
  - `employeeSpawnPrompt` 缓存命中 → 用 `system_prompt`
  - 缓存未命中 → 兜底「你是「名字」。」
  - `system_prompt` 为空 → 用「岗位 + 职责」拼
  - 人格超长 → 截断 8000 字
  - `refreshEmployeeCache` 删掉已不存在的员工（不再返回旧人格）
  - `pruneEmployeeBindings` 剪掉指向已删除员工的绑定，且只写一次 localStorage
- **验收**：`node --test tests/apixV2EmployeeIdentity.test.mjs` 全绿；`tsc`
- **风险**：低（纯函数）

### T3 · `seed.rs` 收敛

- [ ] 删 `core/company/seed.rs` 整个文件（`from_fleet` / `from_profiles` / `teams_from_fleet` / `seed_from_legacy`）
- [ ] 删 `company` 服务初始化里对 seed 的调用
- [ ] 删 `company` 里 seed 相关单测
- [ ] `core/settings.rs`：`VERBATIM_MIGRATIONS` 去掉 `agent-profiles.json`（fleet 相关项在 T4 一起处理）
- **理由**：公司库已有 7 名员工且幂等跳过；没有第二个用户，不再需要任何旧人格迁移
- **验收**：`cargo test --lib` 全绿；空 `company.db` 启动仍能建表（`company` 单测里已有建表用例）
- **风险**：中低。**唯一风险**：这台机器如果删掉 `company.db` 就再也没有自动种员工了（可接受，用户确认过）

### T4 · 多智能体任务下线 · 后端

- [ ] 删 `core/fleet/` 全目录（15 文件 / 7849 行）
- [ ] 删 `ipc.rs` 里 34 个 `fleet_*` 命令 + `lib.rs` 注册
- [ ] 删 `AppState` 里 fleet service 字段与初始化
- [ ] 删 fleet 相关 settings 字段（多智能体护栏 / 主控人格）——**保留 `#[serde(default)]` 结构，老 settings.json 里的多余字段会被忽略，不会读失败**
- [ ] `core/sessions.rs`：`fleet_internal` 判定**保留**，注释改为「历史 fleet 会话过滤」
- **验收**：`cargo test --lib`（同步删掉 fleet 单测）；`cargo check`；启动一次确认不 panic
- **风险**：中。fleet 与 pihost / worker 有交互，删之前先 `grep -rn "fleet::" src-tauri/src | grep -v core/fleet` 逐条确认调用点

### T5 · 多智能体任务下线 · 前端

- [ ] 删 `pages/FleetPage.tsx`、`pages/WarRoom.tsx`、`pages/FlowEdges.tsx`、`fleet-demo.css`
- [ ] 删 `App.tsx` 的 fleet 路由 / `PAGE_META.fleet` / `FleetToastNotifier` / `main.tsx` 的样式 import
- [ ] 删 `Sidebar` 的「团队」段与 `TeamsList`、`teams` 段 id、`fleetOpenTaskIdAtom` 深链
- [ ] 删 `SettingsModal` 的「多智能体」设置块、`SettingsPage` 对应镜像
- [ ] 删 `atoms.ts` 的 `PageId "fleet"`、fleet 相关 atom；旧 localStorage `apix.ui.page === "fleet"` 归一到 `company`
- [ ] 删 `bridge.ts` 的 fleet 类型与 34 个封装
- [ ] `.fleet-mono` → **改名** `.num-mono`（全仓替换，含 `app.css` 与所有使用点）
- [ ] `CompanyPage` 里「任务视图随 P2 接入 fleet 台账」提示改写为「回合记录」
- **验收**：`tsc`；`npm run build`；`grep -rn "fleet" ui/src` 只剩 `.num-mono` 改名后的注释；手动冒烟（侧栏三段 / 数字员工 / 群聊 / 会话页输入框）
- **风险**：中。`UsagePage` / `GitPage` / `TerminalPage` 有零散 fleet 引用，逐个确认是不是只有 `.fleet-mono`

### T6 · v1（PiDeck）智能体系统下线

- [ ] 先出**依赖图**：`grep -rn "AgentProfileStore\|agentInvoke\|agentDistill\|agentBaseline" src/`，逐条标注"删 / 保留替代"
- [ ] 删 `src/main/agents/**` 10 个文件
- [ ] 删 `src/main/ipc/agentProfileIpc.ts` / `agentInvokeIpc.ts` / `agentDistillIpc.ts` + 注册 + preload 白名单
- [ ] 改 `src/main/ipc/sessionIpc.ts`：去掉 `agentMessage` 注入路径（发送只发用户文本）
- [ ] 删 `src/main/mcp/` 里对 agent 一次性调用的工具（保留 MCP 其它能力）
- [ ] 删 `src/main/favorites/FavoritesStore.ts` 里对 agent 的引用；`fleet/FleetWorkerRuntime.ts` 的 agent 依赖（fleet 后端在 T4 已删，这里确认 v1 是否还有 fleet）
- [ ] 删 `renderer/src/components/agents/**`、`atoms/agent-atoms.ts`、`App.tsx` 路由、`SelectionToolSettingsSection` 里的智能体段
- [ ] 删 `tests/agentProfileStore.test.mjs`、`tests/agentMarketFilters.test.mjs`
- **验收**：v1 `npm run typecheck`；`npm test` 针对性跑受影响测试；`grep -rn "智能体" src/` = 0（历史 CHANGELOG 除外）
- **风险**：**高**。这是发送链路改动，必须在 T4/T5 之后单独做，且做完要真跑一条 v1 会话确认能发能收

### T7 · 文档与规则同步

- [ ] `AGENTS.md`：删除/改写「例外四」里 v1 一次性补全侧车（提示词增强 + 智能体调用 + 输入预测）中与智能体相关的部分（提示词增强、输入预测若仍保留则单独成条）
- [ ] `docs/` 下涉及智能体 / fleet 的章节同步
- [ ] 本文件收尾：`状态` 改为「已执行」，逐条打勾并附验收记录
- **验收**：`grep -rn "智能体\|多智能体任务" docs/ AGENTS.md README.md` 只剩历史记录性质的内容

### T8 · 总体质量检查（全部做完后）

见 §4。

---

## 3. 每个任务的固定门禁（照抄执行）

```
[ ] grep 本任务目标符号 = 0（或只剩有意保留项）
[ ] cd v2/ui && npx tsc --noEmit -p tsconfig.json
[ ] cd v2/ui && npm run build            （记录首包 KB，与 421 KB 基线对比）
[ ] cd v2/src-tauri && cargo test --lib   （基线 183 passed，删测试后记录新基线）
[ ] node --test tests/apixV2*.mjs         （8/10 通过；2 个红灯为 NuwaForge 历史遗留）
[ ] git diff --stat 只包含本任务文件
[ ] 手动冒烟：打开应用 → 侧栏三段 → 数字员工名册 → 群聊发一条 @消息 → 会话页输入框（+、身份 pill、发送/停止）
```

---

## 4. 总体质量检查（T8）

1. **代码面**
   - `grep -rn "智能体" v2/ui/src v2/src-tauri/src src/` → 只剩注释里说明历史的句子
   - `grep -rn "fleet" v2/ui/src v2/src-tauri/src` → 0（`.num-mono` 改名完成后）
   - `grep -rn "AgentProfile\|agent-profiles\|agent_profiles"` → 0
2. **构建面**
   - v2：`tsc` + `build` + `cargo test --lib` + `cargo build --release`
   - v1：`npm run typecheck` + 受影响测试
   - 首包体积对比（当前 421 KB），删除 fleet 后应进一步下降
3. **运行面**（真机，`pipe8.ps1` 出包后）
   - 冷启动无 panic、无白屏
   - 侧栏：活跃 / 消息 / 项目三段正常；群聊、私聊可发可收
   - 会话页：输入框一行对齐、停止红钮、身份 pill 绑定/解除、`+` 菜单 skills 与数字员工
   - 历史会话：fleet 内部老会话仍被过滤（不出现脏条目）
   - 设置页：无残留"多智能体"面板、无崩溃
4. **数据面**
   - `company.db` 仍 7 员工 / 1 群聊，无重建
   - 用户数据目录下的 `fleet.db`、`agent-profiles.json` **文件保留不删**（代码不再读写）

---

## 5. 明确保留清单（防止误删）

| 保留 | 原因 |
|---|---|
| `company/` 整个域 | 新产品主体 |
| `.num-mono`（原 `.fleet-mono`） | 全局等宽数字工具类 |
| `SessionRecord.fleet_internal` 过滤 | 历史会话脏数据兜底 |
| `SecurityApprovalLayer` | pi 工具级审批 |
| 员工 `model_chain` | 公司域自有数据 |
| 用户数据目录里的 `fleet.db` / `agent-profiles.json` | 数据不主动删 |


---

## 6. 执行结果（2026-12-11 本轮）

| 任务 | 状态 | 验收 |
|---|---|---|
| T1 死代码清扫 | ✅ 完成 | 删 41 条死 CSS 规则 + 6 条混合选择器残留、`WorkingMark.tsx`；`tsc` + `build` 通过 |
| T2 身份链路测试 | ✅ 完成 | 抽 `employeeIdentity.ts`（纯策略），`tests/apixV2EmployeeIdentity.test.mjs` **10/10** |
| T3 `seed.rs` 收敛 | ✅ 完成 | 整文件删除 + `settings.rs` 迁移清单清理；`cargo test` 通过 |
| T4 fleet 后端下线 | ✅ 完成 | `core/fleet/` 15 文件删除、34 个 IPC + 注册 + 后台任务删除；测试 183 → **107** |
| T5 fleet 前端下线 | ✅ 完成 | 3 页面 + `fleet-demo.css` + 团队段 + 设置面板 + 类型/封装删除；`.fleet-mono` → `.num-mono` |
| T6 v1 智能体下线 | ⏸ **回退** | 见 §7：与 v1 编排花名册 + 提示词增强共用档案类型，属"改功能"，需独立一轮 + 真机验证 |
| T7 文档同步 | ✅ 完成 | `docs/apix-v2-company.md` §23；本文件状态更新 |
| T8 总体质量检查 | ✅ 完成 | 见 §6 各项 + 全仓 grep 扫描（只剩历史说明性注释） |

> 追加清理（T8 阶段发现）：`company_mode_enabled` 回退开关及其单测删除（回退目标页已不存在）；
> `settings.rs` 迁移清单只剩 `session-catalog.json`（fleet.db / agent-profiles.json 不再迁移）；
> `is_fleet_prompt_signature` → `is_legacy_prompt_signature`。

**过程中的一次自伤与修复**：给输入框加身份 pill 时，补丁范围把「模型选择器 + 思考强度」
整块（102 行）一并删掉了；构建前通过 `git diff` 复查发现并原样恢复，工具行顺序重新核对为
`+ / 身份 pill / 安全 / 常用语 / 模型 / 思考 / spacer / 优化 / 发送`。

---

## 7. T6 为什么停下来（依赖图结论）

v1 的智能体档案不是独立子系统：

```
AgentProfileStore ──► fleet/fleetRosterSync.ts      （编排花名册同步）
                   ──► fleet/FleetLeaderRuntime.ts  （主控人格）
shared/types/agentProfile ──► pi/enhance/EnhancePromptService.ts（增强侧车类型）
AgentProfileStore ──► mcp/{PiDeckMcpService,piDeckMcpTools,piDeckMcpViews}（6 个 MCP 工具）
                   ──► preload agentProfiles 命名空间 ──► renderer components/agents/market/**
sessionIpc ──► composeAgentInstruction（发送时注入隐藏 agentMessage）
```

删除它必须同时：改花名册（内置兜底）、改增强类型、删 MCP 6 工具 + `allowAgentWrite` 配置、
删 renderer 市场 UI（309 KB）、改发送链路。做完还要真机验证"编排跑一轮 + 增强跑一次"，
属于独立一轮的工作量，不适合与"删垃圾"混做。

> 想继续时：直接以本节为任务书，先在 v1 上跑一次基线 `npx tsc --noEmit` 与
> `node --test tests/agentProfileStore.test.mjs`，再按上面的依赖图自上而下删。
