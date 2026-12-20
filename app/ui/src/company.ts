// company — 数字员工的前端契约层（IPC 封装 + 头像引擎 + @解析的展示侧）。
// 设计纪律：所有写操作走 IPC，本地只做乐观/视图状态；@ 的权威解析在主进程。
import { avatarKey, uploadedPortrait } from "./roomAppearance";
import { invoke } from "@tauri-apps/api/core";

// ---------------- 契约 ----------------

export type EmployeeStatus = "idle" | "working" | "ask" | "paused";

export type AgentAvatar = {
	style: string;
	seed: string;
	options: Record<string, unknown>;
};

export type LeaderDraft = {name:string;role:string;purpose:string;persona:string;models:string[]};
export type LeaderCard = {revision:string;state:"draft"|"cancelled"|"created";draft:LeaderDraft;employee:string|null};
export type CardAction = {action:"confirm"|"cancel"}|{action:"revise";draft:LeaderDraft};
export type Employee = {
 staff_kind?: "employee" | "hr" | "general-leader" | "project-leader";
	id: string;
	name: string;
	role: string;
	purpose: string;
	model_chain: string[];
	avatar: AgentAvatar | null;
	status: EmployeeStatus;
	task: string;
	system_prompt: string;
	skills: string[];
	builtin: boolean;
	created_at: number;
	updated_at: number;
};

import type {GitHubProfile} from './extensions/api';
export type GitAuthor={name:string;email:string};
export type GroupFolder={ticket:string;path:string;existing:boolean;nonempty:boolean;authors:GitAuthor[];github?:GitHubProfile[]};
export type RoomKind = "group" | "dm";
export type ReplyMode = "mentions" | "all" | "duty";

export type RoomTeam = {leader:string;generation:number;address:string|null;revision:number;legacy:number;pending:number};
export type TransferPreview = {scope:string;summary:{canShare:boolean;active:number;queued:number;holds:number;unsettled:number;accepted:number;blocked:boolean;plans:{id:string;version:number;goal:string;state:string;owners:string|null;reviews:number;blocked:number;delivered:number}[]}};
export type Room = {
 team?:RoomTeam|null;
	id: string;
	kind: RoomKind;
	cover_version: string | null;
	title: string;
	project_id: string | null;
	cwd: string | null;
	employee_ids: string[];
	duty_employee_id: string | null;
	reply_mode: ReplyMode;
	relay_depth_limit: number;
	parallel_limit: number;
	digest: string | null;
	digest_upto_seq: number;
	last_message_at: number | null;
	last_preview: string | null;
	archived: boolean;
	unread: number;
	created_at: number;
	updated_at: number;
};

export type Mention = { kind: "employee"; id: string; name: string } | { kind: "all" };

export type Intake = {scope:string; stale?:boolean} & ({kind:"plan";plan:import("./workbench/policy").Plan;assistance?:import("./workbench/policy").HelpSuggestion[]}|{kind:"revise";id:string;rev:number;change:string});
export type MessageReaction = { emoji: string; employee_id: string };
export type Message = {
 proposal?:Intake;
 address?:string;
 leader_card?: LeaderCard;
	id: string;
	room_id: string;
	seq: number;
	author_kind: "owner" | "employee" | "system";
	author_id: string | null;
	body: string;
	mentions: Mention[];
	reactions?: MessageReaction[];
	image_reader?: string | null;
	reply_picture?: string;
	turn_id: string | null;
	created_at: number;
};

export type TurnTool = { name: string; summary: string; duration_ms: number; failed?: boolean };

export type Turn = {
	id: string;
	room_id: string;
	chain_id: string;
	trigger_message_id: string;
	employee_id: string;
	reason: "leader" | "owner-dm" | "mention" | "all" | "duty" | "handoff";
	depth: number;
	status: "queued" | "running" | "done" | "failed" | "aborted" | "blocked";
	session_id: string | null;
	output: string | null;
	error: string | null;
	tool_count: number;
	tools: TurnTool[];
	duration_ms: number | null;
	started_at: number | null;
	ended_at: number | null;
	created_at: number;
};

export type PendingMemory = {
	id: string;
	employee_id: string;
	text: string;
	room_id: string | null;
	turn_id: string | null;
	created_at: number;
};

export type MemorySnapshot = {
	employee_id: string;
	facts: string[];
	topics: string[];
	archived: number;
	pending: PendingMemory[];
};

// ---------------- IPC ----------------

export const companyApi = {
 leaderCard:(roomId:string,messageId:string,revision:string,action:CardAction)=>invoke<LeaderCard>("company_leader_card",{roomId,messageId,revision,action}),
	roomCover: (roomId: string, version: string) => invoke<string | null>("company_room_cover", { roomId, version }),
	setRoomCover: (roomId: string, image: string | null) => invoke<string | null>("company_set_room_cover", { roomId, image }),
	pendingMemories: () => invoke<PendingMemory[]>("company_pending_memories"),
	patchProfile: (employeeId: string, patch: Partial<Pick<Employee,"skills"|"name"|"role"|"purpose"|"system_prompt"|"model_chain">>) => invoke<Employee>("company_patch_profile", {employeeId,patch}),
	listEmployees: () => invoke<Employee[]>("company_list_employees"),
	upsertEmployee: (employee: Partial<Employee>) => invoke<Employee>("company_upsert_employee", { employee }),
	deleteEmployee: (employeeId: string) => invoke<void>("company_delete_employee", { employeeId }),
	setAvatar: (employeeId: string, avatar: AgentAvatar) => invoke<Employee>("company_set_avatar", { employeeId, avatar }),

	listRooms: (includeArchived = false) => invoke<Room[]>("company_list_rooms", { includeArchived }),
	pickGroupFolder:()=>invoke<GroupFolder|null>('company_pick_group_folder'),
 address:(roomId:string,revision:number,value:string)=>invoke<void>('company_room_team',{roomId,action:{kind:'address',revision,value}}),
 previewTransfer:(roomId:string,next:string)=>invoke<TransferPreview>('company_room_team',{roomId,action:{kind:'preview',next}}),
 transfer:(roomId:string,next:string,scope:string,share=false)=>invoke<void>('company_room_team',{roomId,action:{kind:'transfer',next,scope,share}}),
 createRoom: (input: { leaderId?:string; address?:string; kind: RoomKind; title: string; employeeIds: string[]; projectId?: string | null; worktreeHead?: string | null; folder?:{ticket:string;author:GitAuthor|null;github?:GitHubProfile}|null }) =>
		invoke<Room>("company_create_room", { input }),
	updateRoom: (roomId: string, patch: Record<string, unknown>) => invoke<Room>("company_update_room", { roomId, patch }),
	archiveRoom: (roomId: string, archived: boolean) => invoke<void>("company_archive_room", { roomId, archived }),

	listMessages: (roomId: string, beforeSeq?: number | null, limit = 60) =>
		invoke<Message[]>("company_list_messages", { roomId, beforeSeq: beforeSeq ?? null, limit }),
	searchMessages: (query: string) =>
		invoke<Array<{ room_id: string; room_title: string; message_id: string; seq: number; author_kind: string; author_id: string | null; snippet: string; created_at: number }>>("company_search_messages", { query }),
	listTurns: (roomId: string) => invoke<Turn[]>("company_list_turns", { roomId }),
	listEmployeeTurns: (employeeId: string) => invoke<Turn[]>("company_list_employee_turns", { employeeId }),
	retryTurn: (turnId: string) => invoke<string>("company_retry_turn", { turnId }),
	picture:(roomId:string,messageId:string)=>invoke<string|null>("company_picture",{roomId,messageId}),
	send: (roomId: string, text: string, mentions: Mention[] = [],image?:{reader:string;data:string},audience?:[string|null,string[],string?,number?],operation?:string) =>
		invoke<{ message: Message; turn_ids: string[] }>("company_send", { roomId, text, mentions, image:image??null, audience,operation }),
	stop: (roomId: string, turnId?: string | null) => invoke<void>("company_stop", { roomId, turnId: turnId ?? null }),
	markRead: (roomId: string) => invoke<void>("company_mark_read", { roomId }),

	/** 一次拿全部员工的记忆条数（列表用；不要逐员工调 memory） */
	memoryCounts: () => invoke<Record<string, number>>("company_memory_counts"),
	memory: (employeeId: string) => invoke<MemorySnapshot>("company_memory", { employeeId }),
	memoryWrite: (employeeId: string, text: string) => invoke<MemorySnapshot>("company_memory_write", { employeeId, text }),
	archiveFacts: (employeeId:string, change?: [string, boolean])=>invoke<string[]>("company_archive_facts", {employeeId,change:change??null}),
	memoryDelete: (employeeId: string, index: number) => invoke<MemorySnapshot>("company_memory_delete", { employeeId, index }),
	memoryAccept: (pendingId: string, accept: boolean) => invoke<void>("company_memory_accept", { pendingId, accept }),
};

// ---------------- 视图状态 ----------------

export { companyRevisionAtom, currentRoomIdAtom } from "./atoms";

// ---------------- 头像引擎（dicebear，懒加载 2MB 静态包） ----------------

type DiceBearGlobal = {
	createAvatar: (style: unknown, options: Record<string, unknown>) => { toString(): string };
	collection: Record<string, unknown>;
};

declare global {
	interface Window {
		DiceBear?: DiceBearGlobal;
	}
}

let enginePromise: Promise<DiceBearGlobal | null> | null = null;

/** 空闲后再拉引擎：2MB 脚本不该跟首屏抢主线程（侧栏房间头像会第一时间请求）。 */
function whenIdle(): Promise<void> {
	return new Promise((resolve) => {
		const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
			.requestIdleCallback;
		if (typeof ric === "function") ric(() => resolve(), { timeout: 1500 });
		else setTimeout(resolve, 800);
	});
}

/** 懒加载：不进首包；首次请求先让出主线程，头像晚一拍出现（此前显示首字母）。 */
export function loadAvatarEngine(): Promise<DiceBearGlobal | null> {
	if (window.DiceBear) return Promise.resolve(window.DiceBear);
	if (enginePromise) return enginePromise;
	enginePromise = whenIdle().then(
		() =>
			new Promise<DiceBearGlobal | null>((resolve) => {
				const s = document.createElement("script");
				s.src = "/dicebear.bundle.js";
				s.async = true;
				s.onload = () => resolve(window.DiceBear ?? null);
				s.onerror = () => resolve(null);
				document.head.appendChild(s);
			}),
	);
	return enginePromise;
}

const uriCache = new Map<string, string>();

/** 同步取缓存中的头像；未生成时返回 null（调用方 render 字母兜底，再异步补图）。 */
export function avatarUriCached(avatar: AgentAvatar | null): string | null {
	if (!avatar) return null;
	if (avatar.style === "upload") return uploadedPortrait(avatar);
	return uriCache.get(avatarKey(avatar)) ?? null;
}

export async function buildAvatarUri(avatar: AgentAvatar): Promise<string | null> {
	if (avatar.style === "upload") return uploadedPortrait(avatar);
	const key = avatarKey(avatar);
	const hit = uriCache.get(key);
	if (hit) return hit;
	const engine = await loadAvatarEngine();
	if (!engine) return null;
	try {
		const style = engine.collection[avatar.style] ?? engine.collection.personas;
		const svg = engine.createAvatar(style, { seed: avatar.seed || "x", size: 128, ...(avatar.options ?? {}) }).toString();
		const uri = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
		if (uriCache.size >= 256) uriCache.delete(uriCache.keys().next().value!);
		uriCache.set(key, uri);
		return uri;
	} catch {
		return null;
	}
}

export const AVATAR_STYLES = [
	"adventurer", "adventurerNeutral", "avataaars", "avataaarsNeutral", "bigEars", "bigEarsNeutral",
	"bigSmile", "bottts", "botttsNeutral", "croodles", "croodlesNeutral", "dylan", "funEmoji", "glass",
	"icons", "identicon", "initials", "lorelei", "loreleiNeutral", "micah", "miniavs", "notionists",
	"notionistsNeutral", "openPeeps", "personas", "pixelArt", "pixelArtNeutral", "rings", "shapes",
	"thumbs", "toonHead",
] as const;

export const AVATAR_BG = ["transparent", "b6e3f4", "c0aede", "d1d4f9", "ffd5dc", "ffdfbf", "c8f7c5", "ffe8a3", "e8e8ed"];

export function randomAvatar(): AgentAvatar {
	const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];
	const style = pick(AVATAR_STYLES);
	const seed = Math.random().toString(36).slice(2, 8);
	const bg = pick(AVATAR_BG.slice(1));
	const avatar: AgentAvatar = { style, seed, options: { backgroundColor: [bg] } };
	if (style === "glass" || style === "rings") {
		avatar.options = { backgroundColor: [bg, pick(AVATAR_BG.slice(1))], backgroundType: ["gradientLinear"] };
	}
	return avatar;
}

// ---------------- @ 解析（展示侧；权威解析在 Rust） ----------------

export function parseMentionsForDisplay(text: string, members: Array<{ id: string; name: string }>): Mention[] {
	const out: Mention[] = [];
	const sorted = [...members].sort((a, b) => b.name.length - a.name.length);
	const re = /@([^\s@]+)/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text))) {
		const token = m[1];
		if (token === "所有人") {
			if (!out.some((x) => x.kind === "all")) out.push({ kind: "all" });
			continue;
		}
		const hit = sorted.find((e) => token.startsWith(e.name));
		if (hit && !out.some((x) => x.kind === "employee" && x.id === hit.id)) {
			out.push({ kind: "employee", id: hit.id, name: hit.name });
		}
	}
	return out;
}

export function statusDotClass(status: EmployeeStatus): string {
	return status === "working" ? "is-work" : status === "ask" ? "is-ask" : "";
}

export { relativeTime } from "./companyTime";

// ---------------- style schema（编辑器参数面板用） ----------------

export type StyleProp =
	| { kind: "enum"; prop: string; values: string[]; cur?: string }
	| { kind: "color"; prop: string; cur?: string }
	| { kind: "range"; prop: string; min: number; max: number; cur: number }
	| { kind: "bool"; prop: string; cur: boolean };

type JsonSchema = {
	properties?: Record<
		string,
		{
			type?: string;
			items?: { type?: string; enum?: string[]; pattern?: string };
			minimum?: number;
			maximum?: number;
			default?: unknown;
		}
	>;
};

/** 从 dicebear 的 style schema 生成参数控件描述（顺序即 schema 顺序）。 */
export async function loadStyleProps(style: string, options: Record<string, unknown>): Promise<StyleProp[]> {
	const engine = await loadAvatarEngine();
	if (!engine) return [];
	const styleObj = engine.collection[style] as { schema?: JsonSchema } | undefined;
	const props = styleObj?.schema?.properties ?? {};
	const out: StyleProp[] = [];
	for (const [prop, def] of Object.entries(props)) {
		if (prop === "backgroundColor") continue; // 背景色由色板统一管
		const cur = options[prop];
		if (def.type === "array" && def.items?.enum) {
			out.push({ kind: "enum", prop, values: def.items.enum, cur: Array.isArray(cur) ? String(cur[0]) : undefined });
		} else if (def.type === "array" && def.items?.pattern) {
			const fallback = Array.isArray(def.default) ? String(def.default[0]) : undefined;
			out.push({ kind: "color", prop, cur: Array.isArray(cur) ? String(cur[0]) : fallback });
		} else if (def.type === "integer") {
			out.push({
				kind: "range",
				prop,
				min: def.minimum ?? 0,
				max: def.maximum ?? 100,
				cur: typeof cur === "number" ? cur : Number(def.default ?? 0),
			});
		} else if (def.type === "boolean") {
			out.push({ kind: "bool", prop, cur: cur === true });
		}
	}
	return out;
}

const PROP_LABEL: Record<string, string> = {
	hair: "发型",
	hairColor: "发色",
	eyes: "眼睛",
	mouth: "嘴",
	nose: "鼻子",
	skinColor: "肤色",
	baseColor: "机身颜色",
	earringColor: "耳环颜色",
	ears: "耳朵",
	eyeShadowColor: "眼影颜色",
	eyebrowsColor: "眉毛颜色",
	facialHairColor: "胡须颜色",
	eyesColor: "眼色",
	mouthColor: "嘴色",
	frecklesColor: "雀斑颜色",
	noseColor: "鼻色",
	browColor: "眉毛颜色",
	lipColor: "唇色",
	clothingColor: "衣服颜色",
	body: "体型",
	facialHair: "胡须",
	facialHairProbability: "胡须概率",
	texture: "纹理",
	textureProbability: "纹理概率",
	top: "顶部",
	topProbability: "顶部概率",
	accessories: "配饰",
	accessoriesColor: "配饰颜色",
	accessoriesProbability: "配饰概率",
	beard: "胡子",
	beardProbability: "胡子概率",
	clothingGraphic: "衣服图案",
	earrings: "耳环",
	earringsProbability: "耳环概率",
	glasses: "眼镜",
	glassesColor: "眼镜颜色",
	glassesProbability: "眼镜概率",
	hat: "帽子",
	hatColor: "帽子颜色",
	hatProbability: "帽子概率",
	head: "头部",
	features: "特征",
	eyebrows: "眉毛",
	brows: "眉毛",
	lips: "嘴唇",
	gesture: "手势",
	gestureProbability: "手势概率",
	bodyIcon: "身体装饰",
	bodyIconProbability: "装饰概率",
	base: "基础",
	clothes: "衣服",
	clothesColor: "衣服颜色",
	shirt: "衬衫",
	shirtColor: "衬衫颜色",
	blushes: "腮红",
	blushesProbability: "腮红概率",
	cheek: "脸颊",
	cheekProbability: "脸颊概率",
	freckles: "雀斑",
	frecklesProbability: "雀斑概率",
	mustache: "小胡子",
	mustacheProbability: "小胡子概率",
	mask: "面具",
	maskProbability: "面具概率",
	mood: "表情",
	shape: "形状",
	shapeColor: "形状颜色",
	sides: "侧面",
	sidesProbability: "侧面概率",
	face: "面罩",
	hairProbability: "发型概率",
	eyesProbability: "眼睛概率",
	mouthProbability: "嘴概率",
	featuresProbability: "特征概率",
	rearHair: "后发",
	rearHairProbability: "后发概率",
	frontHair: "前发",
	sideburn: "鬓角",
	ear: "耳朵",
	earring: "耳环",
	headContrastColor: "头部描边",
	hairAccessories: "发饰",
	hairAccessoriesColor: "发饰颜色",
	hairAccessoriesProbability: "发饰概率",
	row1: "第 1 行",
	row2: "第 2 行",
	row3: "第 3 行",
	row4: "第 4 行",
	row5: "第 5 行",
	rowColor: "行颜色",
	textColor: "文字颜色",
	fontFamily: "字体",
	fontSize: "字号",
	chars: "字数",
	fontWeight: "字重",
	icon: "图标",
	style: "风格",
	shape1: "形状一",
	shape2: "形状二",
	shape3: "形状三",
	shape1Color: "形状一颜色",
	shape2Color: "形状二颜色",
	shape3Color: "形状三颜色",
	ring: "圆环",
	ringColor: "圆环颜色",
	ringRotation: "圆环角度",
	ringOne: "环一",
	ringTwo: "环二",
	ringThree: "环三",
	ringFour: "环四",
	ringFive: "环五",
	ringOneRotation: "环1角度",
	shape1OffsetX: "形状1 X",
	shape1OffsetY: "形状1 Y",
	shape1Rotation: "形状1角度",
	ringTwoRotation: "环2角度",
	shape2OffsetX: "形状2 X",
	shape2OffsetY: "形状2 Y",
	shape2Rotation: "形状2角度",
	ringThreeRotation: "环3角度",
	shape3OffsetX: "形状3 X",
	shape3OffsetY: "形状3 Y",
	shape3Rotation: "形状3角度",
	ringFourRotation: "环4角度",
	shape4OffsetX: "形状4 X",
	shape4OffsetY: "形状4 Y",
	shape4Rotation: "形状4角度",
	ringFiveRotation: "环5角度",
	shape5OffsetX: "形状5 X",
	shape5OffsetY: "形状5 Y",
	shape5Rotation: "形状5角度",
};

export const propLabel = (p: string) => PROP_LABEL[p] ?? p.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());
export const propValueLabel = (v: string) => v.replace(/([A-Z])/g, " $1").toLowerCase();
