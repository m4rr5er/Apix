/** One open notebook writer, registered only while its screen is mounted. */
let writer: (() => Promise<boolean>) | undefined;
export function registerNotebookFlush(flush: () => Promise<boolean>) {
	writer = flush;
	return () => {
		if (writer === flush) writer = undefined;
	};
}
export async function flushForQuit(notebookOpen: boolean) {
	const current = writer;
	if (!current) return !notebookOpen;
	return (await current()) && writer === current;
}
