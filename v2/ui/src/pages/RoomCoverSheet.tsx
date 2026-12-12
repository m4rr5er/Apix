import { useRef, useState } from "react";
import { companyApi, type Employee, type Room } from "../company";
import { ct } from "../companyCopy";
import { RoomPortrait } from "../components/RoomPortrait";
import { cropSquare } from "../roomAppearance";
import { B, Sheet } from "./StaffControls";

/** Decode locally, normalize orientation and discard metadata before storing the thumbnail. */
async function makeCover(file: File) {
	if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size || file.size > 10 * 1024 * 1024) {
		throw new Error(ct('请选择 10 MB 以内的 PNG、JPG 或 WebP 图片'));
	}
	const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
	try {
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = 256;
		const ctx = canvas.getContext('2d');
		if (!ctx) throw new Error();
		ctx.imageSmoothingQuality = 'high';
		ctx.drawImage(bitmap, ...cropSquare(bitmap.width, bitmap.height), 0, 0, 256, 256);
		return canvas.toDataURL('image/png');
	} finally {
		bitmap.close();
	}
}

/** Undefined keeps the existing cover, null restores the live mosaic. */
export function RoomCoverSheet({ room, members, close }: {room: Room; members: Employee[]; close: () => void}) {
	const file = useRef<HTMLInputElement>(null);
	const [draft, setDraft] = useState<string | null>();
	const [reading, setReading] = useState(false);
	const [error, setError] = useState('');
	async function select(image: File) {
		setReading(true);
		setError('');
		try {
			setDraft(await makeCover(image));
		} catch (err) {
			setError(err instanceof Error && err.message === ct('请选择 10 MB 以内的 PNG、JPG 或 WebP 图片') ? err.message : ct('无法读取图片，请换一张重试'));
		} finally {
			setReading(false);
		}
	}
	return <div className="staff"><Sheet name={ct('编辑群聊封面')} close={close} off={reading || draft === undefined || !!error} save={async () => {
		if (draft !== undefined) await companyApi.setRoomCover(room.id, draft);
	}}>
		<div className="center co-cover-editor">
			{draft ? <img className="co-cluster preview custom" src={draft} alt={room.title}/> : <RoomPortrait room={draft === null ? {...room, cover_version:null} : room} people={members} size="preview"/>}
			<b>{room.title}</b>
			<small>{ct('图片居中裁成正方形，仅保存在本机。')}</small>
			<input type="file" hidden ref={file} accept="image/png,image/jpeg,image/webp" onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void select(f)}}/>
			<div className="row"><B c="outline" i="add" disabled={reading} onClick={()=>file.current?.click()}>{reading?ct('读取中…'):ct('上传图片')}</B>
			<B i="undo" disabled={reading||(!draft&&!room.cover_version&&!error)} onClick={()=>{setError('');setDraft(room.cover_version?null:undefined)}}>{ct('恢复成员拼图')}</B></div>
			{error&&<small role="alert" className="red">{error}</small>}
		</div>
	</Sheet></div>;
}
