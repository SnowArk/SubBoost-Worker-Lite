import { describe, expect, it } from "vitest";
import type { ParsedNode } from "@subboost/core/types/node";
import type { ChainNodeRef, ClashConfig } from "@subboost/core/types/config";
import { nodeRenameKey } from "@subboost/core/node-rename-key";
import { generateClashConfig, generateClashYaml } from "./index";
import { buildGenerateOptionsFromConfig } from "../subscription/config-utils";

const SRC = "src-1";

/** 每个节点用不同的 server：内容指纹相同会被当成同一个节点去重，链也就分不出前置换地 */
function ss(name: string, host = "ss.example.com", patch: Record<string, unknown> = {}): ParsedNode {
  return {
    name,
    type: "ss",
    server: host,
    port: 8388,
    cipher: "aes-128-gcm",
    password: "secret",
    // 链的节点引用按 (源, 内容指纹) 解析，节点必须带源标记
    _sourceIds: [SRC],
    ...patch,
  } as ParsedNode;
}

const NODES: ParsedNode[] = [
  ss("日本中转", "relay.example.com"),
  ss("美国落地-1", "us1.example.com"),
  ss("美国落地-2", "us2.example.com"),
  ss("香港节点", "hk.example.com"),
];

const EXIT_GROUP = "🇺🇸 美国链";
const RELAY_GROUP = "🇺🇸 美国链 · 前置";

/** 按名字取节点引用：测试里用名字写，落成真实的内容指纹 */
function ref(name: string, sourceId = SRC): ChainNodeRef {
  const node = NODES.find((item) => item.name === name);
  if (!node) throw new Error(`测试节点不存在：${name}`);
  return { sourceId, nodeKey: nodeRenameKey(node) };
}

function generate(proxyChains: unknown[], extra: Record<string, unknown> = {}): ClashConfig {
  return generateClashConfig(
    buildGenerateOptionsFromConfig(
      {
        proxyChains,
        ...extra,
      },
      { nodes: NODES }
    )
  );
}

function groupsOf(config: ClashConfig): Array<Record<string, unknown>> {
  return (config["proxy-groups"] ?? []) as unknown as Array<Record<string, unknown>>;
}

function groupNames(config: ClashConfig): string[] {
  return groupsOf(config).map((group) => String(group.name));
}

function findGroup(config: ClashConfig, name: string): Record<string, unknown> | undefined {
  return groupsOf(config).find((group) => group.name === name);
}

function membersOf(config: ClashConfig, name: string): string[] {
  const group = findGroup(config, name);
  return ((group?.proxies ?? []) as string[]).slice();
}

function chainEntry(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "chain-us",
    name: EXIT_GROUP,
    relayNodes: [ref("日本中转")],
    landingNodes: [ref("美国落地-1"), ref("美国落地-2")],
    ...patch,
  };
}
function nodeByName(config: ClashConfig, name: string): Record<string, unknown> | undefined {
  return (config.proxies ?? []).find((node) => node.name === name) as unknown as
    | Record<string, unknown>
    | undefined;
}

describe("链式代理生成", () => {
  it("生成出口组与前置组，落地节点带 dialer-proxy", () => {
    const config = generate([chainEntry()]);

    expect(findGroup(config, EXIT_GROUP)).toMatchObject({
      type: "select",
      proxies: ["美国落地-1", "美国落地-2"],
    });
    expect(findGroup(config, RELAY_GROUP)).toMatchObject({


      type: "url-test",
      proxies: ["日本中转"],
    });

    expect(nodeByName(config, "美国落地-1")).toMatchObject({ "dialer-proxy": RELAY_GROUP });
    expect(nodeByName(config, "美国落地-2")).toMatchObject({ "dialer-proxy": RELAY_GROUP });
    // 前置节点自己直连出站，不带 dialer-proxy
    expect(nodeByName(config, "日本中转")).not.toHaveProperty("dialer-proxy");
  });

  it("落地节点退出各分组，出口组顶替它原来的坑位", () => {
    const config = generate([chainEntry()]);
    const autoGroup = membersOf(config, "⚡ 自动选择");

    expect(autoGroup).toContain(EXIT_GROUP);
    expect(autoGroup).not.toContain("美国落地-1");
    expect(autoGroup).not.toContain("美国落地-2");
    // 前置节点仍然可选（可以直接单跳使用）
    expect(autoGroup).toContain("日本中转");
    // 坑位顺序：日本中转 → 出口组 → 香港节点
    expect(autoGroup.indexOf("日本中转")).toBeLessThan(autoGroup.indexOf(EXIT_GROUP));
    expect(autoGroup.indexOf(EXIT_GROUP)).toBeLessThan(autoGroup.indexOf("香港节点"));
  });

  it("节点选择把落地节点原地替换成出口组", () => {
    const config = generate([chainEntry()]);
    const selectGroup = membersOf(config, "🚀 节点选择");

    expect(selectGroup).toEqual(["⚡ 自动选择", "DIRECT", "REJECT", "日本中转", EXIT_GROUP, "香港节点"]);
    expect(selectGroup).not.toContain("美国落地-1");
    expect(selectGroup).not.toContain("美国落地-2");
  });

  it("落地节点不出现在出口组以外的任何分组", () => {
    const config = generate([chainEntry()]);
    for (const group of groupsOf(config)) {
      const name = String(group.name);
      if (name === EXIT_GROUP) continue;
      const members = ((group.proxies ?? []) as string[]).slice();
      expect(members).not.toContain("美国落地-1");
      expect(members).not.toContain("美国落地-2");
    }
  });

  it("出口组排在前置组之前，二者固定排在所有分组的最后", () => {
    const config = generate([chainEntry()]);
    const names = groupNames(config);

    expect(names.indexOf(EXIT_GROUP)).toBe(names.length - 2);
    expect(names.indexOf(RELAY_GROUP)).toBe(names.length - 1);
    // 内置分流分组都排在落地分组之前
    expect(names.indexOf("🚀 节点选择")).toBeLessThan(names.indexOf(EXIT_GROUP));
    expect(names.indexOf("🐟 漏网之鱼")).toBeLessThan(names.indexOf(EXIT_GROUP));
  });

  it("前置为空时前置组只放 REJECT，落地仍然生成", () => {
    const config = generate([
      chainEntry({ relayNodes: [] }),
    ]);

    expect(membersOf(config, RELAY_GROUP)).toEqual(["REJECT"]);
    expect(nodeByName(config, "美国落地-1")).toMatchObject({ "dialer-proxy": RELAY_GROUP });
    expect(membersOf(config, EXIT_GROUP)).toEqual(["美国落地-1", "美国落地-2"]);
  });

  it("落地为空时整条链不生成，节点仍在分组里可用", () => {
    const config = generate([
      chainEntry({ landingNodes: [{ sourceId: SRC, nodeKey: "0000000000000000" }] }),
    ]);

    expect(findGroup(config, EXIT_GROUP)).toBeUndefined();
    expect(findGroup(config, RELAY_GROUP)).toBeUndefined();
    expect(membersOf(config, "🚀 节点选择")).toContain("美国落地-1");
    expect(nodeByName(config, "美国落地-1")).not.toHaveProperty("dialer-proxy");
  });

  it("与内置分组重名时跳过该链", () => {
    const config = generate([chainEntry({ name: "🐟 漏网之鱼" })]);
    const names = groupNames(config);

    expect(names.filter((name) => name === "🐟 漏网之鱼")).toHaveLength(1);
    expect(findGroup(config, "🐟 漏网之鱼 · 前置")).toBeUndefined();
    expect(nodeByName(config, "美国落地-1")).not.toHaveProperty("dialer-proxy");
  });

  it("停用的链不生成分组", () => {
    const config = generate([chainEntry({ enabled: false })]);
    expect(findGroup(config, EXIT_GROUP)).toBeUndefined();
    expect(membersOf(config, "🚀 节点选择")).toContain("美国落地-1");
  });

  it("出口组类型可配，url-test 带 url 与 interval", () => {
    const config = generate([chainEntry({ exitGroupType: "url-test", testUrl: "https://example.com/generate_204" })]);
    expect(findGroup(config, EXIT_GROUP)).toMatchObject({
      type: "url-test",
      url: "https://example.com/generate_204",
      proxies: ["美国落地-1", "美国落地-2"],
    });
  });

  it("多条链先到先得，后一条链落地被占后不生成", () => {
    const config = generate([
      chainEntry(),
      chainEntry({
        id: "chain-second",
        name: "🇺🇸 美国链二",
        landingNodes: [ref("美国落地-1")],
      }),
    ]);

    expect(findGroup(config, EXIT_GROUP)).toBeDefined();
    expect(findGroup(config, "🇺🇸 美国链二")).toBeUndefined();
  });

  it("排序列表里的 chain:<id> 不再提前出口组，落地分组固定收尾", () => {
    const config = generate([chainEntry()], { proxyGroupOrder: ["chain:chain-us"] });
    const names = groupNames(config);

    expect(names[names.length - 1]).toBe(RELAY_GROUP);
    expect(names[names.length - 2]).toBe(EXIT_GROUP);
  });

  it("排序列表没收录的新分组排在落地分组之前", () => {
    const config = generate([chainEntry()], {
      enabledGroups: ["select", "auto", "final"],
      customProxyGroups: [
        {
          id: "custom-meta",
          name: "📘 Meta 系",
          groupType: "select",
          enabled: true,
          memberSource: "manual",
        },
      ],
      proxyGroupOrder: ["module:select", "module:final", "chain:chain-us", "chain:chain-us:relay"],
    });
    const names = groupNames(config);

    // 分组不在排序列表里时只能排在分流分组末尾，落地分组仍然在所有分组之后
    expect(names.indexOf("📘 Meta 系")).toBeLessThan(names.indexOf(EXIT_GROUP));
    expect(names.slice(-2)).toEqual([EXIT_GROUP, RELAY_GROUP]);
  });

  it("_sourceIds 不会漏进 proxies 段", () => {
    const yaml = generateClashYaml(
      buildGenerateOptionsFromConfig(
        { proxyChains: [chainEntry()] },
        {
          nodes: NODES.map((node) => ({ ...(node as unknown as Record<string, unknown>), _sourceIds: ["src-1"] }) as ParsedNode),
        }
      )
    );
    expect(yaml).not.toContain("_sourceIds");
  });
});

describe("链作为规则目标", () => {
  function rulesOf(config: ClashConfig): string[] {
    return (config.rules ?? []) as string[];
  }

  it("自定义规则可以把目标指向链出口组", () => {
    const config = generate([chainEntry()], {
      customRules: [
        {
          id: "rule-1",
          type: "DOMAIN-SUFFIX",
          value: "chat.example.com",
          target: { kind: "chain", id: "chain-us" },
        },
      ],
    });
    expect(rulesOf(config)).toContain(`DOMAIN-SUFFIX,chat.example.com,${EXIT_GROUP}`);
  });

  it("链停用后规则目标回退到兜底策略组", () => {
    const config = generate([chainEntry({ enabled: false })], {
      customRules: [
        {
          id: "rule-1",
          type: "DOMAIN-SUFFIX",
          value: "chat.example.com",
          target: { kind: "chain", id: "chain-us" },
        },
      ],
    });

    const rule = rulesOf(config).find((item) => item.startsWith("DOMAIN-SUFFIX,chat.example.com,"));
    expect(rule).toBeDefined();
    expect(rule).not.toContain(EXIT_GROUP);
    // 回退到与 MATCH 一致的「🐟 漏网之鱼」
    expect(rule?.endsWith(",🐟 漏网之鱼")).toBe(true);
  });

  it("链出口组可以当成分组的高级成员引用", () => {
    const config = generate([chainEntry()], {
      customProxyGroups: [
        {
          id: "custom-1",
          name: "🎬 自定义",
          groupType: "select",
          enabled: true,
          memberSource: "manual",
          advanced: { extraMembers: [{ kind: "chain", id: "chain-us" }] },
        },
      ],
    });

    expect(membersOf(config, "🎬 自定义")).toContain(EXIT_GROUP);
  });
});

describe("链式代理与自定义分组的边界", () => {
  it("内置模块里没有 ai 时，手动成员的自定义组追加在末尾", () => {
    const config = generateClashConfig(
      buildGenerateOptionsFromConfig(
        {
          enabledGroups: ["select", "auto"],
          customProxyGroups: [
            {
              id: "custom-1",
              name: "🎬 自定义",
              groupType: "select",
              enabled: true,
              memberSource: "manual",
            },
          ],
        },
        { nodes: NODES }
      )
    );
    expect(groupNames(config)).toContain("🎬 自定义");
  });

  it("停用的自定义分组不影响指向链的规则", () => {
    const config = generate([chainEntry()], {
      customProxyGroups: [
        {
          id: "custom-off",
          name: "🚫 停用组",
          groupType: "select",
          enabled: false,
          memberSource: "manual",
        },
      ],
      customRules: [
        {
          id: "rule-2",
          type: "DOMAIN",
          value: "example.com",
          target: { kind: "chain", id: "chain-us" },
        },
      ],
    });

    expect((config.rules ?? []) as string[]).toContain(`DOMAIN,example.com,${EXIT_GROUP}`);
  });
});

describe("出口组的前置成员", () => {
  it("reject-first / direct-first 在落地节点前面补 REJECT / DIRECT", () => {
    const reject = generate([chainEntry({ exitGroupType: "reject-first" })]);
    expect(membersOf(reject, EXIT_GROUP)).toEqual(["REJECT", "美国落地-1", "美国落地-2"]);

    const direct = generate([chainEntry({ exitGroupType: "direct-first" })]);
    expect(membersOf(direct, EXIT_GROUP)).toEqual(["DIRECT", "美国落地-1", "美国落地-2"]);
  });
});

describe("链规则集的规则提供者", () => {
  it("目标指向链的规则集照常生成 provider，即使存在停用的自定义分组", () => {
    // rule-providers 只在 Clash 专用模式输出，这条用例断言的正是该模式
    const config = generate([chainEntry()], {
      ruleMode: "clash-meta",
      customProxyGroups: [
        {
          id: "custom-off",
          name: "🚫 停用组",
          groupType: "select",
          enabled: false,
          memberSource: "manual",
        },
      ],
      customRuleSets: [
        {
          id: "demo-set",
          name: "示例规则集",
          behavior: "domain",
          path: "geosite/example.mrs",
          target: { kind: "chain", id: "chain-us" },
        },
      ],
    });

    expect((config["rule-providers"] ?? {}) as Record<string, unknown>).toHaveProperty("demo-set");
  });
});
