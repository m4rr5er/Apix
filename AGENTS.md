# Apix 开发约定

只在仓库根维护这一份规则。变更架构时同步更新 docs/architecture/repository.md 与相关契约，不保留失效的命令和路径。

## 产品与边界

- Apix 是 Windows 桌面数字员工工作台。React 19、TypeScript、Vite 在 app/ui；Tauri 2 和 Rust 在 app/src-tauri；模型运行时在 app/pi-host。版本以各自清单和锁文件为准。
- pi 负责模型、工具和会话历史；Apix 管窗口、资源准入、写入、工作区、审批与进程生命周期。只允许现有 stdio 协议，不得增加第二条通用通道。前端不得直接调用 Node、shell 或 SDK。
- HR 例外：仅 HR 身份会话（独立 HR 会话、公司房间 HR 回合，以及普通项目会话显式绑定内置 HR 身份）注入 app/pi-host/extensions/hr/apix-hr.ts，仅注册 hire_employee（新建普通员工，或传 employeeId 按老板确认修改非内置普通员工；内置 HR/Leader 只读）。app/src-tauri/src/core/company/hr_endpoint.rs 只允许 127.0.0.1 的 POST /hire，随机端口与令牌，严格校验字段并按操作键去重。端点缺失不启用工具，不得拓宽成通用宿主控制。新增写工具必须明确记录权限和审批边界。
- 会话优先，Jotai 按会话隔离状态。IPC 按域适配并校验参数；同步更新 Rust 命令、注册、类型与前端桥接。拒绝旧会话或旧任务版本的迟到结果。进程、监听、计时器和订阅要有配对清理。
- 普通会话及所有员工会话都要检查退出风险。未结算或回执不全不重放，核对后再释放。回复、产物检查、复核、人工签收、提交、推送和部署是不同动作。项目私有记忆与显式共享资料不可混用。工作树不是系统沙箱。

## 工程与安全

- 装配层保持精简，业务逻辑按域拆分。单文件目标 400 行以内，超过 600 行评估拆分。状态机和策略用可单测纯函数，异步操作绑定身份与版本快照。TypeScript strict，不新增 any 或靠强转消除错误。注释解释约束、边界与原因。
- 新 UI 复用 components/ui-shadcn、作用域 Tailwind、tokens.css 和现有 Material Symbols。浅色和深色都验收。公司文案用 ct 和 companyCopy.ts，其余用 useT 和 i18n.ts，中英同步。聊天显示结论，工具和验收过程放工作台。
- 不读、回显、复制认证文件、密钥、HR 与外部连接令牌。不提交用户数据库、截图日志、构建目录、工作记录或本地配置。生产数据不得用于故障演练；测试使用独立目录，不抢焦点。未经授权不使用付费模型、不招聘真实员工、不发外部消息。
- 原生边界先验证类型、枚举、路径与权限；校验规范路径和越界，限制大文件和日志读取。子进程以参数数组启动，处理错误和超时。设置、会话与缓存格式变更须向后兼容。保留现有授权、权限和审批；不复用未验证的外部结果。

## 验证与协作

- 从根执行 npm --prefix app/ui run typecheck、npm --prefix app/ui run format 与 npm --prefix app/ui run check:format。针对性测试 node --test tests/<name>.test.mjs；跨域变更运行 npm --prefix app/ui test、npm --prefix app/ui run build 和 cargo test --locked --lib --manifest-path app/src-tauri/Cargo.toml。打包使用 scripts/build.ps1，打包不等于安装。命令保留真实退出码。
- 修复先复现再回归，策略与持久化变更要补测试。使用 tests/helpers/loadTsCommonJs.mjs 加载实际 TS 模块，优先行为断言，源码契约允许空白变化。不要放宽断言、隐藏失败或恢复已下线页面。基线失败须独立复现。
- 启动前核对工作区。只有用户授权才提交、推送、合并或部署。一个改动一次提交，标题和正文使用专业英文。精确暂存路径并复核差异，不全量暂存，不清理或覆盖他人工作，不强推。多人并行时隔离工作区，公共文件单写者，不在共享工作区重装依赖。
- 不占用用户端口，不终止陌生进程，不操作历史 PID。后台任务隐藏窗口，长任务有日志和结束状态。含中文 PowerShell 文件使用 UTF-8 BOM。长流程结束执行 powershell -NoProfile -ExecutionPolicy Bypass -File scripts/killOrphanConsoles.ps1 并报告清理数量。
