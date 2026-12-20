import { useId, useState } from "react";
import { type Employee } from "../../company";
import { ct } from "../../companyCopy";
import { Avatar } from "../RoomPortrait";
import { MIcon } from "../MIcon";
import "./controls.css";

/**
 * Assignee picker: a pill that grows a stack of rounded-square faces as people are selected,
 * and opens a searchable multi-select list (adapted from Bencho's assignee picker).
 */
export function MemberPicker({
	people,
	selectedIds,
	onChange,
	defaultOpen = true,
}: {
	people: Employee[];
	selectedIds: string[];
	onChange: (ids: string[]) => void;
	defaultOpen?: boolean;
}) {
	const listId = useId();
	const [open, setOpen] = useState(defaultOpen);
	const [q, search] = useState("");
	const chosen = people.filter((p) => selectedIds.includes(p.id));
	const needle = q.trim().toLowerCase();
	const visible = people.filter((p) => [p.name, p.role, ct(p.name), ct(p.role), ...p.skills].join(" ").toLowerCase().includes(needle));
	const toggle = (id: string) => onChange(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
	return (
		<div className={`mp${open ? " is-open" : ""}`}>
			<button type="button" className="mp-pill" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((v) => !v)}>
				<span className="mp-pill-main">
					{chosen.length ? (
						<span className="mp-stack" aria-hidden="true">
							{chosen.slice(0, 4).map((p) => (
								<span className="mp-face" key={p.id}>
									<Avatar avatar={p.avatar} name={ct(p.name)} size="s32" />
								</span>
							))}
							{chosen.length > 4 && <span className="mp-more">+{chosen.length - 4}</span>}
						</span>
					) : (
						<span className="mp-empty-mark" aria-hidden="true">
							<MIcon name="group" size={18} />
						</span>
					)}
					<span className="mp-pill-copy">
						<b>{chosen.length ? `${ct("已选成员")} · ${chosen.length}` : ct("选择成员")}</b>
						<small>{chosen.length ? chosen.map((p) => ct(p.name)).join("、") : ct("至少选择两位员工")}</small>
					</span>
				</span>
				<span className="mp-chevron" aria-hidden="true">
					<MIcon name="expand_more" size={18} />
				</span>
			</button>
			{open && (
				<div className="mp-panel" id={listId}>
					<label className="mp-search">
						<MIcon name="search" size={16} />
						<input type="search" aria-label={ct("搜索成员或技能")} value={q} placeholder={ct("搜索成员或技能")} onChange={(e) => search(e.target.value)} />
					</label>
					<div className="mp-list" role="listbox" aria-multiselectable="true" aria-label={ct("执行成员")}>
						{visible.map((p) => {
							const on = selectedIds.includes(p.id);
							return (
								<button
									key={p.id}
									type="button"
									role="option"
									aria-selected={on}
									className={`mp-row${on ? " is-on" : ""}`}
									onClick={() => toggle(p.id)}
								>
									<Avatar avatar={p.avatar} name={ct(p.name)} size="s36" />
									<span className="mp-row-copy">
										<b>{ct(p.name)}</b>
										<small>{ct(p.role)}</small>
									</span>
									<span className="mp-check" aria-hidden="true">
										{on && <MIcon name="check" size={14} />}
									</span>
								</button>
							);
						})}
						{!visible.length && <div className="mp-none">{ct("没有匹配的员工")}</div>}
					</div>
					<div className="mp-foot">
						<span>
							{ct("已选")} {chosen.length} / {people.length}
						</span>
						{chosen.length > 0 && (
							<button type="button" className="mp-clear" onClick={() => onChange([])}>
								{ct("清空")}
							</button>
						)}
					</div>
				</div>
			)}
		</div>
	);
}
