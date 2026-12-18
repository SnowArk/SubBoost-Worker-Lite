// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AppShell } from "./app-shell";

const NAV_ITEMS = [
  { id: "dashboard", label: "概览" },
  { id: "sources", label: "数据源" },
];

afterEach(() => {
  cleanup();
});

function renderShell() {
  return render(
    React.createElement(
      AppShell,
      {
        title: "SubBoost Lite",
        version: "test",
        navItems: NAV_ITEMS,
        activeNav: "dashboard",
        onNavigate: () => {},
      },
      React.createElement("p", null, "content")
    )
  );
}

describe("topology background toggle", () => {
  it("mounts the background by default and toggles it from the system menu", () => {
    renderShell();

    expect(screen.getByTestId("topology-background")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("系统菜单"));
    const item = screen.getByRole("menuitem", { name: /拓扑背景/ });
    expect(item.textContent).toContain("开启");

    fireEvent.click(item);
    expect(screen.queryByTestId("topology-background")).toBeNull();
    expect(screen.getByRole("menuitem", { name: /拓扑背景/ }).textContent).toContain("关闭");

    fireEvent.click(screen.getByRole("menuitem", { name: /拓扑背景/ }));
    expect(screen.getByTestId("topology-background")).toBeTruthy();
  });
});
