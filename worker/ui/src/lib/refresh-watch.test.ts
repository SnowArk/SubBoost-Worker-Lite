import { describe, expect, it, vi } from "vitest";
import {
  REFRESH_POLL_INTERVAL_MS,
  REFRESH_POLL_MAX_MS,
  watchRefreshCompletion,
} from "./refresh-watch";
import type { AppState } from "./types";

function makeState(overrides: Partial<AppState> = {}): AppState {
  return {
    app: { name: "SubBoost Lite", version: "0.0.0" },
    sources: [],
    subscriptions: [],
    config: {},
    configIsDefault: true,
    status: null,
    ...overrides,
  };
}

function makeClock(start = 1_000) {
  let current = start;
  return {
    now: () => current,
    sleep: async (ms: number) => {
      current += ms;
    },
  };
}

describe("watchRefreshCompletion", () => {
  it("首次轮询就不在刷新中时一次返回", async () => {
    const clock = makeClock();
    const poll = vi.fn(async () => makeState({ refreshInProgress: false }));
    const onState = vi.fn();

    const result = await watchRefreshCompletion({
      poll,
      isRunning: (state) => state.refreshInProgress === true,
      onState,
      sleep: clock.sleep,
      now: clock.now,
    });

    expect(result.timedOut).toBe(false);
    expect(result.polls).toBe(1);
    expect(result.state?.refreshInProgress).toBe(false);
    expect(poll).toHaveBeenCalledTimes(1);
    expect(onState).toHaveBeenCalledTimes(1);
  });

  it("第 3 次轮询转为结束时返回最新状态", async () => {
    const clock = makeClock();
    let calls = 0;
    const poll = vi.fn(async () => {
      calls += 1;
      return makeState({ refreshInProgress: calls < 3 });
    });
    const onState = vi.fn();

    const result = await watchRefreshCompletion({
      poll,
      isRunning: (state) => state.refreshInProgress === true,
      onState,
      intervalMs: 3_000,
      maxWaitMs: 60_000,
      sleep: clock.sleep,
      now: clock.now,
    });

    expect(result.timedOut).toBe(false);
    expect(result.polls).toBe(3);
    expect(poll).toHaveBeenCalledTimes(3);
    expect(onState).toHaveBeenCalledTimes(3);
    expect(onState.mock.calls.at(-1)?.[0]).toMatchObject({ refreshInProgress: false });
  });

  it("poll 持续抛错到达上限后返回 timedOut", async () => {
    const clock = makeClock();
    const poll = vi.fn(async () => {
      throw new Error("Failed to fetch");
    });

    const result = await watchRefreshCompletion({
      poll,
      isRunning: () => true,
      intervalMs: 1_000,
      maxWaitMs: 5_000,
      sleep: clock.sleep,
      now: clock.now,
    });

    expect(result.timedOut).toBe(true);
    expect(result.state).toBeNull();
    expect(result.polls).toBeGreaterThan(1);
  });

  it("poll 中途失败后仍保留最后一次成功状态", async () => {
    const clock = makeClock();
    let calls = 0;
    const poll = vi.fn(async () => {
      calls += 1;
      if (calls === 2) throw new Error("timeout");
      return makeState({ refreshInProgress: calls < 3 });
    });

    const result = await watchRefreshCompletion({
      poll,
      isRunning: (state) => state.refreshInProgress === true,
      intervalMs: 1_000,
      maxWaitMs: 60_000,
      sleep: clock.sleep,
      now: clock.now,
    });

    expect(result.timedOut).toBe(false);
    expect(result.polls).toBe(3);
    expect(result.state?.refreshInProgress).toBe(false);
  });

  it("默认轮询间隔与上限与契约一致", () => {
    expect(REFRESH_POLL_INTERVAL_MS).toBe(3_000);
    expect(REFRESH_POLL_MAX_MS).toBe(10 * 60 * 1000);
  });
});
