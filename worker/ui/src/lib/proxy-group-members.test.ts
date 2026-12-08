import { describe, expect, it } from "vitest";
import { buildDefaultUserConfig } from "@subboost/core/config/defaults";
import { SOURCE_IDS_KEY } from "@subboost/core/subscription/node-source-state";
import type { ProxyGroupAdvancedConfig } from "@subboost/core/types/config";
import type { ParsedNode } from "@subboost/core/types/node";
import type { ConfigRecord } from "./rule-editor";
import {
  buildAddAllMembersPatch,
  buildDisableMemberPatch,
  buildEnableMemberPatch,
  buildRemoveAllMembersPatch,
  buildReorderMembersPatch,
  buildRestoreDefaultMembersPatch,
  mergeSourceNodesForGroupPreview,
  resolveGroupMemberPreview,
} from "./proxy-group-members";
import type { SourceDto, SourceNodesResponse } from "./types";

function baseConfig(overrides: ConfigRecord = {}): ConfigRecord {
  return { ...(buildDefaultUserConfig("standard") as unknown as ConfigRecord), ...overrides };
}

function makeNodes(): ParsedNode[] {
  return [
    { name: "香港 01", type: "ss", server: "192.0.2.1", port: 8388, [SOURCE_IDS_KEY]: ["s1"] },
    { name: "美国 01", type: "ss", server: "192.0.2.2", port: 8388, [SOURCE_IDS_KEY]: ["s2"] },
  ] as unknown as ParsedNode[];
}

describe("proxy-group-members helpers", () => {
  it("merges loaded source nodes, deduplicates by key, and aggregates source ids", () => {
    const sources: SourceDto[] = [
      { id: "s1", name: "主力", kind: "remote", enabled: true, createdAt: "", updatedAt: "" },
      { id: "s2", name: "备用", kind: "remote", enabled: true, createdAt: "", updatedAt: "" },
      { id: "s3", name: "停用", kind: "remote", enabled: false, createdAt: "", updatedAt: "" },
    ];
    const loaded: Record<string, SourceNodesResponse> = {
      s1: {
        source: { id: "s1", name: "主力", kind: "remote", enabled: true, nodeRenames: {} },
        fetchedAt: null,
        nodeCount: 1,
        renamedCount: 0,
        parseErrors: [],
        nodes: [{ key: "k1", name: "香港 01", originName: "HK", type: "ss", renamed: false }],
      },
      s2: {
        source: { id: "s2", name: "备用", kind: "remote", enabled: true, nodeRenames: {} },
        fetchedAt: null,
        nodeCount: 2,
        renamedCount: 0,
        parseErrors: [],
        nodes: [
          { key: "k1", name: "香港 01-备", originName: "HK", type: "ss", renamed: false },
          { key: "k2", name: "美国 01", originName: "US", type: "ss", renamed: false },
        ],
      },
      s3: {
        source: { id: "s3", name: "停用", kind: "remote", enabled: false, nodeRenames: {} },
        fetchedAt: null,
        nodeCount: 1,
        renamedCount: 0,
        parseErrors: [],
        nodes: [{ key: "k3", name: "日本 01", originName: "JP", type: "ss", renamed: false }],
      },
    };

    const merged = mergeSourceNodesForGroupPreview(sources, loaded);
    expect(merged.map((n) => n.name)).toEqual(["香港 01", "美国 01"]);
    expect((merged[0] as unknown as Record<string, unknown>)[SOURCE_IDS_KEY]).toEqual(["s1", "s2"]);
  });

  it("computes included and excluded members and applies exclude, enable, reorder, and bulk patches", () => {
    const config = baseConfig();
    const nodes = makeNodes();
    const initial = resolveGroupMemberPreview({
      config,
      target: { kind: "module", id: "ai", name: "🤖 AI 服务" },
      advancedDraft: {},
      nodes,
    });

    expect(initial.included.map((m) => m.name)).toEqual([
      "🚀 节点选择",
      "⚡ 自动选择",
      "DIRECT",
      "REJECT",
      "香港 01",
      "美国 01",
    ]);
    expect(initial.excluded.map((m) => m.name)).not.toContain("香港 01");

    // 排除单个节点后进入未启用列表
    const hkMember = initial.includedNodes.find((m) => m.name === "香港 01")!;
    const afterExclude = { ...buildDisableMemberPatch({}, hkMember) };
    const excludedPreview = resolveGroupMemberPreview({
      config,
      target: { kind: "module", id: "ai", name: "🤖 AI 服务" },
      advancedDraft: afterExclude,
      nodes,
    });
    expect(excludedPreview.included.map((m) => m.name)).not.toContain("香港 01");
    expect(excludedPreview.excludedNodes.map((m) => m.name)).toContain("香港 01");

    // 单独添加回来并排到前面
    const hkExcluded = excludedPreview.excludedNodes.find((m) => m.name === "香港 01")!;
    const reenabled = {
      ...afterExclude,
      ...buildEnableMemberPatch(afterExclude, excludedPreview.included, hkExcluded),
    };
    const reenabledPreview = resolveGroupMemberPreview({
      config,
      target: { kind: "module", id: "ai", name: "🤖 AI 服务" },
      advancedDraft: reenabled,
      nodes,
    });
    expect(reenabledPreview.included.map((m) => m.name)).toContain("香港 01");

    // 调换已启用成员顺序
    const usIndex = reenabledPreview.included.findIndex((m) => m.name === "美国 01");
    const hkIndex = reenabledPreview.included.findIndex((m) => m.name === "香港 01");
    const reordered = {
      ...reenabled,
      ...(buildReorderMembersPatch(reenabledPreview.included, usIndex, hkIndex) ?? {}),
    };
    const reorderedPreview = resolveGroupMemberPreview({
      config,
      target: { kind: "module", id: "ai", name: "🤖 AI 服务" },
      advancedDraft: reordered,
      nodes,
    });
    expect(reorderedPreview.included.findIndex((m) => m.name === "美国 01")).toBeLessThan(
      reorderedPreview.included.findIndex((m) => m.name === "香港 01")
    );

    // 批量移除节点与批量添加回来，再恢复默认
    const removedNodes = {
      ...reordered,
      ...buildRemoveAllMembersPatch({ advanced: reordered, membersToRemove: reorderedPreview.includedNodes }),
    };
    const noNodesPreview = resolveGroupMemberPreview({
      config,
      target: { kind: "module", id: "ai", name: "🤖 AI 服务" },
      advancedDraft: removedNodes,
      nodes,
    });
    expect(noNodesPreview.includedNodes).toEqual([]);
    expect(noNodesPreview.excludedNodes).toHaveLength(2);

    const addedAllNodes = {
      ...removedNodes,
      ...buildAddAllMembersPatch({
        advanced: removedNodes,
        currentMembers: noNodesPreview.included,
        membersToAdd: noNodesPreview.excludedNodes,
      }),
    };
    const addedPreview = resolveGroupMemberPreview({
      config,
      target: { kind: "module", id: "ai", name: "🤖 AI 服务" },
      advancedDraft: addedAllNodes,
      nodes,
    });
    expect(addedPreview.includedNodes).toHaveLength(2);

    expect(buildRestoreDefaultMembersPatch()).toEqual({
      extraMembers: [],
      excludedMembers: [],
      memberOrder: [],
    });
  });

  it("detects cycle-creating proxy groups for custom or builtin groups", () => {
    const config = baseConfig({
      customProxyGroups: [
        {
          id: "cg1",
          name: "🧩 备选组",
          emoji: "🧩",
          groupType: "select",
          advanced: { extraMembers: [{ kind: "module", id: "ai" }] },
        },
      ],
    });
    const preview = resolveGroupMemberPreview({
      config,
      target: { kind: "module", id: "ai", name: "🤖 AI 服务" },
      advancedDraft: {},
      nodes: makeNodes(),
    });
    expect(preview.cycleGroupKeys.has("custom:cg1")).toBe(true);
    expect(preview.addableGroups.map((m) => m.key)).not.toContain("custom:cg1");
  });

  it("replaces chain landing nodes with exit group in preview even with summary keys and stale memberOrder", () => {
    const sources: SourceDto[] = [
      { id: "src-manual", name: "自建", kind: "manual", enabled: true, createdAt: "", updatedAt: "" },
      { id: "src-relay", name: "机场", kind: "remote", enabled: true, createdAt: "", updatedAt: "" },
    ];
    const loaded: Record<string, SourceNodesResponse> = {
      "src-manual": {
        source: { id: "src-manual", name: "自建", kind: "manual", enabled: true, nodeRenames: {} },
        fetchedAt: null,
        nodeCount: 1,
        renamedCount: 0,
        parseErrors: [],
        nodes: [{ key: "landing-key-0001", name: "自建大阪落地", originName: "自建大阪落地", type: "ss", renamed: false }],
      },
      "src-relay": {
        source: { id: "src-relay", name: "机场", kind: "remote", enabled: true, nodeRenames: {} },
        fetchedAt: null,
        nodeCount: 1,
        renamedCount: 0,
        parseErrors: [],
        nodes: [{ key: "relay-key-0001", name: "香港中转 01", originName: "香港中转 01", type: "ss", renamed: false }],
      },
    };
    const nodes = mergeSourceNodesForGroupPreview(sources, loaded);
    const config = baseConfig({
      proxyChains: [
        {
          id: "chain-osaka",
          name: "甲骨文落地大阪",
          relayNodes: [{ sourceId: "src-relay", nodeKey: "relay-key-0001" }],
          landingNodes: [{ sourceId: "src-manual", nodeKey: "landing-key-0001" }],
        },
      ],
    });

    const staleOrder: ProxyGroupAdvancedConfig = {
      memberOrder: [
        { kind: "direct" },
        { kind: "reject" },
        { kind: "node", name: "自建大阪落地" },
        { kind: "module", id: "auto" },
        { kind: "node", name: "香港中转 01" },
      ],
    };

    const preview = resolveGroupMemberPreview({
      config,
      target: { kind: "module", id: "select", name: "🚀 节点选择" },
      advancedDraft: staleOrder,
      nodes,
    });

    expect(preview.included.map((m) => m.name)).toEqual([
      "DIRECT",
      "REJECT",
      "⚡ 自动选择",
      "香港中转 01",
      "甲骨文落地大阪",
    ]);
    expect(preview.included.map((m) => m.name)).not.toContain("自建大阪落地");
    expect(preview.excluded.map((m) => m.name)).not.toContain("甲骨文落地大阪");
    expect(preview.excluded.map((m) => m.name)).not.toContain("自建大阪落地");

    const exitMember = preview.included.find((m) => m.key === "chain:chain-osaka")!;
    const afterExclude = resolveGroupMemberPreview({
      config,
      target: { kind: "module", id: "select", name: "🚀 节点选择" },
      advancedDraft: { ...staleOrder, ...buildDisableMemberPatch(staleOrder, exitMember) },
      nodes,
    });
    expect(afterExclude.included.map((m) => m.name)).not.toContain("甲骨文落地大阪");
    expect(afterExclude.excludedGroups.map((m) => m.name)).toContain("甲骨文落地大阪");
  });
});
