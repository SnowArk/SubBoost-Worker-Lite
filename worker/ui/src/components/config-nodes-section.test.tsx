// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialogHost } from "@subboost/ui/components/ui/confirm-dialog";
import type { CanvasNodeSummary, SubscriptionDto, SubscriptionNodesResponse } from "../lib/types";
import { AUTO_FILL_STORAGE_KEY, canvasNodeId } from "../lib/node-order-editor";
import { ConfigNodesSection } from "./config-nodes-section";

/**
 * 「节点排序」画布的交互测试：选订阅（单选）、加载节点、写回 nodeOrder 都活在事件里，
 * 静态渲染跑不到，这里用 jsdom 真跑一遍。
 */

const SUBSCRIPTIONS: SubscriptionDto[] = [
  { id: "sub-1", name: "订阅一", sourceIds: ["s1"], sourceMode: "explicit", chainIds: [], monitorNodeIds: [], customConfigEnabled: false, link: "", ageLink: "", createdAt: "", updatedAt: "" },
  { id: "sub-2", name: "订阅二", sourceIds: ["s2"], sourceMode: "explicit", chainIds: [], monitorNodeIds: [], customConfigEnabled: false, link: "", ageLink: "", createdAt: "", updatedAt: "" },
];

const KEY_A = "a".repeat(16);
const KEY_B = "b".repeat(16);
const KEY_C = "c".repeat(16);
/** 监控信息节点共用的内容指纹：节点体都是 direct，三台服务器指纹一模一样 */
const INFO_KEY = "d".repeat(16);

const SELECTION_STORAGE_KEY = "subboost-node-grid-subscriptions";

function canvasNode(key: string, name: string, sourceId: string, sourceName: string): CanvasNodeSummary {
  return { key, name, originName: name, type: "ss", renamed: false, sourceId, sourceName };
}

function response(subscriptionId: string, nodes: CanvasNodeSummary[]): SubscriptionNodesResponse {
  return {
    subscription: { id: subscriptionId, name: subscriptionId },
    nodeCount: nodes.length,
    truncated: false,
    sources: [
      { id: `s-${subscriptionId}`, name: `源 ${subscriptionId}`, nodeCount: nodes.length, missingSnapshot: false },
    ],
    nodes,
  };
}

const SUB_ONE_NODES = [
  canvasNode(KEY_A, "香港 01", "s1", "示例源 A"),
  canvasNode(KEY_B, "日本 01", "s1", "示例源 A"),
];
const SUB_TWO_NODES = [canvasNode(KEY_C, "美国 01", "s2", "示例源 B")];

type Loader = (id: string, opts?: { order?: "saved" | "source" }) => Promise<SubscriptionNodesResponse>;

function renderSection(options: {
  config?: Record<string, unknown>;
  load?: Loader;
  onChange?: (next: Record<string, unknown>) => void;
}) {
  const load = options.load ?? (async (id: string) => response(id, SUB_ONE_NODES));
  const onChange = options.onChange ?? vi.fn();
  return render(
    <>
      <ConfigNodesSection
        config={options.config ?? {}}
        subscriptions={SUBSCRIPTIONS}
        onLoadSubscriptionNodes={load}
        onChange={onChange}
      />
      <ConfirmDialogHost />
    </>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  // jsdom 没有 matchMedia：给个宽屏结果，让列数逻辑走「用预设」那条分支
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("节点排序画布", () => {
  it("默认选中第一条订阅并铺出它的节点卡片", async () => {
    const load = vi.fn(async (id: string) => response(id, SUB_ONE_NODES));
    renderSection({ load });

    await screen.findByText("香港 01");
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0][0]).toBe("sub-1");
    expect(screen.getByRole("tab", { name: "订阅一" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("日本 01")).toBeTruthy();
    expect(screen.getByText("已加载 2 个节点")).toBeTruthy();

    // 卡片序号就是输出顺序
    const items = screen.getAllByRole("listitem").map((item) => item.textContent ?? "");

    // 整卡拖拽：卡片自己就是拖拽把手，不再渲染独立手柄
    expect(screen.queryByRole("button", { name: /拖动排序/ })).toBeNull();
    expect(
      within(screen.getAllByRole("listitem")[0]).getByRole("button", { name: /香港 01/ })
    ).toBeTruthy();
    expect(items[0].startsWith("香港 011")).toBe(true);
    expect(items[1].startsWith("日本 012")).toBe(true);
  });

  it("编辑某条订阅自己的配置时画布固定为它：没有订阅可选，也不改写默认配置那边的记忆", async () => {
    window.localStorage.setItem(SELECTION_STORAGE_KEY, "sub-2");
    const load = vi.fn(async (id: string) => response(id, SUB_ONE_NODES));
    render(
      <>
        <ConfigNodesSection
          config={{}}
          subscriptions={[SUBSCRIPTIONS[0]]}
          fixedSubscriptionId="sub-1"
          onLoadSubscriptionNodes={load}
          onChange={vi.fn()}
        />
        <ConfirmDialogHost />
      </>
    );

    await screen.findByText("香港 01");
    expect(load.mock.calls[0][0]).toBe("sub-1");
    expect(screen.queryByRole("tablist", { name: "选择订阅" })).toBeNull();
    expect(screen.getByText(/顺序也只作用于它/u)).toBeTruthy();
    // 这份顺序只属于当前订阅，不能把「上次选的订阅」改成它
    expect(window.localStorage.getItem(SELECTION_STORAGE_KEY)).toBe("sub-2");
  });

  it("订阅是单选：换一条后只显示它的节点，并记住选择", async () => {
    const load = vi.fn(async (id: string) =>
      id === "sub-1" ? response(id, SUB_ONE_NODES) : response(id, SUB_TWO_NODES)
    );
    renderSection({ load });

    await screen.findByText("香港 01");
    fireEvent.click(screen.getByRole("tab", { name: "订阅二" }));

    await screen.findByText("美国 01");
    expect(screen.queryByText("香港 01")).toBeNull();
    expect(screen.getByRole("tab", { name: "订阅二" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "订阅一" }).getAttribute("aria-selected")).toBe("false");
    expect(window.localStorage.getItem(SELECTION_STORAGE_KEY)).toBe("sub-2");
    expect(load).toHaveBeenCalledWith("sub-2", undefined);
  });

  it("方向键也能在订阅之间切换选择，且只有选中项是可 Tab 落点", async () => {
    const load = vi.fn(async (id: string) =>
      id === "sub-1" ? response(id, SUB_ONE_NODES) : response(id, SUB_TWO_NODES)
    );
    renderSection({ load });

    await screen.findByText("香港 01");
    const tablist = screen.getByRole("tablist", { name: "选择订阅" });
    expect(within(tablist).getAllByRole("tab").map((tab) => tab.getAttribute("tabindex"))).toEqual([
      "0",
      "-1",
    ]);

    fireEvent.keyDown(tablist, { key: "ArrowRight" });
    await screen.findByText("美国 01");
    expect(screen.queryByText("香港 01")).toBeNull();
    expect(screen.getByRole("tab", { name: "订阅二" }).getAttribute("aria-selected")).toBe("true");
    expect(within(tablist).getAllByRole("tab").map((tab) => tab.getAttribute("tabindex"))).toEqual([
      "-1",
      "0",
    ]);
  });

  it("按地区排序把顺序写进 config.nodeOrder，未加载条目按原相对位置保留", async () => {
    const onChange = vi.fn();
    // 已保存顺序里 KEY_C 这次没加载（属于别的订阅）：B 在它之后，所以新顺序里 C 仍贴着 B 前面
    renderSection({ config: { nodeOrder: [KEY_C, KEY_B] }, onChange });

    await screen.findByText("香港 01");
    fireEvent.click(screen.getByRole("button", { name: "按地区排序" }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toMatchObject({ nodeOrder: [KEY_A, KEY_C, KEY_B] });
  });

  it("搜索只过滤画布，不改变已加载计数", async () => {
    renderSection({});
    await screen.findByText("香港 01");

    fireEvent.change(screen.getByRole("textbox", { name: "搜索节点" }), { target: { value: "日本" } });
    expect(screen.queryByText("香港 01")).toBeNull();
    expect(screen.getByText("日本 01")).toBeTruthy();
    expect(screen.getByText("已加载 2 个节点")).toBeTruthy();
  });

  it("重置要先确认，确认后清空 nodeOrder 并按源顺序重新加载", async () => {
    const onChange = vi.fn();
    const load = vi.fn(async (id: string, opts?: { order?: "saved" | "source" }) =>
      opts?.order === "source" ? response(id, [...SUB_ONE_NODES].reverse()) : response(id, SUB_ONE_NODES)
    );
    renderSection({ config: { nodeOrder: [KEY_B, KEY_A] }, load, onChange });

    await screen.findByText("香港 01");
    fireEvent.click(screen.getByRole("button", { name: "重置为源顺序" }));

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "重置" }));

    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(onChange.mock.calls[0][0]).not.toHaveProperty("nodeOrder");
    await waitFor(() => expect(load).toHaveBeenLastCalledWith("sub-1", { order: "source" }));
  });

  it("加载失败时给出错误与重试", async () => {
    let attempt = 0;
    const load = vi.fn(async (id: string) => {
      attempt += 1;
      if (attempt === 1) throw new Error("读取节点失败：boom");
      return response(id, SUB_ONE_NODES);
    });
    renderSection({ load });

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(/读取节点失败/)).toBeTruthy();

    fireEvent.click(within(alert).getByRole("button", { name: "重试" }));
    await screen.findByText("香港 01");
  });

  it("画布右上角的自动补位按钮默认按下，点掉后记住并切成交换语义", async () => {
    renderSection({});
    await screen.findByText("香港 01");

    const toggle = screen.getByRole("button", { name: "自动补位" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    // 默认补位语义一路传到画布容器上
    expect(document.querySelector('ul[data-drop-mode="insert"]')).toBeTruthy();
    // 首次进入不写本地偏好，只有用户动过才写
    expect(window.localStorage.getItem(AUTO_FILL_STORAGE_KEY)).toBeNull();

    fireEvent.click(toggle);

    expect(window.localStorage.getItem(AUTO_FILL_STORAGE_KEY)).toBe("0");
    expect(screen.getByRole("button", { name: "自动补位" }).getAttribute("aria-pressed")).toBe("false");
    // 关掉后画布换成交换语义（不再位移预览），提示文案也跟着走
    expect(document.querySelector('ul[data-drop-mode="swap"]')).toBeTruthy();
    expect(screen.getByText(/拖到另一张卡片上直接交换位置/)).toBeTruthy();
  });

  it("点击卡片锁定位置：锁定后不可拖，再点一次或按 L 解锁", async () => {
    renderSection({});
    await screen.findByText("香港 01");

    const item = screen.getAllByRole("listitem")[0];
    fireEvent.click(within(item).getByRole("button", { name: /香港 01/ }));

    // 锁定标记 + 拖拽把手被禁用（dnd-kit 的 aria-disabled）
    expect(within(item).getByText("锁定")).toBeTruthy();
    expect(item.querySelector('[data-locked="true"]')).toBeTruthy();
    expect(within(item).getByRole("button", { name: /香港 01/ }).getAttribute("aria-disabled")).toBe("true");

    // 键盘路径：L 键解锁
    fireEvent.keyDown(within(item).getByRole("button", { name: /香港 01/ }), { key: "l" });
    expect(within(item).queryByText("锁定")).toBeNull();
    expect(within(item).getByRole("button", { name: /香港 01/ }).getAttribute("aria-disabled")).toBe("false");
  });

  it("同一指纹的多台监控服务器在画布上是三张卡，排序逐卡写回", async () => {
    // 监控信息节点的节点体都是 {type:"direct"}，一台服务器一个节点、指纹完全相同：
    // 画布若拿 key 当唯一标识，三台只会剩一张卡（生产环境就是这个现象）
    const sgName = "🇸🇬 SG 三网优化 ｜ 69.9G/250G";
    const hkName = "🇭🇰 HK Hkcloudx ｜ 9.4G/1T";
    const usName = "🇺🇸 US 旧金山 ｜ 1.5G/500G";
    const monitorNodes: CanvasNodeSummary[] = [
      { ...canvasNode(INFO_KEY, sgName, "m1", "监控源"), infoNode: true },
      { ...canvasNode(INFO_KEY, hkName, "m1", "监控源"), infoNode: true },
      { ...canvasNode(INFO_KEY, usName, "m1", "监控源"), infoNode: true },
    ];
    const onChange = vi.fn();
    renderSection({ load: async (id: string) => response(id, monitorNodes), onChange });

    await screen.findByText(sgName);
    expect(screen.getByText(hkName)).toBeTruthy();
    expect(screen.getByText(usName)).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("已加载 3 个节点")).toBeTruthy();

    // 逐卡写回：三台服务器是三个条目，按地区排序后美国→香港→新加坡。
    // 若再折叠成一个指纹，重载会整组回到源顺序，拖动等于没保存。
    fireEvent.click(screen.getByRole("button", { name: "按地区排序" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toMatchObject({
      nodeOrder: [
        canvasNodeId({ name: usName, key: INFO_KEY }),
        canvasNodeId({ name: hkName, key: INFO_KEY }),
        canvasNodeId({ name: sgName, key: INFO_KEY }),
      ],
    });
  });

  it("没有订阅时给出空状态而不是空白画布", () => {
    render(<ConfigNodesSection config={{}} subscriptions={[]} onChange={vi.fn()} />);
    expect(screen.getByText("还没有订阅，先去「订阅链接」建一条。")).toBeTruthy();
    expect(screen.getByText("选一条订阅后，这里会铺出它的节点卡片。")).toBeTruthy();
  });
});
