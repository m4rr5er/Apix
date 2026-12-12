import { useEffect, useState, type CSSProperties } from "react";
import { avatarUriCached, buildAvatarUri, companyApi, type AgentAvatar, type Room } from "../company";
import { avatarKey, coverSource, type Portrait } from "../roomAppearance";

/** An older asynchronous render must never repaint a newly selected portrait. */
export function PortraitImage({ avatar, name, className = "" }: { avatar: AgentAvatar | null; name?: string; className?: string }) {
	const key = avatarKey(avatar);
	const [ready, setReady] = useState<{ key: string; uri: string }>();
	const uri = avatarUriCached(avatar) ?? (ready?.key === key ? ready.uri : null);
	useEffect(() => {
		if (!avatar || uri) return;
		let live = true;
		void buildAvatarUri(avatar).then((url) => {
			if (live && url) setReady({ key, uri: url });
		}).catch(() => undefined);
		return () => { live = false; };
	}, [key, uri, avatar]);
	return uri ? <img className={className} src={uri} alt="" draggable={false} /> : <span className={className ? `${className} ${className}-fallback` : undefined}>{(name || "?").slice(0, 1)}</span>;
}

export function Avatar({ avatar, name, size = "s32", hue }: { avatar: AgentAvatar | null; name?: string; size?: string; hue?: string }) {
	return <span className={`co-av ${size}`} style={{ "--hue": hue ?? "var(--fg-50)" } as CSSProperties}><PortraitImage avatar={avatar} name={name} /></span>;
}

// Room lists refresh on every turn. Load each distinct version only on demand, sharing in-flight requests.
const thumbnails = new Map<string, Promise<string | null>>();
function loadCover(roomId: string, version: string) {
	const previous = thumbnails.get(version);
	if (previous) return previous;
	const request = companyApi.roomCover(roomId, version).catch(() => {
		thumbnails.delete(version);
		return null;
	});
	if (thumbnails.size >= 48) thumbnails.delete(thumbnails.keys().next().value!);
	thumbnails.set(version, request);
	return request;
}

/** A custom image belongs to the room, not its participants. Reset recomposes from live members. */
export function RoomPortrait({ room, people, size = "" }: { room: Room; people: Portrait[]; size?: "" | "lg" | "preview" }) {
	const { version, members } = coverSource(room, people);
	const [loaded, setLoaded] = useState<{ version: string; src: string }>();
	useEffect(() => {
		if (!version) return;
		let live = true;
		void loadCover(room.id, version).then((src) => { if (live && src) setLoaded({ version, src }); });
		return () => { live = false; };
	}, [room.id, version]);
	if (room.kind === "dm") return <Avatar avatar={members[0]?.avatar ?? null} name={members[0]?.name} size={size === "lg" ? "s36" : "s32"} />;
	const custom = loaded?.version === version ? loaded.src : null;
	const shape = custom ? "custom" : members.length <= 1 ? "solo" : members.length === 2 ? "pair" : "";
	return <span className={`co-cluster ${size} ${shape}`}>
		{custom ? <img src={custom} alt="" draggable={false} /> : members.map((m) => <i key={m.id}><PortraitImage avatar={m.avatar} name={m.name} /></i>)}
	</span>;
}
