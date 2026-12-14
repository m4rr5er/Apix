export const groups = [
	{
		section: "模型与服务",
		rows: [
			{
				id: "access",
				title: "模型接入",
				icon: "hub",
			},
			{
				id: "models",
				title: "模型与路由",
				icon: "route",
			},
			{
				id: "usage",
				title: "用量与预算",
				icon: "query_stats",
			},
		],
	},
	{
		section: "工作与协作",
		rows: [
			{
				id: "chat",
				title: "对话与输入",
				icon: "forum",
			},
			{
				id: "archive",
				title: "归档管理",
				icon: "archive",
			},
			{
				id: "staff",
				title: "数字员工",
				icon: "groups",
			},
			{
				id: "workspace",
				title: "项目与版本",
				icon: "folder",
			},
			{
				id: "notes",
				title: "笔记本",
				icon: "book",
			},
		],
	},
	{
		section: "应用与系统",
		rows: [
			{
				id: "general",
				title: "通用",
				icon: "tune",
			},
			{
				id: "appearance",
				title: "外观",
				icon: "palette",
			},
			{
				id: "keys",
				title: "快捷键",
				icon: "keyboard",
			},
			{
				id: "safety",
				title: "权限与安全",
				icon: "shield",
			},
			{
				id: "data",
				title: "存储与恢复",
				icon: "database",
			},
			{
				id: "updates",
				title: "更新与运行时",
				icon: "system_update_alt",
			},
			{
				id: "network",
				title: "网络与下载",
				icon: "wifi",
			},
			{
				id: "about",
				title: "关于 Apix",
				icon: "info",
			},
		],
	},
] as const;
export type Page = (typeof groups)[number]["rows"][number]["id"];
export const pages = groups.flatMap((g) => g.rows.map((r) => ({ ...r, section: g.section })));
export function lastPage(raw: string | null): Page {
	return pages.find((p) => p.id === raw)?.id ?? (raw === "notebook" ? "notes" : raw === "shortcuts" ? "keys" : raw === "runtime" ? "updates" : "access");
}
