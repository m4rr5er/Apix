/**
 * 公司域（数字员工）文案：中文当 key，英文是覆盖层，缺 key 静默回落中文。
 * 这是 v2 既有的 i18n 约定（见 i18n.ts 头部注释），这里只是把公司域的条目单独成文件，
 * 由 i18n.ts 合并进 en 表。
 *
 * 只覆盖「静态文案」：带 ${} 插值的运行时消息（toast 里带员工名那种）仍直接用中文，
 * 因为 t() 是整串精确查找，插值串需要参数化模板，属于下一步的事。
 */
export const companyEn: Record<string, string> = {
	// ---- 侧栏 / 分段 ----
	"数字员工": "Digital Employees",
	"扩展中心": "Extensions",
	"笔记文档": "Notes",
	"活跃": "Active",
	"消息": "Messages",
	"项目": "Projects",
	"群聊": "Group chats",
	"私聊": "Direct messages",
	"还没有会话": "No conversations yet",
	"还没有会话——到「数字员工」里发起群聊或私聊": "Nothing here yet — start a group or DM from Digital Employees",

	// ---- 数字员工页 ----
	"搜索": "Search",
	"搜索员工": "Search employees",
	"发起群聊": "New group",
	"招纳新员工": "Hire",
	"已招纳的员工": "On the roster",
	"在岗员工": "Employees",
	"正在工作": "Working",
	"待你确认": "Needs you",
	"进行中的群聊": "Active groups",
	"名": "",
	"项": "",
	"个": "",
	"还没有员工": "No employees yet",
	"从「招纳新员工」开始 —— 选个岗位模板，或自己写职责": "Start with Hire — pick a role template or write your own",
	"员工": "Employee",
	"岗位": "Role",
	"模型链": "Model chain",
	"全局记忆": "Global memory",
	"状态": "Status",
	"空闲": "Idle",
	"工作中": "Working",
	"已暂停": "Paused",
	"编辑员工": "Edit employee",
	"移除员工": "Remove employee",
	"查看": "View",
	"职责": "Responsibilities",
	"尚未填写": "Not set",
	"概览": "Overview",
	"任务": "Runs",
	"正在编辑": "Editing",
	"头像": "Avatar",
	"入职时随机生成，之后随时可改": "Generated at hiring, editable anytime",
	"换一个": "Shuffle",
	"自定义": "Customize",
	"姓名": "Name",
	"职责占位": "One line on what this employee owns",
	"模型链留空用默认模型": "Leave empty to use the default model",
	"主模型失败时自动降级到下一个；留空表示跟随 pi 的默认模型": "Falls back to the next model when the primary fails; empty means pi's default",
	"招纳入职": "Hire",
	"保存修改": "Save changes",
	"取消编辑": "Cancel",
	"取消": "Cancel",
	"完成": "Done",
	"风格": "Style",
	"背景色": "Background",
	"圆角": "Rounding",
	"缩放": "Scale",
	"岗位模板": "Role templates",
	"招聘单": "Hiring form",
	"未选模板": "No template",
	"入职后立刻可以私聊，或拉进任意群聊": "Message them right away, or pull them into any group",

	// ---- 头像编辑器 ----
	"员工头像": "Employee avatar",
	"31 种风格 · 随机生成，也可以逐项调": "31 styles · randomized, tweak any field",
	"种子决定随机结果 —— 同一颗种子永远是同一张脸": "The seed drives the randomness — same seed, same face",
	"头像由 DiceBear 生成 · 各风格授权见 dicebear.com/styles（CC0 / CC BY 4.0）":
		"Avatars by DiceBear · per-style licenses at dicebear.com/styles (CC0 / CC BY 4.0)",

	// ---- 会话页 ----
	"位员工": "employees",
	"人在工作": "working",
	"停止": "Stop",
	"只停这一个": "Stop just this one",
	"停止整条接力链": "Stop the whole chain",
	"成员": "Members",
	"记忆": "Memory",
	"文件": "Files",
	"发消息，@ 某位员工或 @所有人": "Message the room — @ someone or @everyone",
	"这个房间还没有消息": "No messages yet",
	"说点什么，或者 @ 某位员工": "Say something, or @ a teammate",
	"排队中": "Queued",
	"等前面的人说完": "Waiting in the queue",
	"正在处理": "Working",
	"选择员工": "Pick an employee",
	"没有打开的会话": "No conversation open",
	"从左侧「消息」里选一个群聊或私聊，或者在「数字员工」里发起":
		"Pick a group or DM under Messages, or start one from Digital Employees",
	"执行过程": "Process",
	"发送": "Send",
	"Enter 发送 · Shift + Enter 换行 · @ 唤起员工": "Enter to send · Shift+Enter for a newline · @ to mention",
	"记忆是员工属性，不随会话走。到「数字员工 → 全局记忆」里查看和编辑。":
		"Memory belongs to the employee, not the conversation. See Digital Employees → Global memory.",

	// ---- 回合 / 状态 ----
	"重试这一回合": "Retry this run",
	"加载更早的消息": "Load earlier messages",
	"正在流式输出": "Streaming",
	"还没跑过回合": "No runs yet",
	"个工具": "tools",
	"已停止": "Stopped",
	"本回合失败": "This run failed",

	// ---- 记忆 ----
	"还没有记忆，边做边学": "No memory yet — it learns as it goes",
	"让他记住一件事…": "Something worth remembering…",
	"记下": "Save",
	"主题文件": "Topic files",
	"记忆跟着员工走，不跟着会话走 —— 私聊、群聊里学到的都会落在这里。":
		"Memory follows the employee, not the conversation — everything learned lands here.",
	"待采纳": "Pending review",
	"采纳": "Accept",
	"忽略": "Dismiss",

	// ---- 房间设置 ----
	"房间设置": "Room settings",
	"回复方式": "Who replies",
	"仅被 @ 的人": "Only when @-mentioned",
	"所有人": "Everyone",
	"值班人": "Duty officer",
	"接力上限": "Relay depth",
	"并发上限": "Parallel runs",
	"归档会话": "Archive conversation",
	"已归档": "Archived",
	"保存": "Save",

	"需要你确认：": "Needs your approval: ",
	"允许执行": "Allow",
	"拒绝": "Reject",
	"界面": "Interface",
	"数字员工模式": "Digital-employees mode",
	"已交给": "Handed to",
	"点开用默认程序打开": "Open with the default app",
	"打开": "Open",
	"拉人进群": "Add people",
	"加入": "Add",
	"勾选要加入这个房间的员工。": "Pick the employees to add to this room.",
	"所有员工都已经在这个房间里了。": "Every employee is already in this room.",
	"今天": "Today",
	"昨天": "Yesterday",
	// ---- 通用 ----
	"删除": "Delete",
	"关闭": "Close",
	"更多": "More",
	"刷新": "Refresh",
};

let currentLang: string | undefined = "zh";

/** 由 App 在语言设置变化时推一次（页面因此重渲染，ct 拿到新值）。 */
export function setCompanyLang(lang: string | undefined) {
	currentLang = lang;
}

/** 非 hook 翻译：页面里写 ct("文案")，与 useT() 共用同一张表。 */
export function ct(zh: string): string {
	return currentLang === "en" ? (companyEn[zh] ?? zh) : zh;
}
