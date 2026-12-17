import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "./app-shell";
import { ConfigPanel } from "./config-panel";
import { DashboardPanel } from "./dashboard-panel";
import { NodeNameTemplateEditor } from "./node-name-template-editor";
import { NodeRenameEditor } from "./node-rename-editor";
import { SourcesPanel } from "./sources-panel";
import { SourceNodesInline } from "./source-nodes-inline";
import { StatusPanel } from "./status-panel";
import {
  AgeSection,
  AgeSetupHint,
  ImportLinksSection,
} from "./subscription-share-sections";
import { SubscriptionShareContent, SubscriptionShareDialog } from "./subscription-share-dialog";
import { SubscriptionsPanel } from "./subscriptions-panel";
import { TokenGate } from "./token-gate";
import type { AppState, DashboardStats, SourceNodesResponse } from "../lib/types";

const STATE: AppState = {
  app: { name: "SubBoost Lite", version: "1.27.0" },
  sources: [
    {
      id: "s1",
      name: "机场 A",
      kind: "remote",
      url: "https://example.com/sub?token=secret",
      enabled: true,
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
    },
    {
      id: "s2",
      name: "手动节点",
      kind: "manual",
      manualText: "ss://abc",
      enabled: false,
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
    },
  ],
  subscriptions: [
    {
      id: "sub1",
      name: "默认订阅",
      sourceIds: [],
      sourceMode: "all",
      chainIds: [],
      monitorNodeIds: [],
      customConfigEnabled: false,
      link: "https://worker.example.com/sub/tokenvalue",
      ageLink: "https://worker.example.com/age/agetokenvalue",
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
    },
  ],
  config: { mixedPort: 7897 },
  configIsDefault: true,
  status: {
    lastRunAt: "2026-10-12T00:00:00.000Z",
    lastTrigger: "cron",
    durationMs: 1234,
    sources: [{ sourceId: "s1", ok: true, nodeCount: 12 }],
    subscriptions: [{ subscriptionId: "sub1", ok: true, nodeCount: 12 }],
  },
};

const noopAsync = async () => {};

beforeEach(() => {
  // AppShell 的初始主题读取需要 document，这里提供最小替身
  const documentStub = {
    documentElement: { getAttribute: () => "dark", setAttribute: () => {} },
    querySelector: () => null,
  };
  vi.stubGlobal("document", documentStub);
});

describe("admin UI rendering", () => {
  it("renders the token gate without embedding any secret", () => {
    const html = renderToStaticMarkup(React.createElement(TokenGate, { onAuthenticated: () => {} }));
    expect(html).toContain("访问 token");
    expect(html).not.toContain("ADMIN_TOKEN=");
    expect(html).not.toContain("ENCRYPTION_KEY=");
  });

  it("renders the app shell with the app name and version", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        AppShell,
        { title: STATE.app.name, version: STATE.app.version, onLogout: () => {} },
        React.createElement("p", null, "content")
      )
    );
    expect(html).toContain("SubBoost Lite");
    expect(html).toContain("v1.27.0");
    expect(html).toContain("content");
  });

  it("renders the nav as a segmented tablist with the active page selected", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        AppShell,
        {
          title: STATE.app.name,
          version: STATE.app.version,
          onLogout: () => {},
          navItems: [
            { id: "dashboard", label: "仪表板" },
            { id: "sources", label: "源管理", badge: 2 },
          ],
          activeNav: "sources",
          onNavigate: () => {},
        },
        React.createElement("p", null, "content")
      )
    );
    // 导航是 tablist + tab，滑块靠 layoutId 跟随，不再手写定位
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="主导航"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("源管理");
  });

  it("renders the status panel as a health board with a one-line verdict", () => {
    const html = renderToStaticMarkup(
      React.createElement(StatusPanel, { state: STATE, onRefresh: noopAsync, refreshing: false })
    );
    expect(html).toContain("刷新状态");
    expect(html).toContain("全部刷新");
    expect(html).not.toContain("立即刷新");
    expect(html).toContain("机场 A");
    expect(html).toContain("默认订阅");
    expect(html).toContain("12");
    // 结论条是看板的核心：全部成功要一眼看得出来
    expect(html).toContain("全部成功");
    expect(html).toContain("节点总数");
    // 源行讲抓取结果，订阅行讲写入结果，文案必须能区分两者
    expect(html).toContain("已获取到 12 个节点");
    expect(html).toContain("已写入 12 个节点");
  });

  it("renders per-source and per-subscription refresh buttons and omits deleted entries", () => {
    const withDeleted = {
      ...STATE,
      status: {
        ...STATE.status!,
        sources: [
          ...STATE.status!.sources,
          { sourceId: "deleted-source", ok: true, nodeCount: 1 },
        ],
        subscriptions: [
          ...STATE.status!.subscriptions,
          { subscriptionId: "deleted-sub", ok: true, nodeCount: 1 },
        ],
      },
    };
    const html = renderToStaticMarkup(
      React.createElement(StatusPanel, {
        state: withDeleted,
        onRefresh: noopAsync,
        refreshing: false,
        onRefreshSource: noopAsync,
        onRefreshSubscription: noopAsync,
        refreshingTarget: { kind: "source", id: "s1" },
      })
    );
    expect(html).toContain('aria-label="刷新源 机场 A"');
    expect(html).toContain('aria-label="刷新源 手动节点"');
    expect(html).toContain('aria-label="刷新订阅 默认订阅"');
    expect(html).toContain("尚未刷新");
    expect(html).not.toContain('aria-label="刷新源 deleted-source"');
    expect(html).not.toContain('aria-label="刷新订阅 deleted-sub"');
    expect(html).toContain('aria-busy="true"');
  });

  it("surfaces a failing source inline instead of hiding it in a column", () => {
    const failing = {
      ...STATE,
      status: {
        ...STATE.status!,
        sources: [
          { sourceId: "s1", ok: false, error: "上游返回 502" },
          { sourceId: "s2", ok: true, nodeCount: 4 },
        ],
      },
    };
    const html = renderToStaticMarkup(
      React.createElement(StatusPanel, { state: failing, onRefresh: noopAsync, refreshing: false })
    );
    expect(html).toContain("部分失败");
    expect(html).toContain("上游返回 502");
    expect(html).toContain('<span class="sr-only">失败</span>');
    expect(html).toContain('<span class="sr-only">成功</span>');
    expect(html).toContain("手动节点");
    // 条形宽度必须与显示的百分比同源，不能用组内归一（否则 40% 会画满）
    expect(html).not.toContain("width:80%");
  });

  it("displays skipped sources with a 跳过 badge in the status panel", () => {
    const withSkipped = {
      ...STATE,
      status: {
        ...STATE.status!,
        sources: [
          { sourceId: "s1", ok: true, nodeCount: 12 },
          { sourceId: "s2", ok: true, skipped: true },
        ],
        // filteredCount 由生成时的去重与筛选算出，随订阅行一起展示
        subscriptions: [{ subscriptionId: "sub1", ok: true, nodeCount: 15, filteredCount: 3 }],
      },
    };
    const html = renderToStaticMarkup(
      React.createElement(StatusPanel, { state: withSkipped, onRefresh: noopAsync, refreshing: false })
    );
    expect(html).toContain("手动节点");
    expect(html).toContain("跳过");
    expect(html).toContain("1 个源跳过");
    expect(html).toContain("已跳过 1 个源");
    expect(html).toContain("已写入 15 个节点，3 个已过滤");
  });

  it("shows the last successful refresh time when the latest run failed", () => {
    const failed = {
      ...STATE,
      status: {
        ...STATE.status!,
        ok: false,
        error: "定时刷新失败",
        lastSuccessAt: "2026-10-09T00:00:00.000Z",
      },
    };
    const html = renderToStaticMarkup(
      React.createElement(StatusPanel, { state: failed, onRefresh: noopAsync, refreshing: false })
    );
    expect(html).toContain("最近一次刷新未完成：定时刷新失败");
    expect(html).toContain("上次成功刷新在");
    expect(html).toContain("上次成功");
  });

  it("renders the sources panel with both source kinds", () => {
    const html = renderToStaticMarkup(
      React.createElement(SourcesPanel, { state: STATE, onSave: noopAsync })
    );
    expect(html).toContain("源管理");
    expect(html).toContain("机场 A");
    expect(html).toContain("手动节点");
    expect(html).toContain("远程");
    expect(html).toContain("手动");
  });
  it("exposes a labelled drag handle on every card across the three lists", () => {
    const sources = renderToStaticMarkup(
      React.createElement(SourcesPanel, { state: STATE, onSave: noopAsync, onReorder: noopAsync })
    );
    expect(sources).toContain("拖动排序 机场 A");
    expect(sources).toContain("拖动排序 手动节点");
    const subscriptions = renderToStaticMarkup(
      React.createElement(SubscriptionsPanel, {
        state: STATE,
        onCreate: noopAsync,
        onReorder: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
      })
    );
    expect(subscriptions).toContain("拖动排序 默认订阅");
    const status = renderToStaticMarkup(
      React.createElement(StatusPanel, {
        state: STATE,
        onRefresh: noopAsync,
        refreshing: false,
        onReorderSources: noopAsync,
        onReorderSubscriptions: noopAsync,
      })
    );
    expect(status).toContain("拖动排序 机场 A");
    expect(status).toContain("拖动排序 默认订阅");
  });


  it("renders the subscriptions panel with the truncated link", () => {
    const html = renderToStaticMarkup(
      React.createElement(SubscriptionsPanel, {
        state: STATE,
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
      })
    );
    expect(html).toContain("订阅链接");
    expect(html).toContain("默认订阅");
    expect(html).toContain("https://worker.example.com/sub/tokenvalue");
    expect(html).toContain("分享 默认订阅 二维码");
    // 与「源管理」一致：订阅也走卡片列表，不再用表格
    expect(html).not.toContain("<table");
    expect(html).not.toContain("<thead");
    expect(html).toContain("<ul");
    expect(html).toContain("<li");
    // 卡片轮廓：表格行做不出圆角边框与行间距
    expect(html).toContain("border-card-border");
  });

  it("renders the share content with the link and security hint", () => {
    const html = renderToStaticMarkup(
      React.createElement(SubscriptionShareContent, { subscription: STATE.subscriptions[0] })
    );
    expect(html).toContain("默认订阅");
    expect(html).toContain("https://worker.example.com/sub/tokenvalue");
    expect(html).toContain("复制链接");
    expect(html).toContain("保存二维码");
    expect(html).toContain("打开链接");
    expect(html).toContain("链接等同于访问凭据");
    expect(html).toContain("<canvas");
    // 弹窗加宽后是左右两区：宽屏两列网格，窄屏堆叠
    expect(html).toContain("md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]");
  });

  it("renders one-click import links for every supported client", () => {
    const html = renderToStaticMarkup(
      React.createElement(SubscriptionShareContent, { subscription: STATE.subscriptions[0] })
    );
    for (const prefix of [
      "clash://install-config?url=",
      "mihomo://install-config?url=",
      "stash://install-config?url=",
      "shadowrocket://add/sub://",
      "sing-box://import-remote-profile?url=",
      "v2rayng://install-sub?url=",
      "hiddify://import/",
    ]) {
      expect(html).toContain(prefix);
    }
    expect(html).toContain("一键导入");
  });

  it("warns that the client decides the node order, not the sorting canvas", () => {
    const html = renderToStaticMarkup(
      React.createElement(SubscriptionShareContent, { subscription: STATE.subscriptions[0] })
    );
    // 顺序问题定位在客户端（v2rayN 两趟导入 + 不重排已有条目），这里守住那条说明
    expect(html).toContain("客户端里的节点顺序由客户端自己决定");
    expect(html).toContain("YAML 订阅仍按画布顺序输出");
  });

  it("only shows the age block when the worker reports the capability", () => {
    const withoutAge = renderToStaticMarkup(
      React.createElement(SubscriptionShareContent, { subscription: STATE.subscriptions[0] })
    );
    expect(withoutAge).not.toContain("age 加密订阅");

    const withAge = renderToStaticMarkup(
      React.createElement(SubscriptionShareContent, {
        subscription: STATE.subscriptions[0],
        age: {
          enabled: true,
          only: false,
          recipients: ["age1demoexampleexampleexampleexample"],
          misconfigured: false,
        },
      })
    );
    expect(withAge).toContain("age 加密订阅");
    expect(withAge).toContain("https://worker.example.com/age/agetokenvalue");
    // 公钥只展示首尾片段，避免把整串塞进弹窗
    expect(withAge).toContain("age1demoexam…mple");
    expect(withAge).toContain("一键导入");
  });

  it("drops the import links and short links when the instance only serves ciphertext", () => {
    const html = renderToStaticMarkup(
      React.createElement(SubscriptionShareContent, {
        subscription: {
          ...STATE.subscriptions[0],
          shortLink: "https://worker.example.com/s/shortcode",
        },
        age: { enabled: true, only: true, recipients: ["age1demo"], misconfigured: false },
      })
    );
    expect(html).not.toContain("一键导入");
    expect(html).not.toContain("/sub/tokenvalue");
    expect(html).not.toContain("/s/shortcode");
    expect(html).toContain("/age/agetokenvalue");
    expect(html).toContain("只输出 age 密文");
  });

  it("warns when AGE_RECIPIENT is misconfigured", () => {
    const html = renderToStaticMarkup(
      React.createElement(SubscriptionShareContent, {
        subscription: STATE.subscriptions[0],
        age: { enabled: false, only: false, recipients: [], misconfigured: true },
      })
    );
    expect(html).toContain("AGE_RECIPIENT 配置无效");
    expect(html).not.toContain("age 加密订阅");
  });


  it("keeps only the age and share actions on every subscription card", () => {
    const html = renderToStaticMarkup(
      React.createElement(SubscriptionsPanel, {
        state: {
          ...STATE,
          subscriptions: [{ ...STATE.subscriptions[0], sourceIds: ["s1"], sourceMode: "explicit" }],
          capabilities: {
            age: {
              enabled: true,
              only: false,
              recipients: ["age1demoexampleexampleexampleexample"],
              misconfigured: false,
            },
          },
        },
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
      })
    );
    expect(html).toContain("默认订阅 的 age 加密订阅");
    // 「一键导入」已并入分享订阅弹窗，卡片上不再保留这个独立入口
    expect(html).not.toContain("一键导入");
    // age 按钮排在二维码按钮之前：DOM 顺序即视觉顺序（往二维码左边加）
    expect(html.indexOf("默认订阅 的 age 加密订阅")).toBeLessThan(
      html.indexOf("分享 默认订阅 二维码")
    );
  });

  it("renders the shared import and age sections", () => {
    const imports = renderToStaticMarkup(
      React.createElement(ImportLinksSection, {
        link: "https://worker.example.com/sub/tokenvalue",
        name: "默认订阅",
      })
    );
    expect(imports).toContain("clash://install-config?url=");
    expect(imports).toContain("一键导入");

    const age = renderToStaticMarkup(
      React.createElement(AgeSection, {
        link: "https://worker.example.com/age/agetokenvalue",
        age: {
          enabled: true,
          only: false,
          recipients: ["age1demoexampleexampleexampleexample"],
          misconfigured: false,
        },
      })
    );
    expect(age).toContain("https://worker.example.com/age/agetokenvalue");
    expect(age).toContain("复制加密链接");
  });

  it("points to the deployment doc when age is not configured", () => {
    const html = renderToStaticMarkup(React.createElement(AgeSetupHint));
    expect(html).toContain("还没配置 age 公钥");
    expect(html).toContain("查看部署与使用文档");
    // 未配置时点开 age 弹窗必须给出可点的文档地址
    expect(html).toContain("/blob/main/docs/age-encryption.md");
  });

  it("keeps long source names inside shrinkable badges", () => {
    // 长中文源名曾经把 Badge 撑开并挤走同一行的订阅名：
    // 现在省略号由 Badge 内部的 span 负责，Badge 自身允许收缩并带完整名称的 title
    const longName = "示例源 A（手动节点）超长名称用于验证胶囊截断行为";
    const html = renderToStaticMarkup(
      React.createElement(SubscriptionsPanel, {
        state: {
          ...STATE,
          sources: [{ ...STATE.sources[0], name: longName }],
          subscriptions: [{ ...STATE.subscriptions[0], sourceIds: ["s1"], sourceMode: "explicit" }],
        },
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
      })
    );
    expect(html).toContain(`title="${longName}"`);
    // 截断落在内部文本容器上，而不是 inline-flex 的 Badge 本身
    expect(html).toContain('<span class="min-w-0 truncate">');
    expect(html).toContain("min-w-0 max-w-[min(100%,11rem)]");
    // 名称与胶囊同处一个可收缩容器，名称不会再被胶囊顶出去
    expect(html).toContain("flex min-w-0 flex-wrap items-center gap-2");
  });

  it("offers the short link entry and shows both links once generated", () => {
    const withoutShort = renderToStaticMarkup(
      React.createElement(SubscriptionShareContent, {
        subscription: STATE.subscriptions[0],
        onCreateShortLink: () => {},
      })
    );
    expect(withoutShort).toContain("生成短链");
    expect(withoutShort).toContain("https://worker.example.com/sub/tokenvalue");
    expect(withoutShort).not.toContain("取消短链");
    expect(withoutShort).not.toContain("轮换短链");
    // 未生成短链时不能出现「原始链接」这种有短链才成立的说法
    expect(withoutShort).not.toContain("原始链接");

    const withShort = renderToStaticMarkup(
      React.createElement(SubscriptionShareContent, {
        subscription: {
          ...STATE.subscriptions[0],
          shortLink: "https://worker.example.com/s/abc123XY",
        },
        onCreateShortLink: () => {},
        onCopyShortLink: () => {},
        onRevokeShortLink: () => {},
        onRotateShortLink: () => {},
      })
    );
    expect(withShort).toContain("https://worker.example.com/s/abc123XY");
    expect(withShort).toContain("复制短链");
    expect(withShort).toContain("取消短链");
    expect(withShort).toContain("轮换短链");
    // 原链接仍要完整可读：已经在用的客户端还指望着它
    expect(withShort).toContain("原始链接：https://worker.example.com/sub/tokenvalue");
    expect(withShort).not.toContain("生成短链");
  });

  it("renders a dedicated short link button per subscription", () => {
    // 未生成：卡片上有独立的「生成短链」按钮，不需要先打开分享弹窗
    const withoutShort = renderToStaticMarkup(
      React.createElement(SubscriptionsPanel, {
        state: STATE,
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
        onCreateShortLink: noopAsync,
        onRevokeShortLink: noopAsync,
        onRotateShortLink: noopAsync,
      })
    );
    expect(withoutShort).toContain("生成短链");
    expect(withoutShort).not.toContain("取消短链");
    expect(withoutShort).not.toContain("轮换短链");

    // 已生成：卡片上只留短码与「复制短链」，取消 / 轮换只出现在分享弹窗里
    const withShort = renderToStaticMarkup(
      React.createElement(SubscriptionsPanel, {
        state: {
          ...STATE,
          subscriptions: [
            { ...STATE.subscriptions[0], shortLink: "https://worker.example.com/s/abc123XY" },
          ],
        },
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
        onCreateShortLink: noopAsync,
        onRevokeShortLink: noopAsync,
        onRotateShortLink: noopAsync,
      })
    );
    expect(withShort).toContain("短链 https://worker.example.com/s/abc123XY");
    // 短链行保留完整短链的悬停提示：图标只是行首标记，文本不能被压成省略号
    expect(withShort).toContain('title="https://worker.example.com/s/abc123XY"');
    expect(withShort).toContain("复制短链");
    expect(withShort).not.toContain("取消短链");
    expect(withShort).not.toContain("轮换短链");
    expect(withShort).not.toContain("生成短链");

    // 父级只给了生成入口：取消/轮换没有处理器就不渲染，避免点了没反应
    const noHandlers = renderToStaticMarkup(
      React.createElement(SubscriptionsPanel, {
        state: {
          ...STATE,
          subscriptions: [
            { ...STATE.subscriptions[0], shortLink: "https://worker.example.com/s/abc123XY" },
          ],
        },
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
        onCreateShortLink: noopAsync,
      })
    );
    expect(noHandlers).toContain("复制短链");
    expect(noHandlers).not.toContain("取消短链");
    expect(noHandlers).not.toContain("轮换短链");

    // 连生成入口都没有时，整块短链 UI 都不出现
    const noHandler = renderToStaticMarkup(
      React.createElement(SubscriptionsPanel, {
        state: STATE,
        onCreate: noopAsync,
        onRotate: noopAsync,
        onDelete: noopAsync,
      })
    );
    expect(noHandler).not.toContain("生成短链");
  });

  it("keeps the share dialog closed until a subscription is selected", () => {
    // Dialog 走 Portal，静态渲染下只验证关闭态不透传链接
    const html = renderToStaticMarkup(
      React.createElement(SubscriptionShareDialog, { subscription: null, onClose: () => {} })
    );
    expect(html).not.toContain("分享订阅");
    expect(html).not.toContain("https://worker.example.com/sub/tokenvalue");
  });

  it("renders the config rules section as script-style sections", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfigPanel, {
        state: STATE,
        section: "rules",
        onSectionChange: () => {},
        onSave: noopAsync,
        onReset: noopAsync,
      })
    );
    expect(html).toContain("生成配置");
    // 「默认配置」是这份全局配置的名字，不能再写「当前使用默认配置」，否则与订阅跟随默认配置混为一谈
    expect(html).toContain("默认配置");
    expect(html).toContain("尚未修改，等于内置默认值");
    expect(html).not.toContain("当前使用默认配置");
    // 规则与高级 JSON 是同一页上的两个子页
    expect(html).toContain('aria-label="生成配置分区"');
    expect(html).toContain("高级 JSON");
    // 规则与规则集设置 + 分流代理组 + 自定义代理组 + 自定义规则集 + 自定义完整规则 + 只读预览
    expect(html).toContain("规则与规则集设置");
    expect(html).toContain('aria-label="规则集 URL"');
    expect(html).toContain("分流代理组");
    expect(html).toContain("精简版 (7 组)");
    expect(html).toContain("标准版 (14 组)");
    expect(html).toContain("完整版 (33 组)");
    expect(html).toContain("自定义代理组");
    expect(html).toContain("自定义规则集");
    expect(html).toContain('aria-label="自定义完整规则"');
    // 最终规则预览默认收起，不渲染规则行
    expect(html).toContain("最终规则预览");
    expect(html).not.toContain("MATCH,🐟 漏网之鱼");
    // 没有修改时不挂载保存条
    expect(html).not.toContain("data-config-save-bar");
    // 默认配置这一侧没有「自定义配置」开关，可编辑对象通过「配置对象」下拉切换
    expect(html).toContain('aria-label="配置对象"');
    expect(html).not.toContain(">自定义配置</span>");
  });

  it("renders a subscription that follows the default config as read-only with the custom switch off", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfigPanel, {
        state: STATE,
        section: "rules",
        subscriptionId: "sub1",
        onSectionChange: () => {},
        onSave: noopAsync,
        onReset: noopAsync,
      })
    );
    expect(html).toContain("「默认订阅」的生成配置");
    expect(html).toContain("当前使用默认配置");
    // 跟随默认配置时没有可编辑的分区：只有打开开关后才会出现
    expect(html).not.toContain('aria-label="生成配置分区"');
    expect(html).not.toContain("分流代理组");
    expect(html).toContain("这条订阅正在使用默认配置");
    // 页面上唯一的开关就是「自定义配置」，处于关闭状态
    expect(html).toContain(">自定义配置</span>");
    expect(html.match(/role="switch"/gu)).toHaveLength(1);
    expect(html).toMatch(/role="switch"[^>]*aria-checked="false"/u);
    expect(html).not.toContain("data-config-save-bar");
  });

  it("renders a subscription with its own config from that config, not from the default one", () => {
    const customConfig = { mixedPort: 7001, enabledGroups: ["select", "final"], ruleOrder: [] };
    const html = renderToStaticMarkup(
      React.createElement(ConfigPanel, {
        state: {
          ...STATE,
          config: { mixedPort: 7897 },
          subscriptions: [{ ...STATE.subscriptions[0], customConfigEnabled: true, customConfig }],
        },
        section: "base",
        subscriptionId: "sub1",
        onSectionChange: () => {},
        onSave: noopAsync,
        onReset: noopAsync,
      })
    );
    expect(html).toContain("当前使用自定义配置");
    // 混合端口读的是订阅自己的配置，不是默认配置的 7897
    expect(html).toContain('value="7001"');
    expect(html).not.toContain('value="7897"');
    // 「自定义配置」开关排在分区前面，是页面上的第一个开关
    const firstSwitch = html.indexOf('role="switch"');
    expect(html.slice(firstSwitch, html.indexOf(">", firstSwitch))).toContain('aria-checked="true"');
    // 默认配置那侧的「恢复默认」会删除整份配置；订阅这一侧换成只覆盖草稿的「重新加载默认配置」
    expect(html).toContain("重新加载默认配置</button>");
  });

  it("renders the config base & DNS section", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfigPanel, {
        state: STATE,
        section: "base",
        onSectionChange: () => {},
        onSave: noopAsync,
        onReset: noopAsync,
      })
    );
    expect(html).toContain("基础运行参数");
    expect(html).toContain("基础和DNS配置");
    expect(html).toContain('aria-label="混合端口"');
    expect(html).toContain('aria-label="基础和 DNS 配置 YAML"');
    expect(html).not.toContain("分流代理组");
  });

  it("renders the config JSON section with the raw text", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfigPanel, {
        state: STATE,
        section: "json",
        onSectionChange: () => {},
        onSave: noopAsync,
        onReset: noopAsync,
      })
    );
    expect(html).toContain('aria-label="生成配置 JSON"');
    expect(html).toContain("mixedPort");
    expect(html).not.toContain("分流代理组");
  });
});

const STATS: DashboardStats = {
  generatedAt: "2026-10-12T00:00:00.000Z",
  sources: { total: 2, enabled: 1, remote: 1, manual: 1 },
  subscriptions: { total: 1, allSources: 1, scoped: 0 },
  nodes: {
    total: 12,
    renamed: 2,
    protocols: [
      { type: "ss", count: 8 },
      { type: "vless", count: 4 },
    ],
  },
  sourceStats: [
    {
      sourceId: "s1",
      name: "机场 A",
      kind: "remote",
      enabled: true,
      nodeCount: 12,
      renamedCount: 2,
      fetchedAt: "2026-10-12T00:00:00.000Z",
      ok: true,
      protocols: [{ type: "ss", count: 8 }],
    },
    {
      sourceId: "s2",
      name: "手动节点",
      kind: "manual",
      enabled: false,
      nodeCount: 0,
      renamedCount: 0,
      fetchedAt: null,
      ok: null,
      protocols: [],
    },
  ],
  lastRun: {
    at: "2026-10-12T00:00:00.000Z",
    trigger: "cron",
    durationMs: 1234,
    sourceOk: 1,
    sourceFailed: 0,
    subscriptionOk: 1,
    subscriptionFailed: 0,
  },
  warnings: [],
};

describe("dashboard and node rename rendering", () => {
  it("renders the dashboard with stats, protocols and source health", () => {
    const html = renderToStaticMarkup(
      React.createElement(DashboardPanel, {
        state: STATE,
        stats: STATS,
        onRefresh: noopAsync,
        onNavigate: () => {},
      })
    );
    expect(html).toContain("最近刷新");
    expect(html).toContain("协议分布");
    expect(html).toContain("源健康");
    expect(html).toContain("12");
    expect(html).toContain("机场 A");
    expect(html).toContain("运行正常");
  });

  it("puts every dashboard card on the spotlight surface", () => {
    const html = renderToStaticMarkup(
      React.createElement(DashboardPanel, {
        state: STATE,
        stats: STATS,
        onRefresh: noopAsync,
        onNavigate: () => {},
      })
    );
    // 概览卡 + 4 张指标卡 + 协议分布 + 源健康 + 快捷操作，每张卡一个光斑层
    expect(html.match(/data-testid="spotlight-layer"/g) ?? []).toHaveLength(8);
    for (const title of ["协议分布", "源健康", "快捷操作"]) {
      expect(html).toContain(title);
    }
  });

  it("lights the warning card with the amber glow instead of the brand glow", () => {
    const html = renderToStaticMarkup(
      React.createElement(DashboardPanel, {
        state: STATE,
        stats: {
          ...STATS,
          warnings: [{ level: "warning", message: "还没有添加任何源。" }],
        },
        onRefresh: noopAsync,
        onNavigate: () => {},
      })
    );
    // 提醒卡是琥珀语义卡，套品牌蓝紫光斑会和描边、徽标、提示条打架
    expect(html.match(/data-testid="spotlight-layer"/g) ?? []).toHaveLength(9);
    expect(html).toContain("var(--glow-warning)");
    expect(html).toContain("hover:border-warning-note-border");
  });

  it("falls back to the state data when dashboard stats are unavailable", () => {
    const html = renderToStaticMarkup(
      React.createElement(DashboardPanel, {
        state: STATE,
        stats: null,
        onRefresh: noopAsync,
        onNavigate: () => {},
      })
    );
    expect(html).toContain("源健康");
    expect(html).toContain("机场 A");
  });

  it("renders parsed node names and protocols with rename inputs", () => {
    const html = renderToStaticMarkup(
      React.createElement(NodeRenameEditor, {
        nodes: [
          { key: "0123456789abcdef", name: "香港 01", originName: "香港 01", type: "ss", renamed: false },
          { key: "fedcba9876543210", name: "日本 02", originName: "日本 02", type: "vless", renamed: false },
        ],
        renames: {},
        onChange: () => {},
      })
    );
    expect(html).toContain("共 2 个节点");
    expect(html).toContain("香港 01");
    expect(html).toContain("vless");
    expect(html).toContain("重命名节点 香港 01");
  });

  it("marks renamed nodes in the editor", () => {
    const html = renderToStaticMarkup(
      React.createElement(NodeRenameEditor, {
        nodes: [
          { key: "0123456789abcdef", name: "香港 01", originName: "香港 01", type: "ss", renamed: true },
        ],
        renames: { "0123456789abcdef": "HK-01" },
        onChange: () => {},
      })
    );
    expect(html).toContain("已改名 1 个");
    expect(html).toContain("原名 香港 01");
  });

  it("marks rule-renamed nodes with a source badge", () => {
    const html = renderToStaticMarkup(
      React.createElement(NodeRenameEditor, {
        nodes: [
          {
            key: "0123456789abcdef",
            name: "[ss] 香港 01",
            originName: "香港 01",
            type: "ss",
            renamed: true,
            renameSource: "template",
          },
        ],
        renames: {},
        onChange: () => {},
      })
    );
    expect(html).toContain("模板");
    expect(html).toContain("原名 香港 01");
  });

  it("renders the naming template editor with variable buttons and a live preview", () => {
    const html = renderToStaticMarkup(
      React.createElement(NodeNameTemplateEditor, {
        template: "{protocol}-{port} {name}",
        onChange: () => {},
        nodes: [
          { key: "0123456789abcdef", name: "香港 01", originName: "香港 01", type: "ss", port: 8388, renamed: false },
          { key: "fedcba9876543210", name: "日本 02", originName: "日本 02", type: "vless", port: 443, renamed: false },
        ],
      })
    );
    expect(html).toContain("命名模板");
    // 十一个变量按钮
    expect(html).toContain("代理协议");
    expect(html).toContain("IP");
    expect(html).toContain("端口");
    expect(html).toContain("服务器");
    expect(html).toContain("节点名");
    expect(html).toContain("源名称");
    expect(html).toContain("地区国旗");
    expect(html).toContain("地区名称");
    expect(html).toContain("地区码");
    expect(html).toContain("序号");
    expect(html).toContain("{region}");
    // 内联预览：所有节点都改名，并显示前后对比
    expect(html).toContain("改名 2 个节点");
    expect(html).toContain("ss-8388 香港 01");
  });

  it("previews {regionCode} and the padded {index:2} the way the worker renders them", () => {
    const html = renderToStaticMarkup(
      React.createElement(NodeNameTemplateEditor, {
        template: "{regionCode}{index:2} {name}",
        onChange: () => {},
        nodes: [
          { key: "0123456789abcdef", name: "HK 香港 01", originName: "HK 香港 01", type: "ss", renamed: false },
          { key: "fedcba9876543210", name: "JP 东京 02", originName: "JP 东京 02", type: "vless", renamed: false },
        ],
      })
    );
    expect(html).toContain("HK01 HK 香港 01");
    expect(html).toContain("JP02 JP 东京 02");
  });

  it("wraps an over-long preview name instead of widening the dialog", () => {
    // 预览行曾用 truncate（white-space: nowrap）：长名字按内容宽度参与布局，
    // 把弹窗的 grid 轨道撑宽，右侧整块被裁掉。这里守住「可折行」这条机制。
    const longName = `node-${"x".repeat(90)}`;
    const html = renderToStaticMarkup(
      React.createElement(NodeNameTemplateEditor, {
        template: "{name}-tail",
        onChange: () => {},
        nodes: [
          { key: "0123456789abcdef", name: longName, originName: longName, type: "ss", renamed: false },
        ],
      })
    );
    expect(html).not.toContain("truncate");
    expect(html).toContain("break-all");
    expect(html).toContain(`${longName}-tail`);
  });

  it("only shows the monitor variables for monitor sources", () => {
    const plain = renderToStaticMarkup(
      React.createElement(NodeNameTemplateEditor, { template: "", onChange: () => {} })
    );
    expect(plain).not.toContain("服务器名");
    expect(plain).not.toContain("{monitorName}");

    const monitor = renderToStaticMarkup(
      React.createElement(NodeNameTemplateEditor, {
        template: "",
        onChange: () => {},
        monitorVariables: true,
      })
    );
    expect(monitor).toContain("服务器名");
    expect(monitor).toContain("剩余流量");
    expect(monitor).toContain("{monitorUsed}");
    expect(monitor).toContain("｜ 已用/总量");
  });

  it("previews monitor variables and keeps the traffic tail", () => {
    const html = renderToStaticMarkup(
      React.createElement(NodeNameTemplateEditor, {
        template: "{regionCode}{index:2} {monitorName} {monitorLeft}",
        onChange: () => {},
        monitorVariables: true,
        nodes: [
          {
            key: "0123456789abcdef",
            name: "🇸🇬 SG 新加坡 01 ｜ 67.7G/250G",
            originName: "🇸🇬 SG 新加坡 01 ｜ 67.7G/250G",
            type: "direct",
            renamed: false,
            monitor: {
              name: "新加坡 01",
              used: "67.7G",
              total: "250G",
              left: "182G",
              percent: "27%",
              tail: "67.7G/250G",
            },
          },
        ],
      })
    );
    // 模板没写尾巴，预览把它补回去，和保存后生成的名字一致
    expect(html).toContain("SG01 新加坡 01 182G ｜ 67.7G/250G");
  });

  it("keeps the traffic tail for a monitor node whose snapshot has no traffic detail yet", () => {
    // 升级前的快照没有 `_monitor*` 明细，只剩服务器 id：预览也必须认出它是监控节点，
    // 否则会按普通节点改名、丢掉名字里的流量尾巴，与保存后生成的结果对不上。
    const html = renderToStaticMarkup(
      React.createElement(NodeNameTemplateEditor, {
        template: "{regionCode} 改名",
        onChange: () => {},
        monitorVariables: true,
        nodes: [
          {
            key: "0123456789abcdef",
            name: "🇸🇬 SG 新加坡 01 ｜ 67.7G/250G",
            originName: "🇸🇬 SG 新加坡 01 ｜ 67.7G/250G",
            type: "direct",
            renamed: false,
            monitorServerId: "srv-1",
          },
        ],
      })
    );
    expect(html).toContain("SG 改名 ｜ 67.7G/250G");
  });

  it("renders an empty state when the template is blank", () => {
    const html = renderToStaticMarkup(
      React.createElement(NodeNameTemplateEditor, { template: "", onChange: () => {} })
    );
    expect(html).toContain("还没有命名模板");
  });

  it("flags an unknown template variable inline", () => {
    const html = renderToStaticMarkup(
      React.createElement(NodeNameTemplateEditor, {
        template: "{protocol} {protocl}",
        onChange: () => {},
      })
    );
    expect(html).toContain("{protocl}");
    expect(html).toContain("可用变量");
  });

  it("tells which nodes have an empty template variable", () => {
    const html = renderToStaticMarkup(
      React.createElement(NodeNameTemplateEditor, {
        template: "{ip} {name}",
        onChange: () => {},
        nodes: [
          { key: "0123456789abcdef", name: "香港 01", originName: "香港 01", type: "ss", server: "example.org", renamed: false },
        ],
      })
    );
    expect(html).toContain("{ip} 为空");
  });
});

const SOURCE_NODES: SourceNodesResponse = {
  source: { id: "s1", name: "机场 A", kind: "remote", enabled: true, nodeRenames: {} },
  fetchedAt: "2026-10-12T00:00:00.000Z",
  nodeCount: 2,
  renamedCount: 1,
  nodes: [
    {
      key: "0123456789abcdef",
      name: "HK-01",
      originName: "香港 01",
      type: "ss",
      server: "hk.example.com",
      port: 443,
      renamed: true,
    },
    { key: "fedcba9876543210", name: "日本 02", originName: "日本 02", type: "vless", renamed: false },
  ],
  parseErrors: ["第 3 行无法解析"],
};

describe("dashboard source nodes expansion", () => {
  it("renders source health rows as expandable buttons", () => {
    const html = renderToStaticMarkup(
      React.createElement(DashboardPanel, {
        state: STATE,
        stats: STATS,
        onRefresh: noopAsync,
        onNavigate: () => {},
        onLoadNodes: async () => SOURCE_NODES,
      })
    );
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="source-nodes-s1"');
  });

  it("renders the loading placeholder while nodes are being fetched", () => {
    const html = renderToStaticMarkup(
      React.createElement(SourceNodesInline, { state: { status: "loading" } })
    );
    expect(html).toContain("正在读取节点");
  });

  it("renders a retry action when loading the nodes fails", () => {
    const html = renderToStaticMarkup(
      React.createElement(SourceNodesInline, {
        state: { status: "error", message: "读取节点失败" },
        onRetry: () => {},
      })
    );
    expect(html).toContain("读取节点失败");
    expect(html).toContain("重试");
  });

  it("renders the node list with rename hints and parse errors", () => {
    const html = renderToStaticMarkup(
      React.createElement(SourceNodesInline, {
        state: { status: "ready", data: SOURCE_NODES },
        onRetry: () => {},
        onOpenSourceManager: () => {},
      })
    );
    expect(html).toContain("共 2 个节点");
    expect(html).toContain("已改名 1 个");
    expect(html).toContain("抓取于");
    expect(html).toContain("HK-01");
    expect(html).toContain("原名 香港 01");
    expect(html).toContain("hk.example.com:443");
    expect(html).toContain("1 条节点解析失败");
    expect(html).toContain("去改名");
    expect(html).toContain("重新读取节点");
  });

  it("falls back to the empty hint when the source has no nodes", () => {
    const html = renderToStaticMarkup(
      React.createElement(SourceNodesInline, {
        state: {
          status: "ready",
          data: { ...SOURCE_NODES, nodeCount: 0, renamedCount: 0, nodes: [], parseErrors: [] },
        },
        emptyHint: "该源还没有可解析的节点文本。",
      })
    );
    expect(html).toContain("该源还没有可解析的节点文本。");
  });

  it("pages long node lists and notes the preview limit", () => {
    const nodes = Array.from({ length: 35 }, (_unused, index) => ({
      key: `key-${index}`,
      name: `节点 ${index}`,
      originName: `节点 ${index}`,
      type: "ss",
      renamed: false,
    }));
    const html = renderToStaticMarkup(
      React.createElement(SourceNodesInline, {
        state: { status: "ready", data: { ...SOURCE_NODES, nodeCount: 500, nodes } },
      })
    );
    expect(html).toContain("仅列出前 35 个");
    expect(html).toContain("再显示 5 个");
    expect(html).toContain("节点 29");
    expect(html).not.toContain("节点 30");
  });

  it("renders the source name and flag through the template preview", () => {
    const html = renderToStaticMarkup(
      React.createElement(NodeNameTemplateEditor, {
        template: "{flag} {sourceName} {name}",
        onChange: () => {},
        sourceName: "机场 A",
        nodes: [
          { key: "fedcba9876543210", name: "JP 东京 01", originName: "JP 东京 01", type: "vless", renamed: false },
        ],
      })
    );
    expect(html).toContain("🇯🇵 机场 A JP 东京 01");
  });
});