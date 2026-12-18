// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "./app-shell";

/**
 * 全局固定单行顶栏的行为与合成层约束测试。
 */

const NAV_ITEMS = [
  { id: "dashboard", label: "概览" },
  { id: "sources", label: "数据源", badge: 2 },
  { id: "subscriptions", label: "订阅", badge: 1 },
];

const FORBIDDEN_MOTION_CLASSES = [/\b-?translate-[xy]-/u, /\btransform\b/u, /\bscale-\d/u, /\btransition-/u];

let scrollToSpy: ReturnType<typeof vi.spyOn>;

function renderShell(overrides: Record<string, unknown> = {}) {
  return render(
    React.createElement(
      AppShell,
      {
        title: "SubBoost Lite",
        version: "test",
        onLogout: () => {},
        navItems: NAV_ITEMS,
        activeNav: "sources",
        onNavigate: () => {},
        onRefresh: () => {},
        ...overrides,
      },
      React.createElement("p", null, "content")
    )
  );
}

beforeEach(() => {
  scrollToSpy = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("单行固定顶栏", () => {
  it("使用实心固定顶栏，且不包含任何位移、缩放、过渡或背景模糊类", () => {
    const { container } = renderShell();
    const header = container.querySelector("header") as HTMLElement;
    expect(header).not.toBeNull();
    expect(header.className).toContain("fixed");
    expect(header.className).toContain("h-14");
    expect(header.className).toContain("bg-header");
    expect(header.className).not.toContain("backdrop-blur");

    for (const pattern of FORBIDDEN_MOTION_CLASSES) {
      expect(header.className, `顶栏出现了 ${pattern}`).not.toMatch(pattern);
    }
    expect(header.style.translate).toBe("");
    expect(header.style.transform).toBe("");

    expect(within(header).getByText("SubBoost Lite")).toBeTruthy();
    expect(within(header).getAllByLabelText("立即刷新").length).toBeGreaterThanOrEqual(1);
    expect(within(header).getByLabelText("系统菜单")).toBeTruthy();
    const activeTab = within(header).getByRole("tab", { name: /数据源/ });
    expect(activeTab.getAttribute("aria-selected")).toBe("true");
  });

  it("在非概览页点品牌区跳回概览，在概览页点品牌区平滑回到顶部", () => {
    const onNavigate = vi.fn();
    renderShell({ activeNav: "sources", onNavigate });
    fireEvent.click(screen.getByLabelText("SubBoost Lite，返回概览或回到顶部"));
    expect(onNavigate).toHaveBeenCalledWith("dashboard");
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: "auto" });

    cleanup();
    scrollToSpy.mockClear();

    renderShell({ activeNav: "dashboard", onNavigate });
    fireEvent.click(screen.getByLabelText("SubBoost Lite，返回概览或回到顶部"));
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
  });

  it("切换主导航时把滚动位置归零", () => {
    const onNavigate = vi.fn();
    const { container } = renderShell({ onNavigate });
    const header = container.querySelector("header") as HTMLElement;

    fireEvent.click(within(header).getByRole("tab", { name: /概览/ }));
    expect(onNavigate).toHaveBeenCalledWith("dashboard");
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
  });
});
