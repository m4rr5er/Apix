import type { FetchedModel } from "../../bridge";
import { connectionKey, localRead, localWrite, safeId } from "./policy";
import { directory, relays } from "./directory";
export type Connection = { source: string; name: string; url: string; secret: string; api: string; agent: string; choices: FetchedModel[]; ids: string[] };
export function connection(source = "relay"): Connection {
	const entry = directory.find((c) => c.name === source),
		preset = relays.find((r) => r[0] === source);
	return {
		source,
		name: entry?.name.replaceAll("/", "-") ?? (preset && preset[1] !== "router" ? source : ""),
		url: entry?.url ?? preset?.[2] ?? "",
		secret: "",
		api: "",
		agent: "",
		choices: [],
		ids: [],
	};
}
// Persist only opt-in identifiers. Rebuild capability metadata from a fresh
// listing; never serialize the remote response, URL, User-Agent or key.
export function remember(form: Connection | null) {
	if (!form) return localWrite(connectionKey, null);
	const source = connection(form.source);
	const keep = (id: string) => safeId(id) && (!form.secret.trim() || !id.includes(form.secret.trim()));
	const ids = form.ids.filter(keep).slice(0, 256);
	const name = keep(form.name) ? form.name : "";
	const encoded = JSON.stringify({ source: form.source, name, api: /^[a-z-]{1,50}$/.test(form.api) ? form.api : "", custom: form.url !== source.url, ids });
	return localWrite(connectionKey, encoded) && ids.length === form.ids.length && name === form.name;
}
export function readConnection(): Connection | null {
	const raw = localRead(connectionKey);
	if (!raw || raw.length > 65536) return null;
	try {
		const data: unknown = JSON.parse(raw);
		if (!data || typeof data !== "object") return null;
		const source: unknown = Reflect.get(data, "source"),
			name: unknown = Reflect.get(data, "name"),
			ids: unknown = Reflect.get(data, "ids"),
			api: unknown = Reflect.get(data, "api");
		if (typeof source !== "string" || !(source === "relay" || directory.some((c) => c.name === source) || relays.some((r) => r[0] === source))) return null;
		const draft = connection(source);
		if (Reflect.get(data, "custom")) draft.url = "";
		if (safeId(name)) draft.name = name;
		if (typeof api === "string" && /^[a-z-]{1,50}$/.test(api)) draft.api = api;
		if (Array.isArray(ids)) {
			draft.ids = ids.filter(safeId).slice(0, 256);
			draft.choices = draft.ids.map((id) => ({ id }));
		}
		return draft;
	} catch {
		return null;
	}
}
