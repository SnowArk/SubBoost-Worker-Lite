// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialogHost } from "@subboost/ui/components/ui/confirm-dialog";
import type { AppState } from "../lib/types";
import { ConfigPanel } from "./config-panel";
import { SubscriptionsPanel } from "./subscriptions-panel";

const DANGLING_SOURCE_ID = "dangling-source-id";

const STATE: AppState = {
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
      monitorNodeIds: [],
      config: {},
      link: "https://worker.example.com/sub/tokenvalue",
      ageLink: "https://worker.example.com/age/agetokenvalue",
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
    },
  ],
  status: null,
};

const noopAsync = async () => {};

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
  cleanup();
});

describe("订阅工作台「绑定源」分区：剔除已删除源与空绑定保护", () => {
  it("只提交现存源，残留的已删除源不再让后端 400", async () => {
    const onUpdateSubscription = vi.fn(noopAsync);
    render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ConfigPanel, {
          state: STATE,
          section: "sources",
          subscriptionId: "sub1",
          onSectionChange: () => {},
          onUpdateSubscription,
          onSaveSubscription: noopAsync,
          onResetSubscription: noopAsync,
        }),
        React.createElement(ConfirmDialogHost)
      )
    );

    expect(await screen.findByText(/1 个已被删除的源/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/订阅名称/), { target: { value: "默认订阅-更新" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));

    await waitFor(() => expect(onUpdateSubscription).toHaveBeenCalledTimes(1));
    expect(onUpdateSubscription).toHaveBeenCalledWith("sub1", {
      name: "默认订阅-更新",
      sourceIds: ["s1"],
      sourceMode: "explicit",
      monitorNodeIds: [],
    });
  });

  it("关掉「聚合全部启用源」后保存，提交的是 explicit 的空绑定而不是 all", async () => {
    const onUpdateSubscription = vi.fn(noopAsync);
    render(
      React.createElement(ConfigPanel, {
        state: {
          ...STATE,
          subscriptions: [{ ...STATE.subscriptions[0], sourceIds: [], sourceMode: "all" }],
        },
        section: "sources",
        subscriptionId: "sub1",
        onSectionChange: () => {},
        onUpdateSubscription,
        onSaveSubscription: noopAsync,
        onResetSubscription: noopAsync,
      })
    );

    fireEvent.click(screen.getByRole("switch", { name: /聚合全部启用源/ }));
    expect(screen.getByText(/没有勾选任何源/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));

    await waitFor(() => expect(onUpdateSubscription).toHaveBeenCalledTimes(1));
    expect(onUpdateSubscription).toHaveBeenCalledWith("sub1", {
      name: "默认订阅",
      sourceIds: [],
      sourceMode: "explicit",
      monitorNodeIds: [],
    });
  });
});

describe("SubscriptionsPanel 列表与空态", () => {
  it("源被全部删除后，已存在的订阅仍然可见可操作", () => {
    render(
      React.createElement(SubscriptionsPanel, {
        state: { ...STATE, sources: [] },
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
        onEditConfig: () => {},
      })
    );

    expect(screen.getByText("默认订阅")).toBeTruthy();
    expect(screen.queryByText(/请先添加数据源/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "更多操作（默认订阅）" }));
    expect(screen.getByRole("menuitem", { name: "修改名称与绑定源" })).toBeTruthy();
  });

  it("卡片红字说明只会输出提示节点，并且提供直达绑定源的入口", () => {
    const onEditConfig = vi.fn();
    render(
      React.createElement(SubscriptionsPanel, {
        state: {
          ...STATE,
          subscriptions: [{ ...STATE.subscriptions[0], sourceIds: [], sourceMode: "explicit" }],
        },
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
        onEditConfig,
      })
    );

    expect(screen.getByText("未绑定源")).toBeTruthy();
    expect(screen.getByText(/绑定的源已被删除/)).toBeTruthy();
    expect(screen.getByText(/当前订阅暂无绑定源/)).toBeTruthy();
    expect(screen.queryByText("全部启用源")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "前往绑定源" }));
    expect(onEditConfig).toHaveBeenCalledWith("sub1", "sources");
  });

  it("卡片上的配置按钮上报对应订阅 id，更多菜单支持 Escape 关闭", () => {
    const onEditConfig = vi.fn();
    render(
      React.createElement(SubscriptionsPanel, {
        state: {
          ...STATE,
          subscriptions: [{ ...STATE.subscriptions[0], id: "own", name: "自己的配置" }, STATE.subscriptions[0]],
        },
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
        onEditConfig,
      })
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑 自己的配置 的输出配置" }));
    expect(onEditConfig).toHaveBeenCalledWith("own");

    const trigger = screen.getByRole("button", { name: "更多操作（默认订阅）" });
    fireEvent.click(trigger);
    expect(screen.getByRole("menuitem", { name: "修改名称与绑定源" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "轮换 Token" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "删除订阅" })).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe("SubscriptionsPanel 首屏不加载分享弹窗", () => {
  it("统一分享弹窗只在点开时才挂载", async () => {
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
    expect(await screen.findByRole("dialog", {}, { timeout: 5000 })).toBeTruthy();
    expect(await screen.findByText(/链接等同于访问凭据/)).toBeTruthy();
  });

  it("分享弹窗保持动态 import，分包规则保留二维码独立 chunk", () => {
    const panelSource = readFileSync(join(__dirname, "subscriptions-panel.tsx"), "utf8");
    expect(panelSource).not.toContain('from "./subscription-share-dialog"');
    expect(panelSource).toContain('import("./subscription-share-dialog")');

    const viteConfig = readFileSync(join(__dirname, "..", "..", "vite.config.ts"), "utf8");
    expect(viteConfig).toContain("codeSplitting");
    for (const group of ["react", "radix", "qrcode"]) {
      expect(viteConfig).toContain(`name: "${group}"`);
    }
  });
});
