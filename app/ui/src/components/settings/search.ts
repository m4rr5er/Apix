import { pages, type Page } from "./pages";
import { matches } from "./policy";
import { directory } from "./directory";

export const terms: [Page, string, string, string][] = [
	["access", "official", "官方订阅与服务", "官方平台 授权 coding plan"],
	["access", "relay", "第三方中转", "添加中转 地址 密钥 relay openrouter 硅基流动 new api aihubmix"],
	["models", "model", "默认对话模型", "模型选择 default model"],
	["models", "thinking", "思考强度", "推理等级 reasoning"],
	["usage", "cost", "最近 30 天预估费用", "成本 token 账单"],
	["chat", "send_shortcut", "发送快捷键", "回车 输入 换行 enter"],
	["chat", "timestamps", "消息时间", "发送 时间戳 员工"],
	["notes", "wide", "宽版编辑区", "宽度 编辑器"],
	["notes", "outline", "显示大纲", "目录 标题"],
	["workspace", "workWidth", "工作台默认宽度", "布局 右侧面板 宽度"],
	["chat", "draft", "在本机恢复草稿", "输入 未发送 自动保存"],
	["archive", "messages", "归档会话", "消息 置顶 恢复 找回 群聊 私聊 HR"],
	["archive", "sessions", "恢复项目会话", "找回项目聊天 已归档的会话"],
	["archive", "projects", "恢复工作区", "归档项目 找回工作区"],
	["staff", "boundary_constraint", "严格任务边界", "AI 行为"],
	["workspace", "default_workspace_id", "默认工作区", "目录 路径"],
	["workspace", "tree", "Git 工作树", "版本 分支 worktree 独立副本 git"],
	["workspace", "snapshot", "恢复前创建保护副本", "回滚 快照"],
	["notes", "path", "笔记本文件夹", "位置 保存路径 notebook"],
	["general", "autostart", "开机自启动", "开机启动 自启 windows"],
	["general", "close_behavior", "关闭窗口时", "托盘 后台 退出 tray"],
	["general", "language", "界面语言", "简体中文 english 英文"],
	["general", "exit", "退出前检查任务", "退出保护"],
	["appearance", "theme", "主题", "深色 浅色 跟随系统 dark light"],
	["appearance", "font_scale", "界面字号", "字体 文字大小"],
	["appearance", "compact", "信息密度", "紧凑 间距"],
	["appearance", "motion", "减少动效", "动画"],
	["appearance", "menu", "折叠主菜单", "侧栏 菜单"],
	["keys", "search", "搜索设置", "ctrl k"],
	["keys", "sidebar", "切换侧栏", "ctrl b 隐藏"],
	["keys", "apply", "保存设置", "ctrl s"],
	["safety", "approval", "操作授权", "写入 外部连接 审批 shell"],
	["safety", "hr", "招聘与入职", "HR 权限"],
	["data", "local", "应用数据", "本机 ApixData"],
	["updates", "pi", "pi 运行时", "升级 检测 安装 更新 npm"],
	["updates", "app", "Apix", "应用更新 GitHub Releases autoApp"],
	["updates", "agent_idle_timeout_secs", "会话空闲回收", "超时 休眠 timeout"],
	["network", "route", "下载策略", "代理 直连 镜像 clash 测速 npm proxy"],
];
export function search(q: string, t: (s: string) => string) {
	const list = [
		...terms.map(([page, id, title, alias]) => ({ page, id, title, alias })),
		...pages.map(({ id, title }) => ({ page: id, id: "", title, alias: id })),
		...directory.map((c, i) => ({ page: "access" as const, id: "service:" + i, title: c.name, alias: c.alias + " " + c.plan })),
	];
	const rank = (r: (typeof list)[number]) =>
		[r.title, t(r.title)].some((s) => s.toLowerCase() === q.trim().toLowerCase())
			? 0
			: r.alias.split(" ").includes(q.toLowerCase())
				? 1
				: r.id.startsWith("service:")
					? 3
					: 2;
	return list.filter((r) => matches(q, r.title, t(r.title), r.alias)).sort((a, b) => rank(a) - rank(b));
}
