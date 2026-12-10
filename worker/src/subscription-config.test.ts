import yaml from "js-yaml";
import { beforeEach, describe, expect, it } from "vitest";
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
import { createStore, subscriptionConfigKey } from "./store";
import { MemoryKV } from "./test-utils/memory-kv";

/**
 * 订阅级生成配置：默认配置仍存在原处，订阅可以开启自己的配置。
 *
 * 这些用例钉住三件事：开关与配置内容的落库方式、生成时按订阅取生效配置、
 * 以及没开自定义配置的订阅在读取成本与输出上都不受影响。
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

describe("订阅自定义配置的落库", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  it("开启时不带配置内容就复制一份默认配置，关闭后删除", async () => {
    const { dto } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    await h.store.putConfig({ mixedPort: 1234 });

    const enabled = await h.store.updateSubscription(dto.id, { customConfigEnabled: true }, ORIGIN);
    expect(enabled?.customConfigEnabled).toBe(true);
    expect(enabled?.customConfig).toEqual({ mixedPort: 1234 });
    expect(JSON.parse(h.kv.raw(subscriptionConfigKey(dto.id)) as string)).toEqual({ mixedPort: 1234 });

    // 订阅列表在客户端每次拉取时都要整份解析，里面只留开关，不放配置内容
    const records = JSON.parse(h.kv.raw("meta:subs") as string) as Array<Record<string, unknown>>;
    expect(records[0].customConfigEnabled).toBe(true);
    expect(records[0]).not.toHaveProperty("customConfig");

    const disabled = await h.store.updateSubscription(dto.id, { customConfigEnabled: false }, ORIGIN);
    expect(disabled?.customConfigEnabled).toBe(false);
    expect(disabled?.customConfig).toBeUndefined();
    expect(h.kv.has(subscriptionConfigKey(dto.id))).toBe(false);
  });

  it("提交了配置内容就原样保存，之后只改开关时沿用已保存的那份", async () => {
    const { dto } = await h.store.createSubscription({ name: "s", sourceIds: [] });

    const saved = await h.store.updateSubscription(
      dto.id,
      { customConfigEnabled: true, customConfig: { mixedPort: 7899 } },
      ORIGIN
    );
    expect(saved?.customConfig).toEqual({ mixedPort: 7899 });

    const renamed = await h.store.updateSubscription(dto.id, { name: "改名" }, ORIGIN);
    expect(renamed?.customConfigEnabled).toBe(true);
    expect(renamed?.customConfig).toEqual({ mixedPort: 7899 });
  });

  it("列表只带回开启了自定义配置的订阅的配置内容，删除订阅时一并删除", async () => {
    const own = await h.store.createSubscription({ name: "own", sourceIds: [] });
    const plain = await h.store.createSubscription({ name: "plain", sourceIds: [] });
    await h.store.updateSubscription(
      own.dto.id,
      { customConfigEnabled: true, customConfig: { mixedPort: 7899 } },
      ORIGIN
    );

    const listed = await h.store.listSubscriptions(ORIGIN);
    expect(listed.find((item) => item.id === own.dto.id)).toMatchObject({
      customConfigEnabled: true,
      customConfig: { mixedPort: 7899 },
    });
    expect(listed.find((item) => item.id === plain.dto.id)).toMatchObject({ customConfigEnabled: false });
    expect(listed.find((item) => item.id === plain.dto.id)?.customConfig).toBeUndefined();

    await h.store.deleteSubscription(own.dto.id);
    expect(h.kv.has(subscriptionConfigKey(own.dto.id))).toBe(false);
    expect(h.kv.has(subscriptionConfigKey(plain.dto.id))).toBe(false);
  });

  it("老记录没有开关字段时按跟随默认配置处理", async () => {
    const { dto } = await h.store.createSubscription({ name: "legacy", sourceIds: [] });
    const records = JSON.parse(h.kv.raw("meta:subs") as string) as Array<Record<string, unknown>>;
    delete records[0].customConfigEnabled;
    await h.kv.put("meta:subs", JSON.stringify(records));

    const [subscription] = await h.store.listSubscriptions(ORIGIN);
    expect(subscription.id).toBe(dto.id);
    expect(subscription.customConfigEnabled).toBe(false);
    expect(subscription.customConfig).toBeUndefined();
  });
});

describe("按订阅取生效配置", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  it("开了自定义配置的订阅按自己的配置生成，其余订阅继续用默认配置", async () => {
    const [source] = await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("a", 8388) }]);
    await putSnapshotOf(h, source.id, [ssNodeRecord("a", 8388)]);
    await h.store.putConfig({ mixedPort: 1111 });
    const own = await h.store.createSubscription({ name: "own", sourceIds: [] });
    const plain = await h.store.createSubscription({ name: "plain", sourceIds: [] });
    await h.store.updateSubscription(
      own.dto.id,
      { customConfigEnabled: true, customConfig: { mixedPort: 2222 } },
      ORIGIN
    );

    const ownResult = await generateSubscription(h.pipeline, (await h.store.findSubscriptionByToken(own.token))!, {
      onDemand: false,
    });
    const plainResult = await generateSubscription(h.pipeline, (await h.store.findSubscriptionByToken(plain.token))!, {
      onDemand: false,
    });
    expect(ownResult.kind).toBe("ok");
    expect(plainResult.kind).toBe("ok");
    if (ownResult.kind !== "ok" || plainResult.kind !== "ok") return;
    expect(mixedPortOf(ownResult.cache.yaml)).toBe(2222);
    expect(mixedPortOf(plainResult.cache.yaml)).toBe(1111);
  });

  it("命中缓存时只比跟随默认配置的订阅多读一次，自定义配置变了就重新生成", async () => {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("a", 8388) }]);
    const { dto, token } = await h.store.createSubscription({ name: "own", sourceIds: [] });
    await h.store.updateSubscription(
      dto.id,
      { customConfigEnabled: true, customConfig: { mixedPort: 2222 } },
      ORIGIN
    );
    expect((await getOrGenerateSubscription(h.pipeline, token)).kind).toBe("ok");

    const before = h.kv.operationCount;
    const cached = await getOrGenerateSubscription(h.pipeline, token);
    // tokidx + subs + config + subcfg + sources + cache = 6；跟随默认配置的订阅是 5 次
    expect(h.kv.operationCount - before).toBe(6);
    expect(cached.kind === "ok" ? mixedPortOf(cached.cache.yaml) : null).toBe(2222);

    // 绕过接口直接改配置内容、不动缓存：哈希里带了配置本身，下一次拉取必须重新生成
    await h.store.putSubscriptionConfig(dto.id, { mixedPort: 3333 });
    const regenerated = await getOrGenerateSubscription(h.pipeline, token);
    expect(regenerated.kind === "ok" ? mixedPortOf(regenerated.cache.yaml) : null).toBe(3333);
  });

  it("改默认配置只让跟随它的订阅重新生成，自定义订阅继续命中缓存", async () => {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("a", 8388) }]);
    await h.store.putConfig({ mixedPort: 1111 });
    const own = await h.store.createSubscription({ name: "own", sourceIds: [] });
    const plain = await h.store.createSubscription({ name: "plain", sourceIds: [] });
    await h.store.updateSubscription(
      own.dto.id,
      { customConfigEnabled: true, customConfig: { mixedPort: 2222 } },
      ORIGIN
    );
    expect((await getOrGenerateSubscription(h.pipeline, own.token)).kind).toBe("ok");
    expect((await getOrGenerateSubscription(h.pipeline, plain.token)).kind).toBe("ok");

    await h.store.putConfig({ mixedPort: 4444 });
    const ownAgain = await getOrGenerateSubscription(h.pipeline, own.token);
    const plainAgain = await getOrGenerateSubscription(h.pipeline, plain.token);
    expect(ownAgain.kind === "ok" ? mixedPortOf(ownAgain.cache.yaml) : null).toBe(2222);
    expect(plainAgain.kind === "ok" ? mixedPortOf(plainAgain.cache.yaml) : null).toBe(4444);
  });

  it("关闭自定义配置后回到默认配置", async () => {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("a", 8388) }]);
    await h.store.putConfig({ mixedPort: 1111 });
    const { dto, token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    await h.store.updateSubscription(
      dto.id,
      { customConfigEnabled: true, customConfig: { mixedPort: 2222 } },
      ORIGIN
    );
    expect((await getOrGenerateSubscription(h.pipeline, token)).kind).toBe("ok");

    await h.store.updateSubscription(dto.id, { customConfigEnabled: false }, ORIGIN);
    const result = await getOrGenerateSubscription(h.pipeline, token);
    expect(result.kind === "ok" ? mixedPortOf(result.cache.yaml) : null).toBe(1111);
  });

  it("自定义配置读不到时回退默认配置，订阅照常生成", async () => {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: ssNode("a", 8388) }]);
    await h.store.putConfig({ mixedPort: 1111 });
    const { dto, token } = await h.store.createSubscription({ name: "s", sourceIds: [] });
    await h.store.updateSubscription(dto.id, { customConfigEnabled: true }, ORIGIN);
    await h.kv.put(subscriptionConfigKey(dto.id), "not-an-object");

    const result = await getOrGenerateSubscription(h.pipeline, token);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(mixedPortOf(result.cache.yaml)).toBe(1111);
  });

  it("节点排序画布按订阅生效的配置排节点", async () => {
    const { sources, nodeA, nodeB } = await seedTwoSources(h);
    const source = await h.store.saveSources([
      { id: sources[0].id, name: "订阅源", kind: "manual", manualText: `${ssNode("a", 8388)}\n${ssNode("b", 8389)}` },
    ]);
    await putSnapshotOf(h, source[0].id, [nodeA, nodeB]);
    const { dto, token } = await h.store.createSubscription({ name: "s", sourceIds: [sources[0].id] });
    await h.store.updateSubscription(
      dto.id,
      {
        customConfigEnabled: true,
        customConfig: { nodeOrder: [nodeRenameKey(nodeB as never), nodeRenameKey(nodeA as never)] },
      },
      ORIGIN
    );

    const stored = (await h.store.findSubscriptionByToken(token))!;
    const canvas = await loadSubscriptionNodes(h.pipeline, stored);
    expect(canvas.nodes.map((node) => node.name)).toEqual(["b", "a"]);
  });

  it("单独刷新源时，按订阅各自生效的配置判断它是否用到这个源", async () => {
    const { sources, nodeA, nodeB } = await seedTwoSources(h);
    // 两条订阅都只绑了「订阅源」；链专用源只被自定义配置里的链引用
    const chained = await h.store.createSubscription({
      name: "chained",
      sourceIds: [sources[0].id],
      chainIds: ["c1"],
    });
    const plain = await h.store.createSubscription({ name: "plain", sourceIds: [sources[0].id] });
    await h.store.updateSubscription(
      chained.dto.id,
      {
        customConfigEnabled: true,
        customConfig: {
          proxyChains: [
            {
              id: "c1",
              name: "自定义链",
              relayNodes: [{ sourceId: sources[0].id, nodeKey: nodeRenameKey(nodeA as never) }],
              landingNodes: [{ sourceId: sources[1].id, nodeKey: nodeRenameKey(nodeB as never) }],
            },
          ],
        },
      },
      ORIGIN
    );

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
    // 链引用的源变了，挂了这条链的订阅必须重新生成；没用到它的订阅缓存不动
    expect(await h.store.getCache(chainedStored.id)).toBeNull();
    expect(await h.store.getCache((await h.store.findSubscriptionByToken(plain.token))!.id)).not.toBeNull();
  });

  it("指定订阅的试生成只算这条订阅的节点与它勾选的链", async () => {
    const { sources } = await seedTwoSources(h);
    const { dto } = await h.store.createSubscription({ name: "scoped", sourceIds: [sources[0].id] });
    const stored = (await h.store.listStoredSubscriptions()).find((item) => item.id === dto.id)!;

    const scoped = await previewConfig(h.pipeline, { enabledGroups: ["select", "final"] }, { subscription: stored });
    const unscoped = await previewConfig(h.pipeline, { enabledGroups: ["select", "final"] });
    expect(scoped.ok && unscoped.ok).toBe(true);
    if (!scoped.ok || !unscoped.ok) return;
    expect(scoped.preview).toMatchObject({ sourceCount: 1, snapshotCount: 1, nodeCount: 1 });
    expect(unscoped.preview).toMatchObject({ sourceCount: 2, snapshotCount: 2, nodeCount: 2 });
  });
});

describe("订阅自定义配置的接口", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  async function createSubscriptionThroughApi(name = "s"): Promise<{ id: string; link: string }> {
    const response = await route(apiRequest("/api/subscriptions", jsonInit("POST", { name })), h.env, h.deps);
    expect(response.status).toBe(201);
    return (await response.json()).subscription;
  }

  function patchSubscription(id: string, body: unknown): Promise<Response> {
    return route(apiRequest(`/api/subscriptions/${id}`, jsonInit("PATCH", body)), h.env, h.deps);
  }

  async function readState(): Promise<{
    config: Record<string, unknown>;
    configIsDefault: boolean;
    subscriptions: Array<{ id: string; customConfigEnabled: boolean; customConfig?: Record<string, unknown> }>;
  }> {
    return (await (await route(apiRequest("/api/state"), h.env, h.deps)).json()) as never;
  }

  it("开启自定义配置时不带配置内容，就复制一份当前的默认配置", async () => {
    const put = await route(apiRequest("/api/config", jsonInit("PUT", { mixedPort: 1234 })), h.env, h.deps);
    expect(put.status).toBe(200);
    const subscription = await createSubscriptionThroughApi();

    const patched = await patchSubscription(subscription.id, { customConfigEnabled: true });
    expect(patched.status).toBe(200);
    expect((await patched.json()).subscription).toMatchObject({
      customConfigEnabled: true,
      customConfig: { mixedPort: 1234 },
    });

    const state = await readState();
    expect(state.subscriptions[0]).toMatchObject({
      customConfigEnabled: true,
      customConfig: { mixedPort: 1234 },
    });
  });

  it("保存配置内容后只有这条订阅的输出改变", async () => {
    await h.store.saveSources([{ name: "manual", kind: "manual", manualText: SS }]);
    await h.store.putConfig({ mixedPort: 1234 });
    const own = await createSubscriptionThroughApi("own");
    const plain = await createSubscriptionThroughApi("plain");

    const patched = await patchSubscription(own.id, {
      customConfigEnabled: true,
      customConfig: { mixedPort: 7899 },
    });
    expect(patched.status).toBe(200);

    const fetchPort = async (link: string) => {
      const response = await route(new Request(link), h.env, h.deps);
      expect(response.status).toBe(200);
      return mixedPortOf(await response.text());
    };
    expect(await fetchPort(own.link)).toBe(7899);
    expect(await fetchPort(plain.link)).toBe(1234);
  });

  it("配置内容校验失败时返回 400 且不落库", async () => {
    const subscription = await createSubscriptionThroughApi();

    const patched = await patchSubscription(subscription.id, {
      customConfigEnabled: true,
      customConfig: { mixedPort: "7899" },
    });
    expect(patched.status).toBe(400);
    expect(((await patched.json()) as { error: string }).error).toContain("mixedPort 必须是数字");
    expect((await readState()).subscriptions[0]).toMatchObject({ customConfigEnabled: false });
  });

  it("开关与配置内容自相矛盾的请求被拒绝", async () => {
    const subscription = await createSubscriptionThroughApi();

    const disabledWithConfig = await patchSubscription(subscription.id, {
      customConfigEnabled: false,
      customConfig: { mixedPort: 7899 },
    });
    expect(disabledWithConfig.status).toBe(400);
    expect(((await disabledWithConfig.json()) as { error: string }).error).toContain("关闭自定义配置时");

    // 还没开启就只提交配置内容：不知道这次保存算不算开启
    const configWithoutEnabling = await patchSubscription(subscription.id, { customConfig: { mixedPort: 7899 } });
    expect(configWithoutEnabling.status).toBe(400);
    expect(((await configWithoutEnabling.json()) as { error: string }).error).toContain("请先开启自定义配置");

    expect(await patchSubscription(subscription.id, { customConfigEnabled: "yes" })).toEqual(
      expect.objectContaining({ status: 400 })
    );
  });

  it("链 id 按保存后生效的配置校验", async () => {
    const subscription = await createSubscriptionThroughApi();
    const customChain = {
      proxyChains: [{ id: "only-custom", name: "自定义链", relayNodes: [], landingNodes: [] }],
    };

    // 链只存在于自定义配置里：随配置一起提交才认得
    const unknown = await patchSubscription(subscription.id, { chainIds: ["only-custom"] });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { error: string }).error).toContain("链不存在");

    const enabled = await patchSubscription(subscription.id, {
      customConfigEnabled: true,
      customConfig: customChain,
      chainIds: ["only-custom"],
    });
    expect(enabled.status).toBe(200);

    // 关掉自定义配置后生效的是默认配置，默认配置里没有这条链
    const disabled = await patchSubscription(subscription.id, {
      customConfigEnabled: false,
      chainIds: ["only-custom"],
    });
    expect(disabled.status).toBe(400);
    expect(((await disabled.json()) as { error: string }).error).toContain("链不存在");
  });

  it("试生成可以指定订阅，订阅不存在返回 404", async () => {
    await h.store.saveSources([
      { name: "a", kind: "manual", manualText: ssNode("a", 8388) },
      { name: "b", kind: "manual", manualText: ssNode("b", 8389) },
    ]);
    const sourceIds = (await h.store.listSources()).map((source) => source.id);
    const scoped = await createSubscriptionThroughApi("scoped");
    await patchSubscription(scoped.id, { sourceMode: "explicit", sourceIds: [sourceIds[0]] });
    await route(apiRequest("/api/refresh", { method: "POST" }), h.env, h.deps);

    const preview = (body: unknown) =>
      route(apiRequest("/api/config/preview", jsonInit("POST", body)), h.env, h.deps);
    const scopedRes = await preview({ config: {}, subscriptionId: scoped.id });
    expect(scopedRes.status).toBe(200);
    expect(await scopedRes.json()).toMatchObject({ sourceCount: 1 });

    const missing = await preview({ config: {}, subscriptionId: "missing-id" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("自定义规则接口指定订阅时写进它的自定义配置，默认配置不受影响", async () => {
    const subscription = await createSubscriptionThroughApi();

    const added = await route(
      apiRequest(
        `/api/config/custom-rules?subscriptionId=${subscription.id}`,
        jsonInit("POST", { lines: "DOMAIN-SUFFIX,example.com,DIRECT" })
      ),
      h.env,
      h.deps
    );
    expect(added.status).toBe(200);

    const state = await readState();
    expect(state.configIsDefault).toBe(true);
    expect(state.config.customRules).toEqual([]);
    expect(state.subscriptions[0].customConfigEnabled).toBe(true);
    expect(state.subscriptions[0].customConfig?.customRules).toEqual([
      { id: expect.any(String), type: "DOMAIN-SUFFIX", value: "example.com", target: "DIRECT" },
    ]);

    const missing = await route(
      apiRequest("/api/config/custom-rules?subscriptionId=missing-id", jsonInit("POST", { lines: "" })),
      h.env,
      h.deps
    );
    expect(missing.status).toBe(404);
  });
});
