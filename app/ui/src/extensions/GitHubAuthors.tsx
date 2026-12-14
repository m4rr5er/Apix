import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { MIcon } from "../components/MIcon";
import { B, Dialog, Field, Note, box, desc, row, small } from "./Controls";
import { ext, type GitHubProfile, type AuthorRegistry } from "./api";
import { githubLogin } from "./policy";

export function GitHubAuthors({ registry, updated, close }: { registry?: AuthorRegistry; updated: (value: AuthorRegistry) => void; close: () => void }) {
	const t = useT(),
		[value, set] = useState(""),
		[preview, display] = useState<GitHubProfile>(),
		[error, fail] = useState(""),
		[pending, wait] = useState(false),
		[remove, ask] = useState<GitHubProfile>();
	const seq = useRef(0),
		login = githubLogin(value);
	useEffect(
		() => () => {
			seq.current++;
		},
		[],
	);
	function input(next: string) {
		seq.current++;
		set(next);
		display(undefined);
		fail("");
		wait(false);
	}
	async function lookup(raw: string) {
		const name = githubLogin(raw);
		if (!name) return;
		const ticket = ++seq.current;
		wait(true);
		fail("");
		display(undefined);
		try {
			const p = await ext.githubLookup(name);
			if (seq.current === ticket) display(p);
		} catch (e) {
			if (seq.current === ticket) {
				const reset = /^github-rate:(\d{10})$/.exec(String(e));
				fail(reset ? t("GitHub 查询限额已用完，请在以下时间后重试：") + new Date(Number(reset[1]) * 1000).toLocaleTimeString() : t(String(e)));
			}
		} finally {
			if (seq.current === ticket) wait(false);
		}
	}
	async function save() {
		if (!registry || !preview || !login || preview.login.toLowerCase() !== login.toLowerCase()) throw Error(t("提交身份已变化，请重新获取"));
		try {
			updated(await ext.githubChange(registry.revision, preview, null));
		} catch (e) {
			throw t(String(e));
		}
	}
	const same = preview && registry?.profiles.find((p) => p.id === preview.id);
	return (
		<Dialog heading={"GitHub · " + t("提交身份")} close={close} save={save} yes={t(same ? "更新身份" : "保存身份")} off={!registry || pending || !preview}>
			<p className={desc}>{t("输入你自己的 GitHub 用户名。仅查询公开资料，不验证账号归属，也不授予仓库访问权限。")}</p>
			<div className={row + " items-end"}>
				<div
					className="min-w-0 flex-1"
					onKeyDown={(e) => {
						if (e.key === "Enter" && !pending && !e.nativeEvent.isComposing) {
							e.preventDefault();
							void lookup(value);
						}
					}}
				>
					<Field name={t("GitHub 用户名")} placeholder="@username" value={value} set={input} />
				</div>
				<B kind="outline" disabled={!login || pending} onClick={() => void lookup(value)}>
					<MIcon name="search" />
					{t(pending ? "正在获取…" : "获取身份")}
				</B>
			</div>
			{!registry && <Note bad>{t("无法读取身份，请关闭并重新打开。")}</Note>}
			{value.trim() && !login && <Note bad>{t("请输入 GitHub 用户名，不要填写网址或密钥")}</Note>}
			{error && <Note bad>{error}</Note>}
			{preview && (
				<div className={box + " grid gap-2 p-4"}>
					<b className="break-all">
						{preview.name} · @{preview.login}
					</b>
					<div className={small}>{t("GitHub 隐私邮箱")}</div>
					<code className="break-all text-control">{preview.email}</code>
					<small className={small}>{t("请对照 GitHub 邮箱设置核对署名。仅在建群时选中，才会写入新仓库。")}</small>
				</div>
			)}
			{!!registry?.profiles.length && (
				<div>
					<b className="text-control">
						{t("已保存的身份")} · {registry.profiles.length}
					</b>
					{registry.profiles.map((p) => (
						<div className={row + " border-0 border-b border-solid border-edge py-3"} key={p.id}>
							<div className="min-w-0 flex-1">
								<b className="block truncate text-control">
									{p.name} · @{p.login}
								</b>
								<div className={small + " truncate"} title={p.email}>
									{p.email}
								</div>
							</div>
							<B
								disabled={pending}
								onClick={() => {
									input(p.login);
									void lookup(p.login);
								}}
							>
								{t("重新获取")}
							</B>
							<B disabled={pending} onClick={() => ask(p)}>
								{t("移除")}
							</B>
						</div>
					))}
				</div>
			)}
			<Note>{t("提交身份与消息路由独立。不会登录 GitHub、修改全局 Git 或更改已有仓库。")}</Note>
			{remove && registry && (
				<Dialog
					heading={t("移除提交身份") + " · @" + remove.login}
					close={() => ask(undefined)}
					red
					yes={t("确认移除")}
					save={async () => {
						try {
							updated(await ext.githubChange(registry.revision, null, remove.id));
							input("");
						} catch (e) {
							throw t(String(e));
						}
					}}
				>
					<p className={desc}>{t("仅从 Apix 的身份列表移除，不改动已有仓库和消息路由。")}</p>
				</Dialog>
			)}
		</Dialog>
	);
}
