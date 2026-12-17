import type { AppState } from "./types";

export const REFRESH_POLL_INTERVAL_MS = 3_000;
export const REFRESH_POLL_MAX_MS = 10 * 60 * 1000;

export type RefreshWatchResult = {
  state: AppState | null;
  timedOut: boolean;
  polls: number;
};

export type RefreshWatchOptions = {
  poll: () => Promise<AppState>;
  isRunning: (state: AppState) => boolean;
  onState?: (state: AppState) => void;
  intervalMs?: number;
  maxWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const defaultSleep = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** 轮询 /api/state 等待后台刷新完成，单次失败不终止以便容忍瞬时网络抖动。 */
export async function watchRefreshCompletion(
  options: RefreshWatchOptions
): Promise<RefreshWatchResult> {
  const intervalMs = options.intervalMs ?? REFRESH_POLL_INTERVAL_MS;
  const maxWaitMs = options.maxWaitMs ?? REFRESH_POLL_MAX_MS;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const startedAt = now();

  let state: AppState | null = null;
  let polls = 0;

  const attempt = async (): Promise<boolean> => {
    polls += 1;
    try {
      const next = await options.poll();
      state = next;
      options.onState?.(next);
      return !options.isRunning(next);
    } catch {
      return false;
    }
  };

  if (await attempt()) return { state, timedOut: false, polls };

  while (now() - startedAt < maxWaitMs) {
    await sleep(intervalMs);
    if (now() - startedAt >= maxWaitMs) break;
    if (await attempt()) return { state, timedOut: false, polls };
  }

  return { state, timedOut: true, polls };
}
