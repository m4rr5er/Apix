// Session history cache shared by startup prefetch and the detail page.
// Raw history is immutable for an idle session, so switching back is instant;
// sends and live-resume invalidate the entry so a stale snapshot is never shown.
import { bridge, type HistoryEntry } from "../bridge";

const cache = new Map<string, HistoryEntry[]>();
const inflight = new Map<string, Promise<HistoryEntry[]>>();

export function peekSessionHistory(path: string | undefined): HistoryEntry[] | undefined {
  return path ? cache.get(path) : undefined;
}

export function invalidateSessionHistory(path: string | undefined): void {
  if (path) cache.delete(path);
}

export function loadSessionHistory(path: string): Promise<HistoryEntry[]> {
  const hit = cache.get(path);
  if (hit) return Promise.resolve(hit);
  const pending = inflight.get(path);
  if (pending) return pending;
  const job = bridge
    .sessionsReadHistory(path, 2000)
    .then((data) => {
      cache.set(path, data);
      inflight.delete(path);
      return data;
    })
    .catch((error: unknown) => {
      inflight.delete(path);
      throw error;
    });
  inflight.set(path, job);
  return job;
}

/** Warm the cache during the splash tail; failures stay silent (detail page retries). */
export function prefetchSessionHistory(path: string | undefined): Promise<void> {
  if (!path) return Promise.resolve();
  return loadSessionHistory(path).then(
    () => undefined,
    () => undefined,
  );
}
