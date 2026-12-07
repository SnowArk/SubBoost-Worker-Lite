import { describe, expect, it } from "vitest";
import { buildDefaultUserConfig, DEFAULT_SUBBOOST_CONFIG } from "@subboost/core/config/defaults";
import {
  applyTemplatePreset,
  deleteCustomProxyGroup,
  readCustomProxyGroups,
  readModuleAdvanced,
  readRuleProviderBaseUrl,
  saveCustomProxyGroup,
  setCustomProxyGroupEnabled,
  setCustomRuleSetTarget,
  setModuleAdvancedConfig,
  setModuleNameOverride,
  setRuleProviderBaseUrl,
  summarizeEnabledTemplateMatch,
} from "./proxy-group-editor";
import type { ConfigRecord } from "./rule-editor";

function baseConfig(): ConfigRecord {
  return buildDefaultUserConfig("standard") as unknown as ConfigRecord;
}

describe("proxy-group-editor helpers", () => {
  it("switches template presets cleanly and detects matching preset", () => {
    const standard = baseConfig();
    expect(summarizeEnabledTemplateMatch(standard)).toBe("standard");

    const minimal = applyTemplatePreset({ ...standard, enabledRules: standard.enabledGroups }, "minimal");
    expect(minimal.template).toBe("minimal");
    expect((minimal.enabledGroups as string[])).toHaveLength(7);
    expect((minimal.enabledRules as string[])).toHaveLength(7);
    expect(summarizeEnabledTemplateMatch(minimal)).toBe("minimal");
    expect(Array.isArray(minimal.ruleOrder)).toBe(true);

    const full = applyTemplatePreset(minimal, "full");
    expect((full.enabledGroups as string[])).toHaveLength(33);
    expect(summarizeEnabledTemplateMatch(full)).toBe("full");
  });

  it("reads and updates ruleProviderBaseUrl while omitting default value", () => {
    const base = baseConfig();
    expect(readRuleProviderBaseUrl(base)).toBe(DEFAULT_SUBBOOST_CONFIG.ruleProviderBaseUrl);

    const custom = setRuleProviderBaseUrl(base, "https://mirror.example.com/rules");
    expect(readRuleProviderBaseUrl(custom)).toBe("https://mirror.example.com/rules");

    const restored = setRuleProviderBaseUrl(custom, DEFAULT_SUBBOOST_CONFIG.ruleProviderBaseUrl);
    expect(restored).not.toHaveProperty("ruleProviderBaseUrl");
  });

  it("sets and resets builtin module name overrides and advanced filters", () => {
    const base = baseConfig();
    const renamed = setModuleNameOverride(base, "ad", "AdBlock");
    expect(renamed.proxyGroupNameOverrides).toEqual({ ad: "AdBlock" });
    expect(setModuleNameOverride(renamed, "ad", "🛑 广告拦截")).not.toHaveProperty("proxyGroupNameOverrides");

    const withAdv = setModuleAdvancedConfig(base, "ai", {
      groupType: "fallback",
      includeRegex: "US|JP",
      regions: ["us", "jp"],
    });
    expect(readModuleAdvanced(withAdv, "ai")).toMatchObject({
      groupType: "fallback",
      includeRegex: "US|JP",
      regions: ["us", "jp"],
    });
    expect(setModuleAdvancedConfig(withAdv, "ai", {})).not.toHaveProperty("proxyGroupAdvanced");
  });

  it("creates, edits, toggles, and deletes custom proxy groups", () => {
    const base = baseConfig();
    const created = saveCustomProxyGroup(base, {
      name: "💰 低倍率",
      groupType: "fallback",
      memberSource: "filtered-nodes",
      includeInGroupMembers: true,
      advanced: { includeRegex: "0\\.1|0\\.2" },
    });
    const list = readCustomProxyGroups(created);
    expect(list).toHaveLength(1);
    const createdId = list[0]!.id;
    expect(list[0]).toMatchObject({
      name: "💰 低倍率",
      groupType: "fallback",
      memberSource: "filtered-nodes",
      includeInGroupMembers: true,
      advanced: { includeRegex: "0\\.1|0\\.2" },
    });

    const edited = saveCustomProxyGroup(
      created,
      {
        name: "💰 超低倍率",
        groupType: "url-test",
        memberSource: "filtered-nodes",
        includeInGroupMembers: false,
        advanced: { includeRegex: "0\\.1" },
      },
      createdId
    );
    expect(readCustomProxyGroups(edited)[0]).toMatchObject({
      name: "💰 超低倍率",
      groupType: "url-test",
    });

    const disabled = setCustomProxyGroupEnabled(edited, createdId, false);
    expect(readCustomProxyGroups(disabled)[0]?.enabled).toBe(false);

    const deleted = deleteCustomProxyGroup(disabled, createdId);
    expect(readCustomProxyGroups(deleted)).toEqual([]);
  });

  it("updates custom rule set target in place", () => {
    const base = {
      ...baseConfig(),
      customRuleSets: [
        { id: "bilibili", name: "Bilibili", behavior: "domain", path: "geosite/bilibili.mrs", target: "DIRECT" },
      ],
    };
    const next = setCustomRuleSetTarget(base, "bilibili", "module:youtube");
    expect((next.customRuleSets as Array<{ target: unknown }>)[0]?.target).toEqual({ kind: "module", id: "youtube" });
  });
});
