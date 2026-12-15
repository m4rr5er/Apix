import { roomAudience } from "./leaderPolicy";
import { useState } from "react";
import { atom, useAtomValue, useSetAtom, useStore } from "jotai";
import { pictureDraftsAtom, roomDraftsAtom, toastAtom } from "../atoms";
import { companyApi, type Employee, type Message, type Room, parseMentionsForDisplay } from "../company";
import { ct } from "../companyCopy";
import { MIcon } from "../components/MIcon";
import { Sheet } from "../pages/StaffControls";

interface RoomImage {
	reader: string;
	data: string;
}
// Never write drafts or base64 to localStorage. An empty data field reserves the
// room while decoding, including if the operator switches tabs in the meantime.
const sendingAtom = atom<Record<string, boolean>>({});
// Retain the operation ID across a lost acknowledgement, never the image bytes.
const attempts=atom<Record<string,{hash:string;operation:string}>>({});
const src = (data: string) => "data:image/png;base64," + data;

/** Rasterize locally, strip metadata, and bound the IPC payload before dispatch. */
async function raster(file: File) {
	if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024)
		throw Error(ct("请选择 10 MB 以内的 PNG、JPG 或 WebP 图片"));
	const image = await createImageBitmap(file);
	try {
		const canvas = document.createElement("canvas");
		const ctx = canvas.getContext("2d");
		if (!ctx) throw Error(ct("无法读取图片，请换一张重试"));
		for (const bound of [2048, 1536, 1024, 768]) {
			const scale = Math.min(1, bound / Math.max(image.width, image.height));
			canvas.width = Math.max(1, Math.round(image.width * scale));
			canvas.height = Math.max(1, Math.round(image.height * scale));
			ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
			const data = canvas.toDataURL("image/png").split(",")[1];
			if (data && data.length <= 4 * 1024 * 1024) return data;
		}
		throw Error(ct("无法读取图片，请换一张重试"));
	} finally {
		image.close();
	}
}

/** One send in flight per room. Never let a late acknowledgement erase newer edits. */
export function useRoomImage(room: Room | null, members: Employee[]) {
	const id = room?.id ?? "",
		store = useStore(),
		toast = useSetAtom(toastAtom);
	const picture = useAtomValue(pictureDraftsAtom)[id],
		sending = !!useAtomValue(sendingAtom)[id];
	const ready = !picture || (!!picture.data && members.some((e) => e.id === picture.reader));
	function update(next?: RoomImage) {
		store.set(pictureDraftsAtom, (old) => {
			const copy = { ...old };
			if (next) copy[id] = next;
			else delete copy[id];
			return copy;
		});
	}
	async function attach(file: File) {
		if (!room || room.archived || store.get(sendingAtom)[id]) return;
		if (store.get(pictureDraftsAtom)[id]) {
			toast(ct("请先移除当前图片"));
			return;
		}
		const pending = { reader: room.kind === "dm" && members.length === 1 ? members[0].id : "", data: "" };
		update(pending);
		try {
			const data = await raster(file);
			if (store.get(pictureDraftsAtom)[id] === pending) update({ ...pending, data });
		} catch (err) {
			if (store.get(pictureDraftsAtom)[id] === pending) {
				update();
				toast(String(err));
			}
		}
	}
	async function send(text: string) {
		if (
			!room ||
			room.archived ||
			!ready ||
			(!picture && !text.trim()) ||
			store.get(sendingAtom)[id] ||
			store.get(pictureDraftsAtom)[id] !== picture
		)
			return false;
		const mentions = parseMentionsForDisplay(text, members);
		if (picture && mentions.some((m) => m.kind === "all" || m.id !== picture.reader)) {
			toast(ct("请只 @ 选定的收图员工"));
			return false;
		}
		store.set(sendingAtom, (prev) => ({ ...prev, [id]: true }));
		try {
			const audience=roomAudience(room);
            let operation:string|undefined;
            if(room.team){
                const bytes=new TextEncoder().encode(JSON.stringify([id,text,picture,audience]));
                const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).join(":");
                const old=store.get(attempts)[id];
                const entry=old?.hash===hash?old:{hash,operation:crypto.randomUUID()};
                store.set(attempts,s=>({...s,[id]:entry}));operation=entry.operation;
            }
            await companyApi.send(id, text.trim() ? text : ct("请查看这张图片。"), mentions, picture, audience,operation);
            store.set(attempts,s=>{const next={...s};delete next[id];return next});
			if (picture && store.get(pictureDraftsAtom)[id] === picture) update();
			store.set(roomDraftsAtom, (old) => (old[id] === text ? { ...old, [id]: "" } : old));
			return true;
		} catch (err) {
			toast(ct("消息发送失败") + "：" + ct(String(err)));
			return false;
		} finally {
			store.set(sendingAtom, (prev) => ({ ...prev, [id]: false }));
		}
	}
	const preview = picture && (
		<div className="mb-2 flex items-start gap-3 rounded-lg bg-muted p-2 text-caption">
			{picture.data ? (
				<img src={src(picture.data)} className="h-16 w-16 shrink-0 rounded-md object-contain" alt={ct("图片预览")} />
			) : (
				ct("读取中…")
			)}
			<div className="min-w-0 flex-1">
				<b>{ct("收图员工")}</b>
				<div className="my-1 flex max-h-20 flex-wrap gap-1 overflow-y-auto">
					{members.map((e) => (
						<button
							key={e.id}
							className={"co-btn is-sm " + (e.id === picture.reader ? "is-primary" : "is-ghost")}
							aria-pressed={e.id === picture.reader}
							disabled={sending || !picture.data || room?.kind === "dm"}
							onClick={() => update({ ...picture, reader: e.id })}
						>
							{e.name}
						</button>
					))}
				</div>
				<p className="text-secondary">
					{ct(room?.kind === "dm" ? "图片仅发给此员工的当前模型。" : "原图仅发给所选员工的当前模型。文字和回复对群成员可见。")}
				</p>
			</div>
			<button className="co-btn is-sm is-ghost" title={ct("移除图片")} disabled={sending} onClick={() => update()}>
				<MIcon name="close" />
			</button>
		</div>
	);
	function restorePicture(reader: string, data: string) {
		if (!room || room.archived || store.get(sendingAtom)[id] || store.get(pictureDraftsAtom)[id] || store.get(roomDraftsAtom)[id])
			return false;
		if (data) {
			if (reader !== "unassigned" && !members.some((e) => e.id === reader)) return false;
			update({ reader: reader === "unassigned" ? "" : reader, data });
		}
		return true;
	}
	return { picture, ready, sending, preview, attach, send, restorePicture };
}

/** Fetch binary data only on demand, not when scrolling the message history. */
export function SentPicture({ message, name }: { message: Message; name: string }) {
	const [open, show] = useState(false),
		[data, set] = useState(""),
		[error, fail] = useState("");
	async function view() {
		show(true);
		fail("");
		try {
			const raw = await companyApi.picture(message.room_id, message.id);
			if (!raw) throw Error(ct("无法读取图片，请换一张重试"));
			set(raw);
		} catch (err) {
			fail(String(err));
		}
	}
	return (
		<>
			<button className="co-btn is-sm mb-1" onClick={() => void view()}>
				<MIcon name="attach_file" />
				{ct("查看图片")} · {name}
			</button>
			{open && (
				<div className="staff">
					<Sheet
						wide
						name={ct("图片预览")}
						close={() => {
							show(false);
							set("");
						}}
					>
						{error ? (
							<p role="alert">{error}</p>
						) : data ? (
							<img alt={ct("图片预览")} className="max-h-[68vh] w-full object-contain" src={src(data)} />
						) : (
							ct("读取中…")
						)}
					</Sheet>
				</div>
			)}
		</>
	);
}
