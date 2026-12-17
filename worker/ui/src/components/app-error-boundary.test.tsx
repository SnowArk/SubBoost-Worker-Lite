// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppErrorBoundary } from "./app-error-boundary";

let boom = false;

function FlakyChild() {
  if (boom) throw new Error("上游地址 https://example.com/sub?token=<token> 不可达");
  return <p>正常内容</p>;
}

beforeEach(() => {
  boom = false;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AppErrorBoundary", () => {
  it("子组件抛错时显示兜底界面，而不是白屏", () => {
    boom = true;
    render(
      <AppErrorBoundary>
        <FlakyChild />
      </AppErrorBoundary>
    );

    expect(screen.getByRole("heading", { name: "界面出错了" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "刷新页面" })).toBeTruthy();
  });

  it("兜底界面只显示错误名，不回显 message 原文与凭据", () => {
    boom = true;
    const { container } = render(
      <AppErrorBoundary>
        <FlakyChild />
      </AppErrorBoundary>
    );

    expect(container.textContent).toContain("错误类型：Error");
    expect(container.textContent).not.toContain("example.com");
    expect(container.textContent).not.toContain("<token>");
    expect(container.textContent).not.toContain("不可达");
  });

  it("点「重试」后子树重新渲染出正常内容", () => {
    boom = true;
    render(
      <AppErrorBoundary>
        <FlakyChild />
      </AppErrorBoundary>
    );
    expect(screen.getByRole("heading", { name: "界面出错了" })).toBeTruthy();

    boom = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    expect(screen.queryByRole("heading", { name: "界面出错了" })).toBeNull();
    expect(screen.getByText("正常内容")).toBeTruthy();
  });

  it("resetKey 变化时自动复位", () => {
    boom = true;
    const { rerender } = render(
      <AppErrorBoundary resetKey="a">
        <FlakyChild />
      </AppErrorBoundary>
    );
    expect(screen.getByRole("heading", { name: "界面出错了" })).toBeTruthy();

    boom = false;
    rerender(
      <AppErrorBoundary resetKey="b">
        <FlakyChild />
      </AppErrorBoundary>
    );

    expect(screen.queryByRole("heading", { name: "界面出错了" })).toBeNull();
    expect(screen.getByText("正常内容")).toBeTruthy();
  });

  it("没有异常时直接渲染子树", () => {
    render(
      <AppErrorBoundary>
        <FlakyChild />
      </AppErrorBoundary>
    );

    expect(screen.getByText("正常内容")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "界面出错了" })).toBeNull();
  });
});
