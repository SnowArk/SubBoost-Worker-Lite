// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialogHost } from "@subboost/ui/components/ui/confirm-dialog";
import type { AppState, FlowerCloudActivationDto, ParseNodesResponse, SourceInput, SourceNodesResponse } from "../lib/types";
import { SourcesPanel } from "./sources-panel";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  // Radix Select 打开下拉时会把选中项滚进可视区，jsdom 没有实现这个方法
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

const PRODUCT_URL = "https://panel.example.com/clientarea.php?action=productdetails&id=123456";

function buildState(activation?: FlowerCloudActivationDto): AppState {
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
        ...(activation ? { activation } : {}),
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
  it("only displays non-default off-state badges on source cards", () => {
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
    expect(screen.getAllByText("不进订阅").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("参与订阅")).toBeNull();
    expect(screen.queryByText("参与刷新")).toBeNull();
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

    // 默认不使用认证处理服务，地址输入框要选了具体服务才出现
    expect(screen.queryByPlaceholderText("https://flaresolverr.example.com/v1")).toBeNull();
    fireEvent.click(screen.getByRole("combobox", { name: "Cloudflare 人机认证处理" }));
    fireEvent.click(await screen.findByRole("option", { name: "FlareSolverr" }));

    fireEvent.change(await screen.findByPlaceholderText("https://flaresolverr.example.com/v1"), {
      target: { value: "ftp://flaresolverr.example.com/v1" },
    });
    fireEvent.change(screen.getByPlaceholderText(/clientarea\.php/), {
      target: { value: PRODUCT_URL },
    });
    fireEvent.change(screen.getByPlaceholderText("name@example.com"), {
      target: { value: "user@example.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("输入花云登录密码"), {
      target: { value: "localtest-password" },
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

  it("switches the challenge solver to Byparr and submits only the Byparr address", async () => {
    const onSave = vi.fn(async (_sources: SourceInput[]) => {});
    render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ConfirmDialogHost),
        React.createElement(SourcesPanel, {
          state: buildState({
            enabled: true,
            productUrl: PRODUCT_URL,
            username: "user@example.com",
            flaresolverrUrl: "https://flaresolverr.example.com/v1",
            hasPassword: true,
          }),
          onSave,
          onReorder: async () => {},
          onParseNodes: noopParse,
          onLoadNodes: noopLoad,
        })
      )
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑 主机场" }));
    const solverSelect = await screen.findByRole("combobox", { name: "Cloudflare 人机认证处理" });
    expect(solverSelect.textContent).toContain("FlareSolverr");
    expect((await screen.findByPlaceholderText("https://flaresolverr.example.com/v1") as HTMLInputElement).value).toBe(
      "https://flaresolverr.example.com/v1"
    );

    fireEvent.click(solverSelect);
    fireEvent.click(await screen.findByRole("option", { name: "Byparr" }));

    expect(screen.queryByPlaceholderText("https://flaresolverr.example.com/v1")).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("https://byparr.example.com/v1"), {
      target: { value: "https://byparr.example.com/v1" },
    });

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    expect(onSave.mock.calls[0][0][0].activation).toEqual({
      enabled: true,
      productUrl: PRODUCT_URL,
      username: "user@example.com",
      byparrUrl: "https://byparr.example.com/v1",
    });
  });

  it("switches the challenge solver to flowercloud-fetcher and submits only its address", async () => {
    const onSave = vi.fn(async (_sources: SourceInput[]) => {});
    render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ConfirmDialogHost),
        React.createElement(SourcesPanel, {
          state: buildState({
            enabled: true,
            productUrl: PRODUCT_URL,
            username: "user@example.com",
            byparrUrl: "https://byparr.example.com/v1",
            hasPassword: true,
          }),
          onSave,
          onReorder: async () => {},
          onParseNodes: noopParse,
          onLoadNodes: noopLoad,
        })
      )
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑 主机场" }));
    const solverSelect = await screen.findByRole("combobox", { name: "Cloudflare 人机认证处理" });
    expect(solverSelect.textContent).toContain("Byparr");

    fireEvent.click(solverSelect);
    fireEvent.click(await screen.findByRole("option", { name: "flowercloud-fetcher" }));

    const placeholder = "https://flowercloud-fetcher.example.com/flowercloud/activate";
    expect(screen.queryByPlaceholderText("https://byparr.example.com/v1")).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value: placeholder } });

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    expect(onSave.mock.calls[0][0][0].activation).toEqual({
      enabled: true,
      productUrl: PRODUCT_URL,
      username: "user@example.com",
      fetcherUrl: placeholder,
    });
  });

  it("restores the saved flowercloud-fetcher choice when editing", async () => {
    render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ConfirmDialogHost),
        React.createElement(SourcesPanel, {
          state: buildState({
            enabled: true,
            productUrl: PRODUCT_URL,
            username: "user@example.com",
            fetcherUrl: "https://flowercloud-fetcher.example.com/flowercloud/activate",
            hasPassword: true,
          }),
          onSave: async () => {},
          onReorder: async () => {},
          onParseNodes: noopParse,
          onLoadNodes: noopLoad,
        })
      )
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑 主机场" }));

    const field = await screen.findByPlaceholderText("https://flowercloud-fetcher.example.com/flowercloud/activate");
    expect((field as HTMLInputElement).value).toBe("https://flowercloud-fetcher.example.com/flowercloud/activate");
    expect(screen.getByRole("combobox", { name: "Cloudflare 人机认证处理" }).textContent).toContain(
      "flowercloud-fetcher"
    );
  });

  it("drops the saved Byparr address when switched back to direct connection", async () => {
    const onSave = vi.fn(async (_sources: SourceInput[]) => {});
    render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ConfirmDialogHost),
        React.createElement(SourcesPanel, {
          state: buildState({
            enabled: true,
            productUrl: PRODUCT_URL,
            username: "user@example.com",
            byparrUrl: "https://byparr.example.com/v1",
            hasPassword: true,
          }),
          onSave,
          onReorder: async () => {},
          onParseNodes: noopParse,
          onLoadNodes: noopLoad,
        })
      )
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑 主机场" }));
    expect((await screen.findByPlaceholderText("https://byparr.example.com/v1") as HTMLInputElement).value).toBe(
      "https://byparr.example.com/v1"
    );

    fireEvent.click(screen.getByRole("combobox", { name: "Cloudflare 人机认证处理" }));
    fireEvent.click(await screen.findByRole("option", { name: "不使用（Worker 直连）" }));
    expect(screen.queryByPlaceholderText("https://byparr.example.com/v1")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    expect(onSave.mock.calls[0][0][0].activation).toEqual({
      enabled: true,
      productUrl: PRODUCT_URL,
      username: "user@example.com",
    });
  });

  it("rejects a non-http Byparr address before saving", async () => {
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
    fireEvent.click(await screen.findByRole("switch", { name: "刷新前自动激活（FlowerCloud）" }));
    fireEvent.change(screen.getByPlaceholderText(/clientarea\.php/), { target: { value: PRODUCT_URL } });
    fireEvent.change(screen.getByPlaceholderText("name@example.com"), { target: { value: "user@example.com" } });
    fireEvent.change(screen.getByPlaceholderText("输入花云登录密码"), { target: { value: "localtest-password" } });

    fireEvent.click(screen.getByRole("combobox", { name: "Cloudflare 人机认证处理" }));
    fireEvent.click(await screen.findByRole("option", { name: "Byparr" }));
    fireEvent.change(await screen.findByPlaceholderText("https://byparr.example.com/v1"), {
      target: { value: "ftp://byparr.example.com/v1" },
    });

    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByText("Byparr 地址仅支持 http 或 https 协议")).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });
});
