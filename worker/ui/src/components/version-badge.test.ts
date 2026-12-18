// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "./app-shell";
import { REPOSITORY_URL } from "../lib/docs-links";
import type { UpdateNotice } from "../lib/update-notice";

const UPDATE: UpdateNotice = {
  latestVersion: "0.26.0",
  releaseUrl: "https://github.com/example/repo/releases",
};

function renderShell(overrides: Record<string, unknown> = {}) {
  return render(
    React.createElement(
      AppShell,
      {
        title: "SubBoost Lite",
        version: "0.25.0",
        onLogout: () => {},
        ...overrides,
      },
      React.createElement("p", null, "content")
    )
  );
}

beforeEach(() => {
  document.documentElement.setAttribute("data-theme", "dark");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("系统菜单中的仓库与版本入口", () => {
  it("在系统菜单中提供安全的 GitHub 仓库外链", () => {
    renderShell();
    fireEvent.click(screen.getByLabelText("系统菜单"));
    const link = screen.getByRole("menuitem", { name: /GitHub 仓库/ });
    expect(link.getAttribute("href")).toBe(REPOSITORY_URL);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noreferrer");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("没有新版本时不点亮红点，仅显示当前版本号", () => {
    renderShell();
    expect(document.querySelector(".bg-update-dot")).toBeNull();
    fireEvent.click(screen.getByLabelText("系统菜单"));
    expect(screen.getByText("v0.25.0")).toBeTruthy();
  });

  it("检测到新版本时在系统菜单按钮点亮红点，点开菜单项展示更新弹窗", () => {
    renderShell({ updateNotice: UPDATE });
    const trigger = screen.getByRole("button", { name: /发现新版本 v0\.26\.0/ });
    expect(trigger.querySelector(".bg-update-dot")).not.toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitem", { name: /当前版本 v0\.25\.0/ }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/发现新版本 v0\.26\.0/)).toBeTruthy();
    expect(within(dialog).getByText(/当前运行的是 v0\.25\.0/)).toBeTruthy();
    const github = within(dialog).getByRole("link", { name: /前往 GitHub/ });
    expect(github.getAttribute("href")).toBe(UPDATE.releaseUrl);
  });

  it("点「忽略此版本」把版本号回传给上层并收起弹窗", () => {
    const onDismissUpdate = vi.fn();
    renderShell({ updateNotice: UPDATE, onDismissUpdate });

    fireEvent.click(screen.getByRole("button", { name: /发现新版本 v0\.26\.0/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /当前版本 v0\.25\.0/ }));
    fireEvent.click(screen.getByRole("button", { name: "忽略此版本" }));

    expect(onDismissUpdate).toHaveBeenCalledWith("0.26.0");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
