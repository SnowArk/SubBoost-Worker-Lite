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

  it("shrinks the drawer into a bottom sheet on narrow screens and docks right on desktop", () => {
    const source = readSharedUi("components/ui/drawer.tsx");
    expect(source).toContain("max-h-[92dvh]");
    expect(source).toContain("safe-area-inset-bottom");
    expect(source).toContain("sm:h-dvh");
    expect(source).toContain("sm:border-l");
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
    { id: "subscriptions", label: "订阅配置" },
    { id: "status", label: "刷新状态" },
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

  it("keeps the header actions compact at 375px and shows the title alongside brand", () => {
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

    // 刷新在移动端降级为图标按钮，桌面展示文字按钮；低频项收进统一系统菜单
    expect(html).toContain('aria-label="立即刷新"');
    expect(html).toContain('aria-label="系统菜单"');
    expect(html).toContain("hidden sm:inline-flex");
    // 右侧仅 2 个按钮，375px 下完整保留品牌标题
    expect(html).toContain("SubBoost Lite");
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
      expect(source, `${file} 行内操作应换行到第二行`).toContain("flex flex-col gap-2.5 rounded-xl border");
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
  it("uses a single-row solid fixed top bar without transform, transition or backdrop-blur", () => {
    const source = readWorkerUi("components/app-shell.tsx");
    const headerTag = /<header[\s\S]*?>/u.exec(source)?.[0] ?? "";
    expect(headerTag).not.toBe("");
    expect(headerTag).toContain("fixed");
    expect(headerTag).toContain("h-14");
    expect(headerTag).toContain("bg-header");
    expect(headerTag).not.toContain("backdrop-blur");
    expect(headerTag, "固定顶栏不得使用位移类").not.toMatch(/\b-?translate-[xy]-/u);
    expect(headerTag, "固定顶栏不得过渡").not.toMatch(/\btransition-/u);
    expect(headerTag, "固定顶栏不得缩放").not.toMatch(/\bscale-\d/u);
    expect(source).not.toContain("backdrop-blur");
  });

  it("keeps desktop nav hidden on phones and mutually exclusive with bottom tab bar", () => {
    const source = readWorkerUi("components/app-shell.tsx");
    expect(source).toContain("hidden min-w-0 flex-1 justify-center sm:flex");
    expect(source).toContain("sm:hidden");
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
