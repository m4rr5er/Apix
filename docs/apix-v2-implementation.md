# Apix v2 全 Rust 路线实施总文档

> 定案：全 Rust 路线（决策门选项1）。本文档是施工的法定图纸——**施工严格按文档走，每阶段 CDP 实测验收，发现与图纸冲突当场修订文档再动手**。
> 前置证据链：`docs/apix-v2.md`（总档案）· `docs/apix-v2-pi-recon.md`（harness 确证）· `docs/apix-v2-tauri-spike.md`（壳终审+M4 CDP 实证）

## 1. 目标架构

```
┌─ apix.exe (Tauri, Rust 主进程, 目标 5-25MB) ─────────────────┐
│  Rust 核心（in-process, 目标合计 10-30MB）                     │
│   ├─ core/settings   设置存储与迁移                            │
│   ├─ core/projects   工作区/项目管理                           │
│   ├─ core/sessions   pi 会话目录扫描（纯 fs，天然适合 Rust）    │
│   ├─ core/fleet      舰队编排（DAG调度/名册/验收/恢复）         │
│   ├─ core/pihost     pi-host sidecar 生命周期+协议客户端        │
│   ├─ core/git        git 操作（shell out）+ GitHub 连接器       │
│   └─ core/terminal   portable-pty 终端                         │
│  WebView2 前端（引擎税地板 ~140MB private 已计入预算）           │
│   └─ React 19 全新 UI（设计 token 体系，零 PiDeck 遗产）        │
└───────────────────────────────────────────────────────────────┘
        ↕ stdio NDJSON（session 路由多路复用协议，见 §3）
┌─ pi-host.exe (Node sidecar, 按需唤醒/整体休眠) ───────────────┐
│  pi-coding-agent SDK in-process                               │
│   └─ N × AgentSession（实测边际 2-3MB/个）                     │
│  基线: Node 46 + SDK 72 ≈ 118MB + 会话边际                    │
└───────────────────────────────────────────────────────────────┘
```

**内存预算（private 口径）**：

| 场景 | 预算 | 构成 |
|---|---|---|
| 空闲（pi-host 休眠） | **<200MB 压线** | webview 140 + rust exe 5-25 + rust core 10-30 |
| 单会话活跃 | <340MB | +pi-host 118+3 |
| 舰队 4 并发 | <360MB | +pi-host 118+12 |

**关键运行机制**：
- pi-host 按需唤醒：首个 agent 需要时 spawn（冷启动 2.5s 已实测），最后一个 agent 结束后 idle 计时（默认 5min）到点整体退出
- 唤醒用户感知：首次唤醒 UI 显示「agent 激活中」过渡态，2.5s 内完成；暖宿主后续 agent 即时
- 待命池概念**废除**——多路复用架构下无意义

## 2. 仓库布局（apix-v2 分支，新旧并存渐进）

```
Apix/  (apix-v2 分支)
├── src/ src-tauri-lite…    # 现有 Electron 应用原样保留（参照物+回滚保险）
├── v2/                     # ★ 新应用全部在这里
│   ├── src-tauri/          # Rust 核心+壳
│   │   ├── src/main.rs
│   │   ├── src/core/       # 按域分模块
│   │   ├── Cargo.toml
│   │   └── tauri.conf.json
│   ├── ui/                 # React 19 + Vite 新前端
│   ├── pi-host/            # Node sidecar（JS，免构建）
│   │   └── host.mjs
│   └── tests/              # CDP 集成测试+内存测量脚本
└── docs/                   # 档案文档群
```

**并存纪律**：v2 成熟前不动 Electron 本体一行代码；迁移收尾阶段再删。

## 3. pi-host 协议设计（harness 核心）

### 3.1 选型：stdio NDJSON session 路由协议
- 否决 TCP/WebSocket：端口管理/生命周期解耦/防火墙弹窗全是税；stdio 生命周期随父进程，零配置
- 协议形态 = pi RPC 的协议面 + **每条命令带 `sessionId` 路由字段**（正是 pi 官方协议缺的那一块，F1）

### 3.2 命令面（镜像 pi RPC 子集起步，按需扩）
```
→ {id, cmd:"spawn_session", sessionId, cwd, model?, tools?, sessionFile?}
→ {id, cmd:"prompt", sessionId, message, images?[]}
→ {id, cmd:"abort", sessionId}
→ {id, cmd:"get_state", sessionId}
→ {id, cmd:"destroy_session", sessionId}
→ {id, cmd:"host_status"}   # 内存/会话数自报
← {id, ok, data?|error?}                  # 响应（id 配对）
← {event:"session_event", sessionId, payload}  # pi AgentSessionEvent 透传流
← {event:"host_log", ...}
```

### 3.3 host.mjs 实现要点
- import pi SDK 深路径（`pi-coding-agent/dist/index.js` 定位：环境变量 `Apix_PI_SDK_PATH` 注入，Rust 侧经 pi 定位逻辑解析——**pi 定位逻辑需从 TS 移植 Rust 简化版**：全局 npm root 探测+版本读取）
- 每 sessionId 一个 AgentSession；事件 listener 转发 stdout
- 错误隔离：单 session 异常不崩 host；host 崩溃 Rust 侧捕获退出事件→标记全部 session dead→按需重启+恢复（pi 会话文件持久化兜底）
- 内存自律：会话 destroy 后解除引用+`global.gc()`（`--expose-gc` 启动）

### 3.4 与 fleet 的关系
- fleet worker/leader 全部是 pi-host 里的 AgentSession——**舰队并发内存 300-800MB→~135MB 的收益落地处**
- worker 编排状态机在 Rust core/fleet，pi 只是执行层——编排逻辑本来就不属于 pi（AGENTS.md 核心边界）

## 4. Rust 核心域移植映射

| TS 现状（参照源） | Rust 目标 | 移植性质 |
|---|---|---|
| `src/main/fleet/` 全家 | `core/fleet` | **逻辑重写**——状态机/调度器结构照搬，语言习惯按 Rust |
| `src/main/sessions/SessionCatalog` | `core/sessions` | 扫描 JSONL 纯 fs 解析，Rust 重写且更快 |
| `src/main/settings` | `core/settings` | JSON 存储+schema 迁移 |
| `src/main/agents/AgentProfileStore` 等 | `core/fleet/roster` 子模块 | 编制档案存储 |
| pi 定位逻辑 `PiLocator` 简化 | `core/pihost/locate` | 只保留 win32 全局 npm 路径探测，WSL 砍掉 |
| `node-pty` 终端 | `portable-pty` crate | 成熟 crate 直接用 |
| model-trace 端点/增强 sidecar | **一期不做**（见 §7 范围切割） | — |

**不移植即删除**：feishu/cua/browser/pet/web/overlay/automation/scratchpad/memo/公告/ACP/externalAgents（用户已定案）

## 5. 前端重写策略

- React 19 + Vite + TypeScript，Jotai 状态（沿用范式，代码全新）
- **Tauri IPC**：`invoke` 命令 + `listen` 事件——封装 `bridge.ts` 模拟现 desktopApi 形态，降低组件移植摩擦
- 设计 token 体系先行：暗色海拔分层/4 倍数间距/≤4 级字号/边框优于阴影（frontend-craft 纪律）
- 页面清单（一期）：启动页（白→蓝动画+无缝转场）、会话列表+会话页（动态背景）、舰队中心+任务页（作战室）、编制/扩展中心合并页、设置、文档、今日用量、终端面板、Git 面板+GitHub 连接器
- CDP 测试：`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 注入 9223 端口，fleetCdp.mjs 改造适配（M4 已实证）

## 6. 阶段计划（每阶段含验证门禁，CDP 实测）

### Phase 0 奠基（本阶段）
- [x] 调研全链（harness 确证/spike 终审/M4 CDP 实证）
- [ ] 开 `apix-v2` 分支
- [x] v2/ 骨架（门禁已过：CDP eval 三通+React 挂载确认+内存基线 158MB private debug 壳入档）：Tauri 脚手架+React vite+pi-host 空壳+**内存测量脚本固化**（spike 的归因 ps1 系列沉淀为 `v2/tests/mem.ps1`）
- [ ] CDP harness v2 版（`v2/tests/cdp.mjs`——eval/screenshot/click 原语）
- 门禁：骨架启动渲染空白页，CDP eval 通，内存基线入档

### Phase 1 pi-host 多路复用（harness 胜负手先行）
- [ ] `pi-host/host.mjs` 全协议实现（§3）
- [ ] Rust `core/pihost`：spawn/协议编解码/会话路由/休眠计时/崩溃恢复
- [x] 集成测试： **2/2 PASS**（9.15s）——事件路由/恢复连续性/内存全验
- [x] **休眠-唤醒端到端**：shutdown→ensure_host 自动重 spawn→sessionFile 恢复后 messageCount 无丢失 ✅（reaper 定时自动路径为残余小项，接 UI 时验）
- 门禁：4 会话并发内存 ≤150MB；冷唤醒 <4s；CDP 不需要（纯后端，Rust 集成测试覆盖）
- **门禁实录**：4 会话 **rss=133MB** ✅（预算 150 内）；全链路 9.15s 含真实模型调用；冷唤醒含在链路内 ✅

### Phase 2 Rust 核心域
- [x] core/settings+迁移器（4 测试绿：原子写/verbatim 拷贝/settings 变换/永不覆盖/幂等）
- [x] core/sessions（**实测 1000 会话 62ms vs 500ms 预算，8x 余量**；权威 cwd 取自 line-1 header——dirname 编码侦察证伪为有损）【projects 域待补】
- [x] core/fleet 编排器移植 ✅ **域完成**（types/store/plan/orchestrator/leader/worker/service/workspace/check_runner/review_evidence 全量落地；63+ 测试绿；pi-host WorkerSurface 具体适配器+TS 33 场景对照补齐留待 shell 集成期）
- [x] core/terminal（portable-pty/ConPTY——VT 握手发现：shell 发 ESC[6n 阻塞等应答，生产 xterm.js 持有应答权）✅ + core/git 全表面 ✅ + GitHub 连接器（repo-local 身份落 .git/config 天然居所）✅ + core/projects（显式项目制，砍 v1 自动导入）✅ + LeaderModelPort pi-host 实现（活体 2/2：LEADEROK 标记真实往返）✅ **Phase 2 核心域全收官，72 lib 测试绿**
- 门禁：fleet Rust 测试全绿+TS 版测试语义对照表

#### Phase 2 数据布局与迁移契约（侦察后定稿）

迁移源侦察（`%APPDATA%\PiDeck-dev`）：`settings.json`（含大量 PiDeck 遗产 UI 设置）/ `session-catalog.json`（会话元数据+重命名）/ `agent-profiles.json`（编制档案）/ `fleet.db`（**SQLite**——fleet 全量数据）。

v2 布局 `%APPDATA%\Apix\`：settings.json（v2 精简 schema）/ session-catalog.json（原样迁移）/ agent-profiles.json（原样迁移）/ fleet.db（拷贝+schema 兼容）/ migration.json（迁移版本标记）。

**迁移纪律**：
1. 非破坏性——只拷贝不删除，PiDeck-dev 原样保留可回滚
2. 只迁移 v2 使用的数据；遗产 UI 设置（logoStyle/themeSkin 等）有意丢弃
3. SQLite 选型 rusqlite；fleet schema 兼容沿用，迁移=文件拷贝+schema 校验
4. 原子写纪律：所有 JSON 存储写入=临时文件+rename（沿用 TS 侧 renameWithRetry 语义）

### Phase 3 前端全新 UI
- [x] **IPC 装配层+垂直切片打通**（2026-11-29）：ipc.rs 20 命令注册+事件桥+worker 结算后台驱动；FleetStore Mutex\<Connection\> Sync 重构（73+11 测试语义无损）；pi locate win32 探测器；tokio reactor 上下文经 async_runtime::block_on 修正（两处 startup panic 教训入档）
- [x] 设计 token+启动动画（白→蓝+无缝转场，~1.2s transform/opacity-only）+shell（侧栏 9 nav 统一线性图标+项目列表）+bridge.ts（desktopApi 形态）+jotai 状态层
- [x] 逐页面实施（2026-11-29 大幅收官）：**会话列表 ✅ 会话详情 ✅ 舰队作战室 ✅ 终端 ✅ Git ✅ 编制 ✅ 设置 ✅**；剩余 stub：扩展中心/用量/文档（需后端面，价值递减）
  - 舰队作战室：vitals 仪表条+巷道容器+跨巷道依赖流边（active 动画/done 绿/latent 虚线三态）+事件流水带——截图 fleet-warroom-final.png
  - 终端：xterm.js 多标签，真实 PowerShell 往返（terminal output 转发曾整段缺失——spawn 注释自认的缺口）；CJK 零乱码
  - Git：全 core 面接线+分组变更+diff 着色+历史流（Apix 仓库自证元闭环）
  - 编制：人事档案卡+成功率仪表；设置：写入路径实证持久化
- **CDP 法医三杀**（施工团队必读）：① canonicalize() 在 Windows 产出 `\\?\` verbatim 路径，node.js 无法解析为脚本参数（EISDIR 'C:'）——传子进程路径前必须剥前缀；② **没有 capabilities/ 目录 = webview 零权限**，`core:event` 插件 listen 静默拒绝而自研 command 不需要权限照常工作——「invoke 通但事件不通」的第一嫌疑；③ pi 错误回合语义：`turn_end.message` 才是终态权威消息（stopReason/errorMessage），agent_end 不携带；pi 对 user/assistant 全角色发 message 事件，流式提取必须过滤 role
- [x] **正路径流式实证闭环**（2026-11-29）：模型槽全链路穿线（IPC pi_spawn_session→spawn_session_full→resolveCliModel）+详情页头部模型输入（localStorage 持久）；qoder/Fast 实证用户 prompt→bash 工具行实时→结果→markdown 终文 inline-code 渲染（positive-final.png）。法医注：一度疑似终文缺失，直读会话 JSONL 尾部证明渲染一直正确
- [x] **舰队真实循环端到端实证——v2 旗舰里程碑**（2026-11-29）：create→clarify（leader/qoder 判 ready）→plan（真实 2 节点 DAG 含依赖）→approve→dispatch→工人 pi 会话真实工具执行→hello.txt 落盘内容精确符合规格→机器验收 node check.js 通过→leader 终审引用真实采集证据（15 bytes/trim 比较）→done 全程 1m58s。作战室真实数据截图 fleet-real-loop.png。途中三杀：①workspace canonicalize 又产 verbatim 前缀路径（canonicalize 的 Windows 产物）——pi 把 cwd 编码进会话目录名，其中问号字符在 Windows 文件名非法（与 host_script_path 同族陷阱，已在源头 strip）；②工人 spawn 从不消费模型链回退 pi 默认（deepseek 402）——现已链优先+文档化开发默认 qoder/Fast；③fleet 驱动面（step_clarify/plan/approve/review）在 service 层齐全但零 IPC 暴露
- [x] **全程 UI 驱动真实循环——终极实证**（2026-11-29）：作战室动作条状态自适应（创建对话框/澄清启动与回答/规划预览批准拒绝）。「UI 驱动首航」任务零 CDP invoke 全闭环——UI 表单创建→启动澄清按钮→自动推进规划待批→批准出征按钮→工人执行→机器验收→leader 终审→done 约 1min，产物 ui-proof.txt 内容精确 ui-driven-ok 落盘。截图 ui-driven-plan.png（规划预览双节点）/ui-driven-done.png（作战室终态：验收芯片+双交付卡+绿色接力边+事件流水）。bridge 补 clarifyLog/plan 字段
- [x] **userData 迁移三缺陷修复+真机端到端验证**（2026-11-29）：①fleet.db 源路径错——根目录是 0 字节 stray，真实 v1 库在 fleet/fleet.db 带 -wal/-shm 伴随文件，现已正确三元组拷入 Apix/fleet/；②projects.json 从未迁移——v1 舰队任务挂在旧项目 id 下全部不可见，补 transform 迁移（builtin-chat 除外：v2 自己保证正确 workspace 路径，逐字拷贝会把会话指向遗产 workspace）；③never-clobber 守卫对 projects.json 语义错——v2 用户加过项目后文件必存在导致迁移整体跳过，改**合并语义**（v2 新增存活+v1 项目按 id 去重并入）。真机验证：14 个 v1 真实舰队任务跨 8 项目全可见+7 特工+420 事件，migration.json v4，截图 warroom-v1migrated.png（侧栏 8 个 v1 项目+6 任务正确状态芯片）
- [x] 动态背景（新会话页）——雷达扫描迎宾签名时刻（2026-11-29）：等高线环+扫描波束+接触点脉冲，SVG+CSS transform/opacity，reduced-motion 降级静态。另：三个 stub 页全灭——扩展中心=军火库只读扫描（skills/prompts/packages，arsenal.rs+真实 10 技能验收）、用量页=pi 会话文件 usage 权威计量聚合（usage.rs，30 天窗口+spawn_blocking 防阻塞，151M tokens/12 模型实证）、文档页=舰队概念手册+快捷键+关于。**token 体系大审计修复**：--fs-meta/--fs-micro 八处使用从未定义（哑弹）+--font-serif 错误引用（应为 --font-brand）+--s5 脱落梯子
- [x] 新建会话流程——应用主行为闭环（2026-11-29）：草稿会话虚拟对象（空 path=spawn fresh）+迎宾态+cwd 跟随侧栏活跃项目；首条消息实证 pi 建档可恢复。编写器升级：统一浮卡（输入+按钮同面）+send_shortcut 设置消费+自动生长 200px 上限
- **设计升格程序**（2026-11-29 用户反馈驱动，优先级提到批量铺页之前）：用户明确指出脚手架皮远逊 v1——正确。纪律修正：**不再产出脚手架皮，每页以终稿质量交付**。已完成升格 pass 1（品牌字体血统继承 Plantin 衬线+DepartureMono/色相偏移暗色/nav 边缘标记/两行会话行层级）。**后续每页开工前的强制流程**：① 从 v1 对应页面与 frontend-craft 弹药库（reactbits vendor 在 `~/.pi/agent/skills/frontend-craft/registry/`）找 1-2 个参照截图存档；② 页面签名时刻设计（每页一个记忆点——会话页的动态背景、舰队中心的作战室态势感、终端的工业感）；③ CDP 截图对照纪律十条验收，违反即返工；④ 动效只承载状态语义。参照资产：v1 的 surfaces.css/timeline.css/workspace.css 是信息密度与层级的活教材
- **会话详情页终稿改造简报**（2026-11-29 用户截图评审驱动，下会话第一优先）：用户验收结论「差的太远」。缺陷解剖（对照 phase3-markdown.png）：
  1. **乱码疑云**——历史消息大面积  替换符。必须排查根因：①源数据本身就是坏的（v1 同病）②read_session_history 的 UTF-8 处理腐蚀（serde_json 应该安全）③会话文件是 GBK 编码写入（Windows 中文 locale 经典坑——若是，需要编码探测/转换层）。这是数据正确性问题，优先于一切美观工作。**已侦破（同日）：源文件本身含 125 个 U+FFFD——v1 时代管道腐蚀的历史数据，v1 渲染同样乱码，非 v2 缺陷。验收视觉对比时必须选未腐蚀会话**
  2. **markdown 残骸**——孤立的 / 空括号漂浮（损坏内容经 markdown 解析的次生灾害，或 streamdown 对残缺链接语法的容错输出）
  3. **构图扁平**——条目之间无节奏分层，用户/助手只靠 10px 小标签区分；头部被长标题压迫；无视觉锚点
  4. **参照要求**——开工前必须截图研究 v1 会话页（Electron 版可直接运行）+ v1 的 timeline.css/surfaces.css，提取密度/层级/节奏的具体参数，禁止凭空设计
  5. **过程层**——工具调用行/思考块是 v1 灵魂，pi 事件流有 tool_use 相关事件（查 pi SDK 事件类型），这是详情页的灵魂战役
  6. streamdown 组件级定制（components prop）可覆盖 code block 渲染加行号/复制按钮——v1 MarkdownStream.tsx 是活教材
- 施工备忘：vite dev 必须 Windows 侧启动（WSL 侧起服不可达）；node 直接跑 vite.js 用 hidden 窗口；HMR 失效时 CDP `location.reload()` 强制刷新；**重写 tokens.css 这类基座文件时必须 diff 原版——body 底色基座丢失会导致全页白底翻车**（2026-11-29 实证）
- 门禁：每页 CDP 截图验收+长任务审计零 >50ms

- [x] **功能平等战役集群**（2026-11-30 功能优先收官，用户指示「先把所有功能做完」）：
  - **会话重命名全链**：session-catalog.json 曾迁移了但零消费（v1 用户重命名全隐形）——catalog 合并进扫描（用户命名权威于派生标题）+双击行内重命名+原子写回
  - **会话删除**：行悬停删除钮+确认+幂等后端（230→229 实证）
  - **模型热切换**：pi setModel SDK 链穿线——详情页头部输入 Enter 即切换活体会话模型（qoder/Pro 实证），无需重启
  - **会话统计脚条**：getSessionStats 链——回合落定后头部显示 token 总量+成本，悬停分解 input/output/cache（真实回合 15K tokens 实证）
  - **会话内容搜索**：后端 spawn_blocking 全文扫描（曾 UTF-8 切片越界 panic——字节索引切断三字节字符，已修字符边界安全）+UI Enter 触发+命中行点击打开（hello 40 命中 500ms 实证）
  - **斜杠命令自动补全**：`/` 触发弹出层列技能/提示词模板（复用军火库扫描），方向键导航+Enter/Tab 接受+Esc 关闭；pi 原生展开——编写器只供发现层（8 真实技能实证）
  - **图片附件**：粘贴即入编写器缩略条（可移除），base64 经 IPC→host→pi 多段内容（accepted:true 实证）
  - **文件抽屉+文件服务**：项目作用域监牢（canonicalize 后 strip verbatim 前缀——同族陷阱第三次兑现）+列目录/读取/搜索/穿越拒绝全验证；详情页右侧抽屉
  - **舰队生命周期控制**：pause/resume/cancel IPC 暴露（service 早已齐全——「实现未暴露」同病第三例）+作战室动作条按钮（状态机正确拒绝终态 pause 实证）
  - **Git 远程操作**：fetch/pull/push/discard IPC 暴露+页头按钮（真实仓库 fetch 成功实证）
  - **规划驳回链**：reject_plan IPC+作战室驳回理由输入——操作员异议回流首领重新规划（状态机正确执行 AwaitingPlanApproval 前置实证）
  - **编制管理端到端**：fleet_upsert_agent（新建零战绩/整编合并保留战史——操作员永不可改写服役记录）+fleet_delete_agent（内置条令拒绝除名）+招募/整编表单覆层+除名确认（创建/编辑/入册/校验/删除全实证）
- **中型缺口清零**（2026-11-30 收尾）：skip_subtask 作战室按钮（queued/blocked/failed 节点可跳过）、团队管理端到端（upsert/delete IPC+编组表单+角色芯片选择器+解散——创建/重命名/解散全实证）
- **权限审批架构侦查结论**（2026-11-30）：pi SDK 直用架构下**没有现成的审批面**——v1 的权限闸依赖 pi RPC 协议层的 CLI 审批流，而 v2 host 直用 AgentSession SDK 无此 gate。唯一潜在挂钩：agent-session.d.ts:351 的 tool_call handlers（事件订阅层）。下一步侦查方向：①handler 能否 veto/延迟工具执行——**已突破**： 私有拦截点 _beforeToolCall 存在于 SDK 核心（agent-session.d.ts:352），公开路径与 v1 model-trace 同族——**写内部扩展注册 tool_call handler**（参照 v1 resources/extensions/pi-deck-runtime.ts 的注入机制：INTERNAL_BUILT_IN_EXTENSIONS + 宿主 IPC 应答协议）。拦截扩展经事件桥向 UI 发审批请求，UI 应答后扩展放行/拒绝。v1 的审批交互语义在 src/main/permissions/ 可参照②若无 veto 面，两条路——a) 包一层工具代理（spawn 时传入包装 tools 数组，在包装层实现审批闸）b) 接受 SDK 默认放行作为 v2 安全模型并文档化。**这是功能平等最后一座大山，工程量重估后单独战役**
- **权限闸移植资产发现**（2026-11-30 收官侦查）：v1 resources/extensions/pi-deck-security-gate.ts 就是完整参照实现——自包含扩展注册 tool_call 事件 handler，读 PIDECK_SECURITY_CONFIG 策略快照 JSON（mtime 热更新），按 工具动作表/危险 bash 模式/路径边界/敏感文件 四层执行 allow/ask/deny，只管内置工具（read/write/edit/bash/grep/find/ls/ask_question）。v2 移植路径：①host.mjs spawn 时经 resourceLoader 注入该扩展（改编版）②策略快照由 Rust 写 userData ③ask 动作的应答通道——v1 走 RPC prompt 扩展桥，v2 需经 pi-host NDJSON 事件转发到 UI 审批条再回注。**优先移植而非重写**
- **安全审批闸端到端落地**（2026-11-30——功能平等最后一座大山攻陷）：v1 pi-deck-security-gate.ts 移植为 v2/pi-host/security-gate.mjs——自包含内联扩展注册 tool_call handler，读 userData/security-policy.json 策略快照（Rust 生成写入，v1 语义对齐：标准档危险 bash 确认/敏感路径保护，strict 档写操作全问+workspace 边界+defaultAction deny）。**应答通道创新优于 v1**：extensionFactories 内联注入与 host 同进程闭包共享，ask 经 NDJSON 事件桥 security_ask→Rust PiHostEvent::SecurityAsk→webview pihost://security-ask→jotai atom 队列→全局模态审批卡（SecurityApprovalLayer，挂载 App 级因 ask 阻塞执行管道）→pi_security_answer 回注 host 解 promise。活体实证四连：①危险命令 rm -rf 触发审批卡（截图 security-approval-card.png：标准档徽章+工具芯片+命令详情+拒绝/允许）②批准→执行完成回合落定③拒绝→卡片消失回合落定④安全命令 echo 直通不问。**架构教训入档**：jotai atom+模块级 listen 注册（React StrictMode 双挂载竞态杀效果级侦听——裸机制完好而组件层静默失效，模块级单例注册+atom 渲染彻底免疫）；vite watcher 对 WSL 侧文件修改的失效会产生陈旧转换缓存（GitPage 导出丢失假象致整个应用启动崩溃——排障第一课：先证应用真能启动再谈功能）**
- **pi-deck 扩展舰队移植**（2026-11-30）：v1 注入每次会话的 12 个行为层扩展（todo 工作计划/vision 视觉桥/trash-guard/retry-no-body/request-size-recovery/nul-redirect-fix/context-budget/subagents/shell-proxy/goal-mode/plan-mode/session-title）复制至 v2/pi-host/extensions/ 经 additionalExtensionPaths 注入——loader 实证 12/12 零错误装载（todo-state 为库文件正确排除），会话回合完成无回归。ask-question/model-trace 需宿主桥未移植（model-trace 图纸定二期）。逐扩展行为级实证为后续长尾
- **编写器 @ 文件提及**（2026-11-30）：token 边界扫描+模糊排名+目录下沉补全，wire 格式即展示格式 pi 原生理解。囚笼语义修正：扫描到的会话 cwd 自动注册为合法文件操作根（迁移/遗留会话工作区不再误拒）
- **会话导入器移植**（2026-11-30——复用而非重写战役）：v1 转换引擎**逐字运行**于 pi-host——node 22 原生 TS transform（--experimental-transform-types 解决参数属性）+electron shim（仅 app.getPath("home") 表面）+相对导入补扩展名。Claude 导入器端到端实证：xhs-imagefeed 真实数据扫描 3 会话/状态分流（new vs current 幂等标记）/38 消息会话转换落 pi 会话目录/v2 自扫描可见。Codex 引擎装载扫描无误（本机无匹配数据故未做转换级实证）。UI：会话页导入面板（目前 Claude 源）。剩余源（Cursor/Kimi/Qoder 等 9 个）同路径可逐按需移植
- **已知诚实缺口**（功能平等未竟清单）：ProseMirror 富文本编写器（v1 完整平等大工程）；会话导入器群（v1 十几个导入器）；一期切割项（pi 认证 UI/提示词增强/输入预测/划词智能体/model-trace/WSL——图纸定二期）

### Phase 4 收官
- [x] userData 迁移实测（真实 `PiDeck-dev` 副本端到端）——三缺陷修复（fleet.db 源路径/projects.json 缺失/合并语义），真机 14 任务+7 特工+420 事件全可见，migration v4
- [ ] 72h 浸泡+内存对照 §1 预算表+冷启动 <3s
  - 冷启动初测（2026-11-29）：CDP 就绪 1121ms（含 webview 引导，远低于 3s 预算）——debug 构建，release 预期更快
  - 内存初测：apix 树 877MB/20 进程——**测量口径噪音警告**：msedgewebview2 是系统共享运行时，进程计数可能混入其他应用的 webview 实例；正式对照需隔离测量+v1 Electron 同场景对比
- [ ] feature parity 清单核对→删 Electron 本体→合并主干

## 7. 一期范围切割（诚实清单）

**一期不做**（二期候选）：model-trace 端点、提示词增强 sidecar、输入预测、智能体划词调用、pi 认证 UI（先用 pi CLI `/login` 手动）、WSL、扩展商店在线源（本地扩展加载保留）
**切割原则**：凡是不影响「舰队+会话」主干体验的全部后置，先把最好的 Apix 骨架立起来。

## 8. 施工纪律

1. 严格按文档走；偏差先改文档再动手
2. 每 Phase 结束更新本文档 checkbox+实测数据入档
3. CDP 测试自动化优先，用户零手动
4. crates 走 rsproxy 镜像（`~/.cargo/config.toml` 已配）；构建前杀净旧 cargo/rustc 防锁
5. heredoc 诅咒（血泪 11 次）：含 `$`/反引号的内容**连 python heredoc+引号定界都会被 shell 预先展开**——任何含反引号的文本一律 write/edit 工具落盘，绝不走 shell
6. 内存数字一律 PrivateBytes 口径为准，WS 仅辅助

## 附录 A：fleet 编排器 Rust 移植设计契约（侦察定稿 2026-11）

> 本附录是 fleet 域移植的完整施工图纸——语义侦察已完成，实施时无需重读 TS 源码逐行考古，按本契约+对照语义 parity 即可。

### A.1 核心心智模型（docs/fleet-plan.md 血统）

编排/状态机/产物路由是**确定性代码**，LLM 只做三类判断：澄清/规划/验收。工蚁协作只走产物文件，不走互聊。事件流水是唯一跨方通信面。

### A.2 类型契约全景（src/shared/types/fleet.ts 245 行 → core/fleet/types.rs）

- `FleetTaskStatus` 12 态：intake/clarify/plan/awaiting-plan-approval/dispatch/monitor/review/awaiting-deliverable-approval/done/failed/paused/canceled。**awaiting-* 两态=「需要人」显式信号**（UI 黄脉冲角标）。
- `FleetSubtaskStatus` 8 态：queued/blocked/running/done/rework/failed/skipped/consulting。
- `FleetSubtaskKind`：agent（工蚁执行）| check（编排器直接跑命令的机器验收节点，不进 LLM）。
- `FleetWorkerRuntimeState`：active/sleeping/done/failed——休眠态会话文件保留可唤醒。
- `FleetConsent` 开工授权契约：计划确认时一次性授予（networkEgress/allowedHighRisk），此后不逐条弹窗；`requirePerActionApproval` 可覆盖回逐条审批。
- `FleetBudget`/`FleetSettings`：并发上限/成本/token/时长约束，项目级覆盖全局默认。关键参数：workerIdleTtlMs、modelFailoverThreshold、maxReworkRounds（超限升级人决定）。
- `FleetDagNode`：id/kind/role/brief/deps/expectedArtifacts/timeoutMinutes(A6 超时分级)/checkCommand/modelChainOverride。**deps 是数据依赖**——上游产物注入下游开工指令。
- `FleetPlanCard` = understanding+consent+budget+nodes，人签字的唯一对象。
- `FleetTask`：澄清日志 clarifyLog（含图片——data base64+path 落盘双形态）/plan/leaderSessionId/agentIds 团队约束。
- `FleetSubtask`：retryCount/reworkCount/failoverCount 三计数器；startedAt 供耗时观测。
- `FleetArtifact` 8 类 kind；`FleetAgent` 持久化工蚁实体（身份+模型链+权限档+知识库目录+stats）；`FleetTeam` 专家团队预设。
- `FleetEventType` **30 种事件**——事件流水是全系统唯一通信面，移植必须全量保留语义。
- `FleetPlaybook` 预案：验收通过的计划沉淀，同类新任务供 Leader 参考分工。

### A.3 SQLite schema（FleetStore.ts → core/fleet/store.rs，rusqlite）

9 表：tasks/subtasks/artifacts/agents/teams/playbooks/leases/budget_ledger/approvals + 索引（project_id/status/task_id 等）。**schema 兼容沿用——迁移=文件拷贝**，建表 SQL 从 TS 原样移植（CREATE IF NOT EXISTS 幂等）。

### A.4 编排器语义核心（FleetOrchestrator.ts 498 行 → core/fleet/orchestrator.rs）

方法面：approvePlan / tick→tickPass（DAG 推进单轮）/ runCheckNode / consecutiveCheckFailures / reworkCheckUpstream / markStaleDownstream（上游返工→下游 stale 标记）/ applyConsultRework / completeSubtask / failSubtask / reviewReject / skipSubtask / **recover（崩溃恢复：重启后租赁回收+状态重建）** / upstreamArtifactsFor。leaseTtlMs 租约机制。

**依赖注入**：TS 侧 `FleetEffects` 接口——Rust 用 trait 同构移植，测试可 mock。**这是 33 个 TS 测试能移植的关键设计**。

### A.5 运行时层改造点（v2 架构升级处）

- TS 现状：Leader 走 pi CLI print 模式（piCliLeaderPort 129 行）+ FleetLeaderRuntime 163 行；工蚁走 FleetWorkerRuntime 277 行。
- **v2 升级：Leader 和工蚁统一走 pi-host 多路复用会话**——不再 spawn 独立 CLI 进程。这是 harness 红利最直接的兑现点：7 人编制=7 个轻量会话（各 2-3MB 边际）而非 7 个进程（各 35-76MB）。
- FleetService 546 行（外层服务装配）→ core/fleet/service.rs。
- fleetLeaderPrompt 203 行（提示词模板纯文本）→ 原样移植为 Rust 字符串常量。
- fleetCheckRunner 96/fleetReviewEvidence 80/fleetRosterSync 63/fleetPlan 125 → 对应小模块平移。

### A.6 移植顺序与验收

1. types.rs（全量类型+serde）✅ → 2. store.rs（rusqlite schema+CRUD）✅ → 3. orchestrator.rs（状态机，effects trait 注入）✅ → 4. 核心场景测试 11 个语义对照 ✅（TS 33 个的全量对照在 service 落地后补齐）→ 5. service.rs+runtime 接线 pi-host【进行中】。
- 验收门禁：fleet Rust 测试全绿 + 与 TS 版测试语义对照表逐条销项。
- TS 测试资产位置：`tests/` 下 fleet 相关 1218 行——移植时逐条对照。

## 附录 B：fleet service+runtime 层设计契约（v2 重设计，侦察定稿）

> fleet 的最外层在 v2 不是照抄是**重设计**——Leader/工蚁从「pi CLI print 模式+独立进程」改为「pi-host 多路复用会话」，这是 harness 红利的兑现点。语义契约必须与 TS 版 parity。

### B.1 TS 原版解剖（侦察完成）

**FleetLeaderRuntime**（163 行）——Leader 的结构化交互四件套：
- `clarify(task)` → questions 列表 | ready(understanding)
- `draftPlan(task, roles, playbooks)` → FleetPlanCard（playbooks 供分工结构参考）
- `review(task, subtasks, artifacts, evidenceText, checkRunsText)` → approved(report) | rework(nodes+reason) | impossible(evidence)
- `consult(task, checkNode, failuresText)` → rework(instructions) | impossible(evidence)
- 核心是 `completeStructured<T>(systemPrompt, userText, parse)`——结构化补全+解析器注入，解析失败抛 LeaderProtocolError（服务层捕获后重问/降级）
- 提示词模板在 fleetLeaderPrompt.ts（203 行纯文本）——原样移植为 Rust 字符串常量

**FleetWorkerRuntime**（277 行）——工蚁生命周期：
- WorkerOutcome：`{ok, summary, artifacts[], onDone}`——onDone 回流编排器 completeSubtask/failSubtask
- 事件心跳驱动编排器续租（进程活着=会话在吐事件）
- **回合硬超时默认 15min**——租约只防进程崩溃防不了 agent 无限重试空转（真实案例：GitHub API 限流 403 工蚁空转 20 分钟无产出）
- runtimeState active/sleeping 对应 pi 进程回收+会话文件保留

**FleetService**（546 行）——外层装配：
- CRUD 直通 + clarify/plan/review/consult 驱动环（answerClarify/stepClarify/stepPlan/runReview/runConsult）
- handleWorkerDone——outcome 分流进编排器
- recoverIntakeTasks/recoverReviewTasks——重启后中断的 intake/review 态任务恢复驱动
- setTaskAgents 编制变更 + task-roster-changed 事件

### B.2 v2 重设计契约

**Leader 运行时**（core/fleet/leader.rs）：
- pi-host 会话承载——每任务一个 leader 会话（leaderSessionId 落 tasks 表，休眠唤醒天然支持续作）
- completeStructured 同构：向 leader 会话发 prompt（system prompt 内嵌于消息体，pi 会话级系统提示由 spawn 参数传入）→ 收回复 → 解析器提取结构化结果
- 解析容错同 TS：LeaderProtocolError 等价物 + 重问策略
- 提示词常量原样移植（fleetLeaderPrompt.ts → leader_prompt.rs）

**工蚁运行时**（core/fleet/worker.rs）：
- spawnWorker 效果实现：pi-host spawn（cwd=workspace、systemPrompt=工蚁 systemPrompt+knowledgeDir 注入、brief+上游产物路径为开工消息）
- 事件流驱动：pi-host 事件透传 → 心跳续租 + 完成检测（agent_end/turn end 事件）
- 回合硬超时 15min 同 TS；超时即传输级失败走 failSubtask
- 交付物解析：worker 最终消息中的结构化交付块（summary+artifacts 清单）——解析契约照 TS

**service.rs**：CRUD 直通+驱动环同 TS 语义；pi-host 句柄注入替代进程 spawn。

### B.3 关键待定项（实现时决策）——已全定案 ✅

1. leader 结构化输出的提取方式：v2 走 pi-host 会话最终 assistant 文本（leader.rs `LeaderModelPort` trait 抽象，pi-host 实现待 service 接线时写）
2. worker 完成检测：**已定**——`turn_start`+`agent_end`=交付、error=失败（worker.rs `classify_pi_event` 实现+测试锁定）
3. 心跳续租节奏：pi-host `session_event` broadcast 订阅驱动，任何事件=存活证据重置静默计时

### B.4 已落地清单（2026-11 本场）

- leader_prompt.rs ✅ 教义/契约逐字移植（T0-T7 实战教训全保留），persona 覆盖改参数传递（Rust 无模块级可变态）
- leader.rs ✅ parse_leader_json 围栏容错提取 + clarify/review/consult/plan 校验器 + 协议错误自动重试（3 次，错误原文回喂）+ A8 轻重模型槽
- worker.rs ✅ build_worker_prompt 逐字移植 + WorkerTracker（pi 事件适配的终态判定+用量快照捕捞）+ 静默/硬上限双超时换算
- host.mjs ✅ spawn_session 支持 systemPrompt/noSkills/noExtensions（DefaultResourceLoader 注入点），15/15 test-drive 不回归

## 附录 C：service 装配层实施契约（侦察闭环，照此施工即可）

> service.rs 是 fleet 域最后一块——把编排器+leader+worker+pi-host+workspace 拧成可运转系统。以下全部语义已侦察闭环，实施是纯机械工作。

### C.1 效果实现（orchestrator 的 FleetEffects 真实版）

- `init_workspace`：任务批准后在 `%APPDATA%\Apix\fleet-workspaces\<taskId>\` 建目录+`git init`（强制——checkpoint 依赖），返回路径写 tasks.workspace_dir
- `checkpoint_workspace`：子任务完工后 `git add -A && git commit -m "fleet: <role> - <title>"`（workspace 本地账簿，失败不阻断——TS 语义 catch 吞掉只留日志）
- `run_check`：`fleetCheckRunner` 移植——Windows 优先 Git bash（`bash -c`），缺失回退 `cmd.exe /c`；cwd=workspace；捕获 exitCode+stdout/stderr 尾部 500 字符；pass=exitCode==0
- `spawn_worker`：pi-host spawn_session（cwd=workspace、systemPrompt=build_worker_prompt 的 agentMessage 作为会话系统提示+message 首条 prompt）——**v2 关键设计决策：agentMessage 走系统提示而非首条用户消息，角色设定不随 compaction 丢失**；spawn 失败返 None=running 由测试驱动语义
- `consult_leader`：fire-and-forget 触发 service.runConsult
- `abort_worker`：pi-host abort+destroy 在途会话

### C.2 handleWorkerDone 结算流（逐条 parity）

1. **成本落账**：outcome.usage 进 budget_ledger（成功失败都记，cost_est 无定价先记 0，tokens 是硬通货）——store 需补 record_budget 方法
2. 失败 → orch.fail_subtask；成功 → collectArtifacts 扫描后 orch.complete_subtask
3. **collectArtifacts 语义**：遍历 subtask.expected_artifacts，workspace 里文件存在即登记（access 探测，未落盘不算产物），kind 一律 "other"，与 outcome.artifacts 按 path 去重合并
4. **worklog 观测**：workspace 有无 worklog.md 记 `worklog-observed` 事件（纪律遵守度观测，不惩罚）
5. **自动验收触发**：complete 后任务若翻 review → 自动 runReview；异常不阻断（留 leader-error 事件）

### C.3 驱动环（clarify/plan/review/consult）

- `answerClarify`：用户应答入 clarify_log → stepClarify
- `stepClarify`：leader.clarify → questions 则入 clarify_log（leader 轮）返前端；ready 则 understanding 落账 → 若 clarifyCapped 或直接 stepPlan
- `stepPlan`：leader.draft_plan（roles=scopeAgentsForTask 裁剪后编制+playbooks 参考）→ orch.propose_plan；issues 回喂 leader（协议错误同构处理）
- `runReview`：review 态触发 leader.review（evidenceText=产物文件内容摘编，checkRunsText=check-run 事件流水渲染）→ approved 则 orch.review_approve+playbook 沉淀；rework 则 orch.review_reject；impossible 则 orch.fail_task_impossible
- `runConsult`：consulting 态触发——先风控顾问路由（build_riskcontrol_consult_prompt），escalate 或非风控域再 leader.consult → rework 则 orch.apply_consult_rework；impossible 则 fail_task_impossible
- 证据组装在 fleetReviewEvidence.ts（80 行）——产物文件读取+截断+check 流水渲染，平移 review_evidence.rs

### C.4 恢复驱动

- `recover` 编排器层面已在 orchestrator.rs；service 层补：`recoverIntakeTasks`（intake/clarify 态任务重启后续 stepClarify）、`recoverReviewTasks`（review 态卡住的补 runReview）
- 工蚁会话恢复：pi-host 休眠唤醒机制天然覆盖（sessionFile 重开）

### C.5 剩余 store 缺口（实施时补）——已全补 ✅

record_budget/budget_totals、playbooks CRUD+increment_use、teams CRUD、list_events_after 增量查询——全部落地带测试。

### C.6 fleet 域剩余工作量评估（2026-11 更新）

**已完成**：review_evidence.rs ✅ / check_runner.rs ✅ / store 全部缺口 ✅。
**唯一剩余大件**：service.rs（~500 行装配层）+ workspace/git 效果实现（init_workspace/checkpoint_workspace，~100 行）+ pi-host LeaderModelPort 实现（~80 行）+ 集成测试补齐 TS 33 场景对照。实施纯机械——按 C.1-C.4 逐条照做即可。之后的 core/projects+terminal+git 是独立域。
