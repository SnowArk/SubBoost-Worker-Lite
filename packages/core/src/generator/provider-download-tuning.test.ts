import { describe, expect, it } from "vitest";
import type { ParsedNode } from "@subboost/core/types/node";
import { generateClashConfig } from "./index";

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

function build(userConfig: Record<string, unknown>, options: { proxyGroupNameOverrides?: Record<string, string> } = {}) {
  const config = generateClashConfig({
    nodes: [ssNode("Node A")],
    userConfig: { enabledGroups, customRules: [], ...userConfig },
    ...options,
  });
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
});
