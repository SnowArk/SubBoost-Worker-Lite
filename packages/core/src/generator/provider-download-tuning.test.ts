import { describe, expect, it } from "vitest";
import type { ParsedNode } from "@subboost/core/types/node";
import { generateClashConfig } from "./index";
import { generateChainExitGroups, generateDialerProxyGroups } from "./chain";

function ssNode(name: string): ParsedNode {
  return {
    name,
    type: "ss",
    server: "ss.example.com",
    port: 8388,
    cipher: "aes-128-gcm",
    password: "secret",
  } as ParsedNode;
}

const enabledGroups = ["select", "auto", "cn", "global", "final"];

function build(
  userConfig: Record<string, unknown>,
  options: {
    proxyGroupNameOverrides?: Record<string, string>;
    proxyGroupAdvanced?: Record<string, { groupType?: string }>;
  } = {}
) {
  const config = generateClashConfig({
    nodes: [ssNode("Node A")],
    userConfig: { enabledGroups, customRules: [], ...userConfig },
    ...options,
  } as Parameters<typeof generateClashConfig>[0]);
  const providers = Object.values((config["rule-providers"] ?? {}) as Record<string, Record<string, unknown>>);
  const groups = (config["proxy-groups"] ?? []) as Array<Record<string, unknown>>;
  return { config, providers, groups };
}

describe("规则集下载代理", () => {
  it("默认不带 proxy 字段，内核直连下载", () => {
    const { providers } = build({});
    expect(providers.length).toBeGreaterThan(0);
    for (const provider of providers) expect(provider).not.toHaveProperty("proxy");
  });

  it("指定策略组后每个规则集都带上该组的当前名称", () => {
    const { providers } = build({
      ruleProviderProxy: { kind: "module", id: "select" },
    }, { proxyGroupNameOverrides: { select: "自选节点" } });
    for (const provider of providers) expect(provider.proxy).toBe("🚀 自选节点");
  });

  it("指向本次没有生成的策略组时退回直连，避免悬空引用让内核拒绝配置", () => {
    const { providers } = build({
      ruleProviderProxy: { kind: "module", id: "ai" },
    });
    for (const provider of providers) expect(provider).not.toHaveProperty("proxy");
  });
});

describe("url-test 分组按需测速", () => {
  it("默认保持固定间隔测速", () => {
    const { groups } = build({});
    expect(groups.find((group) => group.name === "⚡ 自动选择")).toMatchObject({ lazy: false });
  });

  it("打开后 url-test 分组只在被使用时测速", () => {
    const { groups } = build({ urlTestLazy: true });
    expect(groups.find((group) => group.name === "⚡ 自动选择")).toMatchObject({ lazy: true });
  });

  it("打开后 fallback 分组同样只在被使用时测速", () => {
    const { groups } = build(
      { urlTestLazy: true },
      { proxyGroupAdvanced: { auto: { groupType: "fallback" } } }
    );
    expect(groups.find((group) => group.name === "⚡ 自动选择")).toMatchObject({ type: "fallback", lazy: true });
  });
});

describe("url-test 切换容差", () => {
  it("默认不输出 tolerance", () => {
    const { groups } = build({});
    expect(groups.find((group) => group.name === "⚡ 自动选择")).not.toHaveProperty("tolerance");
  });

  it("设置后 url-test 分组带上 tolerance，0 视为未设置", () => {
    const { groups } = build({ urlTestTolerance: 50 });
    expect(groups.find((group) => group.name === "⚡ 自动选择")).toMatchObject({ tolerance: 50 });

    const { groups: zeroGroups } = build({ urlTestTolerance: 0 });
    expect(zeroGroups.find((group) => group.name === "⚡ 自动选择")).not.toHaveProperty("tolerance");
  });

  it("容差只写给 url-test，不写给 select 与 fallback 分组", () => {
    const { groups } = build(
      { urlTestTolerance: 50 },
      { proxyGroupAdvanced: { auto: { groupType: "fallback" } } }
    );
    expect(groups.find((group) => group.name === "⚡ 自动选择")).not.toHaveProperty("tolerance");
    expect(groups.find((group) => group.name === "🚀 节点选择")).not.toHaveProperty("tolerance");
  });

  it("中转链的前置组与出口组为 url-test 时同样带上容差", () => {
    const dialerGroups = generateDialerProxyGroups(
      [
        {
          id: "chain-1",
          name: "落地出口 · 前置",
          type: "url-test",
          relayNodes: ["Node A"],
          targetNodes: ["Node B"],
        },
      ],
      "https://probe.example.com/204",
      300,
      [],
      50
    );
    const exitGroups = generateChainExitGroups(
      [
        {
          id: "chain-1",
          name: "落地出口",
          relayGroupName: "落地出口 · 前置",
          landingNodes: ["Node B"],
          relayNodes: ["Node A"],
          exitGroupType: "url-test",
          relayGroupType: "url-test",
        },
      ],
      "https://probe.example.com/204",
      300,
      50
    );
    expect(dialerGroups[0]).toMatchObject({ type: "url-test", tolerance: 50, lazy: true });
    expect(exitGroups[0]).toMatchObject({ type: "url-test", tolerance: 50, lazy: true });
  });

  it("中转链的前置组与出口组为 fallback 时都只在被使用时测速", () => {
    const dialerGroups = generateDialerProxyGroups(
      [
        {
          id: "chain-1",
          name: "落地出口 · 前置",
          type: "fallback",
          relayNodes: ["Node A"],
          targetNodes: ["Node B"],
        },
      ],
      "https://probe.example.com/204",
      300
    );
    const exitGroups = generateChainExitGroups([
      {
        id: "chain-1",
        name: "落地出口",
        relayGroupName: "落地出口 · 前置",
        landingNodes: ["Node B"],
        relayNodes: ["Node A"],
        exitGroupType: "fallback",
        relayGroupType: "fallback",
      },
    ]);
    expect(dialerGroups[0]).toMatchObject({ type: "fallback", lazy: true });
    expect(dialerGroups[0]).not.toHaveProperty("tolerance");
    expect(exitGroups[0]).toMatchObject({ type: "fallback", lazy: true });
  });
});
