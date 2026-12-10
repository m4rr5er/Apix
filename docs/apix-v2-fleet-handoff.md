# Apix v2 多智能体模块 — 交接文档

> 目的：新会话拿到这份就能无缝接手。写于 2026-12-10，HEAD `c6cbd18`，已部署（pid 5688，安装包 10:10）。

---

## 0. 一句话现状

多智能体（fleet）从"能跑"做到"可用"：M0 安全边界、M1 正确性、M2 交付闭环、M3 信息同步、M4 自学习、Orca 式 dispatch/决策门、以及按用户 demo 1:1 重做的 UI（含浅色主题、右键菜单、应用内确认框）。全部已提交并部署。

---

## 1. 仓库与工作流（硬约束）

- 仓库：`C:\projects\APIX`，分支 `publish-clean`，远程 `origin`。
- 构建：`powershell -ExecutionPolicy Bypass -File v2/pipe8.ps1`（先前端 tsc+vite，再 Tauri release，约 7–8 分钟；日志写 `v2/pipe8.log`）。
- 验证：`cd v2/src-tauri; cargo test --lib`（全量 118+，fleet 子集 71）；`cd v2/ui; npx tsc --noEmit`。
- 部署（**必须先得到用户同意**）：
  ```powershell
  Get-Process apix -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Process 'C:\projects\APIX\v2\src-tauri\target\release\bundle\nsis\Apix_0.1.0_x64-setup.exe' -ArgumentList '/S' -Wait
  Start-Process 'C:\Users\NPC-341\AppData\Local\Apix2\apix.exe'
  ```
  真实安装位置 `%LOCALAPPDATA%\Apix2\apix.exe`；旧 v1 在 `%LOCALAPPDATA%\Programs\Apix`，**永远别碰**。
- 提交纪律：只 `git add v2/ui/src v2/src-tauri/src docs`（`v2/ui` 根目录有大量未跟踪的调试脚本/截图，`git add -A v2/ui` 会把垃圾带进去，之前踩过两次）。commit 末尾带 Devin trailer，`git push origin publish-clean`。
- PowerShell 注意：用 `;` 不用 `&&`；不要写内联 `python -c "...\"..."`（引号会被吞），把补丁写成 `C:\tmp\xxx.py` 再 `python -X utf8 C:\tmp\xxx.py`。

---

## 2. 架构地图

### 2.1 Rust（`v2/src-tauri/src`）

| 文件 | 职责 |
|---|---|
| `core/fleet/types.rs` | 全部领域类型：Task/Subtask/Event/Plan/Budget/Agent/Team/FailureClass/AgentModelRef |
| `core/fleet/store.rs` | SQLite：tasks/subtasks/events/artifacts/budget_ledger/playbooks/agents/teams/leases/failures/lessons/decisions/playbook_injections/lesson_injections；迁移用 `has_column` + `CREATE IF NOT EXISTS`；`PRAGMA user_version=1` |
| `core/fleet/orchestrator.rs` | 状态机与调度：tick（per-task 重入守卫）、派工、check、返工上限→会诊、验收、恢复、取消/暂停/重试、预算闸门、dispatch id |
| `core/fleet/service.rs` | 装配：clarify/plan/review 驱动、worker 结算（dispatch 校验、幂等）、变更追踪、冲突检测、教训注入、playbook/lesson 计数、clone |
| `core/fleet/pihost_worker.rs` | 工人执行面：spawn（模型链故障转移、thinkingLevel、安全档 pin、boundary=true）、超时扫描、结算事件带 dispatch_id |
| `core/fleet/workspace.rs` | 任务工作区：git 项目 → detached worktree；非 git → 过滤快照；`.fleet-baseline` 标记；diff/apply（字节级、可执行位、冲突跳过、备份） |
| `core/fleet/policy.rs` | 安全档：注入 `fleet-worker` 级、按会话 pin/clear、启动清理残留、`sessionLevels` |
| `core/fleet/models.rs` | 模型链：`fleet-models.json`（defaultChain + agents），解析优先级 team → agent → default → 产品默认 |
| `core/fleet/leader.rs` / `leader_port.rs` / `leader_prompt.rs` | 主控：模型端口、3 strikes 故障转移、协议重试、提示词契约（含历史教训段） |
| `core/fleet/worker.rs` | 工人提示词（交付物/边界/上游结论/handoff）、事件分类 |
| `core/fleet/plan.rs` | 计划卡结构校验（含 writeScope 越界） |
| `core/fleet/check_runner.rs` / `review_evidence.rs` | 机器验收、验收证据采集 |

`ipc.rs` 里的 fleet 命令：create/list/get/subtasks/events(+paged)/step_clarify/answer_clarify/step_plan/approve/reject/run_review/cancel/pause/resume/skip/retry/delete/clone/archive/deliver/list_artifacts/budget/workspace_diff/apply_to_project/set_node_model/list_decisions/answer_decision/pending_decisions/pending_decision_tasks/models_get/models_save。全部在 `lib.rs` 注册。

### 2.2 前端（`v2/ui/src`）

- `pages/FleetPage.tsx`：任务列表（demo 样式）+ 新建任务卡（本轮重做的"高级"版）。
- `pages/WarRoom.tsx`：战争房间（头部 vitals、状态化操作条、决策门卡、交付条、角色车道+SVG 依赖线、事件流水、取消/删除确认）。
- `pages/RosterPage.tsx`：智能体（persona 卡 + 模型配置弹层）/ 团队（团队卡 + 表单）两页。
- `components/Sidebar.tsx`：侧栏；`TeamsList` 按团队分组任务，**右键菜单**（打开/复制 ID/暂停·恢复/归档/删除→`ConfirmDialog`）。
- `components/ConfirmDialog.tsx`：全站确认框（**不要再用 window.confirm**）。
- `fleet-demo.css`：demo 样式的作用域副本（`.fleet-demo`）+ `--fd-*` 变量（深/浅两套）+ Tailwind 指令。
- `tailwind.config.js`（preflight: false，content src）+ `postcss.config.js`；`main.tsx` 引入 `fleet-demo.css`。

### 2.3 数据与文件

- `%APPDATA%\ApixData\fleet\fleet.db`（或 userData 下同名）— 全部台账。
- `%APPDATA%\ApixData\fleet-models.json` — 模型链。
- `%APPDATA%\ApixData\security-policy.json` — 安全档（含 `fleet-worker`，`sessionLevels` 里 `fw-*` pin）。
- 任务工作区：`<project>\.fleet\<taskId>\`（git worktree 或快照）；回灌备份 `<userData>\fleet-apply-backup\<taskId>\`。

---

## 3. 已实现的关键机制（新会话必须知道）

1. **安全边界**：工人 pin 到 `fleet-worker`（workspace 内写、危险 bash 不弹窗、敏感路径拒绝）；`boundary=true`；ask 模式转人工。
2. **正确性**：取消/暂停真 abort 工人；启动孤儿恢复；HostExited 清扫；预算闸门（tokens/时长）暂停；澄清上限；租约续期；spawn 失败重试；故障转移写 `ModelFailover` 事件；resume 回真实状态。
3. **dispatch 权威**：每次派工 `dispatch_id`，`WorkerDoneEvent` 携带，旧 dispatch 的结算被忽略并记事件。
4. **决策门**：`decisions` 表；预算超限与 ask 模式安全审批生成；预算决策填数字→抬上限并恢复；审批浮层与决策卡共享状态；「N 条需要你」徽章可跳转。
5. **拒绝带理由**：无人值守 deny 后用 `host.steer` 告知工人换路。
6. **交付闭环**：产物/用量/变更面板；diff；回灌（dry-run→确认，冲突跳过，备份，字节级，可执行位）；交付闸门；重跑/归档/删除。
7. **信息同步**：工人提示词含交付物/边界/上游结论；`writeScope` 折进 brief；handoff.md 纪律；结算记录改动文件并检测冲突（`files-changed`/`scope-conflict`）。
8. **自学习**：`FailureClass` 七分类；`failures`/`lessons`；教训注入 leader 规划与工人 system prompt；零返工通过才记采纳；playbook 批准才计使用。
9. **模型链**：`provider/modelId@level`（level 可选）；团队链优先；节点级覆盖。
10. **UI**：demo 1:1 移植；浅色主题变量化；团队右键菜单；应用内 ConfirmDialog；新建任务卡重做。

---

## 4. 已知缺口（明确不做或留待后续）

| 项 | 原因 |
|---|---|
| 每工人独立 worktree | 会改产物合并模型，产品级重构 |
| CLI 对等（agent 用 CLI 建/管任务） | 需新对外接口层 + skill |
| Diff 行级批注→返工指令 | 需重做补丁查看器交互 |
| Design Mode 元素拾取 | 依赖浏览器工具链改造 |
| 持久化通知中心（未读/历史） | 目前决策徽章 + 完成 toast 覆盖主路径 |
| 嵌套工人（worker 派生 worker） | 当前不允许，深度上限无意义 |
| 独立设置页 | 六项控制已在 设置→运行时→多智能体 |
| FleetPage 全量 i18n | 文案需抽字典，独立一轮 |
| persona 与调度智能体合并存储 | 已用同名镜像打通，合并有迁移风险 |
| 成本定价（cost_est 恒 0） | 缺供应商定价表；token 计量完整 |
| 迷你基准/密封测试集 | 研究级设施，M5 |

---

## 5. 与 demo 的偏差（用户已知）

- demo 顶部「状态预览」切换器与列表页「空态示例」折叠区是演示脚手架，未保留。
- 侧栏沿用 Apix 自己的（demo 侧栏未搬）。
- 字体换成 Apix 的 `--font-ui`/`--font-mono`，其余颜色/间距/圆角照抄；颜色改走 `--fd-*` 以支持浅色主题。

---

## 6. 测试入口

- 手动：新建任务（指向真实 git 项目）→ 批准 → 工人「会话」可点开、产物/用量/变更面板、预览回灌、取消即停、强杀重启恢复、团队右键菜单、删除确认框、新建任务卡视觉。
- 自动化：`cargo test --lib`（fleet 71）、`npx tsc --noEmit`。

---

## 7. 参考文档

- `docs/apix-v2-fleet.md`：功能与缺口台账（§7 编排问题、§12 产品/架构、§13 实现进度、§14 未做）。
- `docs/apix-v2-fleet-ui-spec.md`：UI 功能清单（demo 设计依据）。
- `C:\Users\NPC-341\.devin\plans\plan-a4f4a38e76c87448.md`：M0–M4 计划与执行结果。
- 用户 demo：`C:\Users\NPC-341\Downloads\apix_demo.html`。
