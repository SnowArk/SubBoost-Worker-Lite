import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "./app-shell";

/**
 * 移动端适配的守卫测试。
 *
 * 这些约束一旦被顺手改回桌面写法，窄屏会静默退化（按钮被挤出视口、输入框触发
 * iOS 聚焦缩放、弹窗下沿被地址栏遮住），只有真机上看才发现。所以直接断言源码与
 * 渲染结果，让回归在 CI 里就暴露。
 */

// __dirname = worker/ui/src/components，共享包位于仓库根的 packages/ui/src
const packagesUi = join(__dirname, "..", "..", "..", "..", "packages", "ui", "src");

function readWorkerUi(relPath: string): string {
  return readFileSync(join(__dirname, "..", relPath), "utf8");
}

function readSharedUi(relPath: string): string {
  return readFileSync(join(packagesUi, relPath), "utf8");
}

// 版本号取自根 package.json：测试不该在每次发版时手改字面量
const APP_VERSION = (
  JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "..", "package.json"), "utf8")) as {
    version: string;
  }
).version;

beforeEach(() => {
  const documentStub = {
    documentElement: { getAttribute: () => "dark", setAttribute: () => {} },
    querySelector: () => null,
  };
  vi.stubGlobal("document", documentStub);
});

describe("mobile viewport", () => {
  it("declares a viewport meta that fills the notch area", () => {
    const html = readFileSync(join(__dirname, "..", "..", "index.html"), "utf8");
    // viewport-fit=cover 才能让 env(safe-area-inset-*) 在刘海屏上取到真实值
    expect(html).toContain("width=device-width");
    expect(html).toContain("viewport-fit=cover");
  });

  it("keeps form controls at 16px on mobile so iOS does not zoom on focus", () => {
    for (const file of ["components/ui/input.tsx", "components/ui/textarea.tsx", "components/ui/select.tsx"]) {
      const source = readSharedUi(file);
      // text-base 必须在移动端生效（无前缀），桌面才降回 text-sm
      expect(source, `${file} 移动端字号不得低于 16px`).toMatch(/\btext-base\b/u);
      expect(source, `${file} 应只在 sm 断点降为 14px`).toMatch(/sm:text-sm/u);
    }
  });

  it("shrinks the dialog into a bottom sheet on narrow screens", () => {
    const source = readSharedUi("components/ui/dialog.tsx");
    // 贴底 + 只在桌面居中；dvh 而不是 vh，避免移动地址栏遮挡下沿
    expect(source).toContain("place-items-end");
    expect(source).toContain("sm:place-items-center");
    expect(source).toContain("92dvh");
    expect(source).toContain("safe-area-inset-bottom");
    // 关闭按钮在窄屏放大到可点面积
    expect(source).toContain("sm:right-4");
  });

  it("stacks the toast viewport under the notch instead of a fixed top-16", () => {
    const source = readSharedUi("components/ui/toaster.tsx");
    expect(source).toContain("safe-area-inset-top");
  });

  it("prevents a single long token from scrolling the whole page sideways", () => {
    const css = readSharedUi("styles/globals.css");
    expect(css).toMatch(/overflow-x:\s*hidden/u);
    expect(css).toContain("100dvh");
    // 横竖屏切换时不允许 iOS 自行放大正文
    expect(css).toContain("-webkit-text-size-adjust");
  });
});

describe("app shell on narrow screens", () => {
  const navItems = [
    { id: "dashboard", label: "仪表板" },
    { id: "sources", label: "源管理", badge: 2 },
    { id: "subscriptions", label: "订阅链接" },
    { id: "status", label: "刷新状态" },
    { id: "config", label: "生成配置" },
  ];

  it("renders a thumb-reachable bottom tab bar with the active page marked", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        AppShell,
        {
          title: "SubBoost Lite",
          version: APP_VERSION,
          onLogout: () => {},
          navItems,
          activeNav: "sources",
          onNavigate: () => {},
        },
        React.createElement("p", null, "content")
      )
    );

    // 底部栏用 nav，桌面胶囊用 tablist：两者靠 sm 断点互斥，任一宽度只有一套生效
    expect(html).toContain("<nav");
    expect(html).toContain("aria-label=\"主导航\"");
    expect(html).toContain("sm:hidden");
    // 当前页在桌面胶囊与移动底栏各标记一次；吸顶胶囊只在滚动后才挂载，
    // 首帧不存在，所以这里只能是 2
    expect(html.match(/aria-current="page"/gu)).toHaveLength(2);
    // 五个页面各自成项，不会像横向胶囊那样被压扁
    for (const item of navItems) expect(html).toContain(item.label);
  });

  it("keeps the header actions from overflowing at 375px", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        AppShell,
        {
          title: "SubBoost Lite",
          version: APP_VERSION,
          onLogout: () => {},
          navItems,
          activeNav: "dashboard",
          onNavigate: () => {},
          onRefresh: () => {},
        },
        React.createElement("p", null, "content")
      )
    );

    // 刷新与退出在移动端换成图标按钮，桌面才显示带文字的版本
    expect(html).toContain('aria-label="立即刷新"');
    expect(html).toContain('aria-label="退出登录"');
    expect(html).toContain("hidden sm:inline-flex");
    // 版本徽章在窄屏隐藏；标题同样只在 ≥sm 显示，窄屏把整行让给操作图标
    expect(html).toContain("hidden shrink-0 rounded-full");
  });

  it("keeps only the clickable logo on phones and reveals the title from sm up", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        AppShell,
        {
          title: "SubBoost Lite",
          version: APP_VERSION,
          onLogout: () => {},
          navItems,
          activeNav: "dashboard",
          onNavigate: () => {},
          onRefresh: () => {},
        },
        React.createElement("p", null, "content")
      )
    );

    // 375px 下一行要放五个操作图标，标题留着只会被挤成「SubBoo…」
    const heading = /<h1[^>]*>/u.exec(html)?.[0] ?? "";
    expect(heading).not.toBe("");
    expect(heading, "标题在窄屏应隐藏").toContain("hidden");
    expect(heading, "标题从 sm 起恢复").toContain("sm:block");
    // 品牌信息由可点的 logo 承担：它仍然是通往仓库的链接，读屏能念出目标
    expect(html).toContain('aria-label="在 GitHub 上打开 SubBoost Worker Lite 仓库"');
  });

  it("reserves space so the fixed tab bar does not cover the last card", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        AppShell,
        { title: "SubBoost Lite", version: APP_VERSION, onLogout: () => {}, navItems },
        React.createElement("p", null, "content")
      )
    );
    expect(html).toContain("pb-28");
  });
});

describe("panel layout on mobile", () => {
  it("stacks card headers instead of squeezing the primary action", () => {
    for (const file of [
      "components/sources-panel.tsx",
      "components/subscriptions-panel.tsx",
      "components/status-panel.tsx",
      "components/config-panel.tsx",
    ]) {
      const source = readWorkerUi(file);
      // 桌面是 flex-row，移动端必须先 flex-col，否则长标题会把按钮压成竖排
      expect(source, `${file} 标题与操作在窄屏应竖向排列`).toContain(
        "flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
      );
    }
  });

  it("stacks list-row actions below the text on mobile", () => {
    for (const file of ["components/sources-panel.tsx", "components/subscriptions-panel.tsx"]) {
      const source = readWorkerUi(file);
      expect(source, `${file} 行内操作应换行到第二行`).toContain("flex flex-col gap-2 rounded-xl border");
      expect(source, `${file} 操作区在窄屏贴右`).toContain("self-end sm:self-auto");
    }
  });

  it("stacks proxy group row actions below the text on mobile", () => {
    const source = readWorkerUi("components/config-rules-groups.tsx");
    // 内置分流组与自定义代理组的行头各一处：右侧按钮不收缩，与可收缩的文字区同行时永远不会换行，
    // 名称、标签和说明会被挤成一字一行
    const stacked = source.match(/flex flex-col gap-2[^\n"]*sm:flex-row sm:items-center sm:justify-between/gu);
    expect(stacked).toHaveLength(2);
    expect(source.match(/flex shrink-0 items-center gap-1 self-end sm:self-auto/gu)).toHaveLength(2);
    expect(source, "行头不得回到「可收缩文字区 + 不收缩按钮」同行的写法").not.toMatch(
      /flex flex-wrap items-center justify-between gap-2">\s*<div className="flex min-w-0 flex-1/gu
    );
  });

  it("keeps the dashboard KPIs in a two-column grid on phones", () => {
    const source = readWorkerUi("components/dashboard-panel.tsx");
    expect(source).toContain("grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4");
  });

  it("keeps the refresh KPI row at two columns on phones", () => {
    const source = readWorkerUi("components/status-panel.tsx");
    // 五个 KPI（最近刷新 / 上次成功 / 触发方式 / 耗时 / 节点总数）：窄屏仍两列，桌面一排放得下
    expect(source).toContain("grid grid-cols-2 gap-2 sm:grid-cols-5");
  });
});

describe("page header", () => {
  const navItems = [
    { id: "dashboard", label: "仪表板" },
    { id: "sources", label: "源管理", badge: 2 },
    { id: "subscriptions", label: "订阅链接" },
    { id: "status", label: "刷新状态" },
    { id: "config", label: "生成配置" },
  ];

  it("keeps the header itself as ordinary page content", () => {
    const source = readWorkerUi("components/app-shell.tsx");
    const headerTag = /<header[\s\S]*?>/u.exec(source)?.[0] ?? "";
    expect(headerTag).not.toBe("");
    // 常驻页头一定会压住内容：页头本身只能是页面顶部的普通内容，随页面一起滚走
    expect(headerTag, "页头不得 sticky").not.toContain("sticky");
    expect(headerTag, "页头不得 fixed").not.toContain("fixed");
    // 也不要有底板与分隔线（背景不做硬性存在）
    expect(headerTag).not.toContain("bg-header");
    expect(headerTag).not.toContain("border-b");
  });

  it("reveals a separate pinned bar once the page is scrolled", () => {
    const source = readWorkerUi("components/app-shell.tsx");
    // 滚过阈值后常驻的那一层是独立元素：fixed 脱离文档流，页头照旧滚走，
    // 所以收起第二行、缩小内边距都不会让正文跟着跳
    expect(source).toContain("useScrollHeaderPinned");
    expect(source).toContain("data-pinned-header");
    // 未吸顶时整条不挂载：DOM 里没有常驻固定层，与页头里的同名按钮也不会重复可读
    expect(source).toContain("pinnedHeader ? (");
    // 出场只跑只驱动 opacity 的关键帧；位移与过渡会把整条变成合成层，
    // 滚动时压在下方的内容会被插值采样糊掉（本轮修的就是这个回归）
    expect(source).toContain("animate-fade-in");
    const barTag = /data-pinned-header="true"[\s\S]*?>/u.exec(source)?.[0] ?? "";
    expect(barTag).not.toBe("");
    expect(barTag, "吸顶条不得使用位移类").not.toMatch(/\b-?translate-[xy]-/u);
    expect(barTag, "吸顶条不得过渡").not.toMatch(/\btransition-/u);
    expect(barTag, "吸顶条不得缩放").not.toMatch(/\bscale-\d/u);
    // 压着下文滚动的表面必须是实心色，不能叠背景模糊
    expect(source).not.toContain("backdrop-blur");
    // 左上角的品牌徽章兼"回到顶部"
    expect(source).toContain('aria-label="回到顶部"');
  });

  it("renders no permanent fixed layer on the first paint", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        AppShell,
        {
          title: "SubBoost Lite",
          version: APP_VERSION,
          onLogout: () => {},
          navItems,
          activeNav: "sources",
          onNavigate: () => {},
          onRefresh: () => {},
        },
        React.createElement("p", null, "content")
      )
    );
    // 首帧一定未吸顶：整条不挂载。隐藏但存在的固定层同样会被合成，
    // 所以这里要求它是"不存在"，而不是"透明"
    expect(html).not.toContain("data-pinned-header");
    expect(html).not.toContain('aria-label="回到顶部"');
  });

  it("keeps the page-switch pill on its own full-width row", () => {
    const source = readWorkerUi("components/app-shell.tsx");
    // 胶囊独占第二行：不与品牌行挤一起，也不收成图标，命中面积才够
    expect(source).toContain("mx-auto hidden max-w-6xl px-4 pb-2 sm:block sm:px-6");
    expect(source).toContain('optionClassName="px-3 py-2"');
    expect(source).not.toContain("optionLabelClassName");
  });
});

describe("disclosure motion", () => {
  /**
   * 折叠区统一走 MotionReveal（按需挂载 + 高度/透明度过渡）与 DisclosureChevron，
   * 不再各自手写箭头旋转时长或给正文套 animate-*：之前三处折叠三种手感。
   */
  it("keeps every disclosure on the shared chevron and reveal", () => {
    for (const file of [
      "components/dashboard-panel.tsx",
      "components/config-rules-section.tsx",
      "components/config-chains-section.tsx",
    ]) {
      const source = readWorkerUi(file);
      expect(source, `${file} 应使用 DisclosureChevron`).toContain("<DisclosureChevron");
      expect(source, `${file} 应使用 MotionReveal`).toContain("<MotionReveal");
      expect(source, `${file} 不应再手写箭头旋转`).not.toMatch(/ChevronDown/u);
    }
  });

  it("keeps hover feedback on list buttons free of translate", () => {
    // 带文字的按钮 hover 位移会被提升为合成层，与「文字只驱动 opacity」相悖
    const source = readWorkerUi("components/subscriptions-panel.tsx");
    expect(source).not.toMatch(/hover:-?translate-/u);
  });
});
