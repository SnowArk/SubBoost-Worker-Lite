// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AppShell } from "./app-shell";
import { ChangelogContent, ChangelogDialogButton } from "./changelog-dialog";
import { CHANGELOG, changelogReleaseUrl } from "../lib/changelog";

/**
 * 更新日志弹窗与页头入口的守卫。
 *
 * 弹窗内容完全由打包进去的静态数据决定，没有后端兜底，所以断言落在「用户能读到什么」上：
 * 版本号、分区、当前版本高亮、发布页链接；入口则要钉住两件事——它在「刷新」右侧，
 * 而且**只有图标**（页头一行放不下第二个带文字的按钮）。
 */

afterEach(() => {
  cleanup();
});

const LATEST = CHANGELOG[0]!;

describe("changelog dialog content", () => {
  it("renders every entry with its sections and release link", () => {
    const { container } = render(React.createElement(ChangelogContent, {}));

    expect(container.querySelector("ol")).not.toBeNull();

    // 只取一次全文档文本与标题集合：逐条调 getAllByText 是对整棵 DOM 重复扫描，
    // 复杂度随条目数平方增长，条目攒到二十几条后在 CI 的覆盖率插桩下会顶到 5s 超时。
    const text = container.textContent ?? "";
    const renderedTitles = new Set(
      [...container.querySelectorAll("li")].map((node) => node.textContent?.trim() ?? "")
    );
    const releaseHrefs = new Set(
      [...container.querySelectorAll("a[href]")].map((node) => node.getAttribute("href") ?? "")
    );

    for (const entry of CHANGELOG) {
      expect(text, `v${entry.version} 的版本号没有渲染`).toContain(`v${entry.version}`);
      expect(text, `v${entry.version} 的标题没有渲染`).toContain(entry.title);
      expect(
        [...renderedTitles].some((nodeText) => nodeText.includes(entry.title)),
        `v${entry.version} 的标题不在任何条目里`
      ).toBe(true);
      for (const section of entry.sections) {
        expect(text, `v${entry.version} 缺少「${section.label}」分区`).toContain(section.label);
        for (const item of section.items) {
          // 条目正文里的变量名渲染成行内代码，按去掉反引号的纯文本比对即可
          expect(text, `v${entry.version} 缺少条目正文`).toContain(item.replaceAll("`", ""));
        }
      }
      expect(
        releaseHrefs.has(changelogReleaseUrl(entry.version)),
        `v${entry.version} 缺少发布页链接`
      ).toBe(true);
    }
  }, 20000);

  it("marks exactly one entry as the running version", () => {
    const { unmount } = render(
      React.createElement(ChangelogContent, { currentVersion: LATEST.version })
    );
    expect(screen.getAllByText("当前版本")).toHaveLength(1);
    unmount();

    // 版本号还没加载出来时不该凭空标一个
    render(React.createElement(ChangelogContent, {}));
    expect(screen.queryByText("当前版本")).toBeNull();
  });

  it("renders backticked fragments as inline code instead of raw backticks", () => {
    const { container } = render(React.createElement(ChangelogContent, {}));

    expect(container.querySelector("code")).not.toBeNull();
    expect(container.textContent).not.toContain("`");
  });
});

describe("changelog entry in the page header", () => {
  function renderShell(options: { onRefresh?: boolean } = {}) {
    return render(
      React.createElement(
        AppShell,
        {
          title: "SubBoost Lite",
          version: LATEST.version,
          navItems: [{ id: "dashboard", label: "仪表板" }],
          activeNav: "dashboard",
          onNavigate: () => {},
          ...(options.onRefresh ? { onRefresh: () => {} } : {}),
        },
        React.createElement("p", null, "content")
      )
    );
  }

  it("sits right after the refresh button and carries only an icon", () => {
    renderShell({ onRefresh: true });

    const refresh = screen.getByLabelText("立即刷新");
    const entry = screen.getByLabelText("更新日志");
    // 顺序：刷新之后才是更新日志
    expect(refresh.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 只留图标：没有可见文字，说明全在 aria-label / title 上
    expect(entry.textContent?.trim()).toBe("");
    expect(entry.getAttribute("title")).toBe("更新日志");
    expect(entry.querySelector("svg")).not.toBeNull();
  });

  it("opens the changelog in a dialog and closes it again", () => {
    renderShell({ onRefresh: true });

    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByLabelText("更新日志"));

    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("更新日志");
    expect(dialog.textContent).toContain(LATEST.title);
    // 「当前版本」跟着页头传进来的版本号走
    expect(dialog.textContent).toContain("当前版本");

    fireEvent.click(screen.getByText("关闭"));

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ships the trigger and the dialog shell together", () => {
    // 别处只要放一个 <ChangelogDialogButton /> 就同时拿到入口与弹窗，不用再拼一次壳
    const { container } = render(
      React.createElement(ChangelogDialogButton, { currentVersion: LATEST.version })
    );
    expect(container.querySelector("button[aria-label='更新日志']")).not.toBeNull();
  });
});
