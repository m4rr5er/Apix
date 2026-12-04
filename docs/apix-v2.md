# Apix v2 独立化重构档案

> 本文档是 Apix v2 大版本的总档案：已锁定决策、实测数据、调研议程、实施阶段、验收标准。
> 纪律：**调研产出确认可落地的结论之前，禁止进入实施阶段**。调研发现随时回写本文档。

## 0. 命名与定位

- 名称 Apix 读音近 Apex（用户喜好，仅命名渊源，**零 Apex 视觉元素**）
- 产品本质：多 agent 作战指挥系统——pi 是底层 harness，API-X 体现「模型调用是 API」的概念
- v2 目标：彻底脱离 PiDeck 遗产，全面自研 UI，性能做到极致

## 1. 已锁定决策（用户定案 2026-XX）

| 项 | 决策 |
|---|---|
| harness | 仅 pi；dsh 确认已不存在；ACP 外部 CLI 14 家全砍 |
| Git 面板 | 保留 + 新增 **GitHub 连接器**：per-项目 git 身份配置（GitHub 用户名/邮箱 vs 本地全局 git 配置） |
| 内置浏览器 | **砍**。agent 需要浏览器时自行起 CDP Chrome，可配合 chrome-devtools-mcp |
| 商店体系 | 不删但重做：合并为**单个「扩展中心」页面**，skills/MCP/扩展/提示词收进子页面切换 |
| 飞书/CUA/桌宠/web 服务/overlay/automation/scratchPad/memo/公告 | **全砍** |
| 保留功能面 | fleet、pi 会话、多项目工作区、智能体编制、终端、Git 面板、**文档**、**今日用量** |
| userData | `PiDeck-dev` → `Apix` **自动迁移**，会话/工作区重命名等全保留 |
| UI | 全面去 PiDeck 化「一个不留」；普通对话新建会话页的**动态背景**保留并重做；有个人特色但专业克制 |
| 启动动画 | 白色 Apix 图标（`C:\projects\AI前端\图标\Apix\黑白.svg`）**渐变为蓝色**（`蓝色.svg`）→ 无缝转场进主界面；参考 Windows 开机动画的极简高级感；不要桌面图标式方块 |
| 性能预算 | **壳（Apix 本身）空闲态 60-120MB / 硬上限 <200MB**；pi workers 做性能管理（休眠+并发闸），不按 agent 数设硬顶 |
| git | 新分支开发，成熟后合主干 |

## 2. 实测内存基线（Electron 现状，2026-XX dev 实例基本空闲）

| 进程组 | 内存 |
|---|---|
| Electron 壳 4 进程（main/renderer/GPU/utility） | 500MB |
| node 8 进程（pi agents + vite dev 等） | 310MB |
| **合计** | **810MB** |

pi worker 成本解剖（实测）：Node+V8 刚性基线 35-76MB/个，活跃大上下文涨至 100-300MB/个。

**关键洞察**：舰队 worker 负载几乎纯 IO 等待（等模型流式返回），CPU 占用极低——多进程架构买的隔离性在烧钱，卖的并行计算没用上。且 DAG 执行中 blocked/queued/done 的 agent 不需要活着，典型并发只有 1-3 个 worker+指挥官。

## 3. 内存测算矩阵（调研待验证项标记 ⚠️）

| 场景 | Electron | Tauri+sidecar | Tauri+Rust后端 |
|---|---|---|---|
| 空闲全休眠 | 250-350MB ❌ | 130-190MB ⚠️ | 60-120MB ⚠️✅ |
| 单会话活跃 | 350-500MB ❌ | 200-340MB ⚠️ | 120-270MB ⚠️ |
| 舰队作战（指挥官+2worker并发，现状） | 500MB-1GB ❌ | 400-700MB ❌ | 300-600MB ❌ |
| 舰队作战（**harness 多路复用后**） | — | **150-350MB** ⚠️ | **100-300MB** ⚠️ |

最后一行是 v2 的真正胜负手：**harness 多路复用**比壳框架选择影响更大。

## 4. 调研议程（实施前必须完成，产出决策矩阵）

### P0.5 pi 解剖侦察（1-2 天）

pi 已确认开源：`github.com/earendil-works/pi`（npm `@earendil-works/pi-ai` v1.6.0 是其 model 抽象层，agent runtime 在 pi CLI 本体）。

- [x] 调研线全完成：harness=路线②数据确证；壳=Tauri 可压线但代价含 Rust 后端重写。详注：：pi RPC 协议是否支持单进程多会话？不支持的话 patch/fork 代价多大？（命中则 4 agent 从 300-800MB 降至 100-250MB，零重写）
- [ ] **内存解剖**：单 pi 进程基线/pi 运行时/16 个内置 TS 扩展/用户扩展/会话堆各占多少 MB（逐项量化，用户 npm 扩展启动花 5s 必有内存税）
- [ ] **休眠-唤醒实证**：pi 会话文件重 spawn 恢复后，记忆连续性是否真正做到「和没关过一样」——这是休眠机制的合法性基础
- [ ] 产出：`docs/apix-v2-pi-recon.md`——复用路线图 ①patch复用 ②Node多路复用harness ③Rust harness 的决策建议

### P1 Tauri spike ✅ 完成（终审见 docs/apix-v2-tauri-spike.md 的 M-VERDICT 五连）

- [ ] 最小 Tauri 壳 + 真实复杂度 React 页面（直接搬舰队作战室页）+ Node sidecar 起 pi 单会话端到端打通
- [ ] 实测三数：纯壳空闲 / 壳+sidecar / 单会话活跃
- [ ] WebView2 行为验证：CDP 可用性（测试 harness 依赖）、长任务表现、WebGL/动效兼容（动态背景依赖）
- [ ] 产出：`docs/apix-v2-tauri-spike.md` + 决策矩阵

### 决策门（两个 spike 数据合并后用户拍板）

- **壳框架判据（建议）**：sidecar 混合路线空闲合计 ≤150MB 即采用，不追纯 Rust 重写后端（功能迭代速度的隐性收益 > 最后 30-50MB）；纯 Rust 仅在 sidecar 实测超标时考虑
- **harness 判据（建议）**：pi 可 patch 复用 → 路径①；不可复用 → 路径②Node 多路复用 harness（TS 生态兼容+舰队逻辑无缝）；路径③Rust harness 仅在①②实测不达标时考虑
- **harness 重写代价警示**：接管 agent 循环全部正确性（工具调用边缘案例/compaction/重试/流式中断恢复），pi 已踩过几千个坑，重写=重踩；pi 上游进化从此无关。非实测数据支撑不动此念

## 5. 实施阶段（调研拍板后开工）

### P0 分支+基线（0.5 天）
- 开 `apix-v2` 分支；内存/长任务监控脚本；Electron 基线数据存档（§2 已有手工版，脚本化沉淀）

### P2 剥离手术（2-3 天，框架无关先砍）
- 按 §1 锁定清单逐域删除：feishu/cua/browser/pet/web/floating/mini-overlay/automation/scratchPad/memo/公告 + ACP 全轨（`src/main/acp/` 16 文件 + `externalAgents/` 14 家 + harness 选择分支）
- 每刀过全量验证门（tsc/biome/测试/CDP 冒烟）小步提交
- userData 迁移机制 `PiDeck-dev`→`Apix`（重命名/编制/舰队数据全保留）
- **完成时内存立降+迁移工作量减半**

### P3 agent 性能管理中枢（2 天，框架无关纯逻辑层）
- **休眠管理器**：idle agent 定时冻结（pi 会话文件天然持久化，唤醒=respawn+恢复）；先决条件=P0.5 第 3 项实证通过
- **并发闸**：舰队调度并发上限，queued 不预 spawn；待命池策略重审（AGENTS.md 自认最大单点常驻）
- Node 堆调优 + 扩展节食审计
- GC/泄漏审计：listener/timer/watcher/terminal 配对清理全库扫描

### P4 框架迁移（周期取决于决策门）
- sidecar 路线=周级；Rust 路线=月级；迁移期逐项 parity 验证

### P5 UI 全面重构（最大块，与 P4 协调排布）
- 设计 token 体系先行（暗色海拔分层/4 的倍数间距阶梯/≤4 级字号/边框优于阴影）
- **启动动画**：白色 Apix→蓝渐变→无缝转场主界面（双色 SVG 资产已就位 `C:\projects\AI前端\图标\Apix\`）；frontend-craft 纪律：合成层动画/150-300ms/缓出曲线
- **动态背景**重做（新建会话页）
- **扩展中心**合并页（skills/MCP/扩展/提示词子页面切换）
- **GitHub 连接器**（per-项目 git 身份）
- 逐页面替换去 PiDeck 化，每页 CDP 截图验收

### P6 终验
- 72h 浸泡测试（内存增长 <5%/天无单调泄漏）
- 交互长任务 >50ms = 0（打字/滚动/切 tab）
- 冷启动到可交互 <3s
- 内存对照 §2 基线出终版报告
- 全功能 CDP 回归

## 6. 验证门禁（全程）

- `npx tsc --noEmit` / `npx biome check --write` / fleet 测试套件 33/33 基线
- CDP harness `scripts/fleetCdp.mjs`（probe/eval/evalfile/call/create-task/click-text/screenshot）
- dev 实例 CDP 9222；健康实例=4 electron 进程；主进程改动需重启，渲染层热更新
- 环境陷阱：WSL→Win32 用 `/mnt/c/nvm4w/nodejs/node.exe`+`WSLENV` 透传；**heredoc 会吃 `$`——含模板串/PS 变量的一律用 write 工具落盘**；preload 暴露名 `piDesktop`

## 7. 悬而未决（不阻塞调研）

- 验收宽严方差 + `count=16` 对账问题：是否加「数量型交付物强制对账」契约条款（舰队教义层，v2 之外）
- `build/icons/`+`icon.icns` 未提交产物是否入库
- 测试残留 `C:\projects\fleet-imgtest`/`fleet-animtest` 待清理
- 工作树 15 个调试残留文件（.tmp/.ci/.gh/mnt/tmp）建议删除
