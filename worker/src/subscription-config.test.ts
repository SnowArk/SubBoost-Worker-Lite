import yaml from "js-yaml";
import { beforeEach, describe, expect, it } from "vitest";
import { buildDefaultUserConfig } from "@subboost/core/config/defaults";
import type { ParsedNode } from "@subboost/core/types/node";
import { nodeRenameKey } from "./node-renames";
import {
  generateSubscription,
  getOrGenerateSubscription,
  loadSubscriptionNodes,
  previewConfig,
  refreshSingleSource,
  type PipelineDeps,
} from "./pipeline";
import { route } from "./router";
import { resolveDefaultUserAgent } from "./sources";
import { createStore, subscriptionConfigKey, tokenIndexKey } from "./store";
import { KEY_CONFIG, KEY_SUBS } from "./types";
import { MemoryKV } from "./test-utils/memory-kv";

/**
 * 按订阅独立生成配置与历史数据迁移测试。
 */

const ADMIN_TOKEN = "test-admin-token";
const ENCRYPTION_KEY = "subscription-config-test-key-0123456789";
const ORIGIN = "https://worker.example.com";
const SS = "ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@example.com:8388#NodeA";

type Harness = {
  env: Env;
  kv: MemoryKV;
  store: ReturnType<typeof createStore>;
  pipeline: PipelineDeps;
  deps: { pipeline: PipelineDeps };
};

function createHarness(): Harness {
  const kv = new MemoryKV();
  const env = {
    SUBBOOST_KV: kv as unknown as KVNamespace,
    ASSETS: { fetch: async () => new Response("asset") } as unknown as Fetcher,
    ADMIN_TOKEN,
    ENCRYPTION_KEY,
    APP_NAME: "SubBoost Lite",
  } as unknown as Env;
  const store = createStore(env);
  const pipeline: PipelineDeps = {
    store,
    fetchText: (async () => ({ status: 200, headers: {}, text: "", finalUrl: "" })) as unknown as PipelineDeps["fetchText"],
    now: () => new Date("2026-12-10T00:00:00.000Z"),
    defaultUserAgent: resolveDefaultUserAgent(env),
  };
  return { env, kv, store, pipeline, deps: { pipeline } };
}

function apiRequest(path: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
  return new Request(`${ORIGIN}${path}`, { ...init, headers });
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

function ssNode(name: string, port: number): string {
  const payload = Buffer.from("aes-256-gcm:password").toString("base64").replace(/=+$/, "");
  return `ss://${payload}@example.com:${port}#${name}`;
}

function ssNodeRecord(name: string, port: number): ParsedNode {
  return { name, type: "ss", server: "example.com", port, cipher: "aes-256-gcm", password: "x" } as ParsedNode;
}

async function putSnapshotOf(h: Harness, sourceId: string, nodes: ParsedNode[]): Promise<void> {
  await h.store.putSnapshot({
    sourceId,
    nodes,
    nodeCount: nodes.length,
    fetchedAt: "2026-12-10T00:00:00.000Z",
    parseErrors: [],
  });
}

function mixedPortOf(yamlText: string): unknown {
  return (yaml.load(yamlText) as Record<string, unknown>)["mixed-port"];
}

function groupNamesOf(yamlText: string): string[] {
  const parsed = yaml.load(yamlText) as { "proxy-groups"?: Array<{ name: string }> };
  return (parsed["proxy-groups"] ?? []).map((group) => group.name);
}

/** 建两个各带一个节点的手动源并写好快照，返回源 id 与节点 */
async function seedTwoSources(h: Harness) {
  const sources = await h.store.saveSources([
    { name: "订阅源", kind: "manual", manualText: ssNode("a", 8388) },
    { name: "链专用源", kind: "manual", manualText: ssNode("b", 8389) },
  ]);
  const nodeA = ssNodeRecord("a", 8388);
  const nodeB = ssNodeRecord("b", 8389);
  await putSnapshotOf(h, sources[0].id, [nodeA]);
  await putSnapshotOf(h, sources[1].id, [nodeB]);
  return { sources, nodeA, nodeB };
}

describe("按订阅独立配置的落库", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  it("创建订阅即写入内置默认配置，配置独立存储在 subcfg:<id> 中", async () => {
    const { dto } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    expect(dto.config).toEqual(buildDefaultUserConfig("standard"));
    expect(JSON.parse(h.kv.raw(subscriptionConfigKey(dto.id)) as string)).toEqual(
      buildDefaultUserConfig("standard")
    );

    const records = JSON.parse(h.kv.raw(KEY_SUBS) as string) as Array<Record<string, unknown>>;
    expect(records[0].configMigrated).toBe(true);
    expect(records[0]).not.toHaveProperty("config");
    expect(records[0]).not.toHaveProperty("customConfigEnabled");
    expect(records[0]).not.toHaveProperty("chainIds");
  });

  it("保存、改名与删除订阅时各自配置互不干扰", async () => {
    const first = await h.store.createSubscription({ name: "first", sourceIds: [] });
    const second = await h.store.createSubscription({ name: "second", sourceIds: [] });

    const saved = await h.store.saveSubscriptionConfig(first.dto.id, { mixedPort: 7899 }, ORIGIN);
    expect(saved?.config).toEqual({ mixedPort: 7899 });

    const renamed = await h.store.updateSubscription(first.dto.id, { name: "改名" }, ORIGIN);
    expect(renamed?.config).toEqual({ mixedPort: 7899 });

    const listed = await h.store.listSubscriptions(ORIGIN);
    expect(listed.find((item) => item.id === first.dto.id)?.config).toEqual({ mixedPort: 7899 });
    expect(listed.find((item) => item.id === second.dto.id)?.config).toEqual(
      buildDefaultUserConfig("standard")
    );

    await h.store.deleteSubscription(first.dto.id);
    expect(h.kv.has(subscriptionConfigKey(first.dto.id))).toBe(false);
    expect(h.kv.has(subscriptionConfigKey(second.dto.id))).toBe(true);
  });
});

describe("历史数据迁移", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  it("未迁移的历史订阅在拉取热路径只读回退旧 meta:config 且按原 chainIds 过滤链", async () => {
    const { sources, nodeA, nodeB } = await seedTwoSources(h);
    const subDefault = await h.store.createSubscription({ name: "follow-default", sourceIds: [sources[0].id] });
    const subChained = await h.store.createSubscription({ name: "with-chain", sourceIds: [sources[0].id] });
    const subCustom = await h.store.createSubscription({ name: "own-custom", sourceIds: [sources[0].id] });

    // 模拟升级前的 KV 状态：存在旧全局 meta:config，记录里无 configMigrated，带有 customConfigEnabled / chainIds
    const chain1 = {
      id: "c1",
      name: "链一",
      relayNodes: [{ sourceId: sources[0].id, nodeKey: nodeRenameKey(nodeA as never) }],
      landingNodes: [{ sourceId: sources[1].id, nodeKey: nodeRenameKey(nodeB as never) }],
    };
    const chain2 = {
      id: "c2",
      name: "链二",
      relayNodes: [{ sourceId: sources[0].id, nodeKey: nodeRenameKey(nodeA as never) }],
      landingNodes: [{ sourceId: sources[1].id, nodeKey: nodeRenameKey(nodeB as never) }],
    };
    await h.kv.put(
      KEY_CONFIG,
      JSON.stringify({ mixedPort: 1234, proxyChains: [chain1, chain2] })
    );
    await h.kv.delete(subscriptionConfigKey(subDefault.dto.id));
    await h.kv.delete(subscriptionConfigKey(subChained.dto.id));
    await h.kv.put(
      subscriptionConfigKey(subCustom.dto.id),
      JSON.stringify({ mixedPort: 5678, proxyChains: [chain1, chain2] })
    );

    const rawSubs = JSON.parse(h.kv.raw(KEY_SUBS) as string) as Array<Record<string, unknown>>;
    for (const rec of rawSubs) {
      delete rec.configMigrated;
      if (rec.id === subDefault.dto.id) {
        rec.customConfigEnabled = false;
        rec.chainIds = [];
      } else if (rec.id === subChained.dto.id) {
        rec.customConfigEnabled = false;
        rec.chainIds = ["c1"];
      } else if (rec.id === subCustom.dto.id) {
        rec.customConfigEnabled = true;
        rec.chainIds = ["c2"];
      }
      await h.kv.put(tokenIndexKey(rec.tokenHash as string), JSON.stringify(rec));
    }
    await h.kv.put(KEY_SUBS, JSON.stringify(rawSubs));

    // 热路径拉取：只读回退旧配置并严格按原 chainIds 过滤，不产生 subcfg 写入
    const resDefault = await getOrGenerateSubscription(h.pipeline, subDefault.token);
    const resChained = await getOrGenerateSubscription(h.pipeline, subChained.token);
    const resCustom = await getOrGenerateSubscription(h.pipeline, subCustom.token);

    expect(resDefault.kind).toBe("ok");
    expect(resChained.kind).toBe("ok");
    expect(resCustom.kind).toBe("ok");
    if (resDefault.kind !== "ok" || resChained.kind !== "ok" || resCustom.kind !== "ok") return;

    expect(mixedPortOf(resDefault.cache.yaml)).toBe(1234);
    expect(groupNamesOf(resDefault.cache.yaml)).not.toContain("链一");
    expect(groupNamesOf(resDefault.cache.yaml)).not.toContain("链二");

    expect(mixedPortOf(resChained.cache.yaml)).toBe(1234);
    expect(groupNamesOf(resChained.cache.yaml)).toContain("链一");
    expect(groupNamesOf(resChained.cache.yaml)).not.toContain("链二");

    expect(mixedPortOf(resCustom.cache.yaml)).toBe(5678);
    expect(groupNamesOf(resCustom.cache.yaml)).not.toContain("链一");
    expect(groupNamesOf(resCustom.cache.yaml)).toContain("链二");

    // 热路径未写 subcfg
    expect(h.kv.has(subscriptionConfigKey(subDefault.dto.id))).toBe(false);

    // 管理端首次列出订阅触发惰性迁移，写入各订阅独立 subcfg 并清理历史字段，同时保留旧 meta:config
    const listed = await h.store.listSubscriptions(ORIGIN);
    expect(listed.find((s) => s.id === subDefault.dto.id)?.config).toEqual({ mixedPort: 1234 });
    expect(listed.find((s) => s.id === subChained.dto.id)?.config).toEqual({
      mixedPort: 1234,
      proxyChains: [chain1],
    });
    expect(listed.find((s) => s.id === subCustom.dto.id)?.config).toEqual({
      mixedPort: 5678,
      proxyChains: [chain2],
    });
    expect(h.kv.has(subscriptionConfigKey(subDefault.dto.id))).toBe(true);
    expect(h.kv.has(KEY_CONFIG)).toBe(true);

    const migratedSubs = JSON.parse(h.kv.raw(KEY_SUBS) as string) as Array<Record<string, unknown>>;
    for (const rec of migratedSubs) {
      expect(rec.configMigrated).toBe(true);
      expect(rec).not.toHaveProperty("customConfigEnabled");
      expect(rec).not.toHaveProperty("chainIds");
      const indexed = JSON.parse(h.kv.raw(tokenIndexKey(rec.tokenHash as string)) as string) as Record<string, unknown>;
      expect(indexed.configMigrated).toBe(true);
    }
  });

  it("未迁移的历史订阅执行恢复内置默认时，应写入内置默认而不是回退旧 meta:config", async () => {
    await h.kv.put(KEY_CONFIG, JSON.stringify({ mixedPort: 1234 }));
    const { dto } = await h.store.createSubscription({ name: "legacy", sourceIds: [] });
    await h.kv.delete(subscriptionConfigKey(dto.id));
    const rawSubs = JSON.parse(h.kv.raw(KEY_SUBS) as string) as Array<Record<string, unknown>>;
    delete rawSubs[0].configMigrated;
    await h.kv.put(KEY_SUBS, JSON.stringify(rawSubs));

    const reset = await h.store.resetSubscriptionConfig(dto.id, ORIGIN);
    expect(reset?.config).toEqual(buildDefaultUserConfig("standard"));
    expect(JSON.parse(h.kv.raw(subscriptionConfigKey(dto.id)) as string)).toEqual(
      buildDefaultUserConfig("standard")
    );
  });
});

describe("按订阅生成与缓存", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  it("不同订阅各自使用自己的配置，互不影响", async () => {
    const [source] = await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("a", 8388) }]);
    await putSnapshotOf(h, source.id, [ssNodeRecord("a", 8388)]);
    const first = await h.store.createSubscription({ name: "first", sourceIds: [], config: { mixedPort: 2222 } });
    const second = await h.store.createSubscription({ name: "second", sourceIds: [], config: { mixedPort: 1111 } });

    const firstResult = await generateSubscription(h.pipeline, (await h.store.findSubscriptionByToken(first.token))!, {
      onDemand: false,
    });
    const secondResult = await generateSubscription(h.pipeline, (await h.store.findSubscriptionByToken(second.token))!, {
      onDemand: false,
    });
    expect(firstResult.kind).toBe("ok");
    expect(secondResult.kind).toBe("ok");
    if (firstResult.kind !== "ok" || secondResult.kind !== "ok") return;
    expect(mixedPortOf(firstResult.cache.yaml)).toBe(2222);
    expect(mixedPortOf(secondResult.cache.yaml)).toBe(1111);
  });

  it("热路径命中缓存仅消耗 4 次 KV 读取，配置变更自动失效缓存", async () => {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("a", 8388) }]);
    const { dto, token } = await h.store.createSubscription({
      name: "own",
      sourceIds: [],
      config: { mixedPort: 2222 },
    });
    expect((await getOrGenerateSubscription(h.pipeline, token)).kind).toBe("ok");

    const before = h.kv.operationCount;
    const cached = await getOrGenerateSubscription(h.pipeline, token);
    // tokidx（内联）+ subcfg + sources + cache = 4 次读取，不再多读全局 meta:config
    expect(h.kv.operationCount - before).toBe(4);
    expect(cached.kind === "ok" ? mixedPortOf(cached.cache.yaml) : null).toBe(2222);

    await h.store.putSubscriptionConfig(dto.id, { mixedPort: 3333 });
    const regenerated = await getOrGenerateSubscription(h.pipeline, token);
    expect(regenerated.kind === "ok" ? mixedPortOf(regenerated.cache.yaml) : null).toBe(3333);
  });

  it("独立配置损坏时回退内置默认配置，订阅照常生成", async () => {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("a", 8388) }]);
    const { dto, token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    await h.kv.put(subscriptionConfigKey(dto.id), "not-an-object");

    const result = await getOrGenerateSubscription(h.pipeline, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(mixedPortOf(result.cache.yaml)).toBe(buildDefaultUserConfig("standard").mixedPort);
  });

  it("节点排序画布按订阅独立配置排节点", async () => {
    const { sources, nodeA, nodeB } = await seedTwoSources(h);
    const source = await h.store.saveSources([
      { id: sources[0].id, name: "订阅源", kind: "manual", manualText: `${ssNode("a", 8388)}\n${ssNode("b", 8389)}` },
    ]);
    await putSnapshotOf(h, source[0].id, [nodeA, nodeB]);
    const { token } = await h.store.createSubscription({
      name: "s",
      sourceIds: [sources[0].id],
      config: { nodeOrder: [nodeRenameKey(nodeB as never), nodeRenameKey(nodeA as never)] },
    });

    const stored = (await h.store.findSubscriptionByToken(token))!;
    const canvas = await loadSubscriptionNodes(h.pipeline, stored);
    expect(canvas.nodes.map((node) => node.name)).toEqual(["b", "a"]);
  });

  it("单独刷新源时按订阅独立配置中的链判断缓存失效范围", async () => {
    const { sources, nodeA, nodeB } = await seedTwoSources(h);
    const chained = await h.store.createSubscription({
      name: "chained",
      sourceIds: [sources[0].id],
      config: {
        proxyChains: [
          {
            id: "c1",
            name: "自定义链",
            relayNodes: [{ sourceId: sources[0].id, nodeKey: nodeRenameKey(nodeA as never) }],
            landingNodes: [{ sourceId: sources[1].id, nodeKey: nodeRenameKey(nodeB as never) }],
          },
        ],
      },
    });
    const plain = await h.store.createSubscription({ name: "plain", sourceIds: [sources[0].id] });

    for (const token of [chained.token, plain.token]) {
      const generated = await generateSubscription(h.pipeline, (await h.store.findSubscriptionByToken(token))!, {
        onDemand: false,
      });
      expect(generated.kind).toBe("ok");
    }
    const chainedStored = (await h.store.findSubscriptionByToken(chained.token))!;
    expect(groupNamesOf((await h.store.getCache(chainedStored.id))!.yaml)).toContain("自定义链");

    const refreshed = await refreshSingleSource(h.pipeline, { sourceId: sources[1].id, trigger: "manual" });
    expect("status" in refreshed).toBe(true);
    expect(await h.store.getCache(chainedStored.id)).toBeNull();
    expect(await h.store.getCache((await h.store.findSubscriptionByToken(plain.token))!.id)).not.toBeNull();
  });

  it("试生成按指定订阅的节点范围与链配置计算", async () => {
    const { sources } = await seedTwoSources(h);
    const { dto } = await h.store.createSubscription({ name: "scoped", sourceIds: [sources[0].id] });
    const stored = (await h.store.listStoredSubscriptions()).find((item) => item.id === dto.id)!;

    const scoped = await previewConfig(h.pipeline, { enabledGroups: ["select", "final"] }, { subscription: stored });
    expect(scoped.ok).toBe(true);
    if (!scoped.ok) return;
    expect(scoped.preview).toMatchObject({ sourceCount: 1, snapshotCount: 1, nodeCount: 1 });
  });
});

describe("按订阅配置的接口合约", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  async function createSubscriptionThroughApi(
    name = "s",
    extra: Record<string, unknown> = {}
  ): Promise<{ id: string; link: string; config: Record<string, unknown> }> {
    const response = await route(
      apiRequest("/api/subscriptions", jsonInit("POST", { name, ...extra })),
      h.env,
      h.deps
    );
    expect(response.status).toBe(201);
    return (await response.json()).subscription;
  }

  async function readState(): Promise<{
    subscriptions: Array<{ id: string; config: Record<string, unknown> }>;
  } & Record<string, unknown>> {
    return (await (await route(apiRequest("/api/state"), h.env, h.deps)).json()) as never;
  }

  it("下线全局 PUT/DELETE /api/config，/api/state 不再返回顶层全局配置", async () => {
    expect((await route(apiRequest("/api/config", jsonInit("PUT", { mixedPort: 1234 })), h.env, h.deps)).status).toBe(
      404
    );
    expect((await route(apiRequest("/api/config", { method: "DELETE" }), h.env, h.deps)).status).toBe(404);

    await createSubscriptionThroughApi("main");
    const state = await readState();
    expect(state).not.toHaveProperty("config");
    expect(state).not.toHaveProperty("configIsDefault");
    expect(state.subscriptions[0].config).toEqual(buildDefaultUserConfig("standard"));
  });

  it("PUT/DELETE /api/subscriptions/:id/config 仅修改或重置目标订阅", async () => {
    await h.store.saveSources([{ name: "manual", kind: "manual", manualText: SS }]);
    const first = await createSubscriptionThroughApi("first");
    const second = await createSubscriptionThroughApi("second");

    const saved = await route(
      apiRequest(`/api/subscriptions/${first.id}/config`, jsonInit("PUT", { mixedPort: 7899 })),
      h.env,
      h.deps
    );
    expect(saved.status).toBe(200);
    expect((await saved.json()).subscription.config).toEqual({ mixedPort: 7899 });

    const fetchPort = async (link: string) => {
      const response = await route(new Request(link), h.env, h.deps);
      expect(response.status).toBe(200);
      return mixedPortOf(await response.text());
    };
    expect(await fetchPort(first.link)).toBe(7899);
    expect(await fetchPort(second.link)).toBe(buildDefaultUserConfig("standard").mixedPort);

    const reset = await route(
      apiRequest(`/api/subscriptions/${first.id}/config`, { method: "DELETE" }),
      h.env,
      h.deps
    );
    expect(reset.status).toBe(200);
    expect((await reset.json()).subscription.config).toEqual(buildDefaultUserConfig("standard"));
    expect(await fetchPort(first.link)).toBe(buildDefaultUserConfig("standard").mixedPort);
  });

  it("保存订阅配置校验失败返回 400 且不落库", async () => {
    const subscription = await createSubscriptionThroughApi();
    const res = await route(
      apiRequest(`/api/subscriptions/${subscription.id}/config`, jsonInit("PUT", { mixedPort: "7899" })),
      h.env,
      h.deps
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("mixedPort 必须是数字");
    expect((await readState()).subscriptions[0].config).toEqual(buildDefaultUserConfig("standard"));
  });

  it("试生成和外部规则接口强制要求 subscriptionId，缺失返回 400、不存在返回 404", async () => {
    await h.store.saveSources([
      { name: "a", kind: "manual", manualText: ssNode("a", 8388) },
      { name: "b", kind: "manual", manualText: ssNode("b", 8389) },
    ]);
    const sourceIds = (await h.store.listSources()).map((source) => source.id);
    const scoped = await createSubscriptionThroughApi("scoped", {
      sourceMode: "explicit",
      sourceIds: [sourceIds[0]],
    });
    await route(apiRequest("/api/refresh", { method: "POST" }), h.env, h.deps);

    const preview = (body: unknown) =>
      route(apiRequest("/api/config/preview", jsonInit("POST", body)), h.env, h.deps);
    expect((await preview({ config: {} })).status).toBe(400);
    const scopedRes = await preview({ config: {}, subscriptionId: scoped.id });
    expect(scopedRes.status).toBe(200);
    expect(await scopedRes.json()).toMatchObject({ sourceCount: 1 });
    expect((await preview({ config: {}, subscriptionId: "missing-id" })).status).toBe(404);

    // /api/config/proxy-groups 与 /api/config/custom-rules* 缺 subscriptionId 一律 400
    expect((await route(apiRequest("/api/config/proxy-groups"), h.env, h.deps)).status).toBe(400);
    expect((await route(apiRequest("/api/config/custom-rules"), h.env, h.deps)).status).toBe(400);
    expect(
      (
        await route(
          apiRequest("/api/config/custom-rules", jsonInit("POST", { lines: "DOMAIN-SUFFIX,example.com,DIRECT" })),
          h.env,
          h.deps
        )
      ).status
    ).toBe(400);

    const added = await route(
      apiRequest(
        `/api/config/custom-rules?subscriptionId=${scoped.id}`,
        jsonInit("POST", { lines: "DOMAIN-SUFFIX,example.com,DIRECT" })
      ),
      h.env,
      h.deps
    );
    expect(added.status).toBe(200);
    expect((await readState()).subscriptions[0].config.customRules).toEqual([
      { id: expect.any(String), type: "DOMAIN-SUFFIX", value: "example.com", target: "DIRECT" },
    ]);

    expect(
      (
        await route(
          apiRequest("/api/config/custom-rules?subscriptionId=missing-id", jsonInit("POST", { lines: "" })),
          h.env,
          h.deps
        )
      ).status
    ).toBe(404);
  });
});
