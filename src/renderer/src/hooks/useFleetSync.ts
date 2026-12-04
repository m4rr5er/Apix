import { useEffect } from "react";
import { useSetAtom } from "jotai";
import { refreshFleetAtom, refreshFleetTaskAtom } from "../atoms/fleet-atoms";
import { desktopApi } from "../desktopApi";

/**
 * 全局同步 Fleet 台账：挂载在 AppBootstrap 顶层。
 * 初始全量拉取 + fleetChanged 按 taskId 粒度增量刷新（对齐 useAutomationSync）。
 */
export function useFleetSync(): void {
	const refreshAll = useSetAtom(refreshFleetAtom);
	const refreshTask = useSetAtom(refreshFleetTaskAtom);

	useEffect(() => {
		void refreshAll();
		const unsubscribe = desktopApi.fleet.onChanged((event) => {
			if (event?.taskId) void refreshTask(event.taskId);
			else void refreshAll();
		});
		return unsubscribe;
	}, [refreshAll, refreshTask]);
}
