// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialogHost } from "@subboost/ui/components/ui/confirm-dialog";
import type { AppState, ParseNodesResponse, SourceInput, SourceNodesResponse } from "../lib/types";
import { SourcesPanel } from "./sources-panel";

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

function buildState(): AppState {
  return {
    app: { name: "SubBoost Lite", version: "0.0.0" },
    sources: [
      {
        id: "s1",
        name: "主机场",
        kind: "remote",
        url: "https://example.com/sub?token=<token>",
        enabled: true,
        refreshEnabled: false,
        createdAt: "2026-10-01T00:00:00.000Z",
        updatedAt: "2026-10-01T00:00:00.000Z",
      },
      {
        id: "s2",
        name: "备份机场",
        kind: "remote",
        url: "https://example.org/sub?token=<token>",
        enabled: false,
        refreshEnabled: true,
        createdAt: "2026-10-01T00:00:00.000Z",
        updatedAt: "2026-10-01T00:00:00.000Z",
      },
    ],
    subscriptions: [],
    config: {},
    configIsDefault: true,
    status: null,
  };
}

const noopParse = async (): Promise<ParseNodesResponse> => ({
  nodes: [],
  totalParsed: 0,
  totalFailed: 0,
  errors: [],
});

const noopLoad = async (sourceId: string): Promise<SourceNodesResponse> => ({
  source: { id: sourceId, name: "主机场", kind: "remote", enabled: true, refreshEnabled: false, nodeRenames: {} },
  fetchedAt: null,
  nodeCount: 0,
  renamedCount: 0,
  nodes: [],
  parseErrors: [],
});

describe("SourcesPanel 刷新与订阅双开关", () => {
  it("displays separate refresh and subscription badges on source cards", () => {
    render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ConfirmDialogHost),
        React.createElement(SourcesPanel, {
          state: buildState(),
          onSave: async () => {},
          onReorder: async () => {},
          onParseNodes: noopParse,
          onLoadNodes: noopLoad,
        })
      )
    );

    expect(screen.getAllByText("跳过刷新").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("参与订阅").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("参与刷新").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("不进订阅").length).toBeGreaterThanOrEqual(1);
  });

  it("allows toggling refreshEnabled and enabled independently in edit dialog", async () => {
    const onSave = vi.fn(async (_sources: SourceInput[]) => {});
    render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ConfirmDialogHost),
        React.createElement(SourcesPanel, {
          state: buildState(),
          onSave,
          onReorder: async () => {},
          onParseNodes: noopParse,
          onLoadNodes: noopLoad,
        })
      )
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑 主机场" }));

    const refreshSwitch = await screen.findByRole("switch", { name: "参与刷新" });
    const subSwitch = screen.getByRole("switch", { name: "参与订阅" });
    expect(refreshSwitch.getAttribute("aria-checked")).toBe("false");
    expect(subSwitch.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(refreshSwitch);
    fireEvent.click(subSwitch);

    expect(refreshSwitch.getAttribute("aria-checked")).toBe("true");
    expect(subSwitch.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    const saved = onSave.mock.calls[0][0];
    expect(saved[0]).toMatchObject({
      id: "s1",
      refreshEnabled: true,
      enabled: false,
    });
  });

  it("configures FlowerCloud auto-activation from full package URL and preserves existing password when omitted", async () => {
    const onSave = vi.fn(async (_sources: SourceInput[]) => {});
    render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ConfirmDialogHost),
        React.createElement(SourcesPanel, {
          state: buildState(),
          onSave,
          onReorder: async () => {},
          onParseNodes: noopParse,
          onLoadNodes: noopLoad,
        })
      )
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑 主机场" }));
    const activateSwitch = await screen.findByRole("switch", { name: "刷新前自动激活（FlowerCloud）" });
    fireEvent.click(activateSwitch);

    fireEvent.change(screen.getByPlaceholderText(/clientarea\.php/), {
      target: { value: "https://panel.example.com/clientarea.php?action=productdetails&id=123456" },
    });
    expect(screen.getByText("已识别面板：https://panel.example.com · 服务 ID：123456")).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("name@example.com"), {
      target: { value: "user@example.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("输入花云登录密码"), {
      target: { value: "localtest-password" },
    });

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    expect(onSave.mock.calls[0][0][0].activation).toEqual({
      enabled: true,
      productUrl: "https://panel.example.com/clientarea.php?action=productdetails&id=123456",
      username: "user@example.com",
      password: "localtest-password",
    });
  });

  it("saves FlareSolverr endpoint with activation and rejects non-http endpoint values", async () => {
    const onSave = vi.fn(async (_sources: SourceInput[]) => {});
    render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ConfirmDialogHost),
        React.createElement(SourcesPanel, {
          state: buildState(),
          onSave,
          onReorder: async () => {},
          onParseNodes: noopParse,
          onLoadNodes: noopLoad,
        })
      )
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑 主机场" }));
    const activateSwitch = await screen.findByRole("switch", { name: "刷新前自动激活（FlowerCloud）" });
    fireEvent.click(activateSwitch);

    fireEvent.change(screen.getByPlaceholderText(/clientarea\.php/), {
      target: { value: "https://panel.example.com/clientarea.php?action=productdetails&id=123456" },
    });
    fireEvent.change(screen.getByPlaceholderText("name@example.com"), {
      target: { value: "user@example.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("输入花云登录密码"), {
      target: { value: "localtest-password" },
    });
    fireEvent.change(screen.getByPlaceholderText("https://flaresolverr.example.com/v1"), {
      target: { value: "ftp://flaresolverr.example.com/v1" },
    });

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("FlareSolverr 地址仅支持 http 或 https 协议")).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText("https://flaresolverr.example.com/v1"), {
      target: { value: "https://flaresolverr.example.com/v1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    expect(onSave.mock.calls[0][0][0].activation).toMatchObject({
      enabled: true,
      flaresolverrUrl: "https://flaresolverr.example.com/v1",
    });
  });
});
