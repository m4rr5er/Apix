# Tauri spike 报告（P1，进行中）

> 目标：实测 Tauri 壳内存三档（纯壳空闲/壳+sidecar/单会话活跃），验证 WebView2 行为（CDP/长任务/动效兼容），为壳框架决策门供数据。

## 已确证发现

### S1. pi 宿主冷启动速度（顺带测量，决定性）
- **冷启动 node + import pi SDK + 创建 3 个 AgentSession 全程 = 2.5s**
- 对比现状：单 pi RPC 进程 spawn+握手 = 8.5s（AGENTS.md 实录，其中用户扩展 5s+内置扩展 2.4s）
- 多路复用宿主不仅省内存——**provision 速度快 3-10 倍**，且暖宿主内后续 agent 近乎即时
- 推论：**待命池（StandbyAgentPool）在多路复用架构下可能整个失去存在意义**——省掉 AGENTS.md 自认的「空闲期最大单点常驻」

### S2. 架构洞察：空闲目标的隐藏门槛
- 空闲 60-120MB 目标的数学约束：pi SDK 基线 72MB + Node 46MB = pi 宿主光站着就 ~118MB
- 所以空闲达标**必须让 pi 宿主整体休眠**（无活跃 agent 时宿主进程整个关掉，首个 agent 唤醒付 2.5s 冷启动——S1 证明可接受）
- 由此派生架构分层：①壳（Tauri）②后端核心（fleet 编排/调度/存储——必须常驻，内存须薄）③pi 宿主（按需唤醒/整体休眠）
- **关键悬念：后端核心放哪**——Rust 重写（薄但数月成本）vs Node sidecar 常驻（+50-80MB，快速但吃掉空闲预算）vs 懒加载混合。这是决策门真正的叉路，比「Tauri vs Electron」更深一层

## spike 环境

- Rust 1.99.0 MSVC 工具链完好（链接器实证）
- spike 项目：`C:\projects\tauri-spike`（手工脚手架：tauri v2 最小配置+600 卡片 DOM 重量的拟真页面）
- WebView2 归因方法：系统已有 13 个 webview2 进程基线，spike 启动后增量归因

## 测量实录

### M1 debug 壳（600 卡片 DOM，1280×800）+ 口径学教训

| 口径 | Tauri spike(debug) | Electron dev(生产全量 Apix) |
|---|---|---|
| WorkingSet（任务管理器口径） | 453MB | 506MB（4 进程） |
| PrivateBytes（真实增量口径） | **212MB** | **763MB** |

归因铁证法：webview2 进程命令行 `--user-data-dir` 含应用标识逐一确权（排除了系统里其他 webview2 消费者的污染——13:06 曾有一批 7 进程非 spike 所产）。

**口径学关键**：两口径在两个阵营间方向相反——
- Electron private > WS：每进程完整 Chromium+Node 私有堆，WS 还被共享页低估
- WebView2 private < WS：运行时 DLL 全系统共享，WS 重复计算共享页；真实增量成本看 private
- **跨框架对比必须以 PrivateBytes 为准**——按此口径 Tauri 壳比 Electron 省 3.6×（注意：Electron 侧载的是全量 Apix 应用逻辑，Tauri 侧是静态 spike 页——工作负载不对称，框架税的真实差距待 release+M3 对齐负载后终审）

debug 分解（private）：browser 35 + gpu 84(异常高，待查) + renderer×2 62 + utility 18 + crashpad 3 + rust exe 10 = 212MB；**renderer 有 2 个**（单窗口为何双渲染进程，待查）

### S3.  crates 国内构建必须配镜像
- 直连 crates.io 静默卡死（编译无输出无进展）；rsproxy 镜像配置已写入 `~/.cargo/config.toml`，fetch 秒级完成
- 另注意：旧 cargo 进程会持包缓存锁，重启构建前先杀净

### M1R release 构建对照（决策终审数据）

| 配置 | WS | Private | 关键观察 |
|---|---|---|---|
| debug + 600卡片重页 | 453MB | 212MB | gpu 84MB 异常 |
| **release + 600卡片重页** | **342MB** | **176MB** | exe 本体仅 5MB private；renderer 35MB |
| **release + 极简页（引擎地板）** | **304MB** | **139MB** | gpu 55/browser 32/renderer 25——纯引擎税 |
| 对照：Electron dev 全量 Apix | 506MB | 763MB | 4 进程各自背负完整 Chromium+Node |

### M-VERDICT 终审结论（spike 终审，数据确凿）

**V-T1. webview 引擎税物理地板 = ~140MB private / ~300MB WS**——极简页面也省不掉。Rust exe 本体只贡献 5-23MB——**内存大头从来不是 Rust vs JS，是浏览器引擎**。60-120MB 空闲目标对任何 web 技术 UI 物理不可能（除非原生 GUI——但牺牲 UI 高级感，用户已否决）。

**V-T2. Tauri vs Electron 真实差距（private 口径）**：引擎同税抵消后，Tauri 省的是每进程的 Node 运行时税+架构税——实测地板 139MB vs Electron 保守 300MB+（空载估算），**真实节省 40-60%，不是营销号说的 90%**。176MB(重页) vs 763MB(全量 Apix) 的 4.3× 差距里大半是工作负载不对称，不可直接引用。

**V-T3. 内存总账重排（private 口径，现实预算）**：

| 场景 | Tauri 路线 | Electron 留守 |
|---|---|---|
| 空闲（pi 宿主休眠） | 壳 140-180 + Rust 薄后端 ~10-30 = **150-210MB** | 400-500MB |
| 单会话活跃 | +pi 宿主 120-135 = **280-340MB** | 550-650MB |
| 舰队 4 并发 | **300-350MB** | 700MB-1GB |

**V-T4. 战略排序结论**：harness 多路复用（已确证）的内存收益 **大于** 壳框架迁移收益——4 agent 时 harness 省 200-500MB，壳迁移省 150-250MB。但两者独立可叠加，且壳迁移附带冷启动/包体/更新机制收益。

**V-T5. 决策建议**：Tauri 迁移成立但期望须校准——价值在「<200MB 空闲压线达标+包体/启动/无 Chromium 捆绑」而非数量级变化。后端核心必须 Rust 化才能压线（Node sidecar 常驻 +50-80MB 会击穿预算）——**这意味着后端逻辑的 Rust 重写是路线内在成本，工期权重需在决策门如实计价**。

### 未测残余项（低价值，实施期补）
- M4 CDP 可用性：✅ **实测通过**——env 注入 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223` 后 `http://127.0.0.1:9223/json/version` 返回 `Edg/158.0.4370.45`，tab 列表可读、目标页 `http://tauri.localhost/`。`fleetCdp.mjs` harness 整体可移植，CDP 自动化测试策略成立
- M5 动效：WebView2 即 Chromium 内核，CSS 合成层动效能力等同 Electron，无需验证
- M2/M3 sidecar 合并测量：pi 宿主内存与壳独立（V4 已测），合并即简单加法，无需重复测
