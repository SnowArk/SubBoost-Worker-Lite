import { describe, expect, it } from "vitest";
import { buildDefaultUserConfig } from "@subboost/core/config/defaults";
import { generateRules } from "@subboost/core/generator/rules";
import {
  buildRuleOptionsFromConfig,
  dedupeCustomRulesInConfig,
  deleteCustomRulesFromConfig,
  describeCustomRules,
  describeProxyGroups,
  inspectCustomRuleDuplicates,
  listConfigRuleTargets,
  matchConfigRules,
  upsertCustomRulesInConfig,
} from "./custom-rule-api";

function baseConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...(buildDefaultUserConfig("standard") as unknown as Record<string, unknown>),
    ruleMode: "clash-meta",
    ...overrides,
  };
}

describe("custom-rule-api", () => {
  it("lists enabled module, custom, chain, and built-in policy targets", () => {
    const config = baseConfig({
      enabledGroups: ["select", "auto", "final"],
      proxyGroupNameOverrides: { select: "Main Proxy" },
      customProxyGroups: [
        { id: "streaming", name: "Streaming", emoji: "", groupType: "select" },
        { id: "disabled-g", name: "Hidden", emoji: "", enabled: false, groupType: "select" },
      ],
      proxyChains: [
        { id: "c1", name: "Chain One", relayNodes: [], landingNodes: [] },
        { id: "c2", name: "Chain Off", enabled: false, relayNodes: [], landingNodes: [] },
      ],
    });

    const targets = listConfigRuleTargets(config);
    expect(targets.map((item) => item.name)).toEqual([
      "🚀 Main Proxy",
      "⚡ 自动选择",
      "🐟 漏网之鱼",
      "Streaming",
      "Chain One",
      "DIRECT",
      "REJECT",
    ]);
    expect(targets.find((item) => item.name === "🚀 Main Proxy")?.value).toBe("module:select");
    expect(targets.find((item) => item.name === "Streaming")?.value).toBe("custom:streaming");
    expect(targets.find((item) => item.name === "Chain One")?.value).toBe("chain:c1");
  });

  it("adds rule lines at top by default and puts them at line 1 above builtin rules", () => {
    const config = baseConfig();
    const first = upsertCustomRulesInConfig(config, {
      lines: [
        "# comment",
        "DOMAIN-SUFFIX,example.com,🚀 节点选择",
        "IP-CIDR,192.0.2.0/24,DIRECT,no-resolve",
      ],
    });

    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.changed).toBe(true);
    expect(first.added).toHaveLength(2);
    expect(first.added[0]).toMatchObject({
      type: "DOMAIN-SUFFIX",
      value: "example.com",
      target: { kind: "module", id: "select" },
      targetName: "🚀 节点选择",
      generatedLine: 1,
    });
    expect(first.added[1]).toMatchObject({
      type: "IP-CIDR",
      value: "192.0.2.0/24",
      target: "DIRECT",
      noResolve: true,
      generatedLine: 2,
    });

    const generated = generateRules(buildRuleOptionsFromConfig(first.config));
    expect(generated.slice(0, 2)).toEqual([
      "DOMAIN-SUFFIX,example.com,🚀 节点选择",
      "IP-CIDR,192.0.2.0/24,DIRECT,no-resolve",
    ]);
  });

  it("supports bottom insertion after existing custom rules and before gemini/cn modules", () => {
    const step1 = upsertCustomRulesInConfig(baseConfig(), {
      lines: "DOMAIN,first.example.com,DIRECT",
    });
    expect(step1.ok).toBe(true);
    if (!step1.ok) return;

    const step2 = upsertCustomRulesInConfig(step1.config, {
      lines: "DOMAIN,second.example.com,REJECT",
      position: "bottom",
    });
    expect(step2.ok).toBe(true);
    if (!step2.ok) return;

    const generated = generateRules(buildRuleOptionsFromConfig(step2.config));
    expect(generated.indexOf("DOMAIN,first.example.com,DIRECT")).toBe(0);
    const secondIndex = generated.indexOf("DOMAIN,second.example.com,REJECT");
    const cnIndex = generated.indexOf("RULE-SET,geolocation-cn,🔒 国内服务");
    expect(secondIndex).toBeGreaterThan(0);
    expect(cnIndex).toBeGreaterThan(secondIndex);
  });

  it("upserts existing rule by type + value (case-insensitive) and skips identical retries", () => {
    const initial = upsertCustomRulesInConfig(baseConfig(), {
      lines: "DOMAIN-SUFFIX,Example.com,DIRECT",
    });
    expect(initial.ok).toBe(true);
    if (!initial.ok) return;
    const ruleId = initial.added[0].id;

    // 相同规则再次提交：幂等无变更
    const idempotent = upsertCustomRulesInConfig(initial.config, {
      lines: "DOMAIN-SUFFIX,example.com,direct",
    });
    expect(idempotent.ok).toBe(true);
    if (!idempotent.ok) return;
    expect(idempotent.changed).toBe(false);
    expect(idempotent.unchanged).toHaveLength(1);

    // 修改目标分组：原地覆盖更新，保留同一条 id
    const updated = upsertCustomRulesInConfig(initial.config, {
      rule: { type: "DOMAIN-SUFFIX", value: "example.com", target: "module:select" },
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.changed).toBe(true);
    expect(updated.updated).toHaveLength(1);
    expect(updated.updated[0].id).toBe(ruleId);
    expect(updated.updated[0].targetName).toBe("🚀 节点选择");
    expect(updated.state.rules).toHaveLength(1);
    expect(updated.state.lines).toEqual(["DOMAIN-SUFFIX,example.com,🚀 节点选择"]);
  });

  it("supports append mode to allow same type + value with a different target", () => {
    const initial = upsertCustomRulesInConfig(baseConfig(), {
      lines: "DOMAIN-SUFFIX,example.com,DIRECT",
    });
    expect(initial.ok).toBe(true);
    if (!initial.ok) return;

    const appended = upsertCustomRulesInConfig(initial.config, {
      lines: "DOMAIN-SUFFIX,example.com,REJECT",
      mode: "append",
      position: "bottom",
    });
    expect(appended.ok).toBe(true);
    if (!appended.ok) return;
    expect(appended.changed).toBe(true);
    expect(appended.added).toHaveLength(1);
    expect(appended.state.lines).toEqual([
      "DOMAIN-SUFFIX,example.com,DIRECT",
      "DOMAIN-SUFFIX,example.com,REJECT",
    ]);
  });

  it("supports shorthand lines with defaultTarget and defaultType", () => {
    const result = upsertCustomRulesInConfig(baseConfig(), {
      lines: "example.org\nDOMAIN,api.example.org",
      defaultType: "DOMAIN-SUFFIX",
      defaultTarget: "🚀 节点选择",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.lines).toEqual([
      "DOMAIN-SUFFIX,example.org,🚀 节点选择",
      "DOMAIN,api.example.org,🚀 节点选择",
    ]);
  });

  it("rejects invalid rule types, unknown targets, RULE-SET, and malformed CIDRs or ports", () => {
    const cfg = baseConfig();
    expect(upsertCustomRulesInConfig(cfg, { lines: "RULE-SET,openai,🚀 节点选择" })).toMatchObject({ ok: false });
    expect(upsertCustomRulesInConfig(cfg, { lines: "DOMAIN,example.com,NoSuchGroup" })).toMatchObject({ ok: false });
    expect(upsertCustomRulesInConfig(cfg, { lines: "IP-CIDR,999.0.0.1/24,DIRECT" })).toMatchObject({ ok: false });
    expect(upsertCustomRulesInConfig(cfg, { lines: "IP-CIDR6,not-ipv6/64,DIRECT" })).toMatchObject({ ok: false });
    expect(upsertCustomRulesInConfig(cfg, { lines: "DST-PORT,70000,DIRECT" })).toMatchObject({ ok: false });
    expect(upsertCustomRulesInConfig(cfg, { lines: "# only comment" })).toMatchObject({ ok: false });
    expect(
      upsertCustomRulesInConfig(cfg, {
        lines: "DOMAIN,example.com,DIRECT\nDOMAIN,EXAMPLE.COM,REJECT",
      })
    ).toMatchObject({ ok: false });
  });

  it("deletes custom rules by id, line, or type + value and cleans ruleOrder", () => {
    const added = upsertCustomRulesInConfig(baseConfig(), {
      lines: "DOMAIN,a.example.com,DIRECT\nDOMAIN-SUFFIX,b.example.com,REJECT",
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    const firstId = added.added[0].id;
    const delById = deleteCustomRulesFromConfig(added.config, { id: firstId });
    expect(delById.ok).toBe(true);
    if (!delById.ok) return;
    expect(delById.deleted.map((item) => item.id)).toEqual([firstId]);
    expect(delById.config.ruleOrder).not.toContain(`custom-rule:${firstId}`);

    const delByLine = deleteCustomRulesFromConfig(delById.config, {
      line: "DOMAIN-SUFFIX,b.example.com,REJECT",
    });
    expect(delByLine.ok).toBe(true);
    if (!delByLine.ok) return;
    expect(delByLine.state.rules).toEqual([]);

    const missing = deleteCustomRulesFromConfig(delByLine.config, { id: "non-existent" });
    expect(missing).toMatchObject({ ok: false, status: 404 });
  });

  it("matches exact custom rules above rule-sets and reports preceding rule-sets when unmatched", () => {
    const added = upsertCustomRulesInConfig(baseConfig(), {
      lines: [
        "DOMAIN-SUFFIX,example.com,🚀 节点选择",
        "IP-CIDR,192.0.2.0/24,DIRECT,no-resolve",
        "IP-CIDR6,2001:db8::/32,DIRECT,no-resolve",
        "DST-PORT,8443,REJECT",
      ],
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    const domainHit = matchConfigRules(added.config, { url: "https://sub.example.com/page" });
    expect(domainHit.ok).toBe(true);
    if (!domainHit.ok) return;
    expect(domainHit.exact).toBe(true);
    expect(domainHit.matched).toMatchObject({
      line: 1,
      text: "DOMAIN-SUFFIX,example.com,🚀 节点选择",
      target: "🚀 节点选择",
    });
    expect(domainHit.precedingRuleSets).toEqual([]);

    const ipHit = matchConfigRules(added.config, { url: "http://192.0.2.42:8080/api" });
    expect(ipHit.ok).toBe(true);
    if (!ipHit.ok) return;
    expect(ipHit.exact).toBe(true);
    expect(ipHit.matched.text).toBe("IP-CIDR,192.0.2.0/24,DIRECT,no-resolve");

    const ipv6Hit = matchConfigRules(added.config, { url: "https://[2001:db8::1]:443/" });
    expect(ipv6Hit.ok).toBe(true);
    if (!ipv6Hit.ok) return;
    expect(ipv6Hit.exact).toBe(true);
    expect(ipv6Hit.matched.text).toBe("IP-CIDR6,2001:db8::/32,DIRECT,no-resolve");

    const portHit = matchConfigRules(added.config, { url: "https://other.example.org:8443/test" });
    expect(portHit.ok).toBe(true);
    if (!portHit.ok) return;
    expect(portHit.exact).toBe(true);
    expect(portHit.matched.text).toBe("DST-PORT,8443,REJECT");

    const miss = matchConfigRules(added.config, { url: "https://unmatched.example.org" });
    expect(miss.ok).toBe(true);
    if (!miss.ok) return;
    expect(miss.exact).toBe(false);
    expect(miss.matched.text).toBe("MATCH,🐟 漏网之鱼");
    expect(miss.precedingRuleSets.length).toBeGreaterThan(0);
    expect(miss.note).toBeTruthy();

    const described = describeCustomRules(added.config);
    expect(described.rules[0].generatedLine).toBe(1);
  });

  it("describes active proxy groups, policies, metadata, and optional disabled groups", () => {
    const config = baseConfig({
      enabledGroups: ["select", "auto", "final"],
      autoSelectStrategy: "fallback",
      proxyGroupNameOverrides: { select: "Main Proxy" },
      proxyGroupAdvanced: {
        final: { groupType: "direct-first" },
      },
      customProxyGroups: [
        { id: "streaming", name: "Streaming", emoji: "📺", description: "Media", groupType: "select" },
        { id: "disabled-g", name: "Hidden", emoji: "", enabled: false, groupType: "select" },
      ],
      dialerProxyGroups: [
        { id: "dialer-1", name: "Dialer Group", type: "select", relayNodes: [], targetNodes: [] },
        { id: "dialer-off", name: "Dialer Off", type: "select", enabled: false, relayNodes: [], targetNodes: [] },
      ],
      proxyChains: [
        { id: "c1", name: "Chain One", relayNodes: [], landingNodes: [], exitGroupType: "url-test" },
        { id: "c2", name: "Chain Off", enabled: false, relayNodes: [], landingNodes: [] },
      ],
    });

    const activeSnapshot = describeProxyGroups(config);
    expect(activeSnapshot.groups.map((item) => item.name)).toEqual([
      "🚀 Main Proxy",
      "⚡ 自动选择",
      "🐟 漏网之鱼",
      "Streaming",
      "Dialer Group",
      "Chain One",
    ]);
    expect(activeSnapshot.groups[0]).toMatchObject({
      id: "select",
      value: "module:select",
      kind: "module",
      groupType: "select",
      category: "core",
      categoryLabel: "核心组",
      enabled: true,
    });
    expect(activeSnapshot.groups.find((item) => item.id === "auto")?.groupType).toBe("fallback");
    expect(activeSnapshot.groups.find((item) => item.id === "final")?.groupType).toBe("direct-first");
    expect(activeSnapshot.groups.find((item) => item.id === "c1")?.groupType).toBe("url-test");
    expect(activeSnapshot.policies.map((item) => item.name)).toEqual(["DIRECT", "REJECT"]);
    expect(activeSnapshot.targets).toHaveLength(activeSnapshot.groups.length + activeSnapshot.policies.length);
    expect(activeSnapshot.fallbackTarget).toBe("🐟 漏网之鱼");

    const fullSnapshot = describeProxyGroups(config, { includeDisabled: true });
    expect(fullSnapshot.groups.some((item) => item.id === "youtube" && item.enabled === false)).toBe(true);
    expect(fullSnapshot.groups.some((item) => item.id === "disabled-g" && item.enabled === false)).toBe(true);
    expect(fullSnapshot.groups.some((item) => item.name === "Dialer Off" && item.enabled === false)).toBe(true);
    expect(fullSnapshot.groups.some((item) => item.id === "c2" && item.enabled === false)).toBe(true);
    expect(fullSnapshot.targets).toEqual(activeSnapshot.targets);
  });

  it("inspects exact and shadowed duplicates by ruleOrder and deduplicates keeping earliest rule", () => {
    const config = baseConfig({
      customRules: [
        { id: "r-low", type: "DOMAIN-SUFFIX", value: "example.com", target: "REJECT" },
        { id: "r-exact", type: "DOMAIN-SUFFIX", value: "example.com", target: "REJECT" },
        { id: "r-win", type: "DOMAIN-SUFFIX", value: "EXAMPLE.COM", target: "DIRECT" },
        { id: "r-keep", type: "DOMAIN", value: "api.example.org", target: "DIRECT" },
      ],
      ruleOrder: [
        "custom-rule:r-win",
        "module:ad:category-ads-all",
        "custom-rule:r-low",
        "custom-rule:r-exact",
        "custom-rule:r-keep",
      ],
    });

    const report = inspectCustomRuleDuplicates(config);
    expect(report.exactCount).toBe(1);
    expect(report.conflictCount).toBe(1);
    expect(report.redundantCount).toBe(2);
    expect(report.entries.map((item) => ({ id: item.id, winnerId: item.winnerId, kind: item.kind }))).toEqual([
      { id: "r-low", winnerId: "r-win", kind: "conflict" },
      { id: "r-exact", winnerId: "r-low", kind: "exact" },
    ]);

    const exactOnly = dedupeCustomRulesInConfig(config, { scope: "exact" });
    expect(exactOnly.ok).toBe(true);
    if (!exactOnly.ok) return;
    expect(exactOnly.changed).toBe(true);
    expect(exactOnly.removedCount).toBe(1);
    expect(exactOnly.removed.map((item) => item.id)).toEqual(["r-exact"]);
    expect(exactOnly.state.rules.map((item) => item.id)).toEqual(["r-low", "r-win", "r-keep"]);

    const dedupeAll = dedupeCustomRulesInConfig(config);
    expect(dedupeAll.ok).toBe(true);
    if (!dedupeAll.ok) return;
    expect(dedupeAll.changed).toBe(true);
    expect(dedupeAll.removedCount).toBe(2);
    expect(dedupeAll.state.rules.map((item) => item.id)).toEqual(["r-win", "r-keep"]);
    expect(dedupeAll.config.ruleOrder).toEqual(["custom-rule:r-win", "module:ad:category-ads-all", "custom-rule:r-keep"]);
  });

  it("supports adding, matching, generating, and deleting logical AND/OR/NOT and NETWORK rules", () => {
    const added = upsertCustomRulesInConfig(baseConfig(), {
      lines: [
        "- AND,((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP)),DIRECT",
        "NETWORK,udp,DIRECT",
      ],
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.added.map((item) => item.line)).toEqual([
      "AND,((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP)),DIRECT",
      "NETWORK,udp,DIRECT",
    ]);

    const generated = generateRules(buildRuleOptionsFromConfig(added.config));
    expect(generated.slice(0, 2)).toEqual([
      "AND,((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP)),DIRECT",
      "NETWORK,udp,DIRECT",
    ]);

    const matchResult = matchConfigRules(added.config, { url: "https://example.com" });
    expect(matchResult.ok).toBe(true);
    if (!matchResult.ok) return;
    expect(matchResult.exact).toBe(false);
    expect(matchResult.precedingRuleSets.some((item) => item.text.startsWith("AND,"))).toBe(true);

    const deleted = deleteCustomRulesFromConfig(added.config, {
      line: "AND,((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP)),DIRECT",
    });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.deleted).toHaveLength(1);
    expect(deleted.state.rules.map((item) => item.type)).toEqual(["NETWORK"]);
  });
});
