import yaml from "js-yaml";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCacheETag,
  computeConfigHash,
  computeSubscriptionCacheHash,
  generateSubscription,
  getOrGenerateSubscription,
  normalizeConfigForGeneration,
  previewConfig,
  refreshAll,
  refreshSingleSource,
  rebuildManualSourceSnapshots,
  refreshSingleSubscription,
  type PipelineDeps,
} from "./pipeline";
import { createStore, snapshotKey } from "./store";
import { nodeRenameKey } from "./node-renames";
import { MemoryKV } from "./test-utils/memory-kv";
import {
  ON_DEMAND_SOFT_DEADLINE_MS,
  REFRESH_SOFT_DEADLINE_MS,
  TTL_LOCK,
  type CacheRecord,
} from "./types";
import type { ParsedNode } from "@subboost/core/types/node";
import { stableJsonStringify } from "@subboost/core/node-identity";
import { EMPTY_SUBSCRIPTION_NODE_NAME } from "@subboost/core/subscription/empty-subscription-node";
import { sha256Hex } from "./crypto";

const ENCRYPTION_KEY = "pipeline-test-key-0123456789";

function ssNode(name: string, port: number): string {
  const payload = Buffer.from(`aes-256-gcm:password`).toString("base64").replace(/=+$/, "");
  return `ss://${payload}@example.com:${port}#${name}`;
}

function base64Subscription(lines: string[]): string {
  return Buffer.from(lines.join("\n")).toString("base64");
}

function okResponse(text: string, headers: Record<string, string> = {}) {
  return { status: 200, headers, text, finalUrl: "https://example.com/sub" };
}

type Harness = {
  kv: MemoryKV;
  store: ReturnType<typeof createStore>;
  deps: PipelineDeps;
  clock: { set: (values: number[]) => void };
};

async function createHarness(): Promise<Harness> {
  const kv = new MemoryKV();
  const env = { SUBBOOST_KV: kv as unknown as KVNamespace, ENCRYPTION_KEY } as unknown as Env;
  const store = createStore(env);
  let queue: number[] = [];
  const fallback = Date.parse("2026-10-12T00:00:00.000Z");
  const clock = {
    set(values: number[]) {
      queue = [...values];
    },
  };
  const deps: PipelineDeps = {
    store,
    fetchText: (async () => okResponse("")) as unknown as PipelineDeps["fetchText"],
    now: () => new Date(queue.length > 0 ? (queue.shift() as number) : fallback),
    defaultUserAgent: "mihomo/test",
  };
  return { kv, store, deps, clock };
}

function proxiesFrom(yamlText: string): Array<{ name: string }> {
  const parsed = yaml.load(yamlText) as { proxies: Array<{ name: string }> };
  return parsed.proxies;
}

function groupNamesFrom(yamlText: string): string[] {
  const parsed = yaml.load(yamlText) as { "proxy-groups"?: Array<{ name: string }> };
  return (parsed["proxy-groups"] ?? []).map((group) => group.name);
}

describe("generateSubscription", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
  });

  it("deduplicates identical nodes across sources and keeps first occurrence", async () => {
    const shared = ssNode("shared", 8388);
    const onlyA = ssNode("onlyA", 8389);
    const onlyB = ssNode("onlyB", 8390);
    h.deps.fetchText = (async (url: string) => {
      if (url === "https://a.example.com/sub") return okResponse(base64Subscription([shared, onlyA]));
      return okResponse(base64Subscription([shared, onlyB]));
    }) as unknown as PipelineDeps["fetchText"];

    const sources = await h.store.saveSources([
      { name: "a", kind: "remote", url: "https://a.example.com/sub" },
      { name: "b", kind: "remote", url: "https://b.example.com/sub" },
    ]);
    const { dto } = await h.store.createSubscription({ name: "all", sourceIds: [] });
    const sub = await h.store.findSubscriptionByToken(dto.link.split("/sub/")[1]);
    expect(sub).not.toBeNull();

    const result = await generateSubscription(h.deps, sub!, { onDemand: true });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(proxiesFrom(result.cache.yaml)).toHaveLength(3);
    expect(result.cache.nodeCount).toBe(3);
  });

  it("keeps distinct-named nodes sharing same IP/port and applies per-source nodeNameFilter", async () => {
    const infoTraffic = ssNode("Traffic: 46 GB | 150 GB", 10012);
    const infoExpire = ssNode("Expired: 2026-12-31", 10012);
    const hkExp = ssNode("🇭🇰 香港实验性 IEPL 专线 1", 10012);
    const hkExp2 = ssNode("🇭🇰 香港实验性 IEPL 专线 2", 10012);
    const jp = ssNode("🇯🇵 日本节点 1", 10022);
    h.deps.fetchText = (async () =>
      okResponse(base64Subscription([infoTraffic, infoExpire, hkExp, hkExp2, jp]))) as unknown as PipelineDeps["fetchText"];

    await h.store.saveSources([
      {
        name: "花云",
        kind: "remote",
        url: "https://a.example.com/sub",
        nodeNameTemplate: "[花云] {name}",
      },
    ]);
    const { dto } = await h.store.createSubscription({ name: "all", sourceIds: [] });
    const sub = await h.store.findSubscriptionByToken(dto.link.split("/sub/")[1]);

    const unfiltered = await generateSubscription(h.deps, sub!, { onDemand: true });
    expect(unfiltered.kind).toBe("ok");
    if (unfiltered.kind !== "ok") return;
    const unfilteredNames = proxiesFrom(unfiltered.cache.yaml).map((p) => p.name);
    expect(unfilteredNames).toEqual([
      "Traffic: 46 GB | 150 GB",
      "Expired: 2026-12-31",
      "[花云] 🇭🇰 香港实验性 IEPL 专线 1",
      "[花云] 🇭🇰 香港实验性 IEPL 专线 2",
      "[花云] 🇯🇵 日本节点 1",
    ]);

    const savedSources = await h.store.listSources();
    await h.store.saveSources([
      {
        id: savedSources[0].id,
        name: savedSources[0].name,
        kind: "remote",
        url: savedSources[0].url,
        nodeNameTemplate: savedSources[0].nodeNameTemplate,
        nodeNameFilter: {
          enabled: true,
          excludeRegexes: ["^(?:Traffic|Expired)\\s*:"],
        },
      },
    ]);

    const filtered = await generateSubscription(h.deps, sub!, { onDemand: true });
    expect(filtered.kind).toBe("ok");
    if (filtered.kind !== "ok") return;
    expect(proxiesFrom(filtered.cache.yaml).map((p) => p.name)).toEqual([
      "[花云] 🇭🇰 香港实验性 IEPL 专线 1",
      "[花云] 🇭🇰 香港实验性 IEPL 专线 2",
      "[花云] 🇯🇵 日本节点 1",
    ]);
  });

  it("keeps the historical snapshot when one source fails", async () => {
    h.deps.fetchText = (async (url: string) => {
      if (url === "https://good.example.com/sub") {
        return okResponse(base64Subscription([ssNode("good", 8388)]));
      }
      return { status: 500, headers: {}, text: "boom", finalUrl: url };
    }) as unknown as PipelineDeps["fetchText"];

    const sources = await h.store.saveSources([
      { name: "good", kind: "remote", url: "https://good.example.com/sub" },
      { name: "bad", kind: "remote", url: "https://bad.example.com/sub" },
    ]);
    // 预置 bad 源的历史快照
    const badId = sources[1].id;
    await h.store.putSnapshot({
      sourceId: badId,
      nodes: [{ name: "old", type: "ss", server: "example.com", port: 9999, cipher: "aes-256-gcm", password: "x" }],
      nodeCount: 1,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });

    const refresh = await refreshAll(h.deps, { trigger: "manual" });
    expect("status" in refresh).toBe(true);
    if (!("status" in refresh)) return;
    const badStatus = refresh.status.sources.find((item) => item.sourceId === badId);
    expect(badStatus?.ok).toBe(false);
    const goodStatus = refresh.status.sources.find((item) => item.sourceId === sources[0].id);
    expect(goodStatus?.ok).toBe(true);

    // 保护性快照：bad 源的快照未被覆盖
    const snapshot = await h.store.getSnapshot(badId);
    expect(snapshot?.nodeCount).toBe(1);
    expect(snapshot?.fetchedAt).toBe("2026-10-01T00:00:00.000Z");
  });

  it("only includes nodes from the subscription's sourceIds", async () => {
    h.deps.fetchText = (async (url: string) => {
      if (url === "https://a.example.com/sub") return okResponse(base64Subscription([ssNode("a", 8388)]));
      return okResponse(base64Subscription([ssNode("b", 8389)]));
    }) as unknown as PipelineDeps["fetchText"];

    const sources = await h.store.saveSources([
      { name: "a", kind: "remote", url: "https://a.example.com/sub" },
      { name: "b", kind: "remote", url: "https://b.example.com/sub" },
    ]);
    await h.store.putSnapshot({
      sourceId: sources[0].id,
      nodes: [{ name: "a", type: "ss", server: "example.com", port: 8388, cipher: "aes-256-gcm", password: "x" }],
      nodeCount: 1,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });
    await h.store.putSnapshot({
      sourceId: sources[1].id,
      nodes: [{ name: "b", type: "ss", server: "example.com", port: 8389, cipher: "aes-256-gcm", password: "x" }],
      nodeCount: 1,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });

    const { dto } = await h.store.createSubscription({ name: "one", sourceIds: [sources[0].id] });
    const sub = await h.store.findSubscriptionByToken(dto.link.split("/sub/")[1]);
    const result = await generateSubscription(h.deps, sub!, { onDemand: false });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(proxiesFrom(result.cache.yaml).map((p) => p.name)).toEqual(["a"]);
  });

  it("只生成订阅配置里启用的链，停用的链不出现", async () => {
    const sources = await h.store.saveSources([{ name: "a", kind: "manual", manualText: `${ssNode("a", 8388)}\n${ssNode("b", 8389)}` }]);
    await h.store.putSnapshot({
      sourceId: sources[0].id,
      nodes: [
        { name: "a", type: "ss", server: "example.com", port: 8388, cipher: "aes-256-gcm", password: "x" },
        { name: "b", type: "ss", server: "example.com", port: 8389, cipher: "aes-256-gcm", password: "x" },
      ],
      nodeCount: 2,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });
    const nodeA = { name: "a", type: "ss", server: "example.com", port: 8388, cipher: "aes-256-gcm", password: "x" } as ParsedNode;
    const nodeB = { name: "b", type: "ss", server: "example.com", port: 8389, cipher: "aes-256-gcm", password: "x" } as ParsedNode;

    const { dto } = await h.store.createSubscription({
      name: "带链订阅",
      sourceIds: [],
      config: {
        enabledGroups: ["select", "auto", "final"],
        proxyChains: [
          {
            id: "chain-on",
            name: "🇺🇸 已启用链",
            enabled: true,
            relayNodes: [{ sourceId: sources[0].id, nodeKey: nodeRenameKey(nodeA as never) }],
            landingNodes: [{ sourceId: sources[0].id, nodeKey: nodeRenameKey(nodeB as never) }],
          },
          {
            id: "chain-off",
            name: "🇯🇵 已停用链",
            enabled: false,
            relayNodes: [{ sourceId: sources[0].id, nodeKey: nodeRenameKey(nodeA as never) }],
            landingNodes: [{ sourceId: sources[0].id, nodeKey: nodeRenameKey(nodeB as never) }],
          },
        ],
      },
    });
    const sub = await h.store.findSubscriptionByToken(dto.link.split("/sub/")[1]);
    const result = await generateSubscription(h.deps, sub!, { onDemand: false });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;

    const parsed = yaml.load(result.cache.yaml) as Record<string, unknown>;
    const groupNames = ((parsed["proxy-groups"] ?? []) as Array<{ name: string }>).map((group) => group.name);
    expect(groupNames).toContain("🇺🇸 已启用链");
    expect(groupNames).not.toContain("🇯🇵 已停用链");
    // 落地节点被出口组顶替，且带上前置组的 dialer-proxy
    const landing = proxiesFrom(result.cache.yaml).find((proxy) => proxy.name === "b") as unknown as Record<string, unknown>;
    expect(landing["dialer-proxy"]).toBe("🇺🇸 已启用链 · 前置");
  });

  it("链引用的源即使没勾进订阅也参与生成", async () => {
    const sources = await h.store.saveSources([
      { name: "订阅源", kind: "manual", manualText: ssNode("a", 8388) },
      { name: "链专用源", kind: "manual", manualText: ssNode("b", 8389) },
    ]);
    const nodeA = { name: "a", type: "ss", server: "example.com", port: 8388, cipher: "aes-256-gcm", password: "x" } as ParsedNode;
    const nodeB = { name: "b", type: "ss", server: "example.com", port: 8389, cipher: "aes-256-gcm", password: "x" } as ParsedNode;
    await h.store.putSnapshot({
      sourceId: sources[0].id,
      nodes: [nodeA],
      nodeCount: 1,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });
    await h.store.putSnapshot({
      sourceId: sources[1].id,
      nodes: [nodeB],
      nodeCount: 1,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });

    // 订阅只勾了第一个源，链的落地来自第二个源
    const { dto } = await h.store.createSubscription({
      name: "跨源",
      sourceIds: [sources[0].id],
      config: {
        enabledGroups: ["select", "auto", "final"],
        proxyChains: [
          {
            id: "chain-1",
            name: "🇺🇸 跨源链",
            relayNodes: [{ sourceId: sources[0].id, nodeKey: nodeRenameKey(nodeA as never) }],
            landingNodes: [{ sourceId: sources[1].id, nodeKey: nodeRenameKey(nodeB as never) }],
          },
        ],
      },
    });
    const sub = await h.store.findSubscriptionByToken(dto.link.split("/sub/")[1]);
    const result = await generateSubscription(h.deps, sub!, { onDemand: false });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(proxiesFrom(result.cache.yaml).map((proxy) => proxy.name)).toEqual(["a", "b"]);
  });

  it("高级分组的按源过滤真正生效，且 _sourceIds 不进 YAML", async () => {
    const sources = await h.store.saveSources([
      { name: "a", kind: "remote", url: "https://a.example.com/sub" },
      { name: "b", kind: "remote", url: "https://b.example.com/sub" },
    ]);
    await h.store.putSnapshot({
      sourceId: sources[0].id,
      nodes: [{ name: "a", type: "ss", server: "example.com", port: 8388, cipher: "aes-256-gcm", password: "x" }],
      nodeCount: 1,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });
    await h.store.putSnapshot({
      sourceId: sources[1].id,
      nodes: [{ name: "b", type: "ss", server: "example.com", port: 8389, cipher: "aes-256-gcm", password: "x" }],
      nodeCount: 1,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });

    const { dto } = await h.store.createSubscription({
      name: "all",
      sourceIds: [],
      config: {
        enabledGroups: ["select", "auto"],
        proxyGroupAdvanced: { auto: { sourceIds: [sources[0].id] } },
      },
    });
    const sub = await h.store.findSubscriptionByToken(dto.link.split("/sub/")[1]);
    const result = await generateSubscription(h.deps, sub!, { onDemand: false });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;

    // 内部标记只用于生成期，不能漏进订阅
    expect(result.cache.yaml).not.toContain("_sourceIds");

    const parsed = yaml.load(result.cache.yaml) as {
      "proxy-groups": Array<{ name: string; proxies: string[] }>;
    };
    const autoGroup = parsed["proxy-groups"].find((group) => group.name === "⚡ 自动选择");
    expect(autoGroup?.proxies).toContain("a");
    expect(autoGroup?.proxies).not.toContain("b");
  });

  it("returns no-nodes when no snapshot has nodes", async () => {
    await h.store.saveSources([{ name: "empty", kind: "manual", manualText: "ss://x" }]);
    const { dto } = await h.store.createSubscription({ name: "empty", sourceIds: [] });
    const sub = await h.store.findSubscriptionByToken(dto.link.split("/sub/")[1]);
    const result = await generateSubscription(h.deps, sub!, { onDemand: false });
    expect(result).toEqual({ kind: "no-nodes" });
  });

  it("writes rename-rule output into the generated proxies", async () => {
    h.deps.fetchText = (async () =>
      okResponse(base64Subscription([ssNode("NodeA", 8388), ssNode("NodeB", 8389)]))) as unknown as PipelineDeps["fetchText"];

    await h.store.saveSources([
      {
        name: "a",
        kind: "remote",
        url: "https://a.example.com/sub",
        nodeNameTemplate: "{name} · {port}",
      },
    ]);
    const { dto } = await h.store.createSubscription({ name: "all", sourceIds: [] });
    const sub = await h.store.findSubscriptionByToken(dto.link.split("/sub/")[1]);
    const result = await generateSubscription(h.deps, sub!, { onDemand: true });
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(proxiesFrom(result.cache.yaml).map((proxy) => proxy.name)).toEqual([
      "NodeA · 8388",
      "NodeB · 8389",
    ]);
  });
});

describe("previewConfig", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
  });

  async function dumpKv(kv: MemoryKV): Promise<Array<[string, string | undefined]>> {
    const { keys } = await kv.list();
    return keys.map(({ name }) => [name, kv.raw(name)]);
  }

  it("previews a draft from existing snapshots only and writes nothing", async () => {
    const fetchSpy = vi.fn(async () => okResponse(base64Subscription([ssNode("fresh", 8400)])));
    h.deps.fetchText = fetchSpy as unknown as PipelineDeps["fetchText"];
    const sources = await h.store.saveSources([
      { name: "a", kind: "remote", url: "https://a.example.com/sub" },
      { name: "b", kind: "remote", url: "https://b.example.com/sub" },
      { name: "off", kind: "remote", url: "https://c.example.com/sub", enabled: false },
    ]);
    await h.store.putSnapshot({
      sourceId: sources[0].id,
      nodes: [{ name: "a", type: "ss", server: "example.com", port: 8388, cipher: "aes-256-gcm", password: "x" }],
      nodeCount: 1,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });
    await h.store.putSnapshot({
      sourceId: sources[2].id,
      nodes: [{ name: "off", type: "ss", server: "example.com", port: 8390, cipher: "aes-256-gcm", password: "x" }],
      nodeCount: 1,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });
    const { token } = await h.store.createSubscription({ name: "all", sourceIds: [] });
    const subscription = (await h.store.findSubscriptionByToken(token))!;
    const before = await dumpKv(h.kv);

    // 这条用例断言的是完整规则管线，用 Clash 专用模式跑（通用模式见 core 的 builtin-config 用例）
    const result = await previewConfig(
      h.deps,
      {
        enabledGroups: ["select", "auto"],
        ruleMode: "clash-meta",
        customRules: [{ id: "r1", type: "DOMAIN-SUFFIX", value: "example.org", target: "DIRECT" }],
      },
      { subscription }
    );

    expect(result).toEqual({
      ok: true,
      preview: {
        // 停用的源不参与；b 没有快照，预览也不替它去抓上游
        sourceCount: 2,
        snapshotCount: 1,
        nodeCount: 1,
        proxyGroupCount: 2,
        ruleProviderCount: 0,
        rules: [
          "DOMAIN-SUFFIX,example.org,DIRECT",
          "MATCH,🚀 节点选择",
        ],
        chains: [],
      },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await dumpKv(h.kv)).toEqual(before);
  });

  it("预览返回每条链的匹配数量与不生成的原因", async () => {
    const sources = await h.store.saveSources([
      { name: "relay", kind: "remote", url: "https://relay.example.com/sub" },
      { name: "landing", kind: "remote", url: "https://landing.example.com/sub" },
    ]);
    const relayNode = { name: "中转东京", type: "ss", server: "example.com", port: 8391, cipher: "aes-256-gcm", password: "x" } as ParsedNode;
    const landingNode = { name: "落地洛杉矶", type: "ss", server: "example.com", port: 8392, cipher: "aes-256-gcm", password: "x" } as ParsedNode;
    await h.store.putSnapshot({
      sourceId: sources[0].id,
      nodes: [relayNode],
      nodeCount: 1,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });
    await h.store.putSnapshot({
      sourceId: sources[1].id,
      nodes: [landingNode],
      nodeCount: 1,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });

    const { token } = await h.store.createSubscription({ name: "all", sourceIds: [] });
    const subscription = (await h.store.findSubscriptionByToken(token))!;
    const relayRef = { sourceId: sources[0].id, nodeKey: nodeRenameKey(relayNode as never) };
    const landingRef = { sourceId: sources[1].id, nodeKey: nodeRenameKey(landingNode as never) };
    const result = await previewConfig(
      h.deps,
      {
        enabledGroups: ["select", "auto", "final"],
        proxyChains: [
          {
            id: "chain-1",
            name: "🇺🇸 美国链",
            relayNodes: [relayRef],
            landingNodes: [landingRef],
          },
          {
            id: "chain-2",
            name: "🇺🇸 空链",
            relayNodes: [relayRef],
            landingNodes: [{ sourceId: sources[1].id, nodeKey: "0000000000000000" }],
          },
        ],
      },
      { subscription }
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preview.chains).toEqual([
      expect.objectContaining({
        id: "chain-1",
        exitGroupName: "🇺🇸 美国链",
        relayGroupName: "🇺🇸 美国链 · 前置",
        relayCount: 1,
        landingCount: 1,
        status: "ok",
        active: true,
      }),
      expect.objectContaining({
        id: "chain-2",
        relayCount: 0,
        landingCount: 0,
        status: "empty-landing",
        active: false,
      }),
    ]);
  });

  it("resolves preview chains against the same node set generation uses", async () => {
    // 两个同名节点：生成会做唯一化改名，预览若用原始快照解析，落地数量就会对不上
    const sources = await h.store.saveSources([
      { name: "演示源", kind: "remote", url: "https://demo.example.com/sub" },
    ]);
    const relayNode = { name: "中转东京", type: "ss", server: "example.com", port: 8391, cipher: "aes-256-gcm", password: "x" } as ParsedNode;
    const landingNode = { name: "落地", type: "ss", server: "example.com", port: 8392, cipher: "aes-256-gcm", password: "x" } as ParsedNode;
    await h.store.putSnapshot({
      sourceId: sources[0].id,
      nodes: [relayNode, landingNode],
      nodeCount: 2,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });

    const { token } = await h.store.createSubscription({ name: "all", sourceIds: [] });
    const subscription = (await h.store.findSubscriptionByToken(token))!;
    const result = await previewConfig(
      h.deps,
      {
        enabledGroups: ["select", "auto", "final"],
        proxyChains: [
          {
            id: "chain-x",
            name: "🇺🇸 一致性链",
            relayNodes: [{ sourceId: sources[0].id, nodeKey: nodeRenameKey(relayNode as never) }],
            landingNodes: [{ sourceId: sources[0].id, nodeKey: nodeRenameKey(landingNode as never) }],
          },
        ],
      },
      { subscription }
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [chain] = result.preview.chains;
    // 状态与计数必须与真正生成的结果一致：能生成、落地就是 1 个
    expect(chain).toMatchObject({ status: "ok", active: true, landingCount: 1, relayCount: 1 });
  });

  it("returns generation failures as a result instead of throwing", async () => {
    const { token } = await h.store.createSubscription({ name: "all", sourceIds: [] });
    const subscription = (await h.store.findSubscriptionByToken(token))!;
    const result = await previewConfig(h.deps, { dnsYaml: "dns: [" }, { subscription });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("YAML");
  });
});

describe("getOrGenerateSubscription", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
  });

  it("returns not-found for an unknown token", async () => {
    await expect(getOrGenerateSubscription(h.deps, "unknown")).resolves.toEqual({
      kind: "not-found",
    });
  });

  it("regenerates when the config hash changes", async () => {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("m", 8388) }]);
    const { dto, token } = await h.store.createSubscription({ name: "s", sourceIds: [] });

    const first = await getOrGenerateSubscription(h.deps, token);
    expect(first.kind).toBe("ok");
    if (first.kind !== "ok") return;
    const firstHash = first.cache.configHash;
    expect(proxiesFrom(first.cache.yaml)).toHaveLength(1);

    await h.store.saveSubscriptionConfig(dto.id, { mixedPort: 45678 }, "");
    const second = await getOrGenerateSubscription(h.deps, token);
    expect(second.kind).toBe("ok");
    if (second.kind !== "ok") return;
    expect(second.cache.configHash).not.toBe(firstHash);
    const parsed = yaml.load(second.cache.yaml) as Record<string, unknown>;
    expect(parsed["mixed-port"]).toBe(45678);
    expect(dto.id).toBe(second.sub.id);
  });

  it("reuses the cache when the config hash matches", async () => {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("m", 8388) }]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const first = await getOrGenerateSubscription(h.deps, token);
    expect(first.kind).toBe("ok");
    const cached: CacheRecord | null = await h.store.getCache(first.kind === "ok" ? first.sub.id : "");
    const second = await getOrGenerateSubscription(h.deps, token);
    expect(second.kind).toBe("ok");
    if (second.kind !== "ok") return;
    expect(second.cache.generatedAt).toBe(cached?.generatedAt);
  });

  it("keeps the whole-run verdict when a generation error is recorded", async () => {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("m", 8388) }]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const generated = await getOrGenerateSubscription(h.deps, token);
    expect(generated.kind).toBe("ok");
    if (generated.kind !== "ok") return;

    await h.store.putStatus({
      lastRunAt: "2026-10-12T00:00:00.000Z",
      lastTrigger: "cron",
      durationMs: 100,
      ok: true,
      lastSuccessAt: "2026-10-12T00:00:00.000Z",
      sources: [],
      subscriptions: [],
    });
    // 配置坏掉 → 生成抛错 → 回退旧缓存，并把这次失败写进订阅条目
    await h.store.putSubscriptionConfig(generated.sub.id, { dnsYaml: "dns: [" });
    const fallback = await getOrGenerateSubscription(h.deps, token);
    expect(fallback.kind).toBe("ok");
    if (fallback.kind !== "ok") return;
    expect(fallback.sub.id).toBe(generated.sub.id);

    const status = await h.store.getStatus();
    // 整轮刷新的结论不能被一次按需生成失败覆盖
    expect(status?.ok).toBe(true);
    expect(status?.lastSuccessAt).toBe("2026-10-12T00:00:00.000Z");
    expect(status?.subscriptions.at(-1)).toMatchObject({ ok: false });
  });

  /**
   * 回归：源节点内容更新后（节点数与 YAML 字节长度都没变），ETag 必须跟着内容变。
   * 否则客户端带 If-None-Match 会一直拿到 304、继续沿用旧节点，直到用户重新绑定源。
   */
  it("节点数相同但节点内容变化时 ETag 必须变化", async () => {
    const [source] = await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("seed", 8388) }]);
    const { token, dto } = await h.store.createSubscription({ name: "s", sourceIds: [source.id] });

    const nodesOn = (server: string) =>
      [
        { name: "n1", type: "ss", server, port: 8388, cipher: "aes-256-gcm", password: "x" },
        { name: "n2", type: "ss", server, port: 8389, cipher: "aes-256-gcm", password: "x" },
      ] as unknown as ParsedNode[];

    await h.store.putSnapshot({
      sourceId: source.id,
      nodes: nodesOn("a1.example.com"),
      nodeCount: 2,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });
    const first = await getOrGenerateSubscription(h.deps, token);
    expect(first.kind).toBe("ok");
    if (first.kind !== "ok") return;
    const firstEtag = await buildCacheETag(first.cache);

    // 模拟源被刷新后的重新生成：节点数与 YAML 长度都一样，只有节点内容不同
    await h.store.putSnapshot({
      sourceId: source.id,
      nodes: nodesOn("b1.example.com"),
      nodeCount: 2,
      fetchedAt: "2026-10-02T00:00:00.000Z",
      parseErrors: [],
    });
    await h.store.deleteCache(dto.id);
    const second = await getOrGenerateSubscription(h.deps, token);
    expect(second.kind).toBe("ok");
    if (second.kind !== "ok") return;

    expect(second.cache.yaml).not.toBe(first.cache.yaml);
    // 前提守护：长度与节点数都相同 —— 只按「节点数 + 长度」算 ETag 的旧实现必然给出同一个值
    expect(second.cache.yaml.length).toBe(first.cache.yaml.length);
    expect(second.cache.nodeCount).toBe(first.cache.nodeCount);
    expect(await buildCacheETag(second.cache)).not.toBe(firstEtag);
  });

  it("重新生成内容完全相同的 YAML 时 ETag 保持不变", async () => {
    const [source] = await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("seed", 8388) }]);
    const { token, dto } = await h.store.createSubscription({ name: "s", sourceIds: [source.id] });
    await h.store.putSnapshot({
      sourceId: source.id,
      nodes: [
        { name: "n1", type: "ss", server: "a1.example.com", port: 8388, cipher: "aes-256-gcm", password: "x" },
      ] as unknown as ParsedNode[],
      nodeCount: 1,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });

    const first = await getOrGenerateSubscription(h.deps, token);
    expect(first.kind).toBe("ok");
    if (first.kind !== "ok") return;

    await h.store.deleteCache(dto.id);
    const again = await getOrGenerateSubscription(h.deps, token);
    expect(again.kind).toBe("ok");
    if (again.kind !== "ok") return;

    // 内容没变时 ETag 必须稳定，否则客户端每次都要重新下载整份 YAML
    expect(again.cache.yaml).toBe(first.cache.yaml);
    expect(await buildCacheETag(again.cache)).toBe(await buildCacheETag(first.cache));
  });
  it("升级前没有 contentHash 的旧缓存记录也按内容摘要算 ETag", async () => {
    const [source] = await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("m", 8388) }]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [source.id] });
    const first = await getOrGenerateSubscription(h.deps, token);
    expect(first.kind).toBe("ok");
    if (first.kind !== "ok") return;

    // 模拟升级前写入的缓存记录：没有 contentHash（KV 序列化也会丢掉 undefined）
    const legacy = { ...first.cache, contentHash: undefined };
    await h.store.putCache(legacy);

    const etag = await buildCacheETag(legacy);
    expect(etag).toBe(await buildCacheETag(first.cache));
    // 不能退回旧口径（配置哈希 + 节点数 + 长度），否则又会出现假命中
    expect(etag).not.toBe(
      `"${first.cache.configHash.slice(0, 16)}-${first.cache.nodeCount}-${first.cache.yaml.length}"`
    );
  });
  it("returns no-nodes when every source is empty", async () => {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: "ss://x" }]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("no-nodes");
  });
});

describe("rebuildManualSourceSnapshots", () => {
  it("保存自建源后快照立即按新文本重建，不必等全部刷新", async () => {
    const h = await createHarness();
    const [first] = await h.store.saveSources([
      { name: "自建", kind: "manual", manualText: ssNode("OldNode", 8388) },
    ]);
    const fresh = await h.store.listSources();
    await rebuildManualSourceSnapshots(h.deps, fresh);

    const [updated] = await h.store.saveSources([
      { id: first.id, name: "自建", kind: "manual", manualText: ssNode("NewNode", 8389) },
    ]);
    await rebuildManualSourceSnapshots(h.deps, await h.store.listSources());

    const snapshots = await h.store.getSnapshots([first.id]);
    expect(updated.id).toBe(first.id);
    expect(snapshots[0]?.nodes.map((node) => node.name)).toEqual(["NewNode"]);
  });

  it("新文本解析不出节点时删掉旧快照，不继续下发旧节点", async () => {
    const h = await createHarness();
    const [source] = await h.store.saveSources([
      { name: "自建", kind: "manual", manualText: ssNode("OldNode", 8388) },
    ]);
    await rebuildManualSourceSnapshots(h.deps, await h.store.listSources());

    await h.store.saveSources([{ id: source.id, name: "自建", kind: "manual", manualText: "not-a-node" }]);
    await rebuildManualSourceSnapshots(h.deps, await h.store.listSources());

    expect((await h.store.getSnapshots([source.id]))[0]).toBeNull();
  });
});

describe("refreshAll", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
  });

  it("returns skipped when the lock is already held", async () => {
    await h.store.acquireLock("someone-else");
    await expect(refreshAll(h.deps, { trigger: "cron" })).resolves.toEqual({ skipped: "locked" });
  });

  it("records cron trigger and duration", async () => {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("m", 8388) }]);
    const result = await refreshAll(h.deps, { trigger: "cron" });
    expect("status" in result).toBe(true);
    if (!("status" in result)) return;
    expect(result.status.lastTrigger).toBe("cron");
    expect(result.status.durationMs).toBeGreaterThanOrEqual(0);
    const stored = await h.store.getStatus();
    expect(stored?.lastTrigger).toBe("cron");
    // 锁应被释放
    await expect(h.store.acquireLock("again")).resolves.toBe(true);
  });

  it("records lastSuccessAt when every source and subscription succeeds", async () => {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("m", 8388) }]);
    const result = await refreshAll(h.deps, { trigger: "manual" });
    expect("status" in result).toBe(true);
    if (!("status" in result)) return;
    expect(result.status.ok).toBe(true);
    expect(result.status.lastSuccessAt).toBe("2026-10-12T00:00:00.000Z");
    const stored = await h.store.getStatus();
    expect(stored?.lastSuccessAt).toBe("2026-10-12T00:00:00.000Z");
  });

  it("keeps the previous lastSuccessAt when a source fails", async () => {
    await h.store.putStatus({
      lastRunAt: "2026-10-01T00:00:00.000Z",
      lastTrigger: "cron",
      durationMs: 1,
      ok: true,
      lastSuccessAt: "2026-10-01T00:00:00.000Z",
      sources: [],
      subscriptions: [],
    });
    h.deps.fetchText = (async () => {
      throw new Error("upstream unavailable");
    }) as unknown as PipelineDeps["fetchText"];
    await h.store.saveSources([{ name: "r", kind: "remote", url: "https://r.example.com/sub" }]);

    const result = await refreshAll(h.deps, { trigger: "cron" });
    expect("status" in result).toBe(true);
    if (!("status" in result)) return;
    expect(result.status.ok).toBe(false);
    expect(result.status.lastSuccessAt).toBe("2026-10-01T00:00:00.000Z");
  });

  it("writes a failed status and releases the lock when the whole refresh throws", async () => {
    await h.store.putStatus({
      lastRunAt: "2026-10-01T00:00:00.000Z",
      lastTrigger: "cron",
      durationMs: 1,
      ok: true,
      lastSuccessAt: "2026-10-01T00:00:00.000Z",
      sources: [],
      subscriptions: [],
    });
    vi.spyOn(h.store, "listSources").mockRejectedValueOnce(new Error("kv unavailable"));

    await expect(refreshAll(h.deps, { trigger: "cron" })).rejects.toThrow("kv unavailable");
    const stored = await h.store.getStatus();
    expect(stored?.ok).toBe(false);
    expect(stored?.error).toContain("kv unavailable");
    expect(stored?.lastSuccessAt).toBe("2026-10-01T00:00:00.000Z");
    await expect(h.store.acquireLock("again")).resolves.toBe(true);
  });

  it("stops starting new fetches after the soft deadline", async () => {
    const t0 = Date.parse("2026-10-12T00:00:00.000Z");
    // now() 调用顺序：owner、startedAt、源 a 的截止检查（通过）、源 b 的截止检查（超时）
    h.clock.set([t0, t0 + 1000, t0 + 1000, t0 + 13 * 60 * 1000]);
    const fetchImpl = vi.fn(async (url: string) =>
      okResponse(base64Subscription([ssNode(url, 8388)]))
    );
    h.deps.fetchText = fetchImpl as unknown as PipelineDeps["fetchText"];

    const sources = await h.store.saveSources([
      { name: "a", kind: "remote", url: "https://a.example.com/sub" },
      { name: "b", kind: "remote", url: "https://b.example.com/sub" },
    ]);
    const result = await refreshAll(h.deps, { trigger: "manual" });
    expect("status" in result).toBe(true);
    if (!("status" in result)) return;
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const bStatus = result.status.sources.find((item) => item.sourceId === sources[1].id);
    expect(bStatus?.ok).toBe(false);
    expect(bStatus?.error).toBe("deadline-exceeded");
  });

  it("aggregates userinfo only when every remote source provides all fields", async () => {
    h.deps.fetchText = (async (url: string) => {
      if (url === "https://a.example.com/sub") {
        return okResponse(base64Subscription([ssNode("a", 8388)]), {
          "subscription-userinfo": "upload=1; download=2; total=3; expire=1900000000",
        });
      }
      return okResponse(base64Subscription([ssNode("b", 8389)]), {
        "subscription-userinfo": "upload=10; download=20; total=30; expire=1800000000",
      });
    }) as unknown as PipelineDeps["fetchText"];

    await h.store.saveSources([
      { name: "a", kind: "remote", url: "https://a.example.com/sub" },
      { name: "b", kind: "remote", url: "https://b.example.com/sub" },
    ]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.info).toEqual({ upload: 11, download: 22, total: 33, expire: 1800000000 });
  });

  it("returns null userinfo when only one source provides it", async () => {
    h.deps.fetchText = (async (url: string) => {
      if (url === "https://a.example.com/sub") {
        return okResponse(base64Subscription([ssNode("a", 8388)]), {
          "subscription-userinfo": "upload=1; download=2; total=3; expire=1900000000",
        });
      }
      return okResponse(base64Subscription([ssNode("b", 8389)]));
    }) as unknown as PipelineDeps["fetchText"];

    await h.store.saveSources([
      { name: "a", kind: "remote", url: "https://a.example.com/sub" },
      { name: "b", kind: "remote", url: "https://b.example.com/sub" },
    ]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.info).toBeNull();
  });

  it("ignores manual sources when aggregating userinfo", async () => {
    h.deps.fetchText = (async () =>
      okResponse(base64Subscription([ssNode("a", 8388)]), {
        "subscription-userinfo": "upload=1; download=2; total=3; expire=1900000000",
      })) as unknown as PipelineDeps["fetchText"];

    await h.store.saveSources([
      { name: "a", kind: "remote", url: "https://a.example.com/sub" },
      { name: "m", kind: "manual", manualText: ssNode("m", 8389) },
    ]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.info).toEqual({ upload: 1, download: 2, total: 3, expire: 1900000000 });
  });

  it("writes a cache with TTL and a stable config hash", async () => {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("m", 8388) }]);
    const { token, dto } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(h.kv.expirationTtls.get(`cache:${dto.id}`)).toBe(172800);
    const stored = await h.store.findSubscriptionByToken(token);
    const config = await h.store.effectiveSubscriptionConfig(stored!);
    expect(result.cache.configHash).toBe(await computeSubscriptionCacheHash(config, stored!));
    expect(h.kv.has(snapshotKey((await h.store.listSources())[0].id))).toBe(true);
    // 缓存记录带上 YAML 内容摘要：ETag 由它派生，内容变了才会变
    expect(result.cache.contentHash).toBe(await sha256Hex(result.cache.yaml));
  });

  it("在订阅配置中新增链后会自动重新生成，前置组随之出现", async () => {
    const sources = await h.store.saveSources([
      { name: "m", kind: "manual", manualText: `${ssNode("relay", 8388)}\n${ssNode("landing", 8389)}` },
    ]);
    const relayNode = {
      name: "relay",
      type: "ss",
      server: "example.com",
      port: 8388,
      cipher: "aes-256-gcm",
      password: "x",
    } as ParsedNode;
    const landingNode = {
      name: "landing",
      type: "ss",
      server: "example.com",
      port: 8389,
      cipher: "aes-256-gcm",
      password: "x",
    } as ParsedNode;
    await h.store.putSnapshot({
      sourceId: sources[0].id,
      nodes: [relayNode, landingNode],
      nodeCount: 2,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });

    const { token, dto } = await h.store.createSubscription({
      name: "s",
      sourceIds: [],
      config: { enabledGroups: ["select", "auto", "final"] },
    });
    const before = await getOrGenerateSubscription(h.deps, token);
    expect(before.kind).toBe("ok");
    if (before.kind !== "ok") return;
    expect(groupNamesFrom(before.cache.yaml)).not.toContain("跨源链");

    await h.store.saveSubscriptionConfig(
      dto.id,
      {
        enabledGroups: ["select", "auto", "final"],
        proxyChains: [
          {
            id: "chain-e2e",
            name: "跨源链",
            relayNodes: [{ sourceId: sources[0].id, nodeKey: nodeRenameKey(relayNode as never) }],
            landingNodes: [{ sourceId: sources[0].id, nodeKey: nodeRenameKey(landingNode as never) }],
          },
        ],
      },
      ""
    );
    const after = await getOrGenerateSubscription(h.deps, token);
    expect(after.kind).toBe("ok");
    if (after.kind !== "ok") return;
    expect(groupNamesFrom(after.cache.yaml)).toEqual(expect.arrayContaining(["跨源链", "跨源链 · 前置"]));
    const landing = proxiesFrom(after.cache.yaml).find((proxy) => proxy.name === "landing") as unknown as
      | Record<string, unknown>
      | undefined;
    expect(landing?.["dialer-proxy"]).toBe("跨源链 · 前置");
  });

  it("缓存哈希包含订阅源绑定与生成器版本", async () => {
    const { dto } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const config = dto.config;
    const base = { sourceIds: [] as string[] };
    const current = await computeSubscriptionCacheHash(config, base);
    expect(current).toBe(await computeSubscriptionCacheHash(config, base));
    expect(await computeSubscriptionCacheHash(config, { sourceIds: ["s"] })).not.toBe(current);
    expect(current).not.toBe(await computeConfigHash(config));
  });

  it("升级前只按配置哈希留下的旧缓存不再复用", async () => {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("m", 8388) }]);
    const { token, dto } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const first = await getOrGenerateSubscription(h.deps, token);
    expect(first.kind).toBe("ok");
    if (first.kind !== "ok") return;

    // 旧哈希只由 config 决定，升级后必须重新计算
    const config = dto.config;
    const legacyHash = await sha256Hex(stableJsonStringify(config));
    await h.store.putCache({ ...first.cache, yaml: "legacy: true", configHash: legacyHash });

    const second = await getOrGenerateSubscription(h.deps, token);
    expect(second.kind).toBe("ok");
    if (second.kind !== "ok") return;
    expect(second.cache.yaml).not.toBe("legacy: true");
    expect(second.cache.configHash).toBe(await computeSubscriptionCacheHash(config, second.sub));
  });
});


describe("normalizeConfigForGeneration", () => {
  it("drops a blank dnsYaml and keeps everything else", () => {
    expect(normalizeConfigForGeneration({ dnsYaml: "", mixedPort: 1 })).toEqual({ mixedPort: 1 });
    expect(normalizeConfigForGeneration({ dnsYaml: "  \n", mixedPort: 1 })).toEqual({ mixedPort: 1 });
  });

  it("keeps an explicit base config yaml and configs without dnsYaml untouched", () => {
    const explicit = { dnsYaml: "mixed-port: 1234\n", mixedPort: 1 };
    expect(normalizeConfigForGeneration(explicit)).toBe(explicit);
    const plain = { mixedPort: 1 };
    expect(normalizeConfigForGeneration(plain)).toBe(plain);
  });
});

describe("default config base sections", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("m", 8388) }]);
  });

  it("默认 clash-meta 模式输出内置防泄露 DNS，基础段仍在", async () => {
    const { token, dto } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    expect(dto.config.dnsYaml).toBe("");
    expect(dto.config.dnsMode).toBe("clash-meta");

    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    const parsed = yaml.load(result.cache.yaml) as Record<string, unknown>;
    expect(parsed["mixed-port"]).toBe(7897);
    expect(parsed.dns).toMatchObject({ "respect-rules": true, "enhanced-mode": "fake-ip" });
  });

  it("切换到 generic 模式后不输出 dns 段", async () => {
    const { token, dto } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    await h.store.saveSubscriptionConfig(dto.id, { ...dto.config, ruleMode: "generic" }, "");

    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    const parsed = yaml.load(result.cache.yaml) as Record<string, unknown>;
    expect(parsed["mixed-port"]).toBe(7897);
    expect(parsed.dns).toBeUndefined();
  });

  it("applies mixedPort edits made on the full default config", async () => {
    const { token, dto } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    await h.store.saveSubscriptionConfig(dto.id, { ...dto.config, mixedPort: 45678 }, "");

    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    const parsed = yaml.load(result.cache.yaml) as Record<string, unknown>;
    expect(parsed["mixed-port"]).toBe(45678);
  });

  it("lets a non-empty dnsYaml override the default base sections", async () => {
    const { token, dto } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    await h.store.saveSubscriptionConfig(dto.id, { ...dto.config, dnsYaml: "mixed-port: 1234\n" }, "");

    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    const parsed = yaml.load(result.cache.yaml) as Record<string, unknown>;
    expect(parsed["mixed-port"]).toBe(1234);
  });
});

describe("cache-hit path stays cheap", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
  });

  it("keeps the cached response path at a constant number of KV operations", async () => {
    await h.store.saveSources(
      Array.from({ length: 12 }, (_, index) => ({
        name: `m${index}`,
        kind: "manual" as const,
        manualText: ssNode(`m${index}`, 8400 + index),
      }))
    );
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    await getOrGenerateSubscription(h.deps, token);

    const before = h.kv.operationCount;
    const result = await getOrGenerateSubscription(h.deps, token);
    const used = h.kv.operationCount - before;

    expect(result.kind).toBe("ok");
    // 与源数量无关：tokidx（内联记录） + config + cache + sources = 4。
    // 全 manual 源时 resolveCachedInfo 会提前返回，连快照都不读。
    expect(used).toBe(4);
  });


  it("keeps the path constant even when every source is remote", async () => {
    h.deps.fetchText = (async (url: string) =>
      okResponse(base64Subscription([ssNode(url.slice(-8), 8388 + url.length)]), {
        "subscription-userinfo": "upload=1; download=2; total=3",
      })) as unknown as PipelineDeps["fetchText"];

    await h.store.saveSources(
      Array.from({ length: 12 }, (_, index) => ({
        name: `r${index}`,
        kind: "remote" as const,
        url: `https://r${index}.example.com/sub`,
      }))
    );
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const first = await getOrGenerateSubscription(h.deps, token);
    expect(first.kind).toBe("ok");

    const before = h.kv.operationCount;
    const second = await getOrGenerateSubscription(h.deps, token);
    const used = h.kv.operationCount - before;

    expect(second.kind).toBe("ok");
    if (second.kind !== "ok") return;
    // 12 个 remote 源仍然只是 5 次操作（tokidx 内联，快照走一次批量读），不随源数量线性增长
    expect(used).toBe(5);
    expect(second.info).toEqual({ upload: 12, download: 24, total: 36 });
  });
  it("reads all snapshots with a single bulk KV operation", async () => {
    const sources = await h.store.saveSources(
      Array.from({ length: 8 }, (_, index) => ({
        name: `m${index}`,
        kind: "manual" as const,
        manualText: ssNode(`m${index}`, 8500 + index),
      }))
    );
    await Promise.all(
      sources.map((source, index) =>
        h.store.putSnapshot({
          sourceId: source.id,
          nodes: [{ name: `m${index}`, type: "ss", server: "example.com", port: 8500 + index, cipher: "aes-256-gcm", password: "x" }],
          nodeCount: 1,
          fetchedAt: "2026-10-01T00:00:00.000Z",
          parseErrors: [],
        })
      )
    );

    const before = h.kv.operationCount;
    const snapshots = await h.store.getSnapshots(sources.map((source) => source.id));
    // 8 个源只算 1 次外部操作
    expect(h.kv.operationCount - before).toBe(1);
    expect(snapshots).toHaveLength(8);
    expect(snapshots.every((snapshot) => snapshot !== null)).toBe(true);
  });

  it("returns null entries for missing snapshots without failing the batch", async () => {
    const [source] = await h.store.saveSources([
      { name: "m", kind: "manual", manualText: ssNode("m", 8388) },
    ]);
    const snapshots = await h.store.getSnapshots([source.id, "missing-id"]);
    expect(snapshots).toHaveLength(2);
    expect(snapshots[0]).toBeNull();
    expect(snapshots[1]).toBeNull();
  });
});

describe("on-demand refresh", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
  });

  it("fetches missing snapshots concurrently instead of serially", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    h.deps.fetchText = (async (url: string) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return okResponse(base64Subscription([ssNode(url.slice(-8), 8388)]));
    }) as unknown as PipelineDeps["fetchText"];

    await h.store.saveSources(
      Array.from({ length: 6 }, (_, index) => ({
        name: `r${index}`,
        kind: "remote" as const,
        url: `https://r${index}.example.com/sub`,
      }))
    );
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const result = await getOrGenerateSubscription(h.deps, token);

    expect(result.kind).toBe("ok");
    // 串行实现下 maxInFlight 恒为 1
    expect(maxInFlight).toBeGreaterThan(1);
  });

  it("still returns a usable config when one on-demand fetch fails", async () => {
    h.deps.fetchText = (async (url: string) => {
      if (url.includes("bad")) return { status: 500, headers: {}, text: "boom", finalUrl: url };
      return okResponse(base64Subscription([ssNode("ok", 8388)]));
    }) as unknown as PipelineDeps["fetchText"];

    await h.store.saveSources([
      { name: "good", kind: "remote", url: "https://good.example.com/sub" },
      { name: "bad", kind: "remote", url: "https://bad.example.com/sub" },
    ]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const result = await getOrGenerateSubscription(h.deps, token);

    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.cache.nodeCount).toBe(1);
  });

  it("stops fetching once the budget is spent and sizes the timeout to what is left", async () => {
    const t0 = Date.parse("2026-10-12T00:00:00.000Z");
    // now() 调用顺序：预算截止时间、源 a 的剩余预算、源 b 的剩余预算（已超时）
    h.clock.set([t0, t0 + 1000, t0 + 30 * 1000]);
    const budgets: Array<{ timeoutMs?: number; maxRetries?: number }> = [];
    const fetchImpl = vi.fn(
      async (_url: string, options: { timeoutMs?: number; maxRetries?: number }) => {
        budgets.push(options);
        return okResponse(base64Subscription([ssNode("a", 8388)]));
      }
    );
    h.deps.fetchText = fetchImpl as unknown as PipelineDeps["fetchText"];

    await h.store.saveSources([
      { name: "a", kind: "remote", url: "https://a.example.com/sub" },
      { name: "b", kind: "remote", url: "https://b.example.com/sub" },
    ]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const result = await getOrGenerateSubscription(h.deps, token);

    expect(result.kind).toBe("ok");
    // 预算耗尽的源不再发起抓取，也不会再等一个完整超时
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // 单次超时 = 剩余预算；重试会成倍消耗预算，所以关闭
    expect(budgets[0].timeoutMs).toBe(ON_DEMAND_SOFT_DEADLINE_MS - 1000);
    expect(budgets[0].maxRetries).toBe(0);
  });

});

describe("刷新锁 TTL", () => {
  it("outlives the refresh soft deadline", () => {
    // 锁 TTL 短于刷新预算时，长跑还没结束锁就过期，第二个实例一定闯进来重写缓存
    expect(TTL_LOCK * 1000).toBeGreaterThan(REFRESH_SOFT_DEADLINE_MS);
  });
});

describe("绑定源被删光之后的订阅输出", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
  });

  it("explicit 订阅的源全被删除时输出占位节点，而不是 503", async () => {
    const [source] = await h.store.saveSources([
      { name: "m", kind: "manual", manualText: ssNode("seed", 8388) },
    ]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [source.id] });
    expect((await getOrGenerateSubscription(h.deps, token)).kind).toBe("ok");

    // 删掉唯一的源：绑定被自动清掉，但不会退化成「全部启用源」
    await h.store.saveSources([]);
    const sub = await h.store.findSubscriptionByToken(token);
    expect(sub?.sourceIds).toEqual([]);
    expect(sub?.sourceMode).toBe("explicit");

    const after = await getOrGenerateSubscription(h.deps, token);
    expect(after.kind).toBe("ok");
    if (after.kind !== "ok") return;
    expect(proxiesFrom(after.cache.yaml).map((node) => node.name)).toEqual([EMPTY_SUBSCRIPTION_NODE_NAME]);
    expect(after.cache.nodeCount).toBe(1);
  });

  it("既不会被放宽成其它源，也不会把占位节点当成真实节点去解析链", async () => {
    const sources = await h.store.saveSources([
      { name: "gone", kind: "manual", manualText: ssNode("gone", 8388) },
      { name: "other", kind: "manual", manualText: ssNode("other", 8389) },
    ]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [sources[0].id] });

    await h.store.saveSources([
      { id: sources[1].id, name: "other", kind: "manual", manualText: ssNode("other", 8389) },
    ]);

    const after = await getOrGenerateSubscription(h.deps, token);
    expect(after.kind).toBe("ok");
    if (after.kind !== "ok") return;
    const names = proxiesFrom(after.cache.yaml).map((node) => node.name);
    expect(names).toEqual([EMPTY_SUBSCRIPTION_NODE_NAME]);
    // 另一个源的节点绝不能悄悄进这条订阅
    expect(names).not.toContain("other");
  });

  it("源只是被停用时仍按「无节点」处理，不塞占位节点", async () => {
    const [source] = await h.store.saveSources([
      { name: "m", kind: "manual", manualText: ssNode("seed", 8388) },
    ]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [source.id] });

    await h.store.saveSources([
      { id: source.id, name: "m", kind: "manual", manualText: ssNode("seed", 8388), enabled: false },
    ]);

    expect((await getOrGenerateSubscription(h.deps, token)).kind).toBe("no-nodes");
  });

  it("「全部启用源」的订阅删掉源之后照常聚合剩下的源", async () => {
    const sources = await h.store.saveSources([
      { name: "a", kind: "manual", manualText: ssNode("a", 8388) },
      { name: "b", kind: "manual", manualText: ssNode("b", 8389) },
    ]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [] });

    await h.store.saveSources([
      { id: sources[1].id, name: "b", kind: "manual", manualText: ssNode("b", 8389) },
    ]);

    const after = await getOrGenerateSubscription(h.deps, token);
    expect(after.kind).toBe("ok");
    if (after.kind !== "ok") return;
    expect(proxiesFrom(after.cache.yaml).map((node) => node.name)).toEqual(["b"]);
  });
});

describe("源刷新与订阅开关拆分", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
  });
  it("开启参与刷新但关闭参与订阅时：定时刷新更新快照，订阅输出不包含该源节点", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("refresh-only")) {
        return okResponse(base64Subscription([ssNode("refresh-only-node", 8388)]));
      }
      return okResponse(base64Subscription([ssNode("sub-node", 8389)]));
    });
    h.deps.fetchText = fetchImpl as unknown as PipelineDeps["fetchText"];

    const sources = await h.store.saveSources([
      {
        name: "只刷新不进订阅",
        kind: "remote",
        url: "https://refresh-only.example.com/sub",
        enabled: false,
        refreshEnabled: true,
      },
      {
        name: "正常源",
        kind: "remote",
        url: "https://sub.example.com/sub",
        enabled: true,
        refreshEnabled: true,
      },
    ]);

    const refreshed = await refreshAll(h.deps, { trigger: "cron" });
    expect("status" in refreshed).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const snapshot = await h.store.getSnapshot(sources[0].id);
    expect(snapshot?.nodeCount).toBe(1);
    expect(snapshot?.nodes[0].name).toBe("refresh-only-node");

    const { token } = await h.store.createSubscription({ name: "默认订阅", sourceIds: [] });
    const generated = await getOrGenerateSubscription(h.deps, token);
    expect(generated.kind).toBe("ok");
    if (generated.kind !== "ok") return;
    expect(proxiesFrom(generated.cache.yaml).map((node) => node.name)).toEqual(["sub-node"]);
  });

  it("关闭参与刷新但开启参与订阅时：跳过刷新且不触发按需拉取，仍使用既有快照生成订阅", async () => {
    const fetchImpl = vi.fn(async () => okResponse(base64Subscription([ssNode("updated", 8399)])));
    h.deps.fetchText = fetchImpl as unknown as PipelineDeps["fetchText"];

    const [source] = await h.store.saveSources([
      {
        name: "冻结快照源",
        kind: "remote",
        url: "https://frozen.example.com/sub",
        enabled: true,
        refreshEnabled: false,
      },
    ]);

    const { token } = await h.store.createSubscription({ name: "默认订阅", sourceIds: [source.id] });

    // 无快照时也不应触发按需远程拉取
    const withoutSnapshot = await getOrGenerateSubscription(h.deps, token);
    expect(withoutSnapshot.kind).toBe("no-nodes");
    expect(fetchImpl).not.toHaveBeenCalled();

    // 写入已有快照后，refreshAll 应跳过远程请求并保留原快照，订阅照常使用该快照
    await h.store.putSnapshot({
      sourceId: source.id,
      nodes: [
        { name: "frozen-node", type: "ss", server: "192.0.2.10", port: 8388, cipher: "aes-256-gcm", password: "x" },
      ] as unknown as ParsedNode[],
      nodeCount: 1,
      fetchedAt: "2026-10-01T00:00:00.000Z",
      parseErrors: [],
    });

    const refreshed = await refreshAll(h.deps, { trigger: "manual" });
    expect("status" in refreshed).toBe(true);
    if ("status" in refreshed) {
      expect(refreshed.status.sources).toEqual([{ sourceId: source.id, ok: true, skipped: true }]);
    }
    expect(fetchImpl).not.toHaveBeenCalled();

    const generated = await getOrGenerateSubscription(h.deps, token);
    expect(generated.kind).toBe("ok");
    if (generated.kind !== "ok") return;
    expect(proxiesFrom(generated.cache.yaml).map((node) => node.name)).toEqual(["frozen-node"]);
  });
});

describe("花云刷新前自动激活流水线", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
  });

  it("activates before fetching subscription and aborts with snapshot preserved on Cloudflare block", async () => {
    const productUrl = "https://panel.example.com/clientarea.php?action=productdetails&id=123456";
    const tokenHex = "0123456789abcdef0123456789abcdef01234567";
    const events: string[] = [];

    const [source] = await h.store.saveSources([
      {
        name: "花云",
        kind: "remote",
        url: "https://sub.example.com/sub",
        activation: {
          enabled: true,
          productUrl,
          username: "user@example.com",
          password: "localtest-password",
        },
      },
    ]);

    h.deps.activationFetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/clientarea.php")) {
        events.push("activate-step1");
        return new Response(`<input name="token" value="${tokenHex}">`, {
          status: 200,
          headers: [["set-cookie", "WHMCSs1=tok1; path=/"]],
        });
      }
      if (url.endsWith("/dologin.php")) {
        events.push("activate-step2");
        return new Response(null, {
          status: 302,
          headers: [["location", "/clientarea.php"], ["set-cookie", "WHMCSs1=tok2; path=/"]],
        });
      }
      events.push("activate-step3");
      return new Response("success", { status: 200 });
    }) as unknown as typeof fetch;

    const subFetch = vi.fn(async () => {
      events.push("fetch-sub");
      return okResponse(base64Subscription([ssNode("fc-hk-1", 8388)]));
    });
    h.deps.fetchText = subFetch as unknown as PipelineDeps["fetchText"];

    const firstRefresh = await refreshAll(h.deps, { trigger: "manual" });
    expect("status" in firstRefresh).toBe(true);
    if ("status" in firstRefresh) {
      expect(firstRefresh.status.ok).toBe(true);
      expect(firstRefresh.status.sources[0]).toEqual({ sourceId: source.id, ok: true, nodeCount: 1 });
    }
    expect(events).toEqual(["activate-step1", "activate-step2", "activate-step3", "fetch-sub"]);

    // 下一轮遇到 Cloudflare 质询时：主动停止且不请求订阅地址，旧快照保持完好
    events.length = 0;
    subFetch.mockClear();
    h.deps.activationFetchImpl = vi.fn(async () => {
      events.push("cf-challenge");
      return new Response("<html><title>Just a moment...</title></html>", {
        status: 403,
        headers: { server: "cloudflare", "cf-mitigated": "challenge" },
      });
    }) as unknown as typeof fetch;

    const blockedRefresh = await refreshAll(h.deps, { trigger: "cron" });
    expect("status" in blockedRefresh).toBe(true);
    if ("status" in blockedRefresh) {
      expect(blockedRefresh.status.ok).toBe(false);
      expect(blockedRefresh.status.sources[0].ok).toBe(false);
      expect(blockedRefresh.status.sources[0].error).toContain("Cloudflare");
    }
    expect(subFetch).not.toHaveBeenCalled();
    expect(events).toEqual(["cf-challenge"]);

    const preserved = await h.store.getSnapshot(source.id);
    expect(preserved?.nodeCount).toBe(1);
    expect(preserved?.nodes[0].name).toBe("fc-hk-1");
  });

  it("solves the challenge through Byparr first and keeps the direct login flow when byparrUrl is set", async () => {
    const productUrl = "https://panel.example.com/clientarea.php?action=productdetails&id=123456";
    const tokenHex = "0123456789abcdef0123456789abcdef01234567";
    const byparrEndpoint = "https://byparr.example.com/v1";
    const events: string[] = [];

    const [source] = await h.store.saveSources([
      {
        name: "花云",
        kind: "remote",
        url: "https://sub.example.com/sub",
        activation: {
          enabled: true,
          productUrl,
          username: "user@example.com",
          password: "localtest-password",
          byparrUrl: byparrEndpoint,
        },
      },
    ]);

    h.deps.activationFetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === byparrEndpoint) {
        events.push("byparr-solve");
        // Byparr 把小于 1000 的 maxTimeout 当秒，下发值必须落在整秒区间
        const body = JSON.parse(String(init?.body)) as { cmd: string; maxTimeout: number };
        expect(body.cmd).toBe("request.get");
        expect(body.maxTimeout).toBeLessThan(1000);
        return new Response(
          JSON.stringify({
            status: "ok",
            message: "Success",
            solution: {
              url: "https://panel.example.com/clientarea.php",
              status: 200,
              userAgent: "Mozilla/5.0 (X11; Linux aarch64; rv:143.0) Gecko/20100101 Firefox/143.0",
              response: `<input name="token" value="${tokenHex}">`,
              cookies: [{ name: "cf_clearance", value: "localtest-clearance", domain: ".panel.example.com" }],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.endsWith("/clientarea.php")) {
        events.push("activate-step1");
        return new Response(`<input name="token" value="${tokenHex}">`, {
          status: 200,
          headers: [["set-cookie", "WHMCSs1=tok1; path=/"]],
        });
      }
      if (url.endsWith("/dologin.php")) {
        events.push("activate-step2");
        return new Response(null, {
          status: 302,
          headers: [["location", "/clientarea.php"], ["set-cookie", "WHMCSs1=tok2; path=/"]],
        });
      }
      events.push("activate-step3");
      return new Response("success", { status: 200 });
    }) as unknown as typeof fetch;

    h.deps.fetchText = vi.fn(async () =>
      okResponse(base64Subscription([ssNode("fc-hk-1", 8388)]))
    ) as unknown as PipelineDeps["fetchText"];

    const refresh = await refreshAll(h.deps, { trigger: "manual" });
    expect("status" in refresh).toBe(true);
    if ("status" in refresh) {
      expect(refresh.status.sources[0]).toEqual({ sourceId: source.id, ok: true, nodeCount: 1 });
    }
    expect(events).toEqual(["byparr-solve", "activate-step1", "activate-step2", "activate-step3"]);
  });

  it("activates through flowercloud-fetcher with the deployment token before fetching", async () => {
    const productUrl = "https://panel.example.com/clientarea.php?action=productdetails&id=123456";
    const fetcherEndpoint = "https://flowercloud-fetcher.example.com/flowercloud/activate";
    const events: string[] = [];

    const [source] = await h.store.saveSources([
      {
        name: "花云",
        kind: "remote",
        url: "https://sub.example.com/sub",
        activation: {
          enabled: true,
          productUrl,
          username: "user@example.com",
          password: "localtest-password",
          fetcherUrl: fetcherEndpoint,
        },
      },
    ]);

    h.deps.activationFetcherToken = "localtest-fetcher-token";
    h.deps.activationFetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      // 登录与激活都在 fetcher 内完成，Worker 只发这一个请求，不再接触面板
      expect(String(input)).toBe(fetcherEndpoint);
      events.push("fetcher-activate");
      expect(new Headers(init?.headers).get("x-auth-token")).toBe("localtest-fetcher-token");
      expect(JSON.parse(String(init?.body))).toEqual({
        productUrl,
        username: "user@example.com",
        password: "localtest-password",
      });
      return new Response(JSON.stringify({ ok: true, cachedSession: false }), { status: 200 });
    }) as unknown as typeof fetch;

    h.deps.fetchText = vi.fn(async () =>
      okResponse(base64Subscription([ssNode("fc-hk-1", 8388)]))
    ) as unknown as PipelineDeps["fetchText"];

    const refresh = await refreshAll(h.deps, { trigger: "manual" });
    expect("status" in refresh).toBe(true);
    if ("status" in refresh) {
      expect(refresh.status.sources[0]).toEqual({ sourceId: source.id, ok: true, nodeCount: 1 });
    }
    expect(events).toEqual(["fetcher-activate"]);

    // 部署级 token 缺失时激活失败并说明原因，不会带着空 token 去调用服务
    h.deps.activationFetcherToken = undefined;
    const failed = await refreshAll(h.deps, { trigger: "manual" });
    expect("status" in failed).toBe(true);
    if ("status" in failed) {
      expect(failed.status.sources[0].ok).toBe(false);
      expect(JSON.stringify(failed.status.sources[0])).toContain("FLOWERCLOUD_FETCHER_TOKEN");
    }
  });
});

describe("监控源（kind: monitor）", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
  });

  const monitorPayload = (servers: unknown[]) =>
    JSON.stringify({ servers });

  function monitorFetch(servers: unknown[]) {
    return (async () => ({
      status: 200,
      headers: {},
      text: monitorPayload(servers),
      finalUrl: "https://monitor.example.com/api/servers",
    })) as unknown as PipelineDeps["fetchText"];
  }

  it("两个源的 direct 信息节点不再互相吞掉", async () => {
    // 回归：跨源合并原先把信息节点也按内容指纹去重，而它们的指纹都是 {type:"direct"}，
    // 结果第二个源的信息节点整条消失，只剩一条把两个源 id 并起来。
    h.deps.fetchText = (async (url: string) => {
      if (url === "https://a.example.com/sub") {
        return okResponse(base64Subscription([ssNode("A 节点", 8388)]));
      }
      return okResponse(base64Subscription([ssNode("B 节点", 8389)]));
    }) as unknown as PipelineDeps["fetchText"];

    const sources = await h.store.saveSources([
      { name: "a", kind: "manual", manualText: ssNode("A 节点", 8388) },
      { name: "b", kind: "manual", manualText: ssNode("B 节点", 8389) },
    ]);
    // 两个源各自带一条 direct 信息节点（同内容、不同名字）
    await h.store.putSnapshot({
      sourceId: sources[0].id,
      nodes: [
        { name: "剩余流量：A 100 GB", type: "direct" } as ParsedNode,
        { name: "A 节点", type: "ss", server: "example.com", port: 8388, cipher: "aes-256-gcm", password: "p" } as ParsedNode,
      ],
      nodeCount: 2,
      fetchedAt: new Date().toISOString(),
      parseErrors: [],
    });
    await h.store.putSnapshot({
      sourceId: sources[1].id,
      nodes: [
        { name: "剩余流量：B 200 GB", type: "direct" } as ParsedNode,
        { name: "B 节点", type: "ss", server: "example.com", port: 8389, cipher: "aes-256-gcm", password: "p" } as ParsedNode,
      ],
      nodeCount: 2,
      fetchedAt: new Date().toISOString(),
      parseErrors: [],
    });

    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;

    const names = proxiesFrom(result.cache.yaml).map((node) => node.name);
    expect(names).toContain("剩余流量：A 100 GB");
    expect(names).toContain("剩余流量：B 200 GB");
  });

  it("生成信息节点且不产生 subscription-userinfo", async () => {
    h.deps.fetchText = monitorFetch([
      { id: "a", name: "香港 01", traffic_limit: "1000", net_rx_monthly: 100 * 1024 ** 3 },
    ]);

    const [source] = await h.store.saveSources([
      {
        name: "监控",
        kind: "monitor",
        monitorConfig: { baseUrl: "https://monitor.example.com" },
      },
    ]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [source.id] });
    const result = await getOrGenerateSubscription(h.deps, token);

    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(proxiesFrom(result.cache.yaml).map((node) => node.name)).toEqual([
      "香港 01 ｜ 100G/1T",
    ]);
    // aggregateUserInfo 只处理 remote 源，监控源不该凭空造出流量头
    expect(result.info).toBeNull();
  });

  it("订阅勾选监控节点后只输出被勾中的那几台", async () => {
    h.deps.fetchText = monitorFetch([
      { id: "a", name: "香港 01", traffic_limit: "1000", net_rx_monthly: 100 * 1024 ** 3 },
      { id: "b", name: "日本 01", traffic_limit: "500", net_rx_monthly: 50 * 1024 ** 3 },
      { id: "c", name: "新加坡 01", traffic_limit: "250", net_rx_monthly: 25 * 1024 ** 3 },
    ]);
    const [source] = await h.store.saveSources([
      {
        name: "监控",
        kind: "monitor",
        monitorConfig: { baseUrl: "https://monitor.example.com" },
      },
    ]);
    const { token } = await h.store.createSubscription({
      name: "s",
      sourceIds: [source.id],
      monitorNodeIds: ["日本 01 ｜ 50G/500G"],
    });
    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;

    expect(proxiesFrom(result.cache.yaml).map((node) => node.name)).toEqual([
      "日本 01 ｜ 50G/500G",
    ]);
  });

  it("旧白名单存展示名时，套用命名模板改名也不会丢节点", async () => {
    // 升级前勾选存的是「完整展示名」。模板把主体改掉后展示名不再等于白名单条目，
    // 只能靠源里的原名兜底匹配，否则订阅会静默少掉这几台。
    h.deps.fetchText = monitorFetch([
      { id: "b", name: "日本 01", traffic_limit: "500", net_rx_monthly: 50 * 1024 ** 3 },
    ]);
    const [source] = await h.store.saveSources([
      {
        name: "监控",
        kind: "monitor",
        monitorConfig: { baseUrl: "https://monitor.example.com" },
        nodeNameTemplate: "{monitorName} 备用",
      },
    ]);
    const { token } = await h.store.createSubscription({
      name: "s",
      sourceIds: [source.id],
      monitorNodeIds: ["日本 01 ｜ 50G/500G"],
    });
    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;

    expect(proxiesFrom(result.cache.yaml).map((node) => node.name)).toEqual([
      "日本 01 备用 ｜ 50G/500G",
    ]);
  });

  it("监控节点白名单为空时输出该源全部监控节点", async () => {
    h.deps.fetchText = monitorFetch([
      { id: "a", name: "香港 01", traffic_limit: "1000", net_rx_monthly: 100 * 1024 ** 3 },
      { id: "b", name: "日本 01", traffic_limit: "500", net_rx_monthly: 50 * 1024 ** 3 },
    ]);
    const [source] = await h.store.saveSources([
      {
        name: "监控",
        kind: "monitor",
        monitorConfig: { baseUrl: "https://monitor.example.com" },
      },
    ]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [source.id] });
    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;

    expect(proxiesFrom(result.cache.yaml).map((node) => node.name)).toEqual([
      "香港 01 ｜ 100G/1T",
      "日本 01 ｜ 50G/500G",
    ]);
  });

  it("白名单只作用于监控源，普通源的节点不受影响", async () => {
    h.deps.fetchText = monitorFetch([
      { id: "a", name: "香港 01", traffic_limit: "1000", net_rx_monthly: 100 * 1024 ** 3 },
    ]);
    const sources = await h.store.saveSources([
      {
        name: "监控",
        kind: "monitor",
        monitorConfig: { baseUrl: "https://monitor.example.com" },
      },
      { name: "手动", kind: "manual", manualText: ssNode("真实节点", 8388) },
    ]);
    const { token } = await h.store.createSubscription({
      name: "s",
      sourceIds: sources.map((source) => source.id),
      // 只勾了一个不存在的监控名：监控源被清空，手动源必须照旧输出
      monitorNodeIds: ["不存在的服务器 ｜ 1G/1T"],
    });
    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;

    expect(proxiesFrom(result.cache.yaml).map((node) => node.name)).toEqual(["真实节点"]);
  });

  it("信息节点只进「节点选择」，不进测速组与业务组", async () => {
    h.deps.fetchText = monitorFetch([
      { id: "a", name: "香港 01", traffic_limit: "1000", net_rx_monthly: 100 * 1024 ** 3 },
    ]);
    const sources = await h.store.saveSources([
      {
        name: "监控",
        kind: "monitor",
        monitorConfig: { baseUrl: "https://monitor.example.com" },
      },
      { name: "手动", kind: "manual", manualText: ssNode("真实节点", 8388) },
    ]);
    expect(sources).toHaveLength(2);

    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;

    const parsed = yaml.load(result.cache.yaml) as {
      proxies: Array<{ name: string }>;
      "proxy-groups": Array<{ name: string; proxies: string[] }>;
    };
    const infoName = parsed.proxies.find((node) => node.name.includes("｜"))?.name;
    expect(infoName).toBeTruthy();

    // 信息节点必须出现在「🚀 节点选择」里：mihomo 只把组成员暴露给用户，不在任何组内的
    // proxies 条目在客户端节点列表里看不到（只有 API 的 GLOBAL 组能看到）。
    const selectGroup = parsed["proxy-groups"].find((group) => group.name === "🚀 节点选择");
    expect(selectGroup?.proxies).toContain(infoName);
    // 其余测速组/业务组仍然把它们剔掉：direct 信息节点不该参与分流
    for (const group of parsed["proxy-groups"]) {
      if (group.name === "🚀 节点选择") continue;
      expect(group.proxies).not.toContain(infoName);
    }
    // 真实节点照常进组
    expect(parsed["proxy-groups"].some((group) => group.proxies.includes("真实节点"))).toBe(true);
  });

  it("监控快照刷新后缓存失效并重新生成", async () => {
    let used = 100 * 1024 ** 3;
    h.deps.fetchText = (async () => ({
      status: 200,
      headers: {},
      text: monitorPayload([
        { id: "a", name: "香港 01", traffic_limit: "1000", net_rx_monthly: used },
      ]),
      finalUrl: "https://monitor.example.com/api/servers",
    })) as unknown as PipelineDeps["fetchText"];

    const [source] = await h.store.saveSources([
      {
        name: "监控",
        kind: "monitor",
        monitorConfig: { baseUrl: "https://monitor.example.com" },
      },
    ]);
    const { token } = await h.store.createSubscription({ name: "s", sourceIds: [source.id] });

    const first = await getOrGenerateSubscription(h.deps, token);
    expect(first.kind).toBe("ok");
    if (first.kind !== "ok") return;
    expect(proxiesFrom(first.cache.yaml)[0].name).toContain("100G/1T");

    // 上游流量涨了，配置本身一个字没改：只靠快照 fetchedAt 变化让哈希失效
    used = 400 * 1024 ** 3;
    h.clock.set([Date.parse("2026-10-12T01:00:00.000Z")]);
    const refreshed = await refreshAll(h.deps, { trigger: "cron" });
    expect("status" in refreshed).toBe(true);

    const second = await getOrGenerateSubscription(h.deps, token);
    expect(second.kind).toBe("ok");
    if (second.kind !== "ok") return;
    expect(proxiesFrom(second.cache.yaml)[0].name).toContain("400G/1T");
  });

  it("保存过节点顺序后，同一监控源的多台服务器仍全部输出", async () => {
    // 回归：信息节点的节点体都是 {type:"direct"}，内容指纹完全一致。排序阶段原先把
    // 「指纹 → 单个节点」建索引，命中一个指纹就把同指纹的其余节点当重复丢掉，
    // 表现是「源里 5 台服务器，订阅与节点排序画布都只剩 1 台」。
    h.deps.fetchText = monitorFetch([
      { id: "a", name: "香港 01", traffic_limit: "1000", net_rx_monthly: 100 * 1024 ** 3 },
      { id: "b", name: "日本 01", traffic_limit: "500", net_rx_monthly: 50 * 1024 ** 3 },
      { id: "c", name: "新加坡 01", traffic_limit: "250", net_rx_monthly: 25 * 1024 ** 3 },
    ]);
    const [source] = await h.store.saveSources([
      {
        name: "监控",
        kind: "monitor",
        monitorConfig: { baseUrl: "https://monitor.example.com" },
      },
    ]);
    const { token } = await h.store.createSubscription({
      name: "s",
      sourceIds: [source.id],
      config: {
        nodeOrder: [nodeRenameKey({ name: "占位", type: "direct" } as ParsedNode)],
      },
    });
    const result = await getOrGenerateSubscription(h.deps, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;

    expect(proxiesFrom(result.cache.yaml).map((node) => node.name)).toEqual([
      "香港 01 ｜ 100G/1T",
      "日本 01 ｜ 50G/500G",
      "新加坡 01 ｜ 25G/250G",
    ]);
  });
});

describe("refreshSingleSource & refreshSingleSubscription", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await createHarness();
  });

  it("refreshSingleSource 只刷新指定源并清掉关联订阅缓存，不影响其他源和订阅状态", async () => {
    let remoteARound = 1;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === "https://a.example.com/sub") {
        return okResponse(base64Subscription([ssNode(`a-v${remoteARound}`, 8388), ssNode("a-extra", 8389)]));
      }
      return okResponse(base64Subscription([ssNode("b-v1", 8390)]));
    });
    h.deps.fetchText = fetchImpl as unknown as PipelineDeps["fetchText"];

    const [sourceA, sourceB] = await h.store.saveSources([
      { name: "源 A", kind: "remote", url: "https://a.example.com/sub" },
      { name: "源 B", kind: "remote", url: "https://b.example.com/sub" },
    ]);
    const subA = await h.store.createSubscription({ name: "仅 A", sourceIds: [sourceA.id] });
    const subB = await h.store.createSubscription({ name: "仅 B", sourceIds: [sourceB.id] });

    await refreshAll(h.deps, { trigger: "manual" });
    expect(await h.store.getCache(subA.dto.id)).not.toBeNull();
    expect(await h.store.getCache(subB.dto.id)).not.toBeNull();

    fetchImpl.mockClear();
    remoteARound = 2;
    const t2 = Date.parse("2026-10-12T02:00:00.000Z");
    h.clock.set([t2, t2]);

    const result = await refreshSingleSource(h.deps, { sourceId: sourceA.id, trigger: "manual" });
    expect("status" in result).toBe(true);
    if (!("status" in result)) return;

    // 只请求了源 A，没有请求源 B
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith("https://a.example.com/sub", expect.anything());

    // 源 A 快照已更新，关联订阅 A 的缓存已被清掉；无关订阅 B 的缓存与状态保留
    const snapshotA = await h.store.getSnapshot(sourceA.id);
    expect(snapshotA?.nodes.map((node) => node.name)).toEqual(["a-v2", "a-extra"]);
    expect(await h.store.getCache(subA.dto.id)).toBeNull();
    expect(await h.store.getCache(subB.dto.id)).not.toBeNull();
    expect(result.status.sources).toEqual([
      { sourceId: sourceA.id, ok: true, nodeCount: 2 },
      { sourceId: sourceB.id, ok: true, nodeCount: 1 },
    ]);
    expect(result.status.subscriptions).toHaveLength(2);
    expect(result.status.lastSuccessAt).toBe("2026-10-12T02:00:00.000Z");
    await expect(h.store.acquireLock("after")).resolves.toBe(true);
  });

  it("refreshSingleSource 对关闭自动刷新的源仍会显式刷新", async () => {
    h.deps.fetchText = vi.fn(async () =>
      okResponse(base64Subscription([ssNode("frozen-updated", 8388)]))
    ) as unknown as PipelineDeps["fetchText"];

    const [frozen] = await h.store.saveSources([
      { name: "冻结源", kind: "remote", url: "https://frozen.example.com/sub", refreshEnabled: false },
    ]);

    const all = await refreshAll(h.deps, { trigger: "manual" });
    expect("status" in all && all.status.sources[0]).toEqual({
      sourceId: frozen.id,
      ok: true,
      skipped: true,
    });

    const single = await refreshSingleSource(h.deps, { sourceId: frozen.id, trigger: "manual" });
    expect("status" in single).toBe(true);
    if (!("status" in single)) return;
    expect(single.status.sources[0]).toEqual({
      sourceId: frozen.id,
      ok: true,
      nodeCount: 1,
    });
  });

  it("refreshSingleSource 在源不存在或锁被占用时返回对应结果并正确管理锁", async () => {
    const missing = await refreshSingleSource(h.deps, { sourceId: "non-existent", trigger: "manual" });
    expect(missing).toEqual({ notFound: true });
    await expect(h.store.acquireLock("next")).resolves.toBe(true);

    const locked = await refreshSingleSource(h.deps, { sourceId: "non-existent", trigger: "manual" });
    expect(locked).toEqual({ skipped: "locked" });
  });

  it("refreshSingleSubscription 仅重新生成目标订阅而不触发上游抓取", async () => {
    const fetchImpl = vi.fn(async () =>
      okResponse(base64Subscription([ssNode("node-a", 8388)]))
    );
    h.deps.fetchText = fetchImpl as unknown as PipelineDeps["fetchText"];

    const [sourceA] = await h.store.saveSources([
      { name: "源 A", kind: "remote", url: "https://a.example.com/sub" },
    ]);
    await refreshAll(h.deps, { trigger: "manual" });

    // 新建一条订阅（尚未在 status.subscriptions 里记录），单独刷新它
    const created = await h.store.createSubscription({ name: "新订阅", sourceIds: [sourceA.id] });
    fetchImpl.mockClear();
    const t3 = Date.parse("2026-10-12T03:00:00.000Z");
    h.clock.set([t3, t3]);

    const result = await refreshSingleSubscription(h.deps, {
      subscriptionId: created.dto.id,
      trigger: "manual",
    });
    expect("status" in result).toBe(true);
    if (!("status" in result)) return;

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await h.store.getCache(created.dto.id)).not.toBeNull();
    expect(result.status.subscriptions).toEqual([
      { subscriptionId: created.dto.id, ok: true, nodeCount: 1, filteredCount: 0 },
    ]);
    expect(result.status.sources).toEqual([{ sourceId: sourceA.id, ok: true, nodeCount: 1 }]);
    expect(result.status.lastSuccessAt).toBe("2026-10-12T03:00:00.000Z");
    await expect(h.store.acquireLock("after")).resolves.toBe(true);
  });

  it("refreshSingleSubscription 在目标订阅无可用节点时写入失败状态", async () => {
    const [sourceA] = await h.store.saveSources([
      { name: "空远程源", kind: "remote", url: "https://empty.example.com/sub" },
    ]);
    const created = await h.store.createSubscription({ name: "空订阅", sourceIds: [sourceA.id] });

    const result = await refreshSingleSubscription(h.deps, {
      subscriptionId: created.dto.id,
      trigger: "manual",
    });
    expect("status" in result).toBe(true);
    if (!("status" in result)) return;
    expect(result.status.ok).toBe(false);
    expect(result.status.subscriptions).toEqual([
      { subscriptionId: created.dto.id, ok: false, error: "no-nodes" },
    ]);
  });

  it("refreshSingleSubscription 在订阅不存在或锁被占用时返回对应结果", async () => {
    const missing = await refreshSingleSubscription(h.deps, {
      subscriptionId: "non-existent",
      trigger: "manual",
    });
    expect(missing).toEqual({ notFound: true });
    await expect(h.store.acquireLock("held")).resolves.toBe(true);

    const locked = await refreshSingleSubscription(h.deps, {
      subscriptionId: "non-existent",
      trigger: "manual",
    });
    expect(locked).toEqual({ skipped: "locked" });
  });
});
