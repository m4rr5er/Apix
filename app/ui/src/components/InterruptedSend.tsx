import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { exitApi, type InterruptedChat } from "../workbench/api";
import "../workbench/utilities.css";

export function InterruptedSend({ session, ready }: { session: string; ready: (id: string | null) => void }) {
	const t = useT();
	const [data, set] = useState<InterruptedChat | null>(null);
	const [error, fail] = useState(false);
	const [busy, lock] = useState(false);
	const revision = useRef(0);
	async function check(expected: string[] | null = null) {
		const attempt = ++revision.current;
		lock(true);
		ready(null);
		try {
			const result = await exitApi.interruptions(session, expected);
			if (attempt !== revision.current) return;
			if (!Array.isArray(result?.ids)) throw Error();
			set(result);
			fail(false);
			if (!result.ids.length) ready(session);
		} catch {
			if (attempt === revision.current) fail(true);
		} finally {
			if (attempt === revision.current) lock(false);
		}
	}
	useEffect(() => {
		let live = true;
		const off = exitApi.onInterruption(() => {
			if (live) void check();
		});
		void off.then(
			() => {
				if (live) void check();
			},
			() => {
				if (live) fail(true);
			},
		);
		return () => {
			live = false;
			revision.current++;
			void off.then((remove) => remove()).catch(() => undefined);
		};
	}, [session]);
	if (!error && !data?.ids.length) return null;
	return (
		<div className="workbench-scope">
			<section className="mx-3 my-2 rounded-lg bg-muted p-3 text-caption text-ink" role="status">
				{error
					? t("无法核对中断记录，请重试。")
					: data && (
							<>
								<b>
									{t("本会话有未核对的发送记录")} · {data.ids.length}
								</b>
								<p>
									{t("已收到受理回执")} · {data.accepted}
								</p>
								<p>{t("结果未知，请检查历史消息和外部操作。核对后不会自动发送。")}</p>
							</>
						)}
				<button type="button" className="co-btn is-sm mt-2" disabled={busy} onClick={() => void check(error ? null : data?.ids)}>
					{t(error ? "重新核对记录" : "已核对，解除发送限制")}
				</button>
			</section>
		</div>
	);
}
