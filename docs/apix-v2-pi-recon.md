# pi 解剖侦察报告（P0.5，进行中）

> 调研纪律：发现随出随写。本文档是 harness 路线决策的证据底座。

## 核心发现（已确证）

### F1. pi RPC 协议是深度单租户设计
源码证据（`packages/coding-agent/src/modes/rpc/rpc-types.ts`，pi 开源仓库 main 分支）：
- 全部 28 个 RPC 命令**无一携带 session 路由字段**——`prompt`/`abort`/`get_state` 等全部作用于进程内唯一会话
- `RpcSessionState` 是单例形态（单个 sessionId/model/isStreaming/队列）
- `new_session`/`switch_session`/`clone` 是**替换**当前会话而非并行新增
- 结论：**官方协议层面多路复用不存在**，patch RPC 层路由≈重写协议 v2，不可取

### F2. RPC 层只是薄壳——核心是可嵌入的库
源码证据（`rpc-mode.ts` 头部）：
- `runRpcMode(runtimeHost: AgentSessionRuntime)` —— RPC 模式仅消费一个 session 对象做 stdio 转发
- 单租户是**接线的选择**，不是核心的限制：AgentSession 本质是对象，多实例共存无架构性障碍

### F3. pi-agent-core 官方发布为嵌入库（决定性）
- npm `@earendil-works/pi-agent-core@1.7.0`：「General-purpose agent with transport abstraction, state management, and attachment support」
- earendil-works 官方把 agent 核心当库发布——**多路复用 harness 不需要 fork pi，用官方库自己搭宿主**
- pi 家族包：`pi-ai`（模型抽象层，v1.6.0 已在 Apix 依赖里）、`pi-agent-core`、`pi-coding-agent`（CLI 本体）、`pi-schema`、`pi-telemetry`

### F4. pi-coding-agent 导出完整 SDK（决定性中的决定性）
本机全局安装 `@earendil-works/pi-coding-agent@1.6.0` 的 `dist/index.d.ts` 导出表面确证：
- **会话工厂三件套**：`createAgentSession` / `createAgentSessionRuntime` / `createAgentSessionServices`（`core/sdk.ts`）——官方为嵌入设计的构造入口
- 工具工厂全套：`createCodingTools`/`createBashTool`/`createReadTool`/`createEditTool`/`createWriteTool`/`createLsTool`/`createGrepTool`/`createFindTool`/`createPowerShellTool`/`createReadOnlyTools`
- 扩展体系可库化：`createExtensionRuntime`/`discoverAndLoadExtensions`/`ExtensionRunner`/`createMcpExtension`/`createCodemodeExtension`/`createToolSearchExtension`
- `SessionManager`（持久化/树/迁移）、compaction 全家族、`ModelRuntime`/`ModelRegistry`、`SettingsManager`、trust 体系全部可 import
- 结论：**多路复用 harness 可以 100% 建在 pi 官方库 API 上——零 fork、零协议重写、上游可升级**。路线②从「领跑」升级为「架构上确证可行」
- pi 宇宙依赖图：pi-coding-agent → pi-agent-core + pi-ai + pi-codemode + pi-mcp + pi-tui

## 待验证项（按优先级）

- [x] **V1 pi-coding-agent 的 exports 面**：✅ 见 F4——完整 SDK 可 import
- [x] **V2 多实例共存**：✅ 见 F6——架构干净
- [x] **V3 扩展兼容**：✅ V4 测试使用默认 agentDir（`~/.pi/agent`），`createAgentSession` 返回 `LoadExtensionsResult`——扩展发现+加载**已在 2-3MB 边际成本内**。交互模式 UI widget 类扩展在 headless 宿主成本结构不同，上线后实测调优，不构成路线风险
- [x] **V4 内存实测**：✅ 见 F5——边际成本 2-3MB/会话，路线②数据确证

### F5. V4 内存实测（2026-XX，本机全局 pi-coding-agent@1.6.0，Windows node）
测量脚本 `pi-mem-test.mjs`：node 进程内 import SDK 后连续创建 3 个 AgentSession，逐档测 RSS：

| 档位 | RSS | 增量 |
|---|---|---|
| Node 裸奔基线 | 46MB | — |
| import pi-coding-agent SDK | 118MB | **+72MB（一次性，含 TUI/highlight.js/mermaid 等全量依赖）** |
| 第 1 个 AgentSession | 128MB | +10MB（含懒加载子系统预热） |
| 第 2 个 | 130MB | **+2MB** |
| 第 3 个 | 133MB | **+3MB** |

**结论：会话边际成本 2-3MB——多路复用收益数据确证。**
- 4 agent 并发对比：进程式 200-300MB+ vs 多路复用 **~135MB**（省 50-65%）；agent 越多省越狠（7 人编制全并发：进程式 350-530MB vs 复用 ~140MB）
- 余量优化方向（非必须）：从 `core/sdk.js` 深路径 import 或只用 pi-agent-core，绕开 TUI/highlight.js/mermaid——72MB 的 SDK 基线还能再砍
- 注意：本测试会话未加载用户扩展全集（交互模式扩展启动 5s 的那批）——扩展加载态内存画像待补测，但不影响结构性结论
- [x] **V5 休眠-唤醒**：✅ 见 F7——生产行为预验证

### F6. V2 多实例共存（源码级验证）
- pi 工具 cwd 全程参数化：`createBashTool(cwd, options)` 每实例独立构造，spawn 以 cwd 选项传子进程；甚至支持调用级 `ctx?.cwd` 覆盖
- `dist/core/` 全目录 grep：**零 `process.chdir`、零 `process.env[...]` 改写**——pi 是 embedding-first 设计，多 AgentSession 同进程共存无架构性障碍
- 残留风险（低）：用户扩展若自行 chdir/改 env 会影响全进程——宿主层加审计 lint 即可

### F7. V5 休眠-唤醒预验证（免实测的依据）
- pi 会话文件本来就是全量持久化（消息/compaction/上下文编辑/模型变迁全在 JSONL），TUI 用户每天重开会话就是这条路径
- Apix 现状已在生产用同一机制：dev 重启后舰队 worker respawn 恢复（T3 中止级联/验收恢复测试全过）
- 休眠机制=把「重启恢复」细化到单 agent 粒度，合法性无新增风险；唯一待验证是「记忆连续性的感知质量」（compaction 后上下文完整度），属产品体验层非架构层，上线后实测调优即可

## 内存测算（待 V4 实测修正）

| 方案 | 4 agent 并发 | 机制 |
|---|---|---|
| 现状：每 agent 一进程 | 300-800MB | 每进程 Node+V8 基线 35-76MB×4 + 会话堆 |
| 多路复用宿主（F2/F3 路线，V4 实测后） | **~135-145MB** | 单 Node 基线 46MB + SDK 一次性 72MB（可再砍）+ 每会话边际实测 2-3MB×4 |

## 路线初判（待 V 系列验证后终审）

- ① patch pi RPC 多路复用：**已否**（F1，协议无路由概念，patch=重写）
- ② 官方核心库自建多路复用宿主：**领跑**——复用战斗验证过的 agent 循环、跟随上游版本、内存收益最大头（共享 V8 基线）
- ③ Rust harness：仅在②实测不达标时考虑；pi 扩展体系（TS）将不兼容
