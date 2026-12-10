import { describe, expect, it } from "vitest";
import { buildDefaultUserConfig } from "@subboost/core/config/defaults";
import { generateClashConfig } from "@subboost/core/generator";
import { PROXY_GROUP_MODULES } from "@subboost/core/generator/proxy-groups";
import { nodeRenameKey } from "@subboost/core/node-rename-key";
import { buildGenerateOptionsFromConfig } from "@subboost/core/subscription/config-utils";
import { ALL_RULES } from "@subboost/core/rules-database";
import {
  LOCKED_MODULE_IDS,
  buildModuleToggleGroups,
  buildRuleEditorView,
  catalogRuleSetPath,
  deleteCustomRule,
  deleteCustomRuleSet,
  fromTargetValue,
  importCustomEntries,
  isConfigChanged,
  listOrderedCustomRules,
  listRuleTargetOptions,
  moveCustomRuleOrder,
  moveRule,
  moveRuleToLine,
  pinCustomRuleToTop,
  reconcileWithBaseline,
  reservedRuleSetIds,
  saveCustomRule,
  saveCustomRuleSet,
  setBuiltinRuleEnabled,
  setBuiltinRuleTarget,
  setModuleEnabled,
  validateCustomRuleInput,
  type ConfigRecord,
} from "./rule-editor";

function defaultConfig(): ConfigRecord {
  return { ...(buildDefaultUserConfig("standard") as unknown as ConfigRecord), ruleMode: "clash-meta" };
}

function keysOf(config: ConfigRecord): string[] {
  return buildRuleEditorView(config).rows.map((row) => row.key);
}

/** 编辑器展示的最终规则：启用的行 + MATCH */
function editorLines(config: ConfigRecord): string[] {
  const view = buildRuleEditorView(config);
  return [...view.rows.filter((row) => row.enabled).map((row) => row.text), view.matchText];
}

function generatedLines(config: ConfigRecord): string[] {
  return generateClashConfig(buildGenerateOptionsFromConfig(config, { nodes: [] })).rules as string[];
}

const DIRECT_RULE = { type: "DOMAIN-SUFFIX" as const, value: "example.com", target: "DIRECT", noResolve: false };

describe("rule editor view", () => {
  it("lists the default rules in generated order with line numbers", () => {
    const view = buildRuleEditorView(defaultConfig());
    expect(view.rows.slice(0, 3).map((row) => [row.line, row.key])).toEqual([
      [1, "module:ad:category-ads-all"],
      [2, "module:private:private"],
      [3, "module:private:private-ip"],
    ]);
    expect(view.rows[0].detail).toBe("geosite/category-ads-all.mrs");
    expect(view.rows[0].text).toBe("RULE-SET,category-ads-all,🛑 广告拦截");
    expect(view.rows.at(-1)).toMatchObject({
      key: "special:experimental-cn",
      line: 22,
      movable: false,
    });
    expect(view.matchText).toBe("MATCH,🐟 漏网之鱼");
    expect(view.matchLine).toBe(view.rows.length ? view.matchLine : 23);
    expect(view.counts).toEqual({
      lines: 23,
      builtin: 21,
      builtinDisabled: 73,
      customRules: 0,
      customRuleSets: 0,
    });
    expect(editorLines(defaultConfig())).toEqual(generatedLines(defaultConfig()));
  });

  it("applies group name overrides with the builtin emoji", () => {
    const config = {
      ...defaultConfig(),
      proxyGroupNameOverrides: { github: "GitHub 代理", cn: "CN Direct" },
    };
    const rows = buildRuleEditorView(config).rows;

    expect(rows.find((row) => row.key === "module:github:github")).toMatchObject({
      text: "RULE-SET,github,🐱 GitHub 代理",
      sourceLabel: "🐱 GitHub 代理",
      detail: "geosite/github.mrs",
    });
    expect(rows.find((row) => row.key === "module:cn:cn-ip")).toMatchObject({
      text: "RULE-SET,cn-ip,🔒 CN Direct,no-resolve",
      sourceLabel: "🔒 CN Direct",
    });
    expect(buildRuleEditorView(config).matchText).toBe("MATCH,🐟 漏网之鱼");
    const labels = listRuleTargetOptions(config).map((option) => option.label);
    expect(labels).toContain("🚀 节点选择");
    expect(labels).toContain("🐱 GitHub 代理");
    expect(labels).toContain("🔒 CN Direct");
    expect(labels).toContain("🐟 漏网之鱼");
    expect(labels.slice(-2)).toEqual(["DIRECT（直连）", "REJECT（拒绝）"]);
  });

  it("falls back to the template groups when enabledGroups is missing", () => {
    const { enabledGroups: _groups, ...withoutGroups } = defaultConfig();
    expect(keysOf(withoutGroups)).toEqual(keysOf(defaultConfig()));
  });

  it("only offers enabled groups plus DIRECT/REJECT as rule targets", () => {
    const options = listRuleTargetOptions(defaultConfig());
    // standard 预设启用 14 个内置组 + DIRECT + REJECT = 16 个可选目标
    expect(options).toHaveLength(16);
    expect(options[0]).toEqual({ value: "module:select", label: "🚀 节点选择" });
    expect(options.slice(-2)).toEqual([
      { value: "policy:DIRECT", label: "DIRECT（直连）" },
      { value: "policy:REJECT", label: "REJECT（拒绝）" },
    ]);

    const withoutGithub = listRuleTargetOptions(setModuleEnabled(defaultConfig(), "github", false)).map(
      (option) => option.value
    );
    expect(withoutGithub).not.toContain("module:github");
    expect(fromTargetValue("module:cn")).toEqual({ kind: "module", id: "cn" });
    expect(fromTargetValue("policy:REJECT")).toBe("REJECT");
    expect(fromTargetValue("raw:香港 01")).toBe("香港 01");
  });

  it("offers custom groups and enabled chains as targets and keeps refs when saving", () => {
    const config = {
      ...defaultConfig(),
      customProxyGroups: [
        { id: "cg-1", name: "💰 低倍率", emoji: "💰", groupType: "select" },
      ],
      proxyChains: [
        {
          id: "c1",
          name: "🇺🇸 演示链",
          landingNodes: [{ sourceId: "s1", nodeKey: "landing-key" }],
          relayNodes: [{ sourceId: "s1", nodeKey: "relay-key" }],
        },
        { id: "c2", name: "停用链", enabled: false, landingNodes: [], relayNodes: [] },
      ],
      customRules: [{ id: "r1", type: "DOMAIN-SUFFIX", value: "example.com", target: { kind: "chain", id: "c1" } }],
    };
    const options = listRuleTargetOptions(config);
    expect(options).toContainEqual({ value: "custom:cg-1", label: "💰 低倍率" });
    expect(options).toContainEqual({ value: "chain:c1", label: "🇺🇸 演示链" });
    expect(options.map((option) => option.value)).not.toContain("chain:c2");

    expect(fromTargetValue("chain:c1")).toEqual({ kind: "chain", id: "c1" });
    expect(fromTargetValue("custom:cg-1")).toEqual({ kind: "custom", id: "cg-1" });

    const row = buildRuleEditorView(config).rows.find((item) => item.key === "custom-rule:r1");
    expect(row).toMatchObject({ targetValue: "chain:c1", targetLabel: "🇺🇸 演示链", targetWarning: null });
    expect(row?.text).toBe("DOMAIN-SUFFIX,example.com,🇺🇸 演示链");

    const saved = saveCustomRule(
      config,
      { type: "DOMAIN", value: "example.com", target: "chain:c1", noResolve: false },
      "r1"
    ).config;
    expect((saved.customRules as { target: unknown }[])[0].target).toEqual({ kind: "chain", id: "c1" });
    expect(generateClashConfig(buildGenerateOptionsFromConfig(saved, { nodes: [] })).rules).toContain(
      "DOMAIN,example.com,🐟 漏网之鱼"
    );

    const relayNode = { name: "香港 01", type: "ss", server: "192.0.2.10", port: 8388, cipher: "aes-256-gcm", password: "pass" };
    const landingNode = { name: "落地 01", type: "ss", server: "192.0.2.11", port: 8388, cipher: "aes-256-gcm", password: "pass" };
    const withRefs = {
      ...saved,
      proxyChains: [
        {
          id: "c1",
          name: "🇺🇸 演示链",
          relayNodes: [{ sourceId: "s1", nodeKey: nodeRenameKey(relayNode as never) }],
          landingNodes: [{ sourceId: "s1", nodeKey: nodeRenameKey(landingNode as never) }],
        },
      ],
    };
    const withNodes = generateClashConfig(
      buildGenerateOptionsFromConfig(withRefs, {
        nodes: [
          { ...relayNode, _sourceIds: ["s1"] },
          { ...landingNode, _sourceIds: ["s1"] },
        ] as never,
      })
    );
    expect(withNodes.rules).toContain("DOMAIN,example.com,🇺🇸 演示链");
  });

  it("warns when a chain target is disabled or missing", () => {
    const config = {
      ...defaultConfig(),
      proxyChains: [{ id: "c2", name: "停用链", enabled: false, landing: {}, relay: {} }],
      customRules: [
        { id: "off", type: "DOMAIN", value: "a.example.com", target: { kind: "chain", id: "c2" } },
        { id: "gone", type: "DOMAIN", value: "b.example.com", target: { kind: "chain", id: "nope" } },
      ],
    };
    const rows = buildRuleEditorView(config).rows;
    expect(rows.find((row) => row.key === "custom-rule:off")?.targetWarning).toContain("已停用");
    expect(rows.find((row) => row.key === "custom-rule:gone")?.targetWarning).toContain("不存在");
  });

  it("warns about targets that will fall back during generation", () => {
    const config = {
      ...defaultConfig(),
      customRules: [
        { id: "off", type: "DOMAIN", value: "a.example.com", target: { kind: "module", id: "steam" } },
        { id: "node", type: "DOMAIN", value: "b.example.com", target: "香港 01" },
        { id: "bare", type: "DOMAIN", value: "c.example.com", target: "cn" },
      ],
    };
    const rows = buildRuleEditorView(config).rows;
    const off = rows.find((row) => row.key === "custom-rule:off");
    const node = rows.find((row) => row.key === "custom-rule:node");
    const bare = rows.find((row) => row.key === "custom-rule:bare");

    // 未启用分流组的自定义规则在视图和生成阶段暂不输出
    expect(off).toBeUndefined();
    expect(node).toMatchObject({ text: "DOMAIN,b.example.com,香港 01", targetValue: "raw:香港 01" });
    expect(node?.targetWarning).toContain("同名节点");
    expect(bare).toMatchObject({ text: "DOMAIN,c.example.com,cn", targetValue: "raw:cn" });
    expect(bare?.targetWarning).toContain("不是已开启的分流组");
  });

  it("counts invalid entries instead of dropping them from the config", () => {
    const config = { ...defaultConfig(), customRules: [{ type: "BAD", value: "x", target: "DIRECT" }, "junk"] };
    const view = buildRuleEditorView(config);
    expect(view.invalid.customRules).toBe(2);
    const next = saveCustomRule(config, DIRECT_RULE).config;
    expect((next.customRules as unknown[]).slice(0, 2)).toEqual(config.customRules);
  });
});

describe("module toggles", () => {
  it("groups all 36 builtin groups by 8 categories and locks select and final", () => {
    const groups = buildModuleToggleGroups(defaultConfig());
    expect(groups).toHaveLength(8);
    expect(groups[0]).toMatchObject({ category: "core", label: "核心组" });
    const modules = groups.flatMap((group) => group.modules);
    expect(modules).toHaveLength(PROXY_GROUP_MODULES.length);
    expect(modules.filter((module) => module.locked).map((module) => module.id)).toEqual(["select", "final"]);
    expect([...LOCKED_MODULE_IDS]).toEqual(["select", "final"]);
    expect(modules.find((module) => module.id === "cn")).toMatchObject({ enabled: true, ruleCount: 2 });
    expect(modules.find((module) => module.id === "steam")).toMatchObject({ enabled: false, ruleCount: 1 });
  });

  it("counts rules that would fall back when a group is switched off", () => {
    const config = {
      ...defaultConfig(),
      customRules: [{ id: "x", type: "DOMAIN", value: "x.example.com", target: { kind: "module", id: "cn" } }],
      builtinRuleEdits: { "module:github:github": { target: "🔒 国内服务" } },
    };
    const cn = buildModuleToggleGroups(config)
      .flatMap((group) => group.modules)
      .find((module) => module.id === "cn");
    expect(cn?.references).toBe(2);
  });

  it("enables a module in place, keeps enabledRules in sync and writes a complete order", () => {
    const base = defaultConfig();
    expect(editorLines(base)).not.toContain("RULE-SET,steam,🎮 Steam");
    const next = setModuleEnabled(base, "steam", true);
    const rows = buildRuleEditorView(next).rows;

    expect(next.enabledGroups).toContain("steam");
    expect(rows.find((row) => row.key === "module:steam:steam")?.enabled).toBe(true);
    expect(editorLines(next)).toContain("RULE-SET,steam,🎮 Steam");

    const withoutAd = setModuleEnabled(next, "ad", false);
    expect(withoutAd.ruleOrder).toContain("module:ad:category-ads-all");
    expect(buildRuleEditorView(withoutAd).rows.find((row) => row.key === "module:ad:category-ads-all")?.enabled).toBe(false);
    expect(editorLines(next)).toEqual(generatedLines(next));
  });

  it("ignores attempts to switch off locked groups", () => {
    const base = defaultConfig();
    expect(setModuleEnabled(base, "select", false)).toBe(base);
    expect(setModuleEnabled(base, "final", false)).toBe(base);
    expect(setModuleEnabled(base, "missing", true)).toBe(base);
  });

  it("reconciles a toggle that was undone back to the saved config", () => {
    const base = defaultConfig();
    const off = reconcileWithBaseline(setModuleEnabled(base, "github", false), base);
    expect(isConfigChanged(off, base)).toBe(true);
    const back = reconcileWithBaseline(setModuleEnabled(off, "github", true), base);
    expect(back).toEqual(base);
    expect(isConfigChanged(back, base)).toBe(false);
  });
});

describe("custom rules", () => {
  it("adds new rules at the end of the custom block right after private rules", () => {
    const first = saveCustomRule(defaultConfig(), DIRECT_RULE);
    const second = saveCustomRule(first.config, { ...DIRECT_RULE, value: "example.org" });
    const rows = buildRuleEditorView(second.config).rows;
    const geminiIndex = rows.findIndex((row) => row.key === "module:gemini:google-gemini");

    expect(geminiIndex).toBe(5);
    expect(rows.slice(geminiIndex - 2, geminiIndex).map((row) => [row.line, row.key])).toEqual([
      [4, first.key],
      [5, second.key],
    ]);
    expect(editorLines(second.config)).toEqual(generatedLines(second.config));
  });

  it("edits a rule in place and only keeps no-resolve on IP rules", () => {
    const added = saveCustomRule(defaultConfig(), { ...DIRECT_RULE, noResolve: true });
    const ip = saveCustomRule(
      added.config,
      { type: "IP-CIDR", value: "192.0.2.0/24", target: "DIRECT", noResolve: true },
      added.key.slice("custom-rule:".length)
    );
    const rules = ip.config.customRules as ConfigRecord[];

    expect((added.config.customRules as ConfigRecord[])[0]).not.toHaveProperty("noResolve");
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ type: "IP-CIDR", noResolve: true });
    const keys = keysOf(ip.config);
    expect(keys.indexOf(ip.key)).toBe(3);
    expect(keys[keys.indexOf("module:gemini:google-gemini") - 1]).toBe(ip.key);
    expect(editorLines(ip.config)).toContain("IP-CIDR,192.0.2.0/24,DIRECT,no-resolve");
  });

  it("pins derived ids before deleting so the remaining rules keep their position", () => {
    const base = {
      ...defaultConfig(),
      customRules: [
        { type: "DOMAIN", value: "first.example.com", target: "DIRECT" },
        { type: "DOMAIN", value: "second.example.com", target: "DIRECT" },
      ],
    };
    const [firstRow, secondRow] = buildRuleEditorView(base).rows.filter((row) => row.kind === "custom-rule");
    let config = moveRuleToLine(base, secondRow.key, 2);
    const movedKeys = keysOf(config);
    expect(movedKeys.indexOf(secondRow.key)).toBe(movedKeys.indexOf("module:private:private") - 1);

    config = deleteCustomRule(config, firstRow.customRule!.id);
    const keys = keysOf(config);
    expect(keys).not.toContain(firstRow.key);
    expect(config.ruleOrder).not.toContain(firstRow.key);
    expect(keys.indexOf(secondRow.key)).toBe(keys.indexOf("module:private:private") - 1);
    expect(editorLines(config)).toEqual(generatedLines(config));
  });

  it("moves custom rules one visible row at a time and moves builtin rules the same way", () => {
    const { config: added, key } = saveCustomRule(defaultConfig(), DIRECT_RULE);
    const down = moveRule(added, key, 1);
    expect(keysOf(down).indexOf(key)).toBe(keysOf(down).indexOf("module:gemini:google-gemini") + 1);

    const up = moveRule(moveRule(down, key, -1), key, -1);
    expect(keysOf(up).indexOf(key)).toBe(2);

    const adMoved = moveRule(up, "module:ad:category-ads-all", 1);
    expect(keysOf(adMoved).indexOf("module:ad:category-ads-all")).toBe(
      keysOf(adMoved).indexOf("module:private:private") + 1
    );
    expect(editorLines(adMoved)).toEqual(generatedLines(adMoved));

    // MATCH 的位置由生成器决定，界面上不提供移动
    expect(moveRule(adMoved, "special:match", -1)).toBe(adMoved);

    const offGithub = setModuleEnabled(defaultConfig(), "github", false);
    const withCustom = saveCustomRule(offGithub, DIRECT_RULE);
    const moved = moveRule(withCustom.config, withCustom.key, 1);
    const afterReenable = keysOf(setModuleEnabled(moved, "github", true));
    expect(afterReenable.indexOf(withCustom.key)).toBe(afterReenable.indexOf("module:gemini:google-gemini") + 1);
  });

  it("moves a rule to an exact line or to the end before MATCH", () => {
    const { config: added, key } = saveCustomRule(defaultConfig(), DIRECT_RULE);
    const top = moveRuleToLine(added, key, 1);
    expect(buildRuleEditorView(top).rows[0]).toMatchObject({ key, line: 1 });

    const bottom = moveRuleToLine(added, key, 9999);
    const rows = buildRuleEditorView(bottom).rows;
    expect(rows.at(-1)).toMatchObject({ key });
    expect(editorLines(bottom).slice(-2)).toEqual(["DOMAIN-SUFFIX,example.com,DIRECT", "MATCH,🐟 漏网之鱼"]);
    expect(editorLines(bottom)).toEqual(generatedLines(bottom));
  });

  it("imports a batch in its original order across rules and rule sets", () => {
    const next = importCustomEntries(defaultConfig(), [
      { kind: "rule", rule: DIRECT_RULE },
      {
        kind: "ruleSet",
        ruleSet: { id: "media", name: "media", behavior: "domain", path: "https://example.com/geosite/media.mrs", target: "REJECT" },
      },
      { kind: "rule", rule: { ...DIRECT_RULE, value: "example.org" } },
    ]);
    const custom = buildRuleEditorView(next).rows.filter((row) => row.kind.startsWith("custom-"));
    expect(custom.map((row) => row.text)).toEqual([
      "DOMAIN-SUFFIX,example.com,DIRECT",
      "RULE-SET,media,REJECT",
      "DOMAIN-SUFFIX,example.org,DIRECT",
    ]);
    expect(editorLines(next)).toEqual(generatedLines(next));
  });

  it("lists custom rules in evaluation order and moves or pins them inside custom rules", () => {
    let cfg = defaultConfig();
    const first = saveCustomRule(cfg, DIRECT_RULE);
    const second = saveCustomRule(first.config, { ...DIRECT_RULE, value: "example.org" });
    cfg = second.config;
    const idA = (cfg.customRules as Array<{ id: string }>)[0]!.id;
    const idB = (cfg.customRules as Array<{ id: string }>)[1]!.id;

    expect(listOrderedCustomRules(cfg).items.map((item) => item.rule.id)).toEqual([idA, idB]);
    cfg = moveCustomRuleOrder(cfg, idB, -1);
    expect(listOrderedCustomRules(cfg).items.map((item) => item.rule.id)).toEqual([idB, idA]);

    cfg = pinCustomRuleToTop(cfg, idA);
    const ordered = listOrderedCustomRules(cfg).items;
    expect(ordered[0]?.rule.id).toBe(idA);
    expect(ordered[0]?.generatedLine).toBe(1);
  });
});

describe("custom rule sets", () => {
  it("never reuses a builtin rule id as the provider name", () => {
    const bilibili = ALL_RULES.find((rule) => rule.id === "bilibili")!;
    const { config, key } = saveCustomRuleSet(defaultConfig(), {
      name: bilibili.nameZh,
      behavior: bilibili.behavior,
      path: catalogRuleSetPath(bilibili),
      target: "DIRECT",
      noResolve: true,
      idHint: bilibili.id,
    });

    const reserved = reservedRuleSetIds(defaultConfig());
    expect(reserved).toContain("category-ads-all");
    expect(reserved).not.toContain("bilibili");
    expect(key).toBe("custom-rule-set:bilibili");
    expect((config.customRuleSets as ConfigRecord[])[0]).toEqual({
      id: "bilibili",
      name: "哔哩哔哩",
      behavior: "domain",
      path: "geosite/bilibili.mrs",
      target: "DIRECT",
    });
    expect(editorLines(config)).toContain("RULE-SET,bilibili,DIRECT");
    const providers = generateClashConfig(buildGenerateOptionsFromConfig(config, { nodes: [] }))[
      "rule-providers"
    ] as ConfigRecord;
    expect(providers).toMatchObject({
      bilibili: { url: expect.stringMatching(/\/geosite\/bilibili\.mrs$/u), format: "mrs" },
      "category-ads-all": {
        behavior: "domain",
        path: "./ruleset/category-ads-all.mrs",
        format: "mrs",
      },
    });

    // 撞上内置规则 id（category-ads-all）时补后缀
    const clash = saveCustomRuleSet(defaultConfig(), {
      name: "广告域名",
      behavior: "domain",
      path: "geosite/ad.mrs",
      target: "DIRECT",
      noResolve: false,
      idHint: "category-ads-all",
    });
    expect(clash.key).toBe("custom-rule-set:category-ads-all-2");
    expect((clash.config.customRuleSets as ConfigRecord[])[0]).toMatchObject({ id: "category-ads-all-2" });

    const removed = deleteCustomRuleSet(config, "bilibili");
    expect(removed.customRuleSets).toEqual([]);
    expect(removed.ruleOrder).not.toContain(key);
  });

  it("keeps geoip catalog entries as relative ipcidr paths", () => {
    const jp = ALL_RULES.find((rule) => rule.id === "jp-ip")!;
    expect(catalogRuleSetPath(jp)).toBe("geoip/jp.mrs");
  });
});

describe("builtin rule edits", () => {
  it("switches a builtin rule off in place and cleans the edit up when it comes back", () => {
    const base = defaultConfig();
    const key = "module:private:private-ip";
    const off = setBuiltinRuleEnabled(base, key, false);
    const rows = buildRuleEditorView(off).rows;

    expect(rows.find((row) => row.key === key)).toMatchObject({ key, enabled: false, line: null });
    expect(rows.find((row) => row.key === "module:ai:openai")?.line).toBe(3);
    expect(editorLines(off)).toEqual(generatedLines(off));

    const on = setBuiltinRuleEnabled(off, key, true);
    expect(on.builtinRuleEdits).toEqual({});
    expect(reconcileWithBaseline(on, base)).toEqual(base);
  });

  it("链改回原写法时也能回到已保存状态", () => {
    const base: ConfigRecord = {
      ...defaultConfig(),
      proxyChains: [{ id: "c1", name: "🇺🇸 演示链", relay: { includeRegex: "香港" }, landing: { includeRegex: "落地" } }],
    };
    const dirty: ConfigRecord = {
      ...base,
      proxyChains: [
        {
          id: "c1",
          name: "🇺🇸 演示链",
          enabled: true,
          relay: { sourceIds: [], includeRegex: "香港" },
          landing: { sourceIds: [], includeRegex: "落地" },
        },
      ],
    };
    expect(isConfigChanged(dirty, base)).toBe(true);
    expect(reconcileWithBaseline(dirty, base)).toEqual(base);
    expect(isConfigChanged(reconcileWithBaseline(dirty, base), base)).toBe(false);
    const changed: ConfigRecord = {
      ...dirty,
      proxyChains: [{ ...(dirty.proxyChains as ConfigRecord[])[0], name: "改了名" }],
    };
    expect(reconcileWithBaseline(changed, base)).toEqual(changed);
  });

  it("retargets a builtin rule and treats its own group as the default", () => {
    const base = defaultConfig();
    const key = "module:github:github";
    const moved = setBuiltinRuleTarget(base, key, "module:select");
    const row = buildRuleEditorView(moved).rows.find((item) => item.key === key);

    expect(moved.builtinRuleEdits).toEqual({ [key]: { target: { kind: "module", id: "select" } } });
    expect(row).toMatchObject({
      text: "RULE-SET,github,🚀 节点选择",
      targetLabel: "🚀 节点选择",
      defaultTarget: false,
    });
    expect(editorLines(moved)).toEqual(generatedLines(moved));

    const restored = setBuiltinRuleTarget(moved, key, "module:github");
    expect(restored.builtinRuleEdits).toEqual({});
  });

  it("leaves fields the visual editor does not own untouched", () => {
    const base = { ...defaultConfig(), dnsYaml: "dns:\n  enable: true\n", futureField: { keep: [1, 2] } };
    let next = setModuleEnabled(base, "github", false);
    next = setBuiltinRuleEnabled(next, "module:ad:category-ads-all", false);
    next = saveCustomRule(next, DIRECT_RULE).config;
    expect(next.dnsYaml).toBe(base.dnsYaml);
    expect(next.futureField).toEqual({ keep: [1, 2] });
  });
});

describe("custom rule validation", () => {
  const config = saveCustomRule(defaultConfig(), DIRECT_RULE).config;

  it.each([
    [{ type: "DOMAIN" as const, value: " " }, "请填写规则值"],
    [{ type: "DOMAIN" as const, value: "a,b" }, "逗号"],
    [{ type: "DOMAIN" as const, value: "a b" }, "空白"],
    [{ type: "IP-CIDR" as const, value: "192.0.2.0" }, "IPv4"],
    [{ type: "IP-CIDR" as const, value: "300.0.2.0/24" }, "IPv4"],
    [{ type: "IP-CIDR6" as const, value: "2001:db8::/129" }, "IPv6"],
    [{ type: "DST-PORT" as const, value: "70000" }, "端口"],
    [{ type: "NETWORK" as const, value: "icmp" }, "tcp 或 udp"],
    [{ type: "AND" as const, value: "((NETWORK,UDP))" }, "至少需要 2 个"],
  ])("rejects %o", (input, message) => {
    expect(validateCustomRuleInput({ ...input, target: "DIRECT" }, config)).toContain(message);
  });

  it("accepts well-formed values and process names with spaces", () => {
    for (const input of [
      { type: "IP-CIDR" as const, value: "203.0.113.0/24" },
      { type: "IP-CIDR6" as const, value: "2001:db8::/32" },
      { type: "DST-PORT" as const, value: "8000-9000/443" },
      { type: "PROCESS-NAME" as const, value: "Google Chrome" },
      { type: "NETWORK" as const, value: "udp" },
      { type: "AND" as const, value: "((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP))" },
      { type: "NOT" as const, value: "((GEOIP,CN))" },
    ]) {
      expect(validateCustomRuleInput({ ...input, target: "DIRECT" }, config)).toBeNull();
    }
  });

  it("flags duplicates except the rule being edited", () => {
    const id = (config.customRules as ConfigRecord[])[0].id as string;
    expect(validateCustomRuleInput({ ...DIRECT_RULE, value: "EXAMPLE.com" }, config)).toContain("相同");
    expect(validateCustomRuleInput(DIRECT_RULE, config, id)).toBeNull();
    expect(validateCustomRuleInput({ ...DIRECT_RULE, target: "REJECT" }, config)).toBeNull();
  });
});

describe("规则模式对编辑器视图的影响", () => {
  function genericConfig(overrides: ConfigRecord = {}): ConfigRecord {
    return {
      ...defaultConfig(),
      customRules: [
        { id: "r-ip", type: "IP-CIDR", value: "192.0.2.0/24", target: "DIRECT", noResolve: true },
        { id: "r-domain", type: "DOMAIN-SUFFIX", value: "example.com", target: { kind: "module", id: "select" } },
      ],
      ruleMode: "generic",
      ...overrides,
    };
  }

  it("通用模式不出现 PROCESS-* / GEOSITE / GEOIP / RULE-SET，并报告被跳过的条数", () => {
    const view = buildRuleEditorView(genericConfig());
    const texts = [...view.rows.map((row) => row.text), view.matchText];

    expect(texts.some((text) => /^(?:PROCESS-|GEOSITE,|GEOIP,|RULE-SET,)/u.test(text))).toBe(false);
    expect(texts).toContain("IP-CIDR,192.0.2.0/24,DIRECT,no-resolve");
    expect(texts).toContain("DOMAIN-SUFFIX,example.com,🚀 节点选择");
    expect(view.clashOnlyHidden).toBeGreaterThan(0);
    expect(editorLines(genericConfig())).toEqual(generatedLines(genericConfig()));
  });

  it("Clash 专用模式下没有隐藏条目", () => {
    expect(buildRuleEditorView(defaultConfig()).clashOnlyHidden).toBe(0);
  });

  it("切换模式不改动 ruleOrder 里的键集合", () => {
    const generic = buildRuleEditorView(genericConfig()).rows.map((row) => row.key);
    const clash = buildRuleEditorView({ ...genericConfig(), ruleMode: "clash-meta" }).rows.map((row) => row.key);
    expect(clash.filter((key) => !generic.includes(key)).every((key) => key.startsWith("module:") || key.startsWith("custom-rule-set:") || key.startsWith("special:"))).toBe(true);
    expect(clash).toContain("module:ad:category-ads-all");
  });
});
