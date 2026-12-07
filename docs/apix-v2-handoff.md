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
