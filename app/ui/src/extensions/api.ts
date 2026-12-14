import { invoke } from "@tauri-apps/api/core";
export type SkillChange =
	| { action: "read" | "remove" }
	| { action: "toggle"; enabled: boolean }
	| { action: "edit"; original: string; body: string }
	| { action: "create"; body: string };
export type Service = {
	name: string;
	transport: "stdio" | "HTTP";
	version: string;
	enabled: boolean;
	description: string;
	target: string;
	exposure: string;
	tools: string[];
	hidden: string[];
};
export type Report = { name: string; state: string; tools: string[]; hidden: string[] };
export type Change =
	| { action: "add"; description: string; transport: string; target: string; args: string[] }
	| { action: "edit"; target: string | null; description: string; args: string[] }
	| { action: "tools"; names: string[]; enabled: boolean }
	| { action: "enable"; enabled: boolean }
	| { action: "remove" };
export type Route = { account: string; owner: string; enabled: boolean; events: string[] };
export type Delivery = { id: string; channel: string; owner: string; event: string; text: string; time: number };
export type Channels = { routes: Record<string, Route>; inbox: Delivery[]; listening: boolean };
export type GitHubProfile = { id: string; login: string; name: string; email: string };
export type AuthorRegistry = { revision: number; profiles: GitHubProfile[] };
export const ext = {
	githubAuthors: () => invoke<AuthorRegistry>("github_author_list"),
	githubLookup: (login: string) => invoke<GitHubProfile>("github_author_lookup", { login }),
	githubChange: (revision: number, save: GitHubProfile | null, remove: string | null) => invoke<AuthorRegistry>("github_author_change", { revision, save, remove }),
	skill: (id: string, action: SkillChange) => invoke<string>("skill_action", { id, action }),
	assign: (id: string, employees: string[]) => invoke<void>("skill_assign", { id, employees }),
	servers: () => invoke<Service[]>("mcp_list_configs"),
	change: (name: string, version: string | null, change: Change) => invoke<void>("mcp_change", { name, version, change }),
	check: () => invoke<Report[]>("mcp_check"),
	channels: () => invoke<Channels>("channels_list"),
	route: (id: string, route: Route | null) => invoke<void>("channels_change", { id, route }),
	dismiss: (id: string) => invoke<void>("channels_dismiss", { id }),
	url: () => invoke<string>("channels_url"),
};
