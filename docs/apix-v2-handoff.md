# Apix v2 工作交接（2026-12-07）

给下一会话：先读本文。仓库根 `AGENTS.md` 主要描述旧 Electron/PiDeck；当前产品是 `v2/` 下 Tauri + React + Rust + pi-host。

## 当前状态

- 用户当前可能有 AI 任务在 Apix 里运行。**不要主动关闭 Apix**；部署/安装必须等用户明确允许。
- 最新源码包含修复，但运行中的 Apix 不一定包含：女娲模型路由、女娲共享用户气泡、普通聊天实时“正在思考”。
- 打包脚本：`v2/pipe8.ps1`；安装包：`v2/src-tauri/target/release/bundle/nsis/Apix_0.1.0_x64-setup.exe`。打包后还要安装并重启才算部署。

## 模型路由事实

- 女娲 402 不是 Qoder 额度问题；用户确认 Qoder 是订阅且有积分。
- 会话文件证明当时实际走 `deepseek/deepseek-v4-pro` + `openai-completions`，不是 Qoder。
- 根因：`NuwaForge.tsx` spawn 传 `undefined`，pi 自行解析默认模型，落到本机 `DEEPSEEK_API_KEY` 对应 DeepSeek。
- 已修：女娲 spawn 显式传 localStorage `apix.model`/`apix.thinking`；spawn/`piSetModel` 返回的真实 runtime model 写回 lane，UI 显示真实模型，失败显示错误。
- 显式 `qoder/DeepSeek-Flash` 实测返回 `provider=qoder,id=DeepSeek-Flash,thinkingLevel=high`。

## 普通聊天实时过程行

真实 pi-host 探针证明上游事件实时：`message_start` → `thinking_start/delta` → `tool_execution_start/end` → `text_start` → `agent_end`。问题在 UI。

已修：`v2/ui/src/pages/sessionDetailEvents.ts` 在 assistant `message_start` 即创建 streaming thinking row；`text_start` 会取消无思考占位。测试：`tests/apixV2LiveProcessRows.test.mjs`。

若部署后仍不实时，按序查：运行包是否最新、sessionId rekey 后事件过滤、高频累计 delta 是否卡死 React、是否需要对 `message_update` 做 30–60fps 合帧。

## 女娲状态与最大未解问题

已完成：每智能体专属车道/会话、档案注入、车道铁轨、Enter/IME/自生长、控制行六件套（+、权限盾、常用语、模型级联、思考强度、提示词优化）、统计条真数据、共享 UserBubble（复制/编辑重发/分叉/删除/右键菜单/长文展开/时间戳）。

未移植最深 composer 能力：slash 弹窗、@提及、提示词历史、图片附件、排队行为、上下文圆环。

**关键未解：档案路径不一致。** 女娲旧 system prompt 提到 `PiDeck-dev`/`PiDeck` 的 `agent-profiles.json`，但 v2 通过 Rust `agent_profiles_list` 读 `state.user_data_dir/agent-profiles.json`。机器上同时有 `APIX` 与 `ApixData` 数据树。下一轮优先查明真实 user_data_dir，统一写入/读取路径，否则女娲写成功也不会出现在智能体页。

## 绘图与内置技能

- 首选 Apix `diagram` JSON；Mermaid 只兼容。禁止 inline code/ASCII 箭头表现流程。
- `v2/pi-host/prompts/diagram-append.mjs` 注入普通交互会话；`noExtensions` fleet/scratch 不注入。
- 产品内置技能在 `v2/pi-host/skills/`，以 `additionalSkillPaths` 只读 fallback 加载；不要复制到 `~/.pi/agent/skills`；同名用户技能优先。

## 验证命令

```bash
cd /mnt/c/projects/APIX/v2/ui && npm run build
/mnt/c/nvm4w/nodejs/node.exe --test 'C:\projects\APIX\tests\apixV2NuwaModel.test.mjs' 'C:\projects\APIX\tests\apixV2UserBubbleParity.test.mjs' 'C:\projects\APIX\tests\apixV2LiveProcessRows.test.mjs'
/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -ExecutionPolicy Bypass -File 'C:\projects\APIX\v2\pipe8.ps1'
```

## 环境陷阱

- WSL/bash 对 heredoc 和双引号中的反引号、`${...}` 展开非常危险，已多次污染文件。写补丁优先用专用 write/edit 工具或 Python 占位符，避免在 shell 文本里放模板字符串/反引号。
- Windows node 不能直接识别 `/mnt/c/...` 路径。
- pi-host 有 orphan watchdog；独立探针可复制 `node.exe` 为临时 `apix.exe` 当父进程。
- 不要提交仓库根和 `v2/ui/` 下大量临时截图、probe、patch 脚本；只提交源码、测试、文档、必要脚本。

## 2026-12-07 晚 第二轮：live-rows 调查关键进展（未结）

### 已部署状态
- Apix 当前运行的是 17:32 构建（pid 35028），含：Rust 新命令 debug_append_ui_log + 前端新包 index-DD7L8uAH.js（合帧 30fps、空占位行删除分支移除、ProcessGroup memo 逐元素比较、遥测）。
- **重要教训**：tauri.conf.json 没有 beforeBuildCommand，pipe8.ps1 不会重编译前端！改前端后必须先 `cd v2/ui && npm run build` 再跑 pipe8。16:08 的第一次部署因此是"假"新构建。

### 已验证事实链
1. qoder/DeepSeek-Flash 在 524K 上下文：message_start 提前 ~0.5s 到达，然后 ~15s 光纤期零 delta，真正 delta 流只有 ~2s。有时整回合零 delta。占位行是唯一可显示的 live 内容。
2. 状态逻辑/部署/传输链路/CSS/组件全部静态验证无罪（replay 重放真实帧通过）。
3. **决定性新证据（17:56 复现）**：sidecar thinkdur.json 写入了 ~14s 时长条目——只能由 webview 实时 settle 算出（行确实实时进 state）；但 ui-debug.log 不存在。
4. 矛盾收束点：finishRun 里 `if (!run) return` 在遥测 flush 之前。若 liveRun.current 提前被 clearRun 置空（如 load effect 中途重跑），settle 可能走别的路径而遥测不执行。重点怀疑：load effect 因 session 对象重建中途重跑 setEntries([]) 清掉 live 行。
5. 用户观察到新细节："会让出空行"——行位置有空白但内容不显示。

### 下一轮优先动作（按序）
1. 验证运行中 exe embed 的前端是否真是 index-DD7L8uAH（解压 exe 内嵌资源或运行时 devtools 确认）；若仍是旧的，修 pipe8（加 npm run build 前置步骤）重打包。
2. 检查 load effect 依赖 patchOpenSession 的引用稳定性 + rescanSessions 是否会中途改变 session 对象身份导致 effect 重跑（这是最有希望的理论：行被 setEntries([]) 清掉，finishRun 因 run 已 null 提前返回→无遥测；而 sidecar 写入来自 reload 后的 persist effect 循环+真实 thinkStartMs 时钟）。
3. 用户会话在 --C--projects-reverse-xhs-xhs_9.57.0--（不是 Android_phone），17:56 活跃。
4. 未提交的修复文件：sessionDetailEvents.ts 等 8 个 untracked 文件仍未 git add。

### 临时探针位置
C:\tmp\apixprobe\（probe3.mjs 抓帧、replay.mjs 重放、verify-fix.mjs 行为验证，均可复用）

## 2026-12-07 深夜 第三轮：live-rows 根因锁定（最后一步未走完）

### 三轮遥测彻底排除的（不要再查）
- 事件实时到达（message_start +247ms）、状态实时更新、无 load-effect 中途擦除、无主线程饱和（longtasks=0）、settle 正常触发。
- DOM 探针（.thinking-row.is-streaming 每秒采样）决定性结果：**行在 DOM 中，vis=visible disp=block op=1，但 h=0 零高度**！rows 计数随回合增长。
- 用户新症状描述："第一条提示词的回答有，后面的都没有"（首轮可见、后续轮不可见）。

### 根因方向（已锁定，未验证修复）
零高度 + 在 DOM + 样式正常 ⇒ 行被放进了 **grid-rows 折叠容器**。嫌疑：`app.css` `.tree-children-shell` (7296-7302)：`grid-template-rows: 1fr` 展开 / `.is-collapsed` 时 `0fr`——折叠时内部所有行保持 display:block 但布局高度为 0，与探针数据完全吻合。
- 时间线条目有 tree 嵌套结构（tree-children-shell 装子条目），live 流式行被嵌进某个 collapsed 的 shell 里。
- "第一轮有后面没有"提示：首轮时 shell 状态不同（可能首轮无嵌套/默认展开），首轮 settle 后树结构变化，后续 live 行落入折叠区。
- 下一步：在 SessionDetailPage.tsx 找 tree-children-shell 的 JSX 渲染处（搜 tree-children 或 visibleList 分组逻辑），确认为何 live 行进入 collapsed shell；修复方向：live run 的条目应在顶层渲染或强制其父 shell 展开。

### 已部署的修复（本轮）
1. sessionDetailEvents.ts L75-82：streaming 状态持续整条 assistant 消息（不再只跟 thinking 帧）——语义正确但不够，行仍因折叠不可见。
2. pipe8.ps1 已修：永远先 npm run build 再打包（杜绝假构建）。
3. 遥测全套在产：事件时间线 + longtask + DOM 探针 + load-effect 日志，写 %APPDATA%\ApixData\ui-debug.log，500ms 即写。
4. 当前部署 pid 28584（含 streaming 修复 + 全部遥测）。

### 关键代码位置
- 折叠 CSS：v2/ui/src/app.css .tree-children-shell ~7296
- 行渲染：SessionDetailPage.tsx 1887（平铺）/2925（tp-artifact 内 open 才渲染）
- 事件逻辑：sessionDetailEvents.ts applyAssistantFrame L60-90
- 探针：SessionDetailPage.tsx ~774-797（domProbeTimer）

### 更正：tree-children-shell 不在 SessionDetailPage（grep 无命中，属于侧栏/文件树）——折叠容器理论待重估。下轮第一优先：在 DOM 探针里加 row.parentElement.className + 祖先链记录，一次复现直接拿到行所在容器身份，不再猜。同时检查 lazy windowing（visibleList 窗口外的占位渲染）与 probe 是否测到了隐藏副本（querySelector 只取 DOM 序第一个匹配，可能 multiple streaming rows 并存）。
