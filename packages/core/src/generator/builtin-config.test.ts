import { describe, expect, it } from "vitest";
import type { ParsedNode } from "@subboost/core/types/node";
import { generateClashConfig, generateClashYaml } from "./index";
import { DEFAULT_DNS_CONFIG } from "./dns";
import { isBuiltinRuleKey } from "./rules";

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

describe("内置配置：分流代理组与规则", () => {
  it("默认输出原版 subboost 的标准版 14 个分流代理组与 .mrs 规则集", () => {
    const config = generateClashConfig({
      nodes: [ssNode("Node A"), ssNode("Node B")],
      userConfig: { customRules: [] },
    });
    const groups = (config["proxy-groups"] ?? []) as Array<{ name: string; type: string; proxies: string[] }>;
    const providers = (config["rule-providers"] ?? {}) as Record<string, Record<string, unknown>>;
    const rules = (config.rules ?? []) as string[];

    expect(groups.map((group) => group.name)).toEqual([
      "🚀 节点选择",
      "⚡ 自动选择",
      "🛑 广告拦截",
      "🤖 AI 服务",
      "📹 油管视频",
      "🔍 谷歌服务",
      "Ⓜ️ 微软服务",
      "🍏 苹果服务",
      "📲 电报消息",
      "🐱 代码托管",
      "🏠 私有网络",
      "🔒 国内服务",
      "🌍 非中国",
      "🐟 漏网之鱼",
    ]);
    expect(groups[0]).toMatchObject({
      name: "🚀 节点选择",
      type: "select",
      proxies: ["⚡ 自动选择", "DIRECT", "REJECT", "Node A", "Node B"],
    });
    expect(groups[1]).toMatchObject({
      name: "⚡ 自动选择",
      type: "url-test",
      proxies: ["Node A", "Node B"],
    });
    expect(groups[2].proxies.slice(0, 3)).toEqual(["REJECT", "DIRECT", "🚀 节点选择"]);
    expect(providers["openai"]).toMatchObject({
      type: "http",
      behavior: "domain",
      format: "mrs",
    });
    expect(providers["cn"]).toMatchObject({
      type: "http",
      behavior: "domain",
      format: "mrs",
    });
    expect(rules).toContain("RULE-SET,openai,🤖 AI 服务");
    expect(rules).toContain("RULE-SET,cn,🔒 国内服务");
    expect(rules.at(-1)).toBe("MATCH,🐟 漏网之鱼");
  });

  it("完整版模板输出 33 个内置分流代理组", () => {
    const config = generateClashConfig({
      nodes: [ssNode("Node A")],
      template: "full",
      userConfig: { customRules: [] },
    });
    const groups = (config["proxy-groups"] ?? []) as Array<{ name: string }>;

    expect(groups).toHaveLength(33);
    expect(groups.map((g) => g.name)).toContain("🎮 Steam");
    expect(groups.map((g) => g.name)).toContain("☁️ 云服务");
    expect(groups.map((g) => g.name)).toContain("🛠️ 开发工具");
    expect(groups.map((g) => g.name)).not.toContain("🔞 成人内容");
  });

  it("默认 clash-meta 模式输出防泄露 DNS 与 mihomo 基础字段", () => {
    const yaml = generateClashYaml({
      nodes: [ssNode("Node A")],
      userConfig: { customRules: [] },
    });

    expect(yaml).toContain("- RULE-SET,category-ads-all,🛑 广告拦截");
    expect(yaml).toContain("- RULE-SET,openai,🤖 AI 服务");
    expect(yaml).toMatch(/^dns:/mu);
    expect(yaml).toContain("respect-rules: true");
    expect(yaml).toContain("198.18.0.1/16");
    expect(yaml).toContain("enhanced-mode: fake-ip");
    expect(yaml).toContain("find-process-mode: strict");
    expect(yaml).toContain("geodata-mode: true");
    expect(yaml).toContain("rule-providers:");
  });

  it("显式切到 generic 模式时不输出 mihomo 专属规则、rule-providers 与 dns 段", () => {
    const config = generateClashConfig({
      nodes: [ssNode("Node A")],
      userConfig: {
        ruleMode: "generic",
        customRules: [
          { id: "keep", type: "DOMAIN-SUFFIX", value: "keep.example.com", target: "DIRECT" },
          { id: "geo", type: "GEOSITE", value: "cn", target: "DIRECT" },
          { id: "geoip", type: "GEOIP", value: "CN", target: "DIRECT" },
          { id: "proc", type: "PROCESS-NAME", value: "curl", target: "DIRECT" },
          { id: "net", type: "NETWORK", value: "udp", target: "DIRECT" },
          { id: "and", type: "AND", value: "((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP))", target: "DIRECT" },
        ],
        customRuleSets: [
          {
            id: "example-set",
            name: "示例规则集",
            behavior: "domain",
            path: "geosite/example.mrs",
            target: "DIRECT",
          },
        ],
      },
    });

    expect(Object.keys((config["rule-providers"] ?? {}) as Record<string, unknown>)).toEqual([]);
    const rules = (config.rules ?? []) as string[];
    expect(rules).toContain("DOMAIN-SUFFIX,keep.example.com,DIRECT");
    expect(rules.some((rule) => rule.startsWith("RULE-SET,"))).toBe(false);
    expect(rules.some((rule) => rule.startsWith("GEOSITE,"))).toBe(false);
    expect(rules.some((rule) => rule.startsWith("GEOIP,"))).toBe(false);
    expect(rules.some((rule) => rule.startsWith("PROCESS-NAME,"))).toBe(false);
    expect(rules.some((rule) => rule.startsWith("NETWORK,"))).toBe(false);
    expect(rules.some((rule) => rule.startsWith("AND,"))).toBe(false);
    expect(rules.at(-1)).toBe("MATCH,🐟 漏网之鱼");
    expect(config["find-process-mode"]).toBeUndefined();
    expect(config["geodata-mode"]).toBeUndefined();
    expect(config["geox-url"]).toBeUndefined();
    expect(config.dns).toBeUndefined();
  });

  it("兼容历史配置的手动域名与进程规则", () => {
    const config = generateClashConfig({
      nodes: [ssNode("Node A")],
      userConfig: {
        customRules: [],
        manualProcessRules: ["curl"],
        manualDomains: {
          direct: ["*.cdn.example.com"],
          proxy: ["api.example.org"],
          reject: ["ads.example.net"],
        },
      },
    });
    const rules = (config.rules ?? []) as string[];
    expect(rules).toContain("PROCESS-NAME,curl,DIRECT");
    expect(rules).toContain("DOMAIN-SUFFIX,cdn.example.com,🔒 国内服务");
    expect(rules).toContain("DOMAIN-SUFFIX,api.example.org,🚀 节点选择");
    expect(rules).toContain("DOMAIN-SUFFIX,ads.example.net,🛑 广告拦截");
  });

  it("默认 DNS 常量保持内置防泄露配置", () => {
    expect(DEFAULT_DNS_CONFIG["default-nameserver"]).toEqual(["223.5.5.5", "119.29.29.29"]);
    expect(DEFAULT_DNS_CONFIG.nameserver).toEqual([
      "https://1.1.1.1/dns-query#disable-ipv6=true",
      "https://8.8.8.8/dns-query#disable-ipv6=true",
    ]);
    expect(DEFAULT_DNS_CONFIG["nameserver-policy"]).toHaveProperty("geosite:private,cn,geolocation-cn");
    expect(DEFAULT_DNS_CONFIG["respect-rules"]).toBe(true);
    expect(DEFAULT_DNS_CONFIG["fake-ip-filter"]).toContain("+.msftconnecttest.com");
    expect(DEFAULT_DNS_CONFIG).not.toHaveProperty("fallback");
  });
});

describe("高级设置与内置规则键的边界分支", () => {
  it("只改类型不给策略时，负载均衡走默认策略", () => {
    const config = generateClashConfig({
      nodes: [ssNode("Node A"), ssNode("Node B")],
      userConfig: { customRules: [] },
      proxyGroupAdvanced: { cn: { groupType: "load-balance" } },
    });
    const groups = (config["proxy-groups"] ?? []) as Array<{ name: string; type?: string; strategy?: string }>;

    expect(groups.find((group) => group.name === "🔒 国内服务")).toMatchObject({
      type: "load-balance",
      strategy: "consistent-hashing",
    });
  });

  it("内置规则键判断覆盖原版规则键与未知键", () => {
    expect(isBuiltinRuleKey("module:cn:geolocation-cn")).toBe(true);
    expect(isBuiltinRuleKey("module:ai:openai")).toBe(true);
    expect(isBuiltinRuleKey("module:cn:missing")).toBe(false);
  });
});
