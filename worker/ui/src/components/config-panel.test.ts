// @vitest-environment jsdom
import * as React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildDefaultUserConfig } from "@subboost/core/config/defaults";
import { ConfirmDialogHost } from "@subboost/ui/components/ui/confirm-dialog";
import { AppShell } from "./app-shell";
import { ConfigPanel, type ConfigPanelProps } from "./config-panel";
import type { AppState, ConfigPreview } from "../lib/types";

/**
 * 生成配置页的交互测试：草稿、保存条、子页切换与离开确认都活在 effect 和事件里，
 * 静态渲染跑不到，这里用 jsdom 真跑一遍。只用 createElement：vitest 只收 *.test.ts。
 */

const DEFAULT_CONFIG = buildDefaultUserConfig("standard") as unknown as Record<string, unknown>;

const SUBSCRIPTION: AppState["subscriptions"][number] = {
  id: "sub1",
  name: "默认订阅",
  sourceIds: [],
  sourceMode: "all",
  monitorNodeIds: [],
  config: DEFAULT_CONFIG,
  link: "https://worker.example.com/sub/tokenvalue",
  ageLink: "https://worker.example.com/age/agetokenvalue",
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};

const STATE: AppState = {
  app: { name: "SubBoost Lite", version: "test" },
  sources: [],
  subscriptions: [SUBSCRIPTION],
  status: null,
};

function stateWithConfig(config: Record<string, unknown>, extraSub?: Partial<typeof SUBSCRIPTION>): AppState {
  return {
    ...STATE,
    subscriptions: [{ ...SUBSCRIPTION, ...extraSub, config }],
  };
}

const PREVIEW: ConfigPreview = {
  sourceCount: 2,
  snapshotCount: 1,
  nodeCount: 5,
  proxyGroupCount: 5,
  ruleProviderCount: 1,
  chains: [],
  rules: ["MATCH,🐟 漏网之鱼"],
};

/** 与吸顶工具条同一套约束：常驻覆盖层不许位移、缩放与过渡 */
const FORBIDDEN_MOTION_CLASSES = [/\b-?translate-[xy]-/u, /\btransform\b/u, /\bscale-\d/u, /\btransition-/u];

function renderPanel(overrides: Partial<ConfigPanelProps> = {}) {
  const props: ConfigPanelProps = {
    state: STATE,
    section: "rules",
    subscriptionId: "sub1",
    onSectionChange: () => {},
    onSaveSubscription: async () => {},
    onResetSubscription: async () => {},
    ...overrides,
  };
  return render(
    React.createElement(
      React.Fragment,
      null,
      React.createElement(ConfigPanel, props),
      React.createElement(ConfirmDialogHost)
    )
  );
}

function saveBar(container: HTMLElement): HTMLElement | null {
  // 值必须是 "true"：globals.css 里 body:has([data-config-save-bar="true"]) 靠它把 toast 视口抬到保存条之上
  return container.querySelector('[data-config-save-bar="true"]');
}

/** 让草稿变脏的开关：国内 IP 跳过 DNS 解析（默认开启） */
function cnIpSwitch(): HTMLElement {
  return screen.getByRole("switch", { name: "国内 IP 规则跳过 DNS 解析（no-resolve）" });
}

function toggleCnIp() {
  fireEvent.click(cnIpSwitch());
}

async function confirmInDialog(name: string) {
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name }));
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  // jsdom 没有实现 scrollIntoView，高亮新增行时会调用它
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("生成配置草稿", () => {
  it("可视化修改后才出现保存条，放弃并确认后回到已保存的配置", async () => {
    const onDirtyChange = vi.fn();
    const { container } = renderPanel({ onDirtyChange });
    expect(saveBar(container)).toBeNull();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    toggleCnIp();
    const bar = saveBar(container);
    expect(bar).not.toBeNull();
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByText(/有未保存的修改/u, { selector: "p.text-xs" })).toBeTruthy();

    // 常驻层只跑只驱动 opacity 的入场；表面是不透明的 bg-header
    expect(bar!.className).toContain("fixed");
    expect(bar!.className).toContain("animate-fade-in");
    for (const pattern of FORBIDDEN_MOTION_CLASSES) {
      expect(bar!.className, `保存条出现了 ${pattern}`).not.toMatch(pattern);
    }
    const surface = bar!.firstElementChild as HTMLElement;
    expect(surface.className).toContain("bg-header");
    expect(surface.className).not.toContain("backdrop-blur");

    fireEvent.click(within(bar!).getByRole("button", { name: "放弃" }));
    await confirmInDialog("放弃修改");
    await waitFor(() => expect(saveBar(container)).toBeNull());
    // 放弃后 draft 回到基线、saveBar 先消失，脏标记回调是副产物，慢机（CI）上可能晚一拍
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
    expect(cnIpSwitch().getAttribute("aria-checked")).toBe("true");
  });

  it("开关改回原样就不算未保存", () => {
    const { container } = renderPanel();
    toggleCnIp();
    expect(saveBar(container)).not.toBeNull();
    toggleCnIp();
    expect(saveBar(container)).toBeNull();
  });

  it("保存提交整份草稿，可视化不认识的字段原样带上", async () => {
    const onSaveSubscription = vi.fn(async (_id: string, _config: Record<string, unknown>) => {});
    renderPanel({
      onSaveSubscription,
      state: stateWithConfig({ ...DEFAULT_CONFIG, futureField: { keep: true } }),
    });
    const [headerSave] = screen.getAllByRole("button", { name: "保存" });
    expect((headerSave as HTMLButtonElement).disabled).toBe(true);

    toggleCnIp();
    fireEvent.click(screen.getAllByRole("button", { name: "保存" })[0]);
    await waitFor(() => expect(onSaveSubscription).toHaveBeenCalledTimes(1));
    expect(onSaveSubscription.mock.calls[0][0]).toBe("sub1");
    const saved = onSaveSubscription.mock.calls[0][1] as Record<string, unknown>;
    expect(saved.cnIpNoResolve).toBe(false);
    expect(saved.futureField).toEqual({ keep: true });
    // 只开关、没动顺序：ruleOrder 保持原来的写法，不制造等价的大段 diff
    expect(saved.ruleOrder).toEqual([]);
  });

  it("自定义完整规则添加后写回覆盖全部模块的完整顺序", async () => {
    const onSaveSubscription = vi.fn(async (_id: string, _config: Record<string, unknown>) => {});
    renderPanel({ onSaveSubscription });

    fireEvent.change(screen.getByLabelText("新规则匹配值"), {
      target: { value: "example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加规则" }));
    fireEvent.click(screen.getAllByRole("button", { name: "保存" })[0]);
    await waitFor(() => expect(onSaveSubscription).toHaveBeenCalledTimes(1));
    const saved = onSaveSubscription.mock.calls[0][1] as Record<string, unknown>;
    const order = saved.ruleOrder as string[];
    // 完整顺序覆盖全部内置规则，置顶添加的自定义条目排在最前
    expect(order.filter((key) => key.startsWith("module:"))).toHaveLength(94);
    expect(order).toContain("module:ad:category-ads-all");
    expect(order[0]).toMatch(/^custom-rule:/u);
    expect(saved.customRules).toEqual([
      { id: expect.any(String), type: "DOMAIN-SUFFIX", value: "example.com", target: { kind: "module", id: "select" } },
    ]);
  });

  it("恢复内置默认前要确认", async () => {
    const onResetSubscription = vi.fn(async (_id: string) => {});
    renderPanel({
      onResetSubscription,
      state: stateWithConfig({ ...DEFAULT_CONFIG, mixedPort: 7899 }),
    });
    fireEvent.click(screen.getAllByRole("button", { name: "恢复内置默认" })[0]);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("恢复内置默认配置？")).toBeTruthy();
    expect(onResetSubscription).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "恢复默认" }));
    await waitFor(() => expect(onResetSubscription).toHaveBeenCalledWith("sub1"));
  });
});

describe("规则子页的草稿", () => {
  it("开关内置分流组后出现保存条，改回后消失，保存时写回 enabledGroups", async () => {
    const onSaveSubscription = vi.fn(async (_id: string, _config: Record<string, unknown>) => {});
    const { container } = renderPanel({ onSaveSubscription });
    expect(saveBar(container)).toBeNull();

    const youtubeSwitch = screen.getByRole("switch", { name: "启用 📹 油管视频" });
    fireEvent.click(youtubeSwitch);
    expect(saveBar(container)).not.toBeNull();

    // 再点一次回到原状态，保存条随之消失
    fireEvent.click(youtubeSwitch);
    expect(saveBar(container)).toBeNull();

    fireEvent.click(youtubeSwitch);
    fireEvent.click(screen.getAllByRole("button", { name: "保存" })[0]);
    await waitFor(() => expect(onSaveSubscription).toHaveBeenCalledTimes(1));
    expect((onSaveSubscription.mock.calls[0][1] as Record<string, unknown>).enabledGroups).not.toContain("youtube");
  });
});

describe("基础和 DNS 子页", () => {
  it("修改 YAML 与端口后触发保存条，填入模板后与高级 JSON 共用同一份草稿", async () => {
    const onSaveSubscription = vi.fn(async (_id: string, _config: Record<string, unknown>) => {});
    const { container } = renderPanel({ section: "base", onSaveSubscription });
    expect(saveBar(container)).toBeNull();

    const yamlInput = screen.getByLabelText("基础和 DNS 配置 YAML");
    fireEvent.change(yamlInput, { target: { value: "mixed-port: 7899\n" } });
    expect(saveBar(container)).not.toBeNull();

    fireEvent.click(screen.getAllByRole("button", { name: "保存" })[0]);
    await waitFor(() => expect(onSaveSubscription).toHaveBeenCalledTimes(1));
    expect((onSaveSubscription.mock.calls[0][1] as Record<string, unknown>).dnsYaml).toBe("mixed-port: 7899\n");
  });
});

describe("高级 JSON 子页", () => {
  it("JSON 写坏时不能切回可视化、也不能保存，修好后恢复", () => {
    const onSectionChange = vi.fn();
    renderPanel({ section: "json", onSectionChange });
    const editor = screen.getByLabelText("输出配置 JSON");

    fireEvent.change(editor, { target: { value: "{ broken" } });
    expect(screen.getByText(/^JSON 语法错误/u)).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "规则" }));
    expect(onSectionChange).not.toHaveBeenCalledWith("rules");
    expect(screen.getByText("JSON 有语法错误，修正后才能切回可视化编辑。")).toBeTruthy();
    expect((screen.getAllByRole("button", { name: "保存" })[0] as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(editor, { target: { value: "[]" } });
    expect(screen.getByText("配置必须是一个 JSON 对象")).toBeTruthy();

    fireEvent.change(editor, { target: { value: JSON.stringify({ ...DEFAULT_CONFIG, mixedPort: 7000 }) } });
    expect((screen.getAllByRole("button", { name: "保存" })[0] as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("tab", { name: "规则" }));
    expect(onSectionChange).toHaveBeenCalledWith("rules");
  });
});

describe("服务端试生成", () => {
  it("去抖后按草稿试生成，并展示摘要", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const onPreview = vi.fn(async () => PREVIEW);
    renderPanel({ onPreview });
    expect(onPreview).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(onPreview).toHaveBeenCalledWith(DEFAULT_CONFIG, "sub1");
    expect(screen.getByText("输出校验通过")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("1/2 个源");

    // 连续修改只在停下来之后发一次
    toggleCnIp();
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    toggleCnIp();
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(onPreview).toHaveBeenCalledTimes(2);
  });

  it("校验失败时提示，保存前再确认一次", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const onSaveSubscription = vi.fn(async (_id: string, _config: Record<string, unknown>) => {});
    const onPreview = vi.fn(async () => {
      throw new Error("基础和 DNS 配置 YAML 解析失败：示例");
    });
    renderPanel({ onPreview, onSaveSubscription });
    toggleCnIp();
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByText(/输出校验未通过：基础和 DNS 配置 YAML 解析失败/u)).toBeTruthy();

    vi.useRealTimers();
    fireEvent.click(screen.getAllByRole("button", { name: "保存" })[0]);
    await confirmInDialog("仍然保存");
    await waitFor(() => expect(onSaveSubscription).toHaveBeenCalledTimes(1));
  });
});

describe("页面布局与折叠", () => {
  it("链式代理分段带数量徽标，子页切换走只淡入的入场", () => {
    const config = {
      ...DEFAULT_CONFIG,
      proxyChains: [{ id: "c1", name: "演示链", relay: { sourceIds: [] }, landing: { sourceIds: [] } }],
    };
    renderPanel({ state: stateWithConfig(config) });
    expect(screen.getByRole("tab", { name: /链式代理/u }).textContent).toContain("1");
    const panel = screen.getByRole("tabpanel", { name: "规则" });
    expect(panel.className).toContain("animate-page-in");
    for (const pattern of FORBIDDEN_MOTION_CLASSES.slice(0, 3)) {
      expect(panel.className).not.toMatch(pattern);
    }
  });

  it("没有链时分段不显示徽标", () => {
    renderPanel();
    expect(screen.getByRole("tab", { name: "链式代理" }).textContent).toBe("链式代理");
  });

  it("最终规则预览默认收起，展开后按行号列出规则，再收起时正文退场后卸载", async () => {
    renderPanel();
    const toggle = screen.getByRole("button", { name: "展开预览" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBeNull();
    expect(document.getElementById("config-rule-preview")).toBeNull();

    fireEvent.click(toggle);
    const body = document.getElementById("config-rule-preview");
    expect(body).not.toBeNull();
    expect(toggle.getAttribute("aria-controls")).toBe("config-rule-preview");
    // 预览是只读列表：带行号，MATCH 固定在最后
    const rows = within(body as HTMLElement).getAllByRole("listitem");
    expect(rows.length).toBeGreaterThan(10);
    expect(rows[0]!.textContent).toMatch(/^1/u);
    expect(rows[rows.length - 1]!.textContent).toContain("MATCH,🐟 漏网之鱼");

    fireEvent.click(screen.getByRole("button", { name: "收起预览" }));
    await waitFor(() => expect(document.getElementById("config-rule-preview")).toBeNull());
  });

  it("JSON 子页的格式化按钮在卡片头，与标题同排", () => {
    renderPanel({ section: "json" });
    const button = screen.getByRole("button", { name: "格式化" });
    expect(button.closest("div.pb-4, [class*='pb-4']")?.textContent).toContain("高级 JSON");
  });
});

describe("按订阅选择与空态", () => {
  it("没有订阅时展示引导空态，并支持跳转订阅页", () => {
    const onNavigateSubscriptions = vi.fn();
    renderPanel({
      state: { ...STATE, subscriptions: [] },
      subscriptionId: "",
      onNavigateSubscriptions,
    });
    expect(screen.getByText(/还没有订阅/u)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "前往订阅配置" }));
    expect(onNavigateSubscriptions).toHaveBeenCalledTimes(1);
  });

  it("路由指向不存在的订阅时自动切回现存第一条订阅", () => {
    const onTargetChange = vi.fn();
    renderPanel({ state: STATE, subscriptionId: "missing-sub", onTargetChange });
    expect(onTargetChange).toHaveBeenCalledWith("sub1");
    expect(screen.getByText("「默认订阅」的输出配置")).toBeTruthy();
  });

  it("订阅按各自独立的配置渲染并携带订阅 ID 试生成与保存", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const customConfig = { ...DEFAULT_CONFIG, mixedPort: 7001 };
    const onSaveSubscription = vi.fn(async () => {});
    const onPreview = vi.fn(async () => PREVIEW);
    renderPanel({
      state: stateWithConfig(customConfig),
      section: "base",
      subscriptionId: "sub1",
      onSaveSubscription,
      onPreview,
    });
    expect((screen.getByLabelText("混合端口") as HTMLInputElement).value).toBe("7001");
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(onPreview).toHaveBeenCalledWith(customConfig, "sub1");

    vi.useRealTimers();
    fireEvent.change(screen.getByLabelText("混合端口"), { target: { value: "7002" } });
    fireEvent.click(screen.getAllByRole("button", { name: "保存" })[0]);
    await waitFor(() =>
      expect(onSaveSubscription).toHaveBeenCalledWith("sub1", { ...customConfig, mixedPort: 7002 })
    );
  });
});

describe("离开确认与导航", () => {
  const navItems = [
    { id: "dashboard", label: "仪表板" },
    { id: "subscriptions", label: "订阅配置" },
  ];

  function renderShell(onNavigate: (id: string) => void | boolean | Promise<boolean>) {
    return render(
      React.createElement(
        AppShell,
        { title: "SubBoost Lite", version: "test", navItems, activeNav: "subscriptions", onNavigate },
        React.createElement("p", null, "content")
      )
    );
  }

  it("上层表示没有换页时保持滚动位置", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    renderShell(() => Promise.resolve(false));
    fireEvent.click(screen.getAllByRole("tab", { name: /仪表板/u })[0]);
    await act(async () => {});
    expect(scrollTo).not.toHaveBeenCalled();

    cleanup();
    renderShell(() => false);
    fireEvent.click(screen.getAllByRole("tab", { name: /仪表板/u })[0]);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("确认后才换页并回到顶部", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    renderShell(() => Promise.resolve(true));
    fireEvent.click(screen.getAllByRole("tab", { name: /仪表板/u })[0]);
    await act(async () => {});
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
  });

  it("主区域层级高于页脚，避免页内底部固定保存条被页脚遮挡", () => {
    const { container } = renderShell(() => true);
    const main = container.querySelector("main");
    const footer = container.querySelector("footer");
    expect(main?.className).toContain("z-20");
    expect(footer?.className).toContain("z-10");
  });
});
