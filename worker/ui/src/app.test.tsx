// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Toaster } from "@subboost/ui/components/ui/toaster";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildDefaultUserConfig } from "@subboost/core/config/defaults";
import { App } from "./app";
import { ADMIN_TOKEN_STORAGE_KEY } from "./lib/admin-token";
import type { AppState, StatusRecord } from "./lib/types";

/**
 * 守护「保存源之后自动刷新」这条回归：
 * 以前改完源必须回页头手动点一次刷新，节点快照与订阅缓存才会跟上；
 * 现在保存成功就自动跑一轮，失败只提示、不再把用户挡在旧数据上。
 */

const SOURCE: AppState["sources"][number] = {
  id: "s1",
  name: "示例源 A",
  kind: "remote",
  url: "https://example.com/sub?token=<token>",
  enabled: true,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};

const DEFAULT_CONFIG = buildDefaultUserConfig("standard") as unknown as Record<string, unknown>;

const STATE: AppState = {
  // 版本号只是占位：这条用例不断言版本，避免版本升级时跟着红
  app: { name: "SubBoost Lite", version: "0.0.0" },
  sources: [SOURCE],
  subscriptions: [
    {
      id: "sub1",
      name: "默认订阅",
      sourceIds: ["s1"],
      sourceMode: "explicit",
      monitorNodeIds: [],
      config: DEFAULT_CONFIG,
      link: "https://worker.example.com/sub/tokenvalue",
      ageLink: "https://worker.example.com/age/agetokenvalue",
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
    },
  ],
  status: null,
};

/** 第二个源：删源用例需要「删掉一个还剩一个」，否则订阅页面只剩空状态 */
const SECOND_SOURCE: AppState["sources"][number] = {
  id: "s2",
  name: "示例源 B",
  kind: "manual",
  manualText: "ss://demo",
  enabled: true,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};

/** 一条订阅同时挂着两个源：删掉其中一个后，绑定应当只剩另一个 */
const TWO_SOURCE_STATE: AppState = {
  ...STATE,
  sources: [SOURCE, SECOND_SOURCE],
  subscriptions: [{ ...STATE.subscriptions[0], sourceIds: ["s1", "s2"] }],
};

const REFRESHED_STATUS: StatusRecord = {
  lastRunAt: "2026-10-12T00:00:00.000Z",
  lastTrigger: "manual",
  durationMs: 120,
  sources: [{ sourceId: "s1", ok: true, nodeCount: 3 }],
  subscriptions: [{ subscriptionId: "sub1", ok: true, nodeCount: 3 }],
};

type RecordedCall = { method: string; path: string };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** 按路由返回响应；`saveStatus` 用来模拟保存失败 */
/** 按路由返回响应；saveStatus / refreshStatus 用来模拟保存或刷新失败 */
function stubApi(
  options: {
    saveStatus?: number;
    refreshStatus?: number;
    refreshError?: boolean;
    state?: AppState;
  } = {}
) {
  const state = options.state ?? STATE;
  const calls: RecordedCall[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ method, path });

    if (path === "/api/state") return jsonResponse(state);
    if (path === "/api/sources" && method === "PUT") {
      const status = options.saveStatus ?? 200;
      if (status !== 200) return jsonResponse({ error: "源保存失败" }, status);
      const body = JSON.parse(String(init?.body ?? "{}")) as { sources: AppState["sources"] };
      // 与 Worker 一致：保存源时剔掉 explicit 订阅里指向已删除源的绑定，并随响应回传
      const alive = new Set(body.sources.map((source) => source.id));
      const subscriptions = state.subscriptions.map((subscription) =>
        subscription.sourceMode === "explicit"
          ? { ...subscription, sourceIds: subscription.sourceIds.filter((id) => alive.has(id)) }
          : subscription
      );
      return jsonResponse({ sources: body.sources, subscriptions });
    }
    if (path === "/api/refresh" && method === "POST") {
      if (options.refreshError) throw new TypeError("Failed to fetch");
      const status = options.refreshStatus ?? 200;
      if (status !== 200) return jsonResponse({ error: "刷新失败" }, status);
      return jsonResponse({ status: REFRESHED_STATUS });
    }
    const sourceRefresh = /^\/api\/sources\/([^/]+)\/refresh$/.exec(path);
    if (sourceRefresh && method === "POST") {
      const sourceId = decodeURIComponent(sourceRefresh[1]);
      return jsonResponse({
        status: {
          ...REFRESHED_STATUS,
          sources: [{ sourceId, ok: true, nodeCount: 5 }],
          subscriptions: state.status?.subscriptions ?? [],
        },
      });
    }
    const subRefresh = /^\/api\/subscriptions\/([^/]+)\/refresh$/.exec(path);
    if (subRefresh && method === "POST") {
      const subscriptionId = decodeURIComponent(subRefresh[1]);
      return jsonResponse({
        status: {
          ...REFRESHED_STATUS,
          sources: state.status?.sources ?? [],
          subscriptions: [{ subscriptionId, ok: true, nodeCount: 6, filteredCount: 1 }],
        },
      });
    }
    // 保存某条订阅的生成配置
    const subConfigMatch = /^\/api\/subscriptions\/([^/]+)\/config$/.exec(path);
    if (subConfigMatch && method === "PUT") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const current = state.subscriptions.find((item) => item.id === subConfigMatch[1]);
      return jsonResponse({
        subscription: {
          ...current,
          config: body,
        },
      });
    }
    if (subConfigMatch && method === "DELETE") {
      const current = state.subscriptions.find((item) => item.id === subConfigMatch[1]);
      return jsonResponse({
        subscription: {
          ...current,
          config: DEFAULT_CONFIG,
        },
      });
    }
    if (path === "/api/config/preview" && method === "POST") {
      return jsonResponse({
        sourceCount: 0,
        snapshotCount: 0,
        nodeCount: 0,
        proxyGroupCount: 0,
        ruleProviderCount: 0,
        chains: [],
        rules: [],
      });
    }
    return jsonResponse({ error: "not found" }, 404);
  });
  vi.stubGlobal("fetch", fetchImpl);
  return {
    calls,
    refreshes: () => calls.filter((call) => call.method === "POST" && call.path === "/api/refresh"),
  };
}

/** 打开「示例源 A」的编辑弹窗并提交保存 */
async function saveSourceA() {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "编辑 示例源 A" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
  return dialog;
}

/** jsdom 没有 ResizeObserver：Radix Select 的触发器要靠它，不 stub 会在渲染弹窗时抛错 */
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  window.localStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, "test-token");
  window.location.hash = "#/sources";
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.location.hash = "";
});

describe("保存源后自动刷新", () => {
  it("保存成功后自动发起一轮刷新，并把结果写回状态", async () => {
    const api = stubApi();
    await saveSourceA();

    await waitFor(() => expect(api.refreshes()).toHaveLength(1));
    // 刷新结果落到 state.status：源卡片上的节点数随刷新一起更新，不用手动刷新页面
    await waitFor(() => expect(screen.getAllByText("3 个节点").length).toBeGreaterThan(0));
  });

  it("保存失败时不刷新，错误留在弹窗里", async () => {
    const api = stubApi({ saveStatus: 400 });
    const dialog = await saveSourceA();

    expect(await within(dialog).findByRole("alert")).toBeTruthy();
    expect(api.refreshes()).toHaveLength(0);
  });
});

describe("保存源的请求预算", () => {
  it("一次保存只发 PUT /api/sources 与 POST /api/refresh，不再回拉 state 和 dashboard", async () => {
    const api = stubApi();
    await saveSourceA();
    await waitFor(() => expect(api.refreshes()).toHaveLength(1));

    const saveIndex = api.calls.findIndex(
      (call) => call.method === "PUT" && call.path === "/api/sources"
    );
    expect(saveIndex).toBeGreaterThanOrEqual(0);
    expect(api.calls.slice(saveIndex)).toEqual([
      { method: "PUT", path: "/api/sources" },
      { method: "POST", path: "/api/refresh" },
    ]);
    // 初始进入只拉一次 /api/state；保存后不再有任何 /api/dashboard
    expect(api.calls.filter((call) => call.path === "/api/state")).toHaveLength(1);
    expect(api.calls.filter((call) => call.path === "/api/dashboard")).toHaveLength(0);
  });
});

describe("刷新失败的 Promise 处理", () => {
  it("handleRefresh 内部 catch 并提示，不把拒绝漏给全局", async () => {
    const api = stubApi({ refreshStatus: 500 });
    render(
      <>
        <App />
        <Toaster />
      </>
    );
    await screen.findByText("示例源 A");

    fireEvent.click(screen.getByLabelText("立即刷新"));

    await waitFor(() => expect(api.refreshes()).toHaveLength(1));
    expect((await screen.findAllByText("刷新失败")).length).toBeGreaterThan(0);
  });
});

describe("无障碍基线", () => {
  it("提供跳到主内容的 skip link，并把主区域标成可聚焦目标", async () => {
    stubApi();
    render(<App />);
    await screen.findByText("示例源 A");

    const link = screen.getByRole("link", { name: "跳到主内容" });
    expect(link.getAttribute("href")).toBe("#main-content");
    const main = document.querySelector("main");
    expect(main?.id).toBe("main-content");
    expect(main?.getAttribute("tabindex")).toBe("-1");

    // hash 路由里不能真改 #：点击后焦点落在 main，地址栏仍是当前页
    fireEvent.click(link);
    expect(document.activeElement).toBe(main);
    expect(window.location.hash).toBe("#/sources");
  });

  it("桌面导航支持 roving tabIndex 与左右方向键切换", async () => {
    stubApi();
    render(<App />);
    await screen.findByText("示例源 A");

    const nav = screen.getByRole("tablist", { name: "主导航" });
    const active = within(nav).getByRole("tab", { name: /源管理/ });
    expect(active.getAttribute("tabindex")).toBe("0");
    expect(within(nav).getByRole("tab", { name: /仪表板/ }).getAttribute("tabindex")).toBe("-1");

    fireEvent.keyDown(active, { key: "ArrowRight" });
    await waitFor(() => expect(window.location.hash).toBe("#/subscriptions"));
  });
});

/**
 * 回归：删掉源之后管理端只更新了 sources，订阅里的旧 sourceIds 一直留着，
 * 「修改订阅」弹窗就持续提示「该订阅原本还挂着 1 个已被删除的源」，要整页刷新才消失。
 * 现在保存源的响应带回剔除后的订阅，卡片与弹窗立即按现存源显示。
 */
describe("删除源后订阅绑定立即同步", () => {
  it("按保存响应里的订阅更新，修改订阅时不再提示已被删除的源", async () => {
    stubApi({ state: TWO_SOURCE_STATE });
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "删除 示例源 A" }));
    const confirm = await screen.findByRole("dialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(screen.queryByText("示例源 A")).toBeNull());

    // 切到「订阅配置」：不需要刷新页面，绑定已经按保存响应同步更新
    fireEvent.click(screen.getAllByRole("tab", { name: /订阅配置/u })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "更多操作（默认订阅）" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "修改名称与源" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText(/已被删除的源/u)).toBeNull();
    // 仍然存在的源保持勾选，用户看到的绑定与后端一致
    expect(
      within(dialog).getByRole("button", { name: /示例源 B/u }).getAttribute("aria-pressed")
    ).toBe("true");
  });
});

describe("刷新状态页面单独刷新与全部刷新", () => {
  it("支持单独刷新源和订阅，并将页卡右上角按钮命名为全部刷新", async () => {
    window.location.hash = "#/status";
    const api = stubApi({ state: { ...STATE, status: REFRESHED_STATUS } });
    render(
      <>
        <App />
        <Toaster />
      </>
    );

    expect(await screen.findByRole("button", { name: "全部刷新" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "刷新源 示例源 A" }));
    await waitFor(() =>
      expect(api.calls).toContainEqual({ method: "POST", path: "/api/sources/s1/refresh" })
    );
    await waitFor(() => expect(screen.getByText("已获取到 5 个节点")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "刷新订阅 默认订阅" }));
    await waitFor(() =>
      expect(api.calls).toContainEqual({ method: "POST", path: "/api/subscriptions/sub1/refresh" })
    );
    await waitFor(() => expect(screen.getByText("已写入 6 个节点，1 个已过滤")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "全部刷新" }));
    await waitFor(() => expect(api.refreshes()).toHaveLength(1));
  });
});

describe("订阅独立的输出配置", () => {
  it("主导航不再包含独立的「生成配置」Tab，进入订阅输出配置后仍高亮「订阅配置」并支持返回", async () => {
    window.location.hash = "#/subscriptions";
    stubApi();
    render(<App />);
    const nav = await screen.findByRole("tablist", { name: "主导航" });
    expect(within(nav).queryByRole("tab", { name: /生成配置/u })).toBeNull();
    expect(within(nav).getByRole("tab", { name: /订阅配置/u })).toBeTruthy();

    fireEvent.click(await screen.findByRole("button", { name: "编辑 默认订阅 的输出配置" }));

    await waitFor(() => expect(window.location.hash).toBe("#/config/rules/sub1"));
    expect(await screen.findByText("「默认订阅」的输出配置")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "规则" })).toBeTruthy();
    expect(within(nav).getByRole("tab", { name: /订阅配置/u }).getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "返回订阅列表" }));
    await waitFor(() => expect(window.location.hash).toBe("#/subscriptions"));
  });

  it("修改并保存订阅配置时调用 PUT /api/subscriptions/:id/config", async () => {
    window.location.hash = "#/config/rules/sub1";
    const api = stubApi();
    render(<App />);

    const cnIpSwitch = await screen.findByRole("switch", {
      name: "国内 IP 规则跳过 DNS 解析（no-resolve）",
    });
    fireEvent.click(cnIpSwitch);
    fireEvent.click(screen.getAllByRole("button", { name: "保存" })[0]);

    await waitFor(() =>
      expect(api.calls).toContainEqual({ method: "PUT", path: "/api/subscriptions/sub1/config" })
    );
    expect(api.calls.filter((call) => call.path === "/api/config")).toHaveLength(0);
    await waitFor(() => expect(screen.getByText("已保存独立配置")).toBeTruthy());
  });
});
