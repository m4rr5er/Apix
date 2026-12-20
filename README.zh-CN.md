<p align="center">
  <img src="docs/images/desktop.png" width="88" alt="Apix 桌面图标"> &nbsp;&nbsp;
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/apix-white.png">
    <img src="docs/images/apix-blue.png" width="250" alt="Apix">
  </picture>
</p>

<h1 align="center">你的数字员工团队，就在桌面上。</h1>
<p align="center">在群里说清需求，在工作台跟进进度，最后由你决定是否交付。</p>
<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong> &nbsp; / &nbsp; <a href="#运行-apix">运行 Apix</a> · <a href="docs/architecture/repository.md">项目结构</a> · <a href="docs/guides/start.md">第一个项目</a></p>

---

> **“做一个断网也能打开的报表预览，960 像素宽的窗口里也要好用。先别发布。”**

在 Apix 里，你可以只聊聊方案，也可以把这句话变成一份有负责人、前后依赖和验收标准的计划。林夏设计离线界面，陈屿改造数据读取，许宁检查导出结果。你可以中途插一句话，打开文件看改动，也可以在模型说“完成了”的时候，指出哪一项还没过关。

![星图项目组：设计、开发和测试在同一个群里协作](docs/demos/zh-CN/team.gif)

*七段演示使用 Apix 正式界面组件、虚构员工及模拟项目数据，展示操作流程，不代表真实模型的执行速度或质量。*

## 从团队到个人工作区

在侧栏查看员工名册、发起招聘、处理待确认事项或管理扩展。打开笔记本记录验收要求，返回时继续之前的工作。只有项目聊天显示顶部会话标签。

![依次打开员工名册、招聘中心、待我确认、扩展中心和笔记本](docs/demos/zh-CN/navigation.gif)

## 让同事带着经验回到项目里

### 01 &nbsp; 按实际工作招聘，而不是从空白提示词开始

告诉招聘助手你需要怎样的同事，讨论职责、技能和工作范围。岗位卡可以继续修改，入职指令先回填到输入框，由你核对后发送。每位员工都有自己的身份、头像、职责、技能和模型顺序。同一个人可以加入多个项目群，也能单独私聊。

![招聘：从一句需求到岗位卡，再到待发送的入职确认](docs/demos/zh-CN/hire.gif)

### 02 &nbsp; 让记忆留在该用它的地方

“每次都要测 960 像素宽的窗口”是星图的要求，不应该成为林夏加入每个项目后的默认规则。员工个人经验与项目笔记分开保存。需要团队统一执行的决定，可以明确发布给指定群聊。任务引用具体版本，资料变更后，受影响的工作需要重新核对。

![项目记忆：保存星图的窄屏要求，在后续私聊里重新查看](docs/demos/zh-CN/memory.gif)

### 03 &nbsp; 中断后，先看上次到底做到了哪一步

长任务快用完上下文时，可为符合条件的任务开启一次受控压缩续作。异常中断后，先看检查点、已收到的工具回执和结果未明的动作。核对完成后，符合条件的暂停任务还可以请求一次不调用工具的文字续写，避免把已经执行过的操作再做一遍。

![交接：检查操作回执，准备从检查点只读续写](docs/demos/zh-CN/handoff.gif)

## 聊天里看结果，工作台里查证据

### 04 &nbsp; 让方案各自尝试，再决定保留什么

为会话建立独立 Git 工作树，从同一个检查点出发，在纳入改动前先比较候选文件。对支持的已跟踪文本文件，可以整份恢复，也可以只恢复选中的变更块。写入前先保存保护副本。文件回退不会抹掉聊天记录，也不会撤销外部操作。工作树用于隔离改动，不是系统沙箱。

![版本管理：查看差异，选择检查点，预览恢复范围](docs/demos/zh-CN/git.gif)

### 05 &nbsp; 把“做完了”和“验收通过”分开

示例里，导出的 JSON 格式不正确，后续工作和签收都会被拦住。修订后的候选通过格式检查，再由你写下实际核对过的结果。你还可以指定另一位同事独立复核文字，设置返工上限和派工额度。**派工次数不是 token 数，也不是供应商账单。**

![质量门禁：错误产物被拦截，新版本通过后人工验收](docs/demos/zh-CN/review.gif)

## 计划赶不上变化时，团队怎么继续？

| 你遇到的情况 | Apix 的处理方式 |
| --- | --- |
| 主线做到一半，临时来了个小需求 | 插入一项可以独立交付的短单，不改主线目标。 |
| 执行中改变了要求 | 修订计划，暂停受影响的工作，保留无关成果。 |
| 两个群都要用同一台测试机 | 用相同的逻辑设备标识协调受管任务，核对占用后再释放。 |
| 一张截图只需要测试同事查看 | 明确指定收图人。聊天里保留结论，详细工具过程放在工作台。 |
| 某个模型暂时不可用 | 在没有输出或工具动作、错误类型明确时，可按授权尝试同供应商备用模型。 |
| 临时离开电脑 | 退出前检查运行中的会话、审批和待办；需要保留输入时可开启本地草稿恢复。 |

还有独立本地笔记本、技能库、MCP 配置与手动检测，以及供外部适配器使用的 Webhook 路由。**本地优先说的是数据存储，不代表推理全部离线。** 使用远程模型或外部工具时，相关内容可能离开电脑，发送前请确认接收方、项目和权限。

## 运行 Apix

**Windows x64** · Tauri 2 · Rust · React · TypeScript · SQLite

准备 Git、Node.js 22.22.2 或兼容版本、Rust stable MSVC 工具链、Visual Studio C++ Build Tools 和 WebView2。AI 会话另需 pi 运行时和已配置的模型。首次运行前请阅读 [Windows 设置指南](docs/guides/start.md)。

从 [GitHub Releases](https://github.com/m4rr5er/Apix/releases) 下载 `Apix_0.1.1_x64-setup.exe` 安装。**请发送/运行安装包，不要只复制 `apix.exe`**：安装包会同时安装 `pi-host` 资源。设置页显示 Apix 版本并可检查 GitHub 新版本，不会自动安装或重启。

```powershell
git clone --branch publish-clean https://github.com/m4rr5er/Apix.git
cd Apix
npm ci --prefix app/ui
npm install -g @earendil-works/pi-coding-agent@1.6.0
.\scripts\build.ps1
```

安装包输出至 `app/src-tauri/target/release/bundle/nsis/`。脚本只构建，**不会安装或启动应用**。开发与测试命令见[仓库指南](docs/architecture/repository.md)。

[工作台能力与限制](docs/architecture/workbench.md) · [模型供应商契约](docs/architecture/providers.md) · [MIT 许可与版权声明](docs/legal/LICENSE)
