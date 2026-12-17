// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "../lib/types";
import { SubscriptionsPanel } from "./subscriptions-panel";

/**
 * 守护「修改订阅的绑定源时报 400 源不存在」这条回归：
 * 源被删掉后，订阅的 sourceIds 里仍留着它的 id。旧实现把整份 sourceIds 当成勾选态
 * 直接回传，后端校验必然 400，而界面上根本看不到那个 id，用户无从下手。
 */

/** 源已被删除，但订阅里仍保留的残留 id */
const DANGLING_SOURCE_ID = "dangling-source-id";

const STATE: AppState = {
  // 版本号只是占位：这条用例不断言版本，避免版本升级时跟着红
  app: { name: "SubBoost Lite", version: "0.0.0" },
  sources: [
    {
      id: "s1",
      name: "示例源 A",
      kind: "remote",
      url: "https://example.com/sub?token=<token>",
      enabled: true,
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
    },
  ],
  subscriptions: [
    {
      id: "sub1",
      name: "默认订阅",
      sourceIds: ["s1", DANGLING_SOURCE_ID],
      sourceMode: "explicit",
      chainIds: [],
      monitorNodeIds: [],
      customConfigEnabled: false,
      link: "https://worker.example.com/sub/tokenvalue",
      ageLink: "https://worker.example.com/age/agetokenvalue",
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
    },
  ],
  config: {},
  configIsDefault: true,
  status: null,
};

const noopAsync = async () => {};
afterEach(cleanup);

/**
 * jsdom 没有 ResizeObserver：弹窗里的 Radix Switch 通过 use-size 依赖它，
 * 不 stub 的话一打开「修改订阅」就抛 ResizeObserver is not defined。
 */
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
});

afterEach(() => {
  vi.unstubAllGlobals();
});
afterEach(cleanup);

describe("SubscriptionsPanel 修改订阅的绑定源", () => {
  it("只提交现存源，残留的已删除源不再让后端 400", async () => {
    const onUpdate = vi.fn(noopAsync);
    render(
      React.createElement(SubscriptionsPanel, {
        state: STATE,
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
        onUpdate,
      })
    );

    fireEvent.click(screen.getByRole("button", { name: "修改 默认订阅 的源" }));

    // 弹窗要说明这个订阅还挂着已删除的源，而不是让用户面对一串看不见的 id
    expect(await screen.findByText(/1 个已被删除的源/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(onUpdate).toHaveBeenCalledWith("sub1", {
      name: "默认订阅",
      sourceIds: ["s1"],
      sourceMode: "explicit",
      chainIds: [],
    monitorNodeIds: [],
    });
  });

  it("源被全部删除后，已存在的订阅仍然可见可操作（不再显示「请先添加源」空态）", () => {
    render(
      React.createElement(SubscriptionsPanel, {
        state: { ...STATE, sources: [] },
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
        onUpdate: noopAsync,
      })
    );

    expect(screen.getByText("默认订阅")).toBeTruthy();
    expect(screen.queryByText(/请先添加源/)).toBeNull();
    expect(screen.getByRole("button", { name: "修改 默认订阅 的源" })).toBeTruthy();
  });

  it("没有残留源时不存在误导性提示", async () => {
    render(
      React.createElement(SubscriptionsPanel, {
        state: {
          ...STATE,
          subscriptions: [{ ...STATE.subscriptions[0], sourceIds: ["s1"] }],
        },
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
        onUpdate: noopAsync,
      })
    );

    fireEvent.click(screen.getByRole("button", { name: "修改 默认订阅 的源" }));
    expect(await screen.findByRole("button", { name: "保存修改" })).toBeTruthy();
    expect(screen.queryByText(/已被删除的源/)).toBeNull();
  });
});

describe("SubscriptionsPanel 没有可用绑定源", () => {
  it("卡片红字说明只会输出提示节点，并且不显示成「全部启用源」", () => {
    render(
      React.createElement(SubscriptionsPanel, {
        state: {
          ...STATE,
          subscriptions: [{ ...STATE.subscriptions[0], sourceIds: [], sourceMode: "explicit" }],
        },
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
      })
    );

    expect(screen.getByText("未绑定源")).toBeTruthy();
    expect(screen.getByText(/绑定的源已被删除/)).toBeTruthy();
    expect(screen.getByText(/当前订阅暂无绑定源/)).toBeTruthy();
    expect(screen.queryByText("全部启用源")).toBeNull();
  });

  it("关掉「聚合全部启用源」后保存，提交的是 explicit 的空绑定而不是 all", async () => {
    const onUpdate = vi.fn(noopAsync);
    render(
      React.createElement(SubscriptionsPanel, {
        state: {
          ...STATE,
          subscriptions: [{ ...STATE.subscriptions[0], sourceIds: [], sourceMode: "all" }],
        },
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
        onUpdate,
      })
    );

    fireEvent.click(screen.getByRole("button", { name: "修改 默认订阅 的源" }));
    fireEvent.click(await screen.findByRole("switch", { name: /聚合全部启用源/ }));
    // 一个源都没勾：必须明说只会剩一个提示节点，而不是悄悄回到全部启用源
    expect(await screen.findByText(/没有勾选任何源/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(onUpdate).toHaveBeenCalledWith("sub1", {
      name: "默认订阅",
      sourceIds: [],
      sourceMode: "explicit",
      chainIds: [],
    monitorNodeIds: [],
    });
  });
});

describe("SubscriptionsPanel 订阅自己的生成配置", () => {
  const DEFAULT_CHAINS = [{ id: "c-default", name: "默认链", enabled: true }];
  const CUSTOM_CONFIG = {
    proxyChains: [{ id: "c-custom", name: "自定义链", enabled: true }],
  };

  function customSubscription() {
    return {
      ...STATE.subscriptions[0],
      customConfigEnabled: true,
      customConfig: CUSTOM_CONFIG,
      chainIds: ["c-custom"],
    };
  }

  it("卡片只给用了自定义配置的订阅打标记，配置按钮上报这条订阅", () => {
    const onEditConfig = vi.fn();
    render(
      React.createElement(SubscriptionsPanel, {
        state: { ...STATE, subscriptions: [{ ...customSubscription(), id: "own", name: "自己的配置" }, STATE.subscriptions[0]] },
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
        onEditConfig,
      })
    );

    expect(screen.getAllByText("自定义配置")).toHaveLength(1);
    // 链名取自订阅自己生效的配置：默认配置里没有这条链，不能显示成「已删除的链」
    expect(screen.getByText("自定义链")).toBeTruthy();
    expect(screen.queryByText("已删除的链")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "编辑 自己的配置 的生成配置" }));
    expect(onEditConfig).toHaveBeenCalledWith("own");
  });

  it("修改弹窗里打开自定义生成配置并保存，只在开关变化时提交开关", async () => {
    const onUpdate = vi.fn(noopAsync);
    render(
      React.createElement(SubscriptionsPanel, {
        state: STATE,
        chains: DEFAULT_CHAINS,
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
        onUpdate,
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "修改 默认订阅 的源" }));
    fireEvent.click(await screen.findByRole("switch", { name: /自定义生成配置/ }));
    // 打开后告诉用户去哪里改这条订阅自己的配置
    expect(await screen.findByText(/点这条订阅卡片上的配置按钮/u)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(onUpdate).toHaveBeenCalledWith("sub1", {
      name: "默认订阅",
      sourceIds: ["s1"],
      sourceMode: "explicit",
      chainIds: [],
      monitorNodeIds: [],
      customConfigEnabled: true,
    });
  });

  it("开了自定义配置的订阅，弹窗里的链取它自己配置里的；关掉后换回默认配置的链并说明丢失", async () => {
    const onUpdate = vi.fn(noopAsync);
    render(
      React.createElement(SubscriptionsPanel, {
        state: { ...STATE, subscriptions: [customSubscription()] },
        chains: DEFAULT_CHAINS,
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
        onUpdate,
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "修改 默认订阅 的源" }));
    const dialog = await screen.findByRole("dialog");

    // 后端按订阅生效的配置校验链：把默认配置里的链放进来反而会被 400
    const customChain = await within(dialog).findByText("自定义链");
    expect(within(dialog).queryByText("默认链")).toBeNull();
    expect(customChain.closest("button")?.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(within(dialog).getByRole("switch", { name: /自定义生成配置/ }));
    await within(dialog).findByText("默认链");
    expect(within(dialog).queryByText("自定义链")).toBeNull();
    expect(within(dialog).getByText(/关掉后改用的默认配置里没有这些已勾选的链/u)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    // 默认配置里没有的链不再提交，否则保存会被「链不存在」拒绝
    expect(onUpdate).toHaveBeenCalledWith("sub1", {
      name: "默认订阅",
      sourceIds: ["s1"],
      sourceMode: "explicit",
      chainIds: [],
      monitorNodeIds: [],
      customConfigEnabled: false,
    });
  });
});

describe("SubscriptionsPanel 首屏不加载分享弹窗", () => {
  it("分享与 age 弹窗只在点开时才挂载", async () => {
    render(
      React.createElement(SubscriptionsPanel, {
        state: STATE,
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
      })
    );

    expect(screen.queryAllByRole("dialog")).toHaveLength(0);
    expect(document.querySelector("canvas")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "分享 默认订阅 二维码" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(await screen.findByText(/链接等同于访问凭据/)).toBeTruthy();
  });

  it("age 弹窗同样按需加载", async () => {
    render(
      React.createElement(SubscriptionsPanel, {
        state: STATE,
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
      })
    );

    expect(screen.queryByText("age 加密订阅")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "默认订阅 的 age 加密订阅" }));
    expect(await screen.findByText("age 加密订阅")).toBeTruthy();
  });

  it("分享 / age 弹窗保持动态 import，分包规则保留二维码独立 chunk", () => {
    const panelSource = readFileSync(join(__dirname, "subscriptions-panel.tsx"), "utf8");
    for (const mod of ["subscription-share-dialog", "subscription-age-dialog"]) {
      expect(panelSource).not.toContain(`from "./${mod}"`);
      expect(panelSource).toContain(`import("./${mod}")`);
    }

    const viteConfig = readFileSync(join(__dirname, "..", "..", "vite.config.ts"), "utf8");
    expect(viteConfig).toContain("codeSplitting");
    for (const group of ["react", "radix", "qrcode"]) {
      expect(viteConfig).toContain(`name: "${group}"`);
    }
  });
});
