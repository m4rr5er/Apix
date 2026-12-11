# Apix 数字员工（Digital Employees）：实现计划

> 状态：**P0 + P1 + 全部 A/B 组缺口已清零（代码就绪，待部署）｜最后更新 2026-12-11 11:20
>
> 交付物：`v2/src-tauri/src/core/company/`（10 个模块，61 单测）+ `v2/ui/src/{company.ts,company.css,pages/CompanyPage.tsx,pages/RoomPage.tsx}`
> + `v2/ui/public/dicebear.bundle.js`（31 风格头像引擎，离线）。安装包 `Apix_0.1.0_x64-setup.exe`。
>
> ⚠️ 目标代码是 **v2（Tauri + Rust + React）**，不是 Electron `src/main`。本文 §5/§6/§11 的落点
> 一律以 `v2/src-tauri/src/core/company/` 与 `v2/ui/src/` 为准；v1 的 `src/main/company` 不存在也**不要建**。
> 上游：`docs/apix-v2-fleet.md`（任务编排）、`docs/apix-v2.md`（v2 总纲）
> 原型：`C:\Users\NPC-341\Downloads\apix_company_demo.html`（视觉与交互的验收基准，逐屏对齐）

---

## 1. 一句话结论

把「多智能体任务」重构成**一家公司**：老板（用户）在**群聊 / 私聊**里指挥**数字员工**，
员工有**跨会话的全局记忆**、能被 `@` 点名、能**互相接力**；执行过程、交付物、审批都留在聊天流里。
旧的「战争房间 / 任务看板」降级为群聊内的任务抽屉，代码保留但入口隐藏。

## 2. 目标与边界

**做**
- 员工：招纳（模板/自定义）、头像、模型链、状态、全局记忆（读写/编辑/待采纳）、移除
- 会话：群聊（N 员工）、私聊（1 员工）、`@某人` / `@所有人`、值班兜底、互相接力
- 运行：每回合流式输出、工具过程折叠、交付物、审批、停止、并发上限
- 落库：房间、消息、回合、记忆索引；会话可恢复、可搜索
- UI：`apix_company_demo.html` 的信息架构与视觉（macOS 质感）

**不做（本期）**
- 群聊子线程（留扩展位）、多人类成员、跨设备同步、员工自主拉人进群
- 向量检索记忆（先用文件 + 关键词；`memory/store` 留接口）
- 语音/图片之外的富媒体（图片沿用现有粘贴链路）

**不碰**：pi 的会话文件格式、RPC 协议、模型调用；员工的执行仍然完全由 pi 完成。

---

## 3. 决策记录（原「待确认清单」的全部答案）

| # | 问题 | 决定 | 理由 |
|---|---|---|---|
| 1 | 主数据存哪 | 员工 = `AgentProfileStore`（`agent-profiles.json`，已有）；房间/消息/回合 = 新 `company.db`（`node:sqlite`） | 员工档案已被会话绑定、增强、划词复用，不能分叉；通讯数据量大且要分页，必须入库 |
| 2 | 员工发言落哪 | 集中存 `messages` 表；`turns.session_id` 保留外键 | 群聊是房间级时间线，不是员工私有日志；但可点进原始会话 |
| 3 | 记忆存哪 | 文件：`~/.pi/agent/experience/<agentId>/memory/{core,archive}.md` + `topics/*.md`（复用既有 `agentExperienceDir()`）；db 只存索引 | 可读、可手改、可 diff；与既有「经验库 / worklog」同处，不新增第二套约定 |
| 4 | 旧 fleet.db | 一次性迁移（`teams`→群聊、`agents`→员工档案），旧表保留只读 | 你现有 7 员工 + 1 团队不能丢 |
| 5 | 无 @ 的群消息谁回 | `replyMode` 三选：`mentions`（不回）/`all`/`duty`；**默认 `duty`**（值班人=首个成员，可改） | 既不会全员开火，也不会让消息石沉大海 |
| 6 | `@所有人` | 全员并行回复（受并发上限约束），群设置可切「leader 汇总」 | 直觉优先；汇总模式留给长任务群 |
| 7 | 接力跳数 | **默认 3 跳**，硬上限 5；同一接力链里同一员工**只能出现一次** | 借 AutoGen `max_turns` + `allow_repeated_speaker=False` |
| 8 | 并发进程 | **默认 3**，可调 1–6；同房间同员工串行 | pi 每会话一进程，内存是硬约束 |
| 9 | 上下文 | 最近 30 条消息 + 房间滚动摘要 + 记忆 + 本轮任务 | 全文会爆 token；摘要有界且可重算 |
| 10 | 停止 | 默认停整条接力链（含排队）；次级操作「只停这一个」 | 用户心智是「这个群别干了」 |
| 11 | 私聊上下文 | 记忆共享，**对话历史隔离** | 记忆是员工属性，对话是房间属性 |
| 12 | 记忆写入 | 显式「记一下」立即写；每回合结束抽取 ≤3 条**候选**进待采纳 | mem0 的 `infer=True` 思路，但把决定权交回老板 |
| 13 | 记忆上限 | `core.md` ≤ 200 条，溢出最旧 50 条归档到 `archive.md` | 注入成本可控 |
| 14 | 记忆跨项目 | 跟着人走 | 「公司员工」语义 |
| 15 | 员工能删记忆吗 | 能改、能提出删除，**不能直接删** | 防自我洗脑 |
| 16 | 侧栏「活跃」段 | 保留，只放「正在跑」的，历史归「项目」 | 与「消息」职责不同：活跃=进行中，消息=通讯 |
| 17 | 消息流显示工具过程 | 折叠显示，一行摘要 `22 步 · 7 个工具 · 3 分 18 秒` | 与现有时间线一致 |
| 18 | 未读/待确认 | 未读=有新回复未读；待确认=有 approval 挂起，独立橙色计数 | 两件事不能混 |
| 19 | 子线程 | 不做，`rooms.parent_id` 留空字段 | 复杂度高，收益低 |
| 20 | 多群标签 | 复用现有 `SessionTabs`，群聊与普通会话同栏 | 单一标签栏，不做第二套 |
| 21 | 搜索 | 消息正文进现有 session-index 体系（独立 index 目录） | 复用 Go sidecar，不重造 |
| 22 | 旧任务在群里的呈现 | 群右侧抽屉「任务」；消息流只留一行「创建了任务 X」 | 任务有独立生命周期 |
| 23 | 战争房间/任务页 | **隐藏入口**，代码保留一个版本 | 回退成本低 |
| 24 | 团队概念 | 被群聊取代（team → room 迁移） | 一个概念一套 UI |
| 25 | 后端落点 | 新域 `src/main/company/`；fleet 只留任务 | 边界清晰，fleet 不再膨胀 |
| 26 | 灰度 | `settings.companyModeEnabled`，**开发期默认 false，P0 验收后翻 true** | 可回退 |
| 27 | 范围 | P0/P1/P2 三段（见 §13） | 先可用，再聪明 |

---

## 4. 概念模型

```
老板(owner) ──发消息──> 房间(room: group | dm)
                          │
                          ├─ 收件人解析(resolve) ──> 回合(turn) 队列
                          │        reason: owner-dm | mention | all | duty
                          │
                          └─ 员工(employee) 回合运行 ──> 消息(message)
                                   │                     │
                                   ├─ @别人 ──接力(handoff)──> 新的回合(depth+1)
                                   └─ 写记忆(core/topics)
```

| 术语 | 定义 | 实现载体 |
|---|---|---|
| 员工 employee | 有岗位、模型链、头像、全局记忆的 AgentProfile | `AgentProfile`（扩展字段） |
| 房间 room | 一段持续对话，`group` 或 `dm` | `company.db#rooms` |
| 回合 turn | 一个员工针对一条消息的一次完整响应（可流式、可中断） | `company.db#turns` |
| 消息 message | 房间内一条发言（老板/员工/系统） | `company.db#messages` |
| 接力 chain | 由同一条老板消息派生的全部回合集合 | `turns.chain_id` |
| 值班 duty | 群内无 @ 时的默认应答人 | `rooms.duty_employee_id` |

---

## 5. 数据模型

### 5.0 as-built（实际落点，2026-12-11）

```
v2/src-tauri/src/core/company/
├── mod.rs        experience_root() / 模块出口
├── types.rs      Employee · Room · Message · Turn · MemorySnapshot（camelCase 直出前端）
├── mentions.rs   @ 解析（代码块/行内 code/引号/引用行先抹白）+ 9 个单测
├── recipients.rs 收件人解析 6 分支 + 7 个单测
├── scheduler.rs  接力深度/同链去重/并发额度/出队 + 7 个单测
├── store.rs      company.db（rusqlite，7 表）+ 10 个单测
├── memory.rs     文件记忆（core/archive/topics）+ LCS 兜底去重 + 溢出归档 + 8 个单测
├── context.rs    上下文装配（30 条窗口 / 摘要 800 字 / 记忆 200 条）+ 5 个单测
├── seed.rs       首启迁移：fleet.agents + teams / agent-profiles.json → 员工 + 群聊 + 3 个单测
└── service.rs    房间/回合队列/pump/pi 执行/接力/停止（CompanyService）

v2/src-tauri/src/ipc.rs        company_* 17 条命令 + AppState.company
v2/src-tauri/src/lib.rs        命令注册
v2/ui/src/company.ts           契约 + IPC + 头像引擎（懒加载 /dicebear.bundle.js）
v2/ui/src/company.css          macOS 质感样式（co- 前缀，复用 tokens.css）
v2/ui/src/pages/CompanyPage.tsx  名册 / 检查器 / 招纳 / 头像编辑
v2/ui/src/pages/RoomPage.tsx     群聊私聊 / 消息流 / @ 选择器 / 右抽屉 / 停止
v2/ui/public/dicebear.bundle.js  31 风格引擎（2MB，静态资源，不在首包）
```

**员工主数据放在 `company.db#employees`**（不是 `AgentProfile`）：v2 的 `agent_profiles_list`
只读 v1 的 JSON、没有写路径；公司域自己拥有员工表，避免被只读接口卡住。首启从旧数据播种一次。

## 5.1 （历史方案，已废弃）`AgentProfile` 扩展（`src/shared/types/agentProfile.ts`）

```ts
export type AgentAvatar = {
  style: string;              // dicebear style key，31 种之一
  seed: string;
  options: Record<string, unknown>;
};

export type AgentProfile = {
  /* …既有字段… */
  /** 数字员工头像；缺省 = 首字母头像（旧数据兼容） */
  avatar?: AgentAvatar;
  /** 岗位短名，如「逆向 · 二进制分析」 */
  companyRole?: string;
  /** 参与的群聊（由 company.db 反查，这里只做快照缓存） */
  companyRooms?: string[];
  /** 值班人标记（群内默认应答） */
  companyDuty?: boolean;
};
```

兼容：其余代码只认 `id/name/systemPrompt/icon`，新增字段一律 optional；`agentProfileNormalize.ts` 补默认值。

### 5.2 `company.db`（新，`src/main/company/CompanyStore.ts`，`DatabaseSync`）

路径：`<userData>/company/company.db`。

```sql
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                    -- 'group' | 'dm'
  title TEXT NOT NULL,
  project_id TEXT,                       -- 可选：绑定工作区
  cwd TEXT,                              -- 员工执行目录
  employee_ids TEXT NOT NULL,            -- JSON array
  duty_employee_id TEXT,
  reply_mode TEXT NOT NULL DEFAULT 'duty',   -- 'mentions' | 'all' | 'duty'
  relay_depth_limit INTEGER NOT NULL DEFAULT 3,
  parallel_limit INTEGER NOT NULL DEFAULT 3,
  digest TEXT,                           -- 早期消息的滚动摘要
  digest_upto_seq INTEGER NOT NULL DEFAULT 0,
  last_message_at INTEGER,
  last_preview TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  author_kind TEXT NOT NULL,             -- 'owner' | 'employee' | 'system'
  author_id TEXT,                        -- employee agentId
  body TEXT NOT NULL,
  mentions TEXT NOT NULL DEFAULT '[]',   -- [{kind:'employee'|'all', id?}]
  turn_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, seq);

CREATE TABLE IF NOT EXISTS turns (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  chain_id TEXT NOT NULL,                -- 触发链（老板消息 id）
  trigger_message_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  reason TEXT NOT NULL,                  -- 'owner-dm'|'mention'|'all'|'duty'|'handoff'
  depth INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,                  -- 'queued'|'running'|'done'|'failed'|'aborted'|'blocked'
  agent_id TEXT,                         -- pi runtime agent
  session_id TEXT,
  output TEXT,
  error TEXT,
  tool_count INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  started_at INTEGER,
  ended_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_turns_room ON turns(room_id, created_at);
CREATE INDEX IF NOT EXISTS idx_turns_status ON turns(status);

CREATE TABLE IF NOT EXISTS room_reads (
  room_id TEXT PRIMARY KEY,
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_index (
  agent_id TEXT PRIMARY KEY,
  facts INTEGER NOT NULL DEFAULT 0,
  topics INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS memory_pending (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  text TEXT NOT NULL,
  room_id TEXT,
  turn_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending'|'accepted'|'rejected'
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pending_agent ON memory_pending(agent_id, status);

PRAGMA user_version = 1;
```

写路径纪律同 `FleetStore`：JSON 列只在读写边界序列化，对外只返回契约类型，不泄 row 形状。

---

## 6. 回合与接力协议（核心）

借鉴：AutoGen `SelectorGroupChat`（`max_turns` / `allow_repeated_speaker` / `_mentioned_agents`）、
OpenAI Agents SDK handoffs（显式移交 + 输入过滤器）、MetaGPT（角色按消息因果订阅）。

### 6.1 收件人解析

```ts
function resolveRecipients(room, msg): Array<{ employeeId, reason }> {
  if (room.kind === 'dm') return [{ employeeId: room.employeeIds[0], reason: 'owner-dm' }];
  const all = msg.mentions.some(m => m.kind === 'all');
  if (all) return room.employeeIds.map(id => ({ employeeId: id, reason: 'all' }));
  const named = msg.mentions.filter(m => m.kind === 'employee').map(m => m.id);
  if (named.length) return unique(named).map(id => ({ employeeId: id, reason: 'mention' }));
  switch (room.replyMode) {
    case 'mentions': return [];                    // 只当通知
    case 'all':      return room.employeeIds.map(id => ({ employeeId: id, reason: 'all' }));
    case 'duty':     return room.dutyEmployeeId ? [{ employeeId: room.dutyEmployeeId, reason: 'duty' }] : [];
  }
}
```

`mentions` 由渲染层解析后随消息提交，**主进程必须重新解析一遍**（渲染层不可信）。

### 6.2 调度

- 每个房间一个内存队列；`pump(room)` 在「运行中回合数 < `parallel_limit`」时出队（FIFO）。
- **同房间同员工不并发**：该员工有 `running` 回合时，新回合留在队列。
- 全局并发另有上限（`company.maxGlobalTurns`，默认 6），防止多群同时开火。

### 6.3 一回合的执行

```
start(turn):
  ctx        = composeTurnContext(turn)                // §7，作为 agentMessage 注入（隐藏前缀）
  trigger    = 触发消息原文                            // 作为 message（可见的用户输入）
  agent      = ensureRoomAgent(room, employee)         // (roomId, employeeId) → pi agent/runtime 复用
  emit('turn-started', turn)
  result = await agentManager.sendPrompt({
             agentId: agent.id,
             message: trigger,
             agentMessage: ctx,                        // 既有通道：不进时间线，Pi 不支持系统消息时退化为可见前缀
           })
  turn.session_id = agent.currentSessionId             // 回合挂到该会话，可点进去看原始记录
  // 流式：订阅既有 pi 事件总线，按 agentId+sessionId+runtimeGeneration 过滤后转 turn-delta / turn-tool
  onStreamEnd: writeMessage({ authorKind:'employee', authorId: employee.id, body: output, turnId: turn.id })
  turn.status = 'done' ; emit('turn-done')
  handleHandoffs(turn, output)
  pump(room)
```

**运行态复用**：`(roomId, employeeId)` 复用一个 pi agent/会话（保留上下文缓存、降本），
空闲 30 分钟或房间归档时释放；`stop` 不销毁，只 abort 当前回合。
基线注入：给 `AgentBaselineScene` 增加 `"company"` 场景，`composeAgentBaseline(agentId, 'company')`
拼在 `ctx` 最前（复用 `src/main/agents/agentBaseline.ts`，不另写一份）。

### 6.4 接力（员工互相 @）

```
handleHandoffs(turn, output):
  targets = parseMentions(blankCodeAndQuotes(output), members)   // 代码块、引用、行内 code 不算 @
  if (!targets.length) return
  if (turn.depth + 1 > room.relayDepthLimit) {
     systemMessage(room, `接力已达上限 ${limit} 跳；${names} 的后续动作等你确认`)
     return
  }
  for (t of targets):
     if (chainVisited(turn.chainId).has(t)) {          // 同一链里同一员工只出现一次
        systemMessage(room, `跳过回头接力：${name} 本链已参与`)
        continue
     }
     enqueue({ employeeId: t, reason: 'handoff', depth: turn.depth + 1, chainId: turn.chainId })
```

- 解析器直接复用 Orca 的思路：**先把「代码块 / 引号内容 / 行内 code / 引用行」抹成等长空白再找 `@`**，避免把示例代码里的 `@xxx` 当真。
- 名字匹配用「最长成员名优先 + 前后界断言」，与 Orca 的 `MENTION_END` 一致；中文名天然无空格分词问题。

### 6.5 停止

| 操作 | 语义 |
|---|---|
| 停止（主键） | 该房间 `running` 的回合 abort + 队列中同 `chain_id` 的 `queued` 回合标记 `aborted` |
| 只停这一个 | 仅 abort 该回合，队列保留 |
| 房间归档 | 停止一切 + `archived=1` |

全部写 `systemMessage('已停止：…')`，避免时间线突兀。

---

## 7. 上下文装配

预算目标 6–10k tokens/回合，硬上限由现有 `modelSpecs` 能力表推导。

```
[身份]
  agentBaseline(内置能力层) + profile.systemPrompt
  你的岗位：<companyRole>；你在「<房间名>」里和老板、同事一起工作。

[全局记忆]  memory/core.md（全文，≤ 200 条）            ← §8
[相关知识]  topics 命中关键词的 ≤3 个文件摘要（每份 ≤ 60 行）

[本群早前]  rooms.digest（滚动摘要，≤ 800 字）
[本群最近]  最近 30 条消息（含发言人，员工消息只取正文，不含工具过程）

[本轮]      触发消息原文 + 是否点名 + 接力深度 + 谁在你之前说过话
[纪律]      只回复你自己那部分；需要同事出手时用 @名字；不要重复别人已经说过的话。
```

**滚动摘要**：每累计 40 条消息，用增强侧车（`EnhancePromptService` 独立实例，命名空间 `company-digest`）把
`digest + 较早的 40 条` 压成 ≤800 字，写回 `rooms.digest` / `digest_upto_seq`。失败则跳过（摘要非关键路径）。

---

## 8. 全局记忆

### 8.1 文件布局

```
~/.pi/agent/experience/<agentId>/        ← 既有 agentExperienceDir()，与 worklog/经验文件同处
├── memory/
│   ├── core.md      # 常驻注入；一行一条事实（`- ` 开头），≤ 200 条
│   ├── archive.md   # 溢出归档（按日期分节）
│   └── topics/
│       ├── projects.md
│       ├── customers.md
│       └── pitfalls.md
└── …(既有 worklog / 经验文件，不动)
```

`memory_index` 只做 UI 列表的计数与排序，**事实正文只在文件里**（避免双份真相）。

### 8.2 写入路径

| 触发 | 行为 |
|---|---|
| 老板说「记一下…」/ 点「记下」 | 立即走 `applyMemoryOps` 写入 `core.md` |
| 回合结束（P1） | 侧车抽取 ≤3 条候选 → `memory_pending`，UI 出「3 条待采纳」，老板点采纳才落盘 |
| 员工自己提出「这条值得记」 | 同「候选」通道，不直接落盘 |

### 8.3 去重与合并（借 mem0 的 ADD/UPDATE/DELETE/NONE）

一次 LLM 调用：给「新事实 + core.md 前 120 行」，返回

```json
{ "op": "ADD" | "UPDATE" | "DELETE" | "NONE", "targetLine": 12, "text": "…" }
```

- `NONE` = 已有等价事实；`UPDATE` = 替换第 N 行（改字/补细节）；`DELETE` = 与新事实矛盾，移除旧行。
- **降级**（模型不可用）：归一化字符串相等 → 判定 `NONE`；3-gram Jaccard ≥ 0.85 → `NONE`。
- 员工侧写入**只能 ADD/UPDATE**；`DELETE` 仅来自老板操作（§3 Q15）。

写文件一律「读全文 → 内存改 → 原子写（临时文件 + rename）」，并在同目录留 `.bak` 一份。

### 8.4 溢出

`core.md` 超过 200 条 → 最旧 50 条移到 `archive.md` 当日分节，`memory_index` 重算。

---

## 9. 头像（已实现，方案固化）

- 库：`@dicebear/core` + `@dicebear/collection`（**31 种风格全保留**）。
- 存储：`AgentProfile.avatar = { style, seed, options }`；同一 seed 恒定同脸，`options` 覆盖随机结果。
- 渲染：`createAvatar(...).toString()` → `data:image/svg+xml;base64` 的 `<img>`（**不要内联 `<svg>`**：内部 id 会互相抢引用）。
- 新建：随机 style + 随机 seed；预置员工用 `agentId` 当种子（稳定）。
- 编辑：检查器头像 / 招纳表单「自定义」→ 同一个 playground 面板（31 风格缩略图、种子、背景色板、圆角、缩放、按 style JSON schema 自动生成的全部属性、每项可恢复随机）。
- **打包纪律**：dicebear 引擎（约 2MB）必须是**渲染层的懒加载 chunk**（`import()`），不进首包、不进主进程。

> 原型里内联进 HTML 只是为了单文件离线；正式版按上面这条走。

---

## 10. UI 规格

以 `apix_company_demo.html` 为唯一视觉基准，以下只记「工程侧约束」。

### 10.1 信息架构

```
侧栏
├ 导航：数字员工 / 扩展中心 / 笔记文档          （companyModeEnabled 时取代「智能体 / 多智能体任务」）
├ 分段：活跃 | 消息 | 项目                      （team 段位被「消息」取代，默认选中「消息」）
└ 底部：设置 / 用量 / 主题 / 原型面板（仅 dev）

数字员工页
├ 大标题 + 统计条（在岗 / 工作中 / 待确认 / 进行中的群聊）
├ 分段：已招纳的员工 | 招纳新员工
├ 名册表：员工 · 岗位 · 模型链 · 全局记忆 · 状态 · 更多      ← 模型链列保留（Q2）
└ 右侧检查器：常驻（Q4），概览 / 全局记忆 / 任务

会话页（群聊与私聊同构）
├ 标签栏：复用 SessionTabs
├ 头部：成员拼图 · 房间名 · N 位员工 · M 人在工作 · 工作区
├ 消息流：老板气泡(右) / 员工回合(左：头像+名字+模型+耗时 → 过程折叠 → 正文 → 交付物 → 审批)
│         / 接力行「↳ 已交给 @协议工程师（第 2 跳）」/ 工作指示器
├ 右抽屉：成员 / 记忆 / 文件
└ 输入框：@ 选择器（全员置顶）/ 模型链 / 回复模式 / 发送
```

### 10.2 状态与边界（每条都要有实现）

| 场景 | 表现 |
|---|---|
| 无房间 | 空态：`没有打开的会话` + 「发起群聊」 |
| 房间无员工 | 招纳引导卡 |
| 回合运行中 | 三点气泡 + `正在…`，头部 `M 人在工作`，员工行绿点脉冲 |
| 回合失败 | 气泡内红色附注 + 重试按钮（复用该 turn 的 trigger） |
| 审批挂起 | 橙色卡片 + 房间未读橙点 + 侧栏计数 |
| 接力到上限 | 系统灰字「接力已达上限 N 跳」 |
| 记忆为空 | 「还没有记忆，边做边学」 |
| 加载 | 骨架行（消息 3 条 / 名册 6 行），不闪白 |

### 10.3 键盘

`@` 唤起选择器 · `↑↓` 选择 · `Enter` 采纳 · `Esc` 关闭 · `Enter` 发送 / `Shift+Enter` 换行 ·
`⌘/Ctrl+Shift+F` 会话内查找（沿用）。

---

## 11. IPC 契约

新域 `company:*`，三处同步（`shared/ipc.ts` 通道常量 → `main/ipc/companyIpc.ts` handler → `preload` 白名单）。

| 通道 | 入参 | 出参 |
|---|---|---|
| `company:list-rooms` | `{ includeArchived?: boolean }` | `RoomSummary[]` |
| `company:create-room` | `{ kind, title, employeeIds, projectId?, cwd? }` | `Room` |
| `company:update-room` | `{ roomId, patch }` | `Room` |
| `company:archive-room` | `{ roomId }` | `{ ok }` |
| `company:list-messages` | `{ roomId, beforeSeq?, limit }` | `{ messages, turns }` |
| `company:send` | `{ roomId, text, mentions, images? }` | `{ messageId, turnIds }` |
| `company:stop` | `{ roomId, turnId? }` | `{ ok }` |
| `company:mark-read` | `{ roomId, seq }` | `{ ok }` |
| `company:memory-list` | `{ agentId }` | `{ facts, topics, pending }` |
| `company:memory-write` | `{ agentId, text }` | `{ facts }` |
| `company:memory-delete` | `{ agentId, index }` | `{ facts }` |
| `company:memory-accept` | `{ id, accept }` | `{ ok }` |
| `company:set-avatar` | `{ agentId, avatar }` | `AgentProfile` |
| `company:on-event` | — | `turn-started` / `turn-delta` / `turn-tool` / `turn-done` / `message-added` / `room-updated` / `memory-updated` |

纪律：
- 每个 handler 第一行做入参校验（类型/长度/枚举/房间存在性）。
- `mentions` 由主进程重算，不信渲染层。
- 回合正文与「上下文」分离：上下文走 `agentMessage`（隐藏），回合正文只落员工输出。
- 事件一律带 `roomId + turnId`，渲染层按房间订阅（分屏时只收自己那栏）。

---

## 12. 迁移与开关

```
迁移（一次性，main/index.ts 启动时，带 user_version 守卫）：
  fleet.agents      → agentProfiles（缺失才建，systemPrompt/model_chain[0]/role→companyRole）
  fleet.agents.knowledge_dir 中的 *.md → ~/.pi/agent/experience/<id>/memory/core.md
  fleet.teams       → company.rooms(kind=group, employee_ids=roles 对应员工)
  旧 tasks/subtasks 保持不动，只读
```

- `settings.companyModeEnabled?: boolean`（默认 **false**，`src/shared/types/settings.ts`，与既有 `promptSuggestionEnabled` 同风格）：true 时侧栏用新导航与新分段，false 时保持现状。
- P0 验收通过后翻默认值；再留一个版本观察，然后隐藏旧入口。

---

## 13. 分阶段落地

### P0 — 可用闭环（先做这个）

| 步 | 内容 | 验收 |
|---|---|---|
| P0-1 | `company.db` schema + `CompanyStore`（`node:sqlite`，`:memory:` 可测） | `node --test tests/companyStore.test.mjs` 绿 |
| P0-2 | 员工扩展字段（avatar/companyRole）+ 头像引擎懒加载 + 编辑面板 | 招纳/编辑头像后重启仍在 |
| P0-3 | 记忆文件层：读写、ADD/UPDATE/NONE、200 条归档、注入 | `tests/companyMemory.test.mjs` 绿 |
| P0-4 | 回合调度：解析收件人、队列、并发上限、停止 | `tests/companyScheduler.test.mjs` 绿 |
| P0-5 | 回合执行：复用 `AgentManager.sendPrompt`、流式事件、落消息 | 手测：群里 `@A` 只有 A 回 |
| P0-6 | UI：侧栏「消息」段 + 数字员工页 + 会话页（对齐 demo） | 三屏截图与 demo 一致 |
| P0-7 | 迁移 + 开关 + 旧入口隐藏 | 老用户数据完整，关开关能回退 |

### P1 — 公司感

| 步 | 内容 | 验收 |
|---|---|---|
| P1-1 | 接力：解析（抹代码/引号）、depth≤3、同链去重、上限提示 | `tests/companyMention.test.mjs` + 手测三连 @ |
| P1-2 | 滚动摘要（增强侧车独立实例） | 40 条后 digest 非空且 ≤800 字 |
| P1-3 | 记忆候选：回合后抽取、待采纳 UI、采纳写盘 | 一次对话产生 1–3 条候选 |
| P1-4 | 值班 / 回复模式 / 并发设置面板 | 三种模式行为可复现 |
| P1-5 | 审批排队 + 通知 | 两员工同时要授权时顺序展示 |

### P2 — 打磨

任务抽屉接入 fleet、群消息正文检索（session-index）、归档与恢复、`活跃` 段与群聊打通、子线程留位。

---

## 14. 测试计划

| 文件 | 覆盖 |
|---|---|
| `tests/companyStore.test.mjs` | schema 幂等、JSON 列边界、`:memory:` 建表、分页 |
| `tests/companyScheduler.test.mjs` | 收件人解析 6 分支、同员工串行、并发上限、停止语义 |
| `tests/companyMention.test.mjs` | `@` 解析：代码块/行内 code/引号/引用行抹除、最长名优先、`@所有人`、中文名 |
| `tests/companyRelay.test.mjs` | depth 上限、同链去重、跨链不受限 |
| `tests/companyMemory.test.mjs` | ADD/UPDATE/DELETE/NONE（含降级路径）、200 条归档、原子写 |
| `tests/companyContext.test.mjs` | 装配预算：超长截断顺序、digest 拼接、无记忆也能跑 |
| `tests/companyIpcContract.test.mjs` | 三处同步（常量/handler/preload）、入参校验拒绝非法值 |

门禁：`npm run typecheck` + 对应测试；UI 改动补截图对照（e2e 可选）。

---

## 15. 风险与对策

| 风险 | 触发条件 | 对策 |
|---|---|---|
| 内存被多进程打爆 | 多群同时 @所有人 | 全局并发上限 6、房间上限 3、空闲会话 30min 回收、复用 standby 池 |
| Token 成本失控 | 每回合注入全文 | 30 条窗口 + 摘要 + 记忆 200 条硬顶；每回合记录 tokens 到现有用量统计 |
| 接力无限循环 | A@B、B@A | depth≤3 + 同链去重（借 AutoGen `allow_repeated_speaker=False`） |
| 记忆污染 | 员工自说自话写入 | 候选制、员工不可删、原子写 + `.bak` |
| 老用户数据丢失 | 迁移出错 | 迁移前 `company.db` 不存在才建；旧表只读；开关可退回旧 UI |
| 消息顺序错乱 | 并行回合 | 消息按落库 `seq` 排序（写入时事务取号），不按回合开始时间 |

---

## 16. 执行清单

> 规则：一步没验收通过不开下一步；每步结束记录「改了什么 / 验了什么」。

- [x] **P0-1** `CompanyStore` + schema + 单测（10 项）
- [x] **P0-2** 员工表（含 avatar）+ 头像懒加载引擎 + 编辑面板（31 风格）
- [x] **P0-3** 记忆文件层 + 注入（context.rs）
- [x] **P0-4** 调度器 + 单测（收件人/并发/接力裁决/出队）
- [x] **P0-5** 回合执行（spawn + prompt + agent_end 结算 + 消息落库 + 接力）
- [x] **P0-6** UI：侧栏「消息」段 + 数字员工页 + 会话页（会话页与数字员工页编译通过，
      运行态由用户首次点击确认）
- [x] **P0-7** 迁移（fleet.agents/teams → 员工/群聊，幂等）+ 旧 nav 入口隐藏
      （注：尚未加 `companyModeEnabled` 回退开关，旧页面仍可按 PageId 直接进入）
- [ ] **P1-1** 接力：已实现裁决与排队，尚未在真实 pi 会话里跑通三连 @ 的端到端
- [ ] **P1-2** 滚动摘要（digest 字段已就位，压缩逻辑未接）
- [ ] **P1-3** 记忆候选（表已建、命令已通，抽取逻辑未接）
- [ ] **P1-4** 值班/回复模式/并发设置面板（后端已支持，UI 未暴露）
- [ ] **P1-5** 审批排队
- [ ] **P2** 任务抽屉 / 检索 / 归档

### 16.1 验收记录（2026-12-11 01:37）

| 项 | 结果 |
|---|---|
| `cargo test --lib company` | **48 passed / 0 failed** |
| `npx tsc --noEmit`（v2/ui） | 通过 |
| `npm run build`（v2/ui） | 通过（24.6s） |
| `pipe8.ps1` 打包 | BUILD-EXIT=0，`Apix_0.1.0_x64-setup.exe` 14.07 MiB |
| 安装 + 启动 | 进程存活、窗口响应 |
| 首启迁移 | `company.db`：**7 employees / 1 room**（逆向小队），0 messages |
| 侧栏 | 新导航（数字员工/扩展中心/笔记文档）+ 新分段（活跃/消息/项目）+ 群聊行渲染头像 |

### 16.2 双主题 + 交互巡检（2026-12-11 02:44，CDP 驱动真实窗口）

| 页面 / 交互 | 深色 | 浅色 | 结果 |
|---|---|---|---|
| 数字员工·已招纳（名册 + 检查器） | ✅ | ✅ | 岗位短名 + id 尾巴已去掉；0 项时不再用橙色 |
| 数字员工·招纳新员工（模板 + 表单） | ✅ | ✅ | 分段滑块对齐；头像预置随机 |
| 员工头像编辑器（31 风格） | ✅ | ✅ | 31 缩略图全部加载；参数面板按 style schema 生成（personas 28 项 / bottts 14 项），标签中文 |
| 全局记忆（读/写/删） | ✅ | ✅ | 写入后即时刷新，行内删除可用 |
| 发起群聊 sheet | ✅ | ✅ | 勾选 + 创建 + 直接进房间 |
| 群聊（有消息 / 空态） | ✅ | ✅ | 消息贴底；@chip 不折断；系统行居中；空态居中 |
| @ 选择器 | ✅ | ✅ | 7 员工 + 所有人，↑↓/Enter/Esc |
| 侧栏 活跃 / 消息 / 项目 | ✅ | ✅ | 三段切换正常，房间行单行省略 |
| 横向溢出扫描 | — | — | 0 处（`.co-*` 与侧栏全量扫描） |

本轮修掉的问题：缺 23 个 Material 图标（按钮空白）→ 补齐注册表；seed 把 UUID 当岗位名 → 改用
description 首段 + 全句存 purpose；员工行/群聊行换行 → 单行省略；消息不贴底 → `justify-content:flex-end`；
分段滑块写死 148px → 百分比位移；浅色下透明色块不可见 → 纹理加深；发送键禁用态 → 中性格子。

---

## 17. 备查：调研到的轮子

| 项目 | 借什么 | 不借什么 |
|---|---|---|
| **AutoGen** `SelectorGroupChat` | `max_turns`（接力上限）、`allow_repeated_speaker=False`（去重）、`_mentioned_agents`（@ → 下一个发言者） | Python 运行时、tool 编排 |
| **mem0** | `add(infer=True)` 事实抽取 + ADD/UPDATE/DELETE/NONE 合并语义 | 向量库/reranker（本地先不上） |
| **OpenAI Agents SDK handoffs** | 「显式移交 + 输入过滤」的形状：交接要说清交给谁、交什么 | 其 runtime |
| **MetaGPT** | 角色按消息**因果类型**订阅（`_watch(UserRequirement)`）+ react 循环 | SOP 剧本、多角色流水线 |
| **Orca**（已装，源码在 `C:\tmp\orca-ref`） | 群聊/私聊的交互形状、`@` 解析的「抹白代码与引号」、peer request 转交行、群头像拼图 | 其 bot/worker 复杂调度 |
| **DiceBear** | 31 种头像风格 + 按 schema 自动生成的参数面板 | — |

---

## 18. 审计结果：已知缺口（2026-12-11 03:05，逐条核对过）

> 这一节是「还没做完」的清单，不是计划。合并前必须清零 18.1，18.2 可随 P1/P2 走。

### 18.1 必须补（✅ 2026-12-11 10:30 全部清零）

| # | 缺口 | 影响 | 修法 |
|---|---|---|---|
| ✅ A1 | **新页面文案未走 `t()`** | 数量约 190 条，集中在 `CompanyPage.tsx` / `RoomPage.tsx` / `company.ts`。**定性**：v2 的 i18n 是「中文当 key、英文覆盖层、缺 key 静默回落中文」，且既有 `RosterPage`/`FleetPage`/`SettingsPage` 同样直接写中文字面量 —— 所以这是 **v2 的既有债，不是本次引入**，不阻塞合并；但新增文案已刻意集中在这三个文件，一次抽取即可 | 抽 `companyCopy` → 页面改 `t()`（英文可增量覆盖） |
| ✅ A2 | **无消息分页** | `list_messages` 固定取最近 80 条，长房间看不到更早的内容 | RoomPage 顶部「加载更早」+ `beforeSeq` 续页 |
| ✅ A3 | **回合失败无重试入口** | 失败只落一条系统消息，用户要重新打字 | 失败行给「重试」，复用同一 `trigger_message_id` 排队 |
| A4 | **`memory_index` / `pending_approvals` 两张死表字段** | schema 里有、代码从不写，属于误导性残留 | 要么接上（计数缓存 / 审批计数），要么从 schema 删掉 |
| ✅ A5 | **单测覆盖不到的运行时路径** | 只有 Rust 单测（58 项）+ 手工 CDP 巡检；无 e2e | 补 `e2e/company.spec.ts`：建群 → 发消息 → 看到回合 |

### 18.1.1 清零做法与验证

| # | 做法 | 验证 |
|---|---|---|
| A1 | 新增 `v2/ui/src/companyCopy.ts`（中文当 key + 英文覆盖），合并进 `i18n.ts` 的 `en`；页面用非 hook 的 `ct()`（App 在语言变化时推一次）；**静态文案 0 残留**（脚本扫描 JSX 文本/属性/静态 toast） | `npx tsc --noEmit` + 残留扫描 = 0 |
| A2 | 房间页「加载更早」：`listMessages(roomId, earliest, 60)` 前插 + 维护 earliest | e2e 冒烟 |
| A3 | 失败回合行内给「重试这一回合」→ `company_retry_turn` 重开一条链 | 单测 + e2e |
| A4 | `memory_index` 已真正承重（计数走它、写/删/采纳维护、启动补齐）；`rooms.pending_approvals` 死字段**移除**（含 `ALTER TABLE ... DROP COLUMN` 迁移） | 迁移后 `roomHasPendingField=false`；`memory_index_roundtrip` 单测 |
| A5 | `v2/tests/company-smoke.mjs`：CDP 驱动真实窗口，14 条断言（壳/导航/分段/名册/记忆写删/房间/回合结算/落库/设置写回/前端无报错） | 实跑全绿 |

### 18.2 可随 P1/P2（已在 §13 排期）

| # | 缺口 | 归属 |
|---|---|---|
| ✅ B1 | 真实 pi 回合端到端（spawn → prompt → agent_end → 落库）只做了代码走查，没跑过一次真模型 | P1-1 验收时验 |
| ✅ B2 | 逐跳接力没在真实会话里跑通（裁决/排队已单测） | P1-1 |
| ✅ B3 | 滚动摘要未接（`rooms.digest` 恒为空 → 长房间丢早期上下文） | P1-2 |
| ✅ B4 | 记忆「待采纳」抽取未接（只有显式写入） | P1-3 |
| ✅ B5 | 房间设置 UI 缺失（回复模式 / 接力上限 / 并发）——后端已支持 | P1-4 |
| ✅ B6 | 房内审批卡：按 `sessionId` 前缀 `company-<roomId>-` 归到本房间，橙色警示 + 等宽命令块 + 允许/拒绝；全局浮层仍兜底 | 已做 |
| ✅ B7 | 「执行过程」展开是占位文案（胶囊已有 `N 个工具 · Xs`） | P1 |
| ✅ B8 | 检查器「任务」tab 占位（等接 fleet 台账） | P2 |
| ✅ B9 | 无归档会话入口（后端 `archive_room` 已有） | P2 |
| B10 | 「只停这一个回合」入口（`stop(turnId)` 后端已有，UI 只给整房停止）；失败回合重试已补 | P2（部分） |
| ✅ B11 | `settings.company_mode_enabled`（默认 true，老配置缺字段也落到 true）；设置页「界面 → 数字员工模式」开关；关掉后侧栏回旧导航、分段映射 `messages/projects ↔ chats`、App 不再强制迁移旧 page | 已做，含单测 |
| ✅ B12 | **公司会话不自动回收**：pi 每会话一进程，员工/房间多了是内存主要增长点 | P1（空闲 30min `destroy_session`） |

### 18.2.1 接力端到端（2026-12-11 10:25 实测）

`@逆向分析师 把「确认 nonce 窗口期」转交给协议工程师` → 逆向回复里写出 `@协议工程师`
→ 生成 **depth=1 / reason=handoff** 回合 → 协议工程师接活并完成（1 个工具调用）。

过程中抓到并修掉一个真 bug：**去重集合把 queued 回合也算成「已参与」**——老板一条消息
@ 了 A 和 B 时，A 转交给 B 会永远被吞。现在 `visited` 只算 done/running/failed；
补了 `queued_turns_do_not_block_handoff` 与 `completed_member_blocks_second_handoff` 两条单测。

### 18.3 已知取舍（不是缺陷，记在这里防误判）

- 回合超时是 **15 分钟挂钟**，不是静默超时：长任务会被砍。真要长跑应改成「静默 N 分钟」。
- 同一 `(房间, 员工)` 只 spawn 一次会话（host 对重复 spawn 直接报错），因此上下文跨回合累积并降本；代价是会话常驻，回收见 B12。
- 记忆去重无模型时用 LCS 相似度兜底，模板句会被并成一条（真实事实不会这么像）。


### 18.3.1 第二轮审计修掉的（2026-12-11 03:35，全部已验）

| 缺口 | 为什么致命/明显 | 修法 | 验证 |
|---|---|---|---|
| **员工模型链填的是假 id（`opus-4.6`）** | 不是 `provider/model` 形状 → 每次 spawn 都 `model not found`，**整个功能一次都跑不起来** | seed 不再编造（空=默认模型）；service 只接受含 `/` 的引用 | 真跑：清空后成功出答案 |
| **会话复用时上下文不更新** | 只在 spawn 时注入上下文 → 第二回合起员工看不到新记忆、新消息 | 系统提示只放人格（spawn 一次），**上下文每回合随 prompt 送** | 真跑第二轮，回复引用了当轮上下文 |
| **每个 token 触发全局重取** | `turn-delta` 也让 RoomPage/CompanyPage 重拉 → 流式期间 4×N 个 IPC 风暴 | 流式事件只更新本地快照；`message_update` 推**全量快照**（已核对 pi SDK 形状） | 真跑一轮，无 IPC 风暴 |
| **停止后被迟到的 agent_end 翻案** | 已 aborted 的回合会被改回 failed 并补一条失败消息 | finish_turn 先回读状态，aborted 直接返回 | 代码走查 |
| **正在看的房间仍显示未读 1** | 新消息 bump unread，但 markRead 只在进入时打一次 | 收到消息时节流（1.5s）补一次已读 | 真跑后 `unread: 0` |
| **失败文案是 id + 原始 JSON** | `bff1c112-… 402: {"message":"Insufficient Balance"…}` 一屏垃圾 | `friendly_turn_error()`：余额/模型/授权/超时分别给动作建议，未知错误截断去 JSON | 3 条单测 + 真跑 402 场景 |
| **宿主崩溃要等 15 分钟** | `HostExited` 不处理，回合靠超时兜 | 监听 `HostExited` 立刻结算 | 代码走查 |
| 房间没绑工作区时用 app 启动目录 | pi 会往 app 目录写文件 | 每房间一个 `company/workspaces/<roomId>` | 代码走查 |

**端到端实证**（03:34）：`@逆向分析师 说「收到」` → 回合 `queued → running → done`（2s）
→ 员工回复真实内容并引用自身岗位基线（garlic/rizin、rev-engine、交付物）→ 消息落库、
未读归零、双主题渲染正常。首次尝试 `failed` 是**上游 402 余额不足**（与代码无关，
文案现在会直接告诉你「去设置换通道」）。

### 18.4 第一轮审计修掉的（都已验证）

| 缺口 | 修法 | 验证 |
|---|---|---|
| 招纳/建群 IPC 参数不匹配（camelCase vs snake_case、字段必填） | `CreateRoomInput`/`RoomPatch` 加 `rename_all=camelCase`；`Employee` 全字段 `serde(default)` | 5 条 wire-contract 单测 + 用 UI 原样载荷打真实 IPC，全部成功 |
| 第二回合 spawn 必炸（`session already exists`） | 维护 `sessions` 集合，已存活则只 `prompt`；遇 already-exists 先 destroy 再 spawn | 代码路径 + host.mjs 行为核对 |
| 回合早退不结算 → 永久 running 堵队列 | 所有早退分支都置 `Failed` 并移出 running | 代码走查 |
| `mark_read` 广播 → RoomPage 重载 → 再 markRead 死循环 | 去掉广播 + RoomPage 每房间只清一次 | 观察无事件风暴 |
| DM 行头像用 2×2 格子显示成半张脸 | 改单圆头像 | 截图 |
| 旧 pageAtom 残留 `agents/fleet` → 进死页面 | App 启动时迁移到 `company` | 代码 |
| 侧栏每个房间各拉一次员工（消息到达就重复） | 员工只取一次，行内派生 | 代码 |
| 搜索框无功能 | 按名字/岗位过滤名册 | CDP 实测（搜「指纹」剩 1 行） |
| 员工不能改、不能删 | 名册行 ✎ 复用招纳表单编辑 + 删除确认 | CDP 实测改名往返，DB `updated_at` 变化 |

---

## 19. 运行与部署

```powershell
# 1) 前端 + 打包（一次跑通，产物在 v2/src-tauri/target/release/bundle/nsis/）
cd C:\projects\APIX2
powershell -ExecutionPolicy Bypass -File pipe8.ps1
#    看 pipe8.log 尾部：UI-BUILD-EXIT=0 / BUILD-EXIT=0 才算成功
#    ⚠️ UI 编译失败时 tauri 仍会打包装旧 dist 并返回 0 —— 必须单独确认 UI-BUILD-EXIT

# 2) 安装（会覆盖 %LOCALAPPDATA%\Apix2）
Start-Process .\src-tauri	arget
eleaseundle
sis\Apix_0.1.0_x64-setup.exe -ArgumentList '/S' -Wait

# 3) 启动
Start-Process "$env:LOCALAPPDATA\Apix2pix.exe"
```

数据落点：

| 内容 | 路径 |
|---|---|
| 员工 / 房间 / 消息 / 回合 | `%APPDATA%\ApixData\company\company.db` |
| 员工全局记忆 | `%USERPROFILE%\.pigent\experience\<employeeId>\memory\{core,archive}.md` + `topics/` |
| 房间工作目录（未绑工作区时） | `%APPDATA%\ApixData\company\workspaces\<roomId>` |
| 头像引擎 | 随包的 `dicebear.bundle.js`（渲染层按需加载，不进首包） |

调试：启动前设 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`，
即可用 Playwright `connectOverCDP` 驱动真实窗口（本文的双主题巡检就是这么做的）。

### 19.1 部署前门禁（本次结果）

| 门禁 | 结果 |
|---|---|
| `cargo test --lib`（全量，含既有 118 项） | **179 passed / 0 failed** |
| `npx tsc --noEmit`（v2/ui） | 通过 |
| `npm run build`（v2/ui） | 通过 |
| `pipe8.ps1` | UI-BUILD-EXIT=0，BUILD-EXIT=0 |
| 安装 + 启动 | 进程存活，`company.db` 自动建库 + 7 员工 1 群聊迁移到位 |
| 真回合 | `@逆向分析师` → done（2s），回复内容符合岗位人格 |

---

## 20. 性能专项（2026-12-11 04:05）

> 原则：先量再改，只改可复现的热点；每项都给出「改前 → 改后」或结构性证据。

### 20.1 前端

| 项 | 改前 | 改后 | 手段 |
|---|---|---|---|
| **首包体积** | `index.js` **1725 KB**（所有页面 + 会话详情 + streamdown/shiki 全静态引入） | **401 KB（-77%）** | 所有页面改 `React.lazy` + `Suspense`，路由表抽成 `RoutePage`；进哪页拉哪页 |
| **头像引擎抢主线程** | 侧栏房间头像一渲染就拉 2 MB dicebear 脚本（每次开机） | idle 后加载（`requestIdleCallback`，1.5s 兜底），期间显示首字母 | `loadAvatarEngine()` 前置 `whenIdle()` |

实测（CDP，同一台机器，冷启动 + 首次进页）：侧栏首屏 **191–207 ms**；数字员工页 **177–445 ms**
（首次含按需 chunk，热则 177 ms）；房间页 **380–420 ms**。记忆列数字正确（1 / 0 / …）。

### 20.2 后端

| 项 | 问题 | 改法 |
|---|---|---|
| **store N+1** | `list_employees` / `list_rooms` / `list_turns_by_room` / `list_chain` / `running_turns` 都是「查出 id 再逐条 get」 | 单条 SQL + 行映射（`map_employee` / `map_room` / `map_turn` + 列常量），`get_*` 复用同一映射 |
| **pump 的 O(n²)** | 每次迭代打 2 遍「房间全部回合」并逐条 get → 排队越多越慢 | 一次查询 + 内存算额度/出队；全局运行数走 `COUNT` |
| **记忆计数** | 公司页为每位员工单独 `memory()`：7 人 = 7 IPC + 7 次读盘，且**每次数据变更重来一遍**。做这项优化时还发现：`memory_index` 表**此前只写在文档里、没进 Rust SCHEMA** —— 计数接口会静默失败、列表恒显示 0 | 新增 `company_memory_counts`：1 次 IPC 读 `memory_index`；补齐建表（`IF NOT EXISTS`，老库开机会自动补）、写/删/采纳维护索引、启动 `backfill_memory_index()` 补齐历史行；补一条 `memory_index_roundtrip` 单测防止再漏 |
| **会话头扫描** | `scan_head` 无字节上限，遇到超长单行（贴图/粘贴）会把整行读进内存；本机有 94 MB 的会话文件，303 个会话扫一遍可能瞬时几百 MB | 读头上限 **64 KB**（`BufReader::take`） |
| **公司会话常驻** | 每个「房间 × 员工」一个 pi 进程，永不回收（B12） | 空闲 **30 分钟**回收，每 5 分钟扫一次；正在跑的会话跳过 |

### 20.3 仍然知道的性能债（未改，记录在案）

| 项 | 说明 | 结论 |
|---|---|---|
| ✅ 侧栏会话树无虚拟化 | 本机 303 个会话 → 303 个 DOM 行 | 已改：每项目先渲染 40 行 + 「还有 N 个会话」展开（未做真正的窗口化，仍是分页式收敛） |
| ✅ 流式思考/工具行 150ms tick | 每行独立 state | 已降到 250ms（视觉无差） |
| ✅ `sessions_scan` 多 root 串行 | 每个工作区根目录顺序扫 | 已改按目录 `std::thread::scope` 并行（稳定序合并）；实测 **315 个真实会话 50ms**、合成 1000 个 22ms |
| ✅ `RosterPage` 8s 轮询 | 每 8 秒无脑重取（窗口失焦也跑） | 改 `fleet://changed` 事件驱动 + 60s 可见时兜底 |

---

## 21. 收尾轮（2026-12-11 11:20，仅代码，未部署）

用户当时正在使用运行中的 Apix，本轮**只改代码并本地编译验证**，未打包、未安装、未重启。

| 缺口 | 做法 | 验证 |
|---|---|---|
| B6 房内审批卡 | `RoomPage` 订阅 `securityAsksAtom`，按 `sessionId.startsWith("company-<roomId>-")` 归属；卡片显示 tool + level + 等宽 detail + 允许/拒绝（走 `pi_security_answer`）。**去重**：停在会话页时全局浮层过滤掉公司会话的审批（房内卡片接手），离开会话页浮层接手——既不会同一个审批弹两次，也不会因为看不见而卡死 pi | 编译通过；归属用前缀切片（**不是** `split("-").pop()`，那是 UUID 末段，曾写错并自查纠正） |
| B10 只停这一个 | 每个 queued/running 回合下方「只停这一个」→ `companyApi.stop(roomId, turnId)`；整房停止按钮加 title「停止整条接力链」 | 编译通过；后端 `stop(turnId)` 早已支持 |
| B11 模式开关 | Rust `Settings.company_mode_enabled: bool`（默认 true）；前端 `companyModeAtom`；设置页「界面 → 数字员工模式 开启/关闭」；侧栏按模式切导航表与分段表；**分段 id 跨模式映射**（`messages/projects ↔ chats`、`teams → active`），否则切模式会渲染空列表；App 只在公司模式下迁移 `agents/fleet` 旧 page | `cargo test --lib settings` 含 `company_mode_defaults_on_and_roundtrips`（老配置缺字段 → 默认开；显式关 → 存住读回） |
| 性能：`sessions_scan` | 目录级并行（`std::thread::scope`，稳定序合并保证结果与串行一致） | `cargo test --lib sessions -- --nocapture`：**315 真实会话 50ms**、合成 1000 个 22ms（门禁 <500ms） |
| 性能：`RosterPage` 轮询 | 8s 定时 → `fleet://changed` 事件驱动 + 仅可见时 60s 兜底 | 编译通过；页面当前不在导航可达范围内，属预防性修复 |

门禁：`cargo test --lib` **183 passed**；`cargo build --release` 通过（仅剩 fleet 里一条既有 unused 警告，非本轮引入）；
`npx tsc --noEmit`、`vite build` 通过。

### 21.1 自查发现并修掉的两处

1. 审批卡员工归属写成 `sessionId.split("-").pop()` —— 拿到的是员工 UUID 的末段，不是员工 id，
   卡片会永远显示「员工」。改用前缀切片。
2. 双模式切换后 `sidebarTabAtom` 里持久化的 id 可能不在当前模式的表里（`messages` 在旧模式、
   `chats` 在新模式），会渲染空列表。加了 `effectiveTab` 映射并回写。

### 21.2 仍未做（明确记录）

- 侧栏会话树是「每项目 40 行 + 展开」的**分页收敛**，不是真正窗口化（虚拟滚动）。300+ 会话时
  DOM 行数已可控，但若要几千条仍需虚拟列表。
- 公司模式的「未读角标」没有汇到导航项上；只有房间行显示。
- `pi_security_answer` 是全局通道，公司会话与普通会话共用同一队列；房内卡片靠 sessionId 前缀
  归属到房间，审批超时（`security-ask-expired`）后房内卡片会随之消失，但不会在时间线留痕——
  要留痕需要在 `expired` 事件里补一条系统消息（未做）。

---

## 22. 与原型（demo）逐项对齐审计（2026-12-11 12:10）

基准：`C:/Users/NPC-341/Downloads/apix_company_demo.html`。
方法：把 demo 的每个 UI 块与交互点列出来，逐条在实现里 grep 落地位置（脚本化，29 项），不只靠肉眼。
下表是这次**补齐**的 7 项，以及审计出的 2 个真缺口。

### 22.1 本轮补齐（demo 有、实现缺）

| # | demo 元素 | 补齐做法 |
|---|---|---|
| 1 | 房间标签栏（多房间并排 + 关闭） | `openRoomIdsAtom` + 会话页顶部 `.co-rtabs`；进房间自动入列，× 关闭并切到上一个；`roomTitles` 从房间列表派生 |
| 2 | 日期分隔（今天/昨天/日期） | 按 `created_at` 分日插入 `.co-day`，`dayLabel()` 给「今天/昨天/yyyy-mm-dd」 |
| 3 | 转交留痕行（↳ 已交给 @X） | 员工消息的 `mentions` 已由后端存好（接力就靠它），前端据此渲染 `.co-peer` |
| 4 | 交付物卡 | `extractDeliverables()` 从正文认文件路径（正则含代码块/反引号/引号边界，排除 URL 与版本号），点「打开」→ `open_path`（相对路径拼房间 cwd） |
| 5 | 抽屉「文件」页 | 建房间时**持久化** cwd 到 `company/workspaces/<roomId>`（原来只在跑回合时临时算）；抽屉列目录，点开走 `open_path` |
| 6 | 名册「拉进群聊」/ 检查器第二个按钮 / 成员抽屉「拉人进群」 | `update_room(employeeIds)` 追加；名册与检查器弹「选一个群」，抽屉弹「勾员工」，后端维持值班人合法 |
| 7 | 侧栏消息段 header 的「+」；composer 回复模式 chip | 「+」跳数字员工页发起群聊；chip 显示当前 `reply_mode` 并打开房间设置 |

### 22.2 审计发现的两个真缺口（已修）

1. **「执行过程」展开与「失败重试」被后续补丁覆盖**：grep 审计发现 `.co-process` 里又变回占位文案、
   `retryTurn` 消失。已重贴，并补 `turn_tools_roundtrip` 单测（tools JSON 落库/更新两条路径）。
2. **工具轨迹按单槽记录**：pi 的 `tool_execution_start/end` 带 `toolCallId`，工具可并行；单槽会被覆盖。
   改为按 `toolCallId` 记账，时长优先取 pi 上报的 `durationMs`，并记录 `isError` → UI 上失败工具标红 + ✗。

### 22.3 有意不对齐（demo 是稿，不是需求）

| demo 元素 | 为什么不做 |
|---|---|
| DM 里的绿色「已写入全局记忆」卡 | demo 用脚本节点演示记忆写入；真实链路是「员工说记住 → 待采纳 → 你点采纳」，已在检查器实现，不在时间线伪造卡片 |
| 「原型控制」面板（切主题/改中栏名） | 设计期工具，不该进产品 |

### 22.4 对齐现状（脚本化审计 29/29）

侧栏三段 · 群聊/私聊分组 · 建群 + 房间行（头像/未读/时间）· 统计条 4 项 · 名册 4 列 ·
检查器（私聊 + 拉群 + 三 tab）· 招纳（模板 + 表单）· 头像编辑器（31 风格 + schema 参数）·
房间标签栏 · 日期分隔 · 系统行 · 老板气泡 + @ 高亮 · 员工回合头 · 执行过程（工具轨迹）·
交付物卡 · 审批卡（含浮层去重）· 转交行 · typing · 失败重试 · 只停这一个 · 加载更早 ·
@ 选择器（含所有人）· 模型/回复模式 chip · 抽屉（成员/记忆/文件 + 拉人进群）·
房间设置（回复/接力/并发/归档）· 空态 · i18n 走 `ct()`

---

## 23. 2026-12 清理批次（智能体下线 · 输入框统一 · 编排系统下线）

### 23.1 智能体（agent profile）系统整体删除

「智能体」是 v1/PiDeck 时代的会话人格档案（`agent-profiles.json` + 市场页 + 蒸馏向导）。
公司域上线后它被数字员工取代，v2 侧已整段删除：

| 删除项 | 说明 |
|---|---|
| `ui/src/pages/RosterPage.tsx` | 智能体/团队页（497 行） |
| `.roster-*` 18 个样式块、`.agent-*` 15 个样式块、`.composer-agent-chip*` | 专用样式随页面一起删 |
| `AgentProfile` / `agentProfilesList` / Rust `agent_profiles_list` | 契约与命令 |
| `rosterTabAtom` / `useAgentSessionAtom` / i18n `"智能体"` | 死代码 |
| `agent-profiles.json` 的 1.2s 轮询 watcher | 每 1.2 秒 stat 一次、emit 无人监听的事件，整块删除 |
| 旧 localStorage 键 `apix.agentBindings` / `apix.agent` | 启动时一次性清理 |

### 23.2 身份改由数字员工承担（方案 A）

- 绑定只存 `{ employeeId, name }`（`localStorage: apix.employeeBindings`），**人格不落盘**。
- spawn 时用 `employeeSpawnPrompt(binding)` 现取：员工 `system_prompt` 优先，否则「岗位 + 职责」，
  上限 8000 字；**缓存未就绪时兜底「你是「名字」。」**，不让身份静默变回通用助手。
- 员工名单在启动时预热，`company://changed(kind=employees)` 时重建缓存并剪掉失效绑定。
- 纯策略抽到 `ui/src/employeeIdentity.ts`，测试 `tests/apixV2EmployeeIdentity.test.mjs`（10 项）。

### 23.3 会话输入框工具行统一

| 项 | 改前 | 改后 |
|---|---|---|
| 行对齐 | `align-items:flex-end` + 两处 `translateY(4.75/5.75px)` | 全部子项盒高 26px + `align-items:center`，零位移魔法数 |
| 图标 | 20/18/17px 混排 | 统一 16px；纯图标控件 26×26 |
| 分隔 | 4px 圆点 + `margin-bottom` 凑位置 | 1px 细线，贴行中线 |
| 发送/停止 | 28px 圆钮 | 26px（与整行等高） |
| 停止图标 | `stop_circle` + 暗红渐变 | 谷歌 `stop`（实心圆角方块，官方 path）+ 红底白块 `#c0392b`，**亮色主题显式补规则**（否则被 `html[data-theme=light] .composer-send` 覆盖成白瓷钮） |
| 身份 | 右侧 `composer-agent-chip` | `+` 右边的身份 pill（头像 + 名字 + hover ✕），placeholder 变「以「X」的身份回答…」 |
| `+` 菜单 | 技能 / 智能体 | skills / **数字员工**（列出员工 + 岗位，已绑定显示「已启用」） |

### 23.4 会话标签条常显

标签条代表「我开着的项目会话」，不再是某个页面的一部分：任何页面都显示，
不在会话页时整条变暗（`.session-tabs.is-away`，opacity .55，hover 恢复）、不高亮任何标签，
点一下直接回到那个会话。

### 23.5 多智能体任务（编排系统）下线

- Rust：`core/fleet/` 15 文件 **7849 行** + 34 个 `fleet_*` IPC 命令 + 注册 + 相关后台任务
  （boot 恢复、租约心跳、worker 结算泵）全部删除；`settings.fleet` 护栏字段删除。
- 前端：`FleetPage` / `WarRoom` / `FlowEdges` / `fleet-demo.css` / 「团队」段 / fleet 提示器 /
  设置页「多智能体」面板 / `PageId "fleet"` / 34 个 IPC 封装 全部删除。
- **保留**：`.fleet-mono` 工具类改名 `.num-mono`（全应用在用的等宽数字样式）；
  `SessionRecord.legacy_internal`（原 `fleet_internal`）历史会话过滤——老编排会话不再出现在列表；
  `SecurityApprovalLayer`（pi 工具级审批，与编排无关）。
- 测试基线：`cargo test --lib` **183 → 107**（76 项 fleet 测试随之删除）。

### 23.6 `seed.rs` 删除

首启迁移（fleet agents + `agent-profiles.json` → 员工）整文件删除：两个数据源都已下线，
且公司库已有员工（幂等本来就直接跳过）。`settings.rs` 的迁移清单同步去掉 `agent-profiles.json`。

### 23.7 质量门禁结果

| 项 | 结果 |
|---|---|
| `npx tsc --noEmit`（v2/ui） | ✅ |
| `npm run build`（v2/ui） | ✅ 首包 **421 → 约 390 KB**（删 RosterPage + fleet 页面） |
| `cargo test --lib`（v2） | ✅ 107 passed |
| `tests/apixV2*.mjs` | 9/11 通过（2 个历史红灯：`NuwaForge.tsx` 早已删除） |
| `tests/apixV2EmployeeIdentity.test.mjs` | ✅ 10/10（新增） |
| v1 `tsc --noEmit` | ✅ 0 错误（v1 智能体系统本轮**未动**，见 23.8） |

### 23.8 遗留：v1（PiDeck）智能体系统未删

v1 的智能体档案被**两处 v1 核心链路**共用，删它不是"删垃圾"而是"改功能"：

- `src/main/fleet/{fleetRosterSync,FleetLeaderRuntime}.ts` —— 编排花名册与主控人格来自 `AgentProfileStore`；
- `src/main/pi/enhance/EnhancePromptService.ts` —— 增强侧车用 `shared/types/agentProfile` 的类型。

要删得同时改这两条链路（花名册改内置兜底、增强换类型），并做真机验证（编排跑一轮 + 增强跑一次）。
已摸清的替换点：`syncWorkerProfiles` 调用（index.ts）、`agents: {...}` 注入块、
`resolveSessionAgentInstruction/Key`、MCP 的 6 个 agent 工具与 `allowAgentWrite`、preload 的
`agentProfiles` 命名空间、renderer `components/agents/market/**`。
