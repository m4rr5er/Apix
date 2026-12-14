import { useState } from "react";
import { createPortal } from "react-dom";
import { useSetAtom } from "jotai";
import { companyApi, companyRevisionAtom, type Room } from "../company";
import { ct } from "../companyCopy";
import { Input } from "../components/ui-shadcn/input";
import { Sheet } from "./StaffControls";
import { validGroupTitle } from "./groupPolicy";
export function RenameGroup({ room, close }: { room: Room; close: () => void }) {
	const [original] = useState(room.title),
		[value, set] = useState(original),
		refresh = useSetAtom(companyRevisionAtom),
		title = value.trim();
	return createPortal(
		<div className="staff">
			<Sheet
				name={ct("修改群聊名称")}
				close={close}
				off={!validGroupTitle(value) || title === room.title}
				save={async () => {
					try {
						await companyApi.updateRoom(room.id, { title, expectedTitle: original });
						refresh((n) => n + 1);
					} catch (e) {
						throw ct(String(e));
					}
				}}
			>
				<label className="field">
					<b>{ct("群聊名称")}</b>
					<Input
						autoFocus
						maxLength={80}
						value={value}
						onFocus={(e) => e.target.select()}
						onChange={(e) => set(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.closest("dialog")?.querySelector<HTMLButtonElement>("footer .primary")?.click();
						}}
					/>
				</label>
				<small>{ct("仅修改显示名称，不移动文件或更改群成员。")}</small>
			</Sheet>
		</div>,
		document.body,
	);
}
