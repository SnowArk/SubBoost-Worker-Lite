import { describe, expect, it } from "vitest";
import { route } from "./router";
import { createStore } from "./store";
import { MemoryKV } from "./test-utils/memory-kv";
import type { PipelineDeps } from "./pipeline";
import { resolveDefaultUserAgent } from "./sources";

const ADMIN_TOKEN = "test-admin-token";
const ENCRYPTION_KEY = "router-nodes-test-key-0123456789";

const SS = "ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@example.com:8388#NodeA";
const SS_SECOND = "ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@example.com:8389#NodeB";

type Harness = {
  env: Env;
  kv: MemoryKV;
  store: ReturnType<typeof createStore>;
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
    now: () => new Date("2026-10-12T00:00:00.000Z"),
    defaultUserAgent: resolveDefaultUserAgent(env),
  };
  return { env, kv, store, deps: { pipeline } };
}

function apiRequest(path: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  return new Request(`https://worker.example.com${path}`, { ...init, headers });
}

async function saveSources(h: Harness, sources: unknown[]): Promise<Response> {
  return route(
    apiRequest("/api/sources", { method: "PUT", body: JSON.stringify({ sources }) }),
    h.env,
    h.deps
  );
}

describe("POST /api/nodes/parse", () => {
  it("parses node names and protocols from manual text", async () => {
    const h = createHarness();
    const response = await route(
      apiRequest("/api/nodes/parse", {
        method: "POST",
        body: JSON.stringify({ text: `${SS}\n${SS_SECOND}` }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      nodes: Array<{ key: string; name: string; type: string; originName: string }>;
      totalParsed: number;
    };
    expect(body.nodes).toHaveLength(2);
    expect(body.nodes[0]).toMatchObject({ name: "NodeA", originName: "NodeA", type: "ss" });
    expect(body.nodes[0].key).toMatch(/^[0-9a-f]{16}$/);
    expect(body.nodes[1]).toMatchObject({ name: "NodeB", type: "ss" });
    expect(body.totalParsed).toBe(2);
  });

  it("returns an empty list for blank input instead of failing", async () => {
    const h = createHarness();
    const response = await route(
      apiRequest("/api/nodes/parse", { method: "POST", body: JSON.stringify({ text: "   " }) }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ nodes: [], totalParsed: 0, totalFailed: 0, errors: [] });
  });

  it("applies renames supplied with the preview request", async () => {
    const h = createHarness();
    const first = await route(
      apiRequest("/api/nodes/parse", { method: "POST", body: JSON.stringify({ text: SS }) }),
      h.env,
      h.deps
    );
    const preview = (await first.json()) as { nodes: Array<{ key: string }> };
    const key = preview.nodes[0].key;

    const renamed = await route(
      apiRequest("/api/nodes/parse", {
        method: "POST",
        body: JSON.stringify({ text: SS, renames: { [key]: "香港 01" } }),
      }),
      h.env,
      h.deps
    );
    const body = (await renamed.json()) as { nodes: Array<{ name: string; originName: string; renamed: boolean }> };
    expect(body.nodes[0]).toMatchObject({ name: "香港 01", originName: "NodeA", renamed: true });
  });

  it("rejects a non-object body", async () => {
    const h = createHarness();
    const response = await route(
      apiRequest("/api/nodes/parse", { method: "POST", body: JSON.stringify(["nope"]) }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });
});

describe("source node renames", () => {
  it("persists nodeRenames on save and returns them in the DTO", async () => {
    const h = createHarness();
    const key = "0123456789abcdef";
    const response = await saveSources(h, [
      { name: "手动节点", kind: "manual", manualText: SS, nodeRenames: { [key]: "香港 01" } },
    ]);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { sources: Array<{ nodeRenames?: Record<string, string> }> };
    expect(body.sources[0].nodeRenames).toEqual({ [key]: "香港 01" });

    const state = await route(apiRequest("/api/state"), h.env, h.deps);
    const stateBody = (await state.json()) as { sources: Array<{ nodeRenames?: Record<string, string> }> };
    expect(stateBody.sources[0].nodeRenames).toEqual({ [key]: "香港 01" });
  });

  it("drops invalid rename keys instead of failing the save", async () => {
    const h = createHarness();
    const response = await saveSources(h, [
      { name: "手动节点", kind: "manual", manualText: SS, nodeRenames: { "bad-key": "x", "": "y" } },
    ]);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { sources: Array<{ nodeRenames?: Record<string, string> }> };
    expect(body.sources[0].nodeRenames).toBeUndefined();
  });

  it("builds the snapshot on save, and still lists nodes for a manual source whose snapshot is gone", async () => {
    const h = createHarness();
    const saved = await saveSources(h, [
      { name: "手动节点", kind: "manual", manualText: `${SS}\n${SS_SECOND}` },
    ]);
    const savedBody = (await saved.json()) as { sources: Array<{ id: string }> };
    const sourceId = savedBody.sources[0].id;

    // 保存即按新文本解析出快照，之后单独刷新订阅不必再等一次全部刷新
    const afterSave = await h.store.getSnapshots([sourceId]);
    expect(afterSave[0]?.nodes.map((node) => node.name)).toEqual(["NodeA", "NodeB"]);
    await h.store.deleteSnapshot(sourceId);

    const response = await route(apiRequest(`/api/sources/${sourceId}/nodes`), h.env, h.deps);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      fetchedAt: string | null;
      nodeCount: number;
      nodes: Array<{ name: string; type: string }>;
    };
    expect(body.fetchedAt).toBeNull();
    expect(body.nodeCount).toBe(2);
    expect(body.nodes.map((item) => item.name)).toEqual(["NodeA", "NodeB"]);
    expect(body.nodes.every((item) => item.type === "ss")).toBe(true);
  });

  it("applies stored renames to the node list", async () => {
    const h = createHarness();
    const saved = await saveSources(h, [{ name: "手动节点", kind: "manual", manualText: SS }]);
    const savedBody = (await saved.json()) as { sources: Array<{ id: string }> };
    const sourceId = savedBody.sources[0].id;

    const preview = await route(apiRequest(`/api/sources/${sourceId}/nodes`), h.env, h.deps);
    const previewBody = (await preview.json()) as { nodes: Array<{ key: string }> };
    const key = previewBody.nodes[0].key;

    await saveSources(h, [
      { id: sourceId, name: "手动节点", kind: "manual", manualText: SS, nodeRenames: { [key]: "香港 01" } },
    ]);

    const response = await route(apiRequest(`/api/sources/${sourceId}/nodes`), h.env, h.deps);
    const body = (await response.json()) as {
      renamedCount: number;
      nodes: Array<{ name: string; originName: string; renamed: boolean }>;
    };
    expect(body.renamedCount).toBe(1);
    expect(body.nodes[0]).toMatchObject({ name: "香港 01", originName: "NodeA", renamed: true });
  });

  it("returns 404 for an unknown source", async () => {
    const h = createHarness();
    const response = await route(apiRequest("/api/sources/missing/nodes"), h.env, h.deps);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("applies the stored naming template and marks it as template-sourced", async () => {
    const h = createHarness();
    const saved = await saveSources(h, [
      {
        name: "手动节点",
        kind: "manual",
        manualText: SS,
        nodeNameTemplate: "{protocol}-{port} {name}",
      },
    ]);
    const savedBody = (await saved.json()) as {
      sources: Array<{ id: string; nodeNameTemplate?: string }>;
    };
    expect(savedBody.sources[0].nodeNameTemplate).toBe("{protocol}-{port} {name}");

    const response = await route(
      apiRequest(`/api/sources/${savedBody.sources[0].id}/nodes`),
      h.env,
      h.deps
    );
    const body = (await response.json()) as {
      renamedCount: number;
      nodes: Array<{ name: string; originName: string; renamed: boolean; renameSource?: string }>;
      source: { nodeNameTemplate: string };
    };
    expect(body.renamedCount).toBe(1);
    expect(body.nodes[0]).toMatchObject({
      name: "ss-8388 NodeA",
      originName: "NodeA",
      renamed: true,
      renameSource: "template",
    });
    expect(body.source.nodeNameTemplate).toBe("{protocol}-{port} {name}");
  });

  it("renames every node with the template, not just the matching ones", async () => {
    const h = createHarness();
    const saved = await saveSources(h, [
      { name: "手动节点", kind: "manual", manualText: `${SS}\n${SS_SECOND}` },
    ]);
    const sourceId = ((await saved.json()) as { sources: Array<{ id: string }> }).sources[0].id;

    await saveSources(h, [
      {
        id: sourceId,
        name: "手动节点",
        kind: "manual",
        manualText: `${SS}\n${SS_SECOND}`,
        nodeNameTemplate: "{name} · {port}",
      },
    ]);

    const response = await route(apiRequest(`/api/sources/${sourceId}/nodes`), h.env, h.deps);
    const body = (await response.json()) as {
      renamedCount: number;
      nodes: Array<{ name: string }>;
    };
    expect(body.renamedCount).toBe(2);
    expect(body.nodes.map((item) => item.name)).toEqual(["NodeA · 8388", "NodeB · 8389"]);
  });

  it("lets a manual rename override the naming template", async () => {
    const h = createHarness();
    const saved = await saveSources(h, [{ name: "手动节点", kind: "manual", manualText: SS }]);
    const sourceId = ((await saved.json()) as { sources: Array<{ id: string }> }).sources[0].id;
    const preview = await route(apiRequest(`/api/sources/${sourceId}/nodes`), h.env, h.deps);
    const key = ((await preview.json()) as { nodes: Array<{ key: string }> }).nodes[0].key;

    await saveSources(h, [
      {
        id: sourceId,
        name: "手动节点",
        kind: "manual",
        manualText: SS,
        nodeRenames: { [key]: "我起的名字" },
        nodeNameTemplate: "{name} · {port}",
      },
    ]);

    const response = await route(apiRequest(`/api/sources/${sourceId}/nodes`), h.env, h.deps);
    const body = (await response.json()) as {
      nodes: Array<{ name: string; renameSource?: string }>;
    };
    expect(body.nodes[0]).toMatchObject({ name: "我起的名字", renameSource: "manual" });
  });

  it("rejects a template with an unknown variable", async () => {
    const h = createHarness();
    const response = await saveSources(h, [
      {
        name: "手动节点",
        kind: "manual",
        manualText: SS,
        nodeNameTemplate: "{protocol} {protocl}",
      },
    ]);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: expect.stringContaining("{protocl}"),
    });
  });


  it("renders {sourceName} from the source record and {flag} from the node name", async () => {
    const h = createHarness();
    const saved = await saveSources(h, [
      {
        name: "机场 A",
        kind: "manual",
        manualText: SS,
        nodeNameTemplate: "{flag}{sourceName}-{protocol}",
      },
    ]);
    const sourceId = ((await saved.json()) as { sources: Array<{ id: string }> }).sources[0].id;

    const response = await route(apiRequest(`/api/sources/${sourceId}/nodes`), h.env, h.deps);
    const body = (await response.json()) as { nodes: Array<{ name: string }> };
    // NodeA 没有地区码，{flag} 为空；{sourceName} 取源名
    expect(body.nodes[0].name).toBe("机场 A-ss");
  });

  it("rejects a template that is too long", async () => {
    const h = createHarness();
    const response = await saveSources(h, [
      {
        name: "手动节点",
        kind: "manual",
        manualText: SS,
        nodeNameTemplate: "{name}".repeat(50),
      },
    ]);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("最多 200 个字符"),
    });
  });
});

describe("PATCH /api/subscriptions/:id", () => {
  async function createSubscription(h: Harness, sourceIds: string[] = []): Promise<{ id: string; link: string }> {
    const response = await route(
      apiRequest("/api/subscriptions", {
        method: "POST",
        body: JSON.stringify({ name: "默认订阅", sourceIds }),
      }),
      h.env,
      h.deps
    );
    const body = (await response.json()) as { subscription: { id: string; link: string } };
    return body.subscription;
  }

  it("changes the bound sources without touching the link", async () => {
    const h = createHarness();
    const saved = await saveSources(h, [
      { name: "A", kind: "manual", manualText: SS },
      { name: "B", kind: "manual", manualText: SS_SECOND },
    ]);
    const sources = (await saved.json()) as { sources: Array<{ id: string }> };
    const [first, second] = sources.sources.map((item) => item.id);

    const created = await createSubscription(h, [first]);
    const response = await route(
      apiRequest(`/api/subscriptions/${created.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: "改名后", sourceIds: [second] }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      subscription: { name: string; sourceIds: string[]; link: string };
    };
    expect(body.subscription.name).toBe("改名后");
    expect(body.subscription.sourceIds).toEqual([second]);
    expect(body.subscription.link).toBe(created.link);
  });

  it("drops the cached YAML so the next request regenerates", async () => {
    const h = createHarness();
    const created = await createSubscription(h);
    await h.store.putCache({
      subscriptionId: created.id,
      yaml: "proxies: []",
      nodeCount: 0,
      generatedAt: "2026-10-12T00:00:00.000Z",
      configHash: "hash",
    });

    const response = await route(
      apiRequest(`/api/subscriptions/${created.id}`, {
        method: "PATCH",
        body: JSON.stringify({ sourceIds: [] }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    await expect(h.store.getCache(created.id)).resolves.toBeNull();
  });

  it("rejects unknown source ids", async () => {
    const h = createHarness();
    const created = await createSubscription(h);
    const response = await route(
      apiRequest(`/api/subscriptions/${created.id}`, {
        method: "PATCH",
        body: JSON.stringify({ sourceIds: ["ghost"] }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("ghost");
    // 只给一串 id 用户无从下手：错误里要说清「源可能已被删除」并提示刷新后重选
    expect(body.error).toContain("源可能已被删除");
  });

  it("validates the new name and 404s for missing subscriptions", async () => {
    const h = createHarness();
    const created = await createSubscription(h);

    const badName = await route(
      apiRequest(`/api/subscriptions/${created.id}`, { method: "PATCH", body: JSON.stringify({ name: " " }) }),
      h.env,
      h.deps
    );
    expect(badName.status).toBe(400);

    const missing = await route(
      apiRequest("/api/subscriptions/ghost", { method: "PATCH", body: JSON.stringify({ name: "x" }) }),
      h.env,
      h.deps
    );
    expect(missing.status).toBe(404);
  });

  it("validates the new name and 404s for missing subscriptions", async () => {
    const h = createHarness();
    const created = await createSubscription(h);

    const badName = await route(
      apiRequest(`/api/subscriptions/${created.id}`, { method: "PATCH", body: JSON.stringify({ name: " " }) }),
      h.env,
      h.deps
    );
    expect(badName.status).toBe(400);

    const missing = await route(
      apiRequest("/api/subscriptions/ghost", { method: "PATCH", body: JSON.stringify({ name: "x" }) }),
      h.env,
      h.deps
    );
    expect(missing.status).toBe(404);
  });

  it("saves subscription config via PATCH and drops the cache", async () => {
    const h = createHarness();
    const created = await createSubscription(h);

    const response = await route(
      apiRequest(`/api/subscriptions/${created.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          config: {
            proxyChains: [{ id: "chain-1", name: "演示链", relayNodes: [], landingNodes: [] }],
          },
        }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { subscription: { config: { proxyChains: Array<{ id: string }> } } };
    expect(body.subscription.config.proxyChains).toEqual([
      { id: "chain-1", name: "演示链", relayNodes: [], landingNodes: [] },
    ]);
    await expect(h.store.getCache(created.id)).resolves.toBeNull();
  });

  it("saves monitor node ids and rejects a non-array", async () => {
    const h = createHarness();
    const created = await createSubscription(h);

    const saved = await route(
      apiRequest(`/api/subscriptions/${created.id}`, {
        method: "PATCH",
        body: JSON.stringify({ monitorNodeIds: ["香港 01 ｜ 100G/1T", "香港 01 ｜ 100G/1T", " "] }),
      }),
      h.env,
      h.deps
    );
    expect(saved.status).toBe(200);
    const savedBody = (await saved.json()) as { subscription: { monitorNodeIds: string[] } };
    // 去重、去空白后落库
    expect(savedBody.subscription.monitorNodeIds).toEqual(["香港 01 ｜ 100G/1T"]);

    const rejected = await route(
      apiRequest(`/api/subscriptions/${created.id}`, {
        method: "PATCH",
        body: JSON.stringify({ monitorNodeIds: "not-an-array" }),
      }),
      h.env,
      h.deps
    );
    expect(rejected.status).toBe(400);
  });

  it("lists monitor nodes for a subscription from existing snapshots", async () => {
    const h = createHarness();
    const [source] = await h.store.saveSources([
      {
        name: "监控",
        kind: "monitor",
        monitorConfig: { baseUrl: "https://monitor.example.com" },
      },
    ]);
    await h.store.putSnapshot({
      sourceId: source.id,
      nodes: [
        { name: "香港 01 ｜ 100G/1T", type: "direct" },
        { name: "日本 01 ｜ 50G/500G", type: "direct" },
      ],
      nodeCount: 2,
      fetchedAt: new Date().toISOString(),
      parseErrors: [],
    });
    const created = await createSubscription(h, [source.id]);

    const response = await route(
      apiRequest(`/api/subscriptions/${created.id}/monitor-nodes`),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      nodes: Array<{ sourceId: string; sourceName: string; name: string }>;
      selected: string[];
    };
    expect(body.nodes.map((node) => node.name)).toEqual([
      "香港 01 ｜ 100G/1T",
      "日本 01 ｜ 50G/500G",
    ]);
    expect(body.nodes[0]?.sourceName).toBe("监控");
    expect(body.selected).toEqual([]);
  });

  it("creates a subscription with optional initial config and rejects non-object config", async () => {
    const h = createHarness();

    const ok = await route(
      apiRequest("/api/subscriptions", {
        method: "POST",
        body: JSON.stringify({
          name: "带链订阅",
          sourceIds: [],
          config: { proxyChains: [{ id: "chain-1", name: "演示链", relayNodes: [], landingNodes: [] }] },
        }),
      }),
      h.env,
      h.deps
    );
    expect(ok.status).toBe(201);
    const body = (await ok.json()) as { subscription: { config: { proxyChains: Array<{ id: string }> } } };
    expect(body.subscription.config.proxyChains[0].id).toBe("chain-1");

    const bad = await route(
      apiRequest("/api/subscriptions", {
        method: "POST",
        body: JSON.stringify({ name: "坏配置", sourceIds: [], config: "invalid" }),
      }),
      h.env,
      h.deps
    );
    expect(bad.status).toBe(400);
  });
});

describe("GET /api/dashboard", () => {
  it("summarizes sources, subscriptions and node protocols", async () => {
    const h = createHarness();
    const saved = await saveSources(h, [
      { name: "手动节点", kind: "manual", manualText: `${SS}\n${SS_SECOND}` },
    ]);
    const sources = (await saved.json()) as { sources: Array<{ id: string }> };
    await h.store.putSnapshot({
      sourceId: sources.sources[0].id,
      nodes: [
        { name: "NodeA", type: "ss", server: "example.com", port: 8388, cipher: "aes-256-gcm", password: "p" },
        { name: "NodeB", type: "vless", server: "example.com", port: 443, uuid: "u" },
      ] as never,
      nodeCount: 2,
      fetchedAt: "2026-10-12T00:00:00.000Z",
      parseErrors: [],
    });
    await route(
      apiRequest("/api/subscriptions", {
        method: "POST",
        body: JSON.stringify({ name: "默认订阅", sourceIds: [] }),
      }),
      h.env,
      h.deps
    );

    const response = await route(apiRequest("/api/dashboard"), h.env, h.deps);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      generatedAt: string;
      sources: { total: number; enabled: number; manual: number };
      subscriptions: { total: number; allSources: number };
      nodes: { total: number; protocols: Array<{ type: string; count: number }> };
      sourceStats: Array<{ name: string; nodeCount: number }>;
      warnings: Array<{ message: string }>;
    };
    expect(body.generatedAt).toBe("2026-10-12T00:00:00.000Z");
    expect(body.sources).toMatchObject({ total: 1, enabled: 1, manual: 1 });
    expect(body.subscriptions).toMatchObject({ total: 1, allSources: 1 });
    expect(body.nodes.total).toBe(2);
    expect(body.nodes.protocols).toEqual([
      { type: "ss", count: 1 },
      { type: "vless", count: 1 },
    ]);
    expect(body.sourceStats[0]).toMatchObject({ name: "手动节点", nodeCount: 2 });
    expect(body.warnings).toEqual([]);
  });
});

describe("source nodeNameFilter API", () => {
  it("validates regexes on PUT /api/sources and supports filtered vs raw GET /api/sources/:id/nodes", async () => {
    const h = createHarness();
    const invalid = await saveSources(h, [
      {
        name: "坏筛选",
        kind: "manual",
        manualText: SS,
        nodeNameFilter: { enabled: true, excludeRegexes: ["[broken"] },
      },
    ]);
    expect(invalid.status).toBe(400);

    const saved = await saveSources(h, [
      {
        name: "花云",
        kind: "manual",
        manualText: `${SS}\n${SS_SECOND}`,
        nodeNameFilter: { enabled: true, excludeRegexes: ["^NodeA$"] },
      },
    ]);
    expect(saved.status).toBe(200);
    const sourceId = ((await saved.json()) as { sources: Array<{ id: string }> }).sources[0].id;

    const filteredRes = await route(apiRequest(`/api/sources/${sourceId}/nodes`), h.env, h.deps);
    const filteredBody = (await filteredRes.json()) as {
      nodeCount: number;
      rawNodeCount: number;
      excludedCount: number;
      nodes: Array<{ name: string }>;
    };
    expect(filteredBody.nodeCount).toBe(1);
    expect(filteredBody.rawNodeCount).toBe(2);
    expect(filteredBody.excludedCount).toBe(1);
    expect(filteredBody.nodes.map((n) => n.name)).toEqual(["NodeB"]);

    const rawRes = await route(apiRequest(`/api/sources/${sourceId}/nodes?raw=1`), h.env, h.deps);
    const rawBody = (await rawRes.json()) as { nodeCount: number; nodes: Array<{ name: string }> };
    expect(rawBody.nodeCount).toBe(2);
    expect(rawBody.nodes.map((n) => n.name)).toEqual(["NodeA", "NodeB"]);
  });
});

describe("源刷新与订阅开关校验", () => {
  it("rejects non-boolean refreshEnabled with 400 and persists independent flags", async () => {
    const h = createHarness();
    const invalidRes = await saveSources(h, [
      { name: "Bad", kind: "manual", manualText: SS, enabled: true, refreshEnabled: "yes" },
    ]);
    expect(invalidRes.status).toBe(400);

    const validRes = await saveSources(h, [
      {
        name: "SplitFlags",
        kind: "remote",
        url: "https://example.com/sub",
        enabled: false,
        refreshEnabled: true,
      },
    ]);
    expect(validRes.status).toBe(200);
    const saved = (await validRes.json()) as { sources: Array<{ id: string; enabled: boolean; refreshEnabled?: boolean }> };
    expect(saved.sources[0]).toMatchObject({ enabled: false, refreshEnabled: true });

    const stateRes = await route(apiRequest("/api/state"), h.env, h.deps);
    expect(stateRes.status).toBe(200);
    const stateBody = (await stateRes.json()) as { sources: Array<{ enabled: boolean; refreshEnabled?: boolean }> };
    expect(stateBody.sources[0]).toMatchObject({ enabled: false, refreshEnabled: true });

    const nodesRes = await route(apiRequest(`/api/sources/${saved.sources[0].id}/nodes`), h.env, h.deps);
    expect(nodesRes.status).toBe(200);
    const nodesBody = (await nodesRes.json()) as { source: { enabled: boolean; refreshEnabled?: boolean } };
    expect(nodesBody.source).toMatchObject({ enabled: false, refreshEnabled: true });
  });
});

describe("花云自动激活配置校验与脱敏", () => {
  it("encrypts password in KV, redacts password in DTOs, and preserves existing password on blank update", async () => {
    const h = createHarness();
    const productUrl = "https://panel.example.com/clientarea.php?action=productdetails&id=123456";

    // 非法 URL / 首次缺密码 / manual 源均应返回 400
    const badUrlRes = await saveSources(h, [
      {
        name: "FC",
        kind: "remote",
        url: "https://sub.example.com/sub",
        activation: { enabled: true, productUrl: "https://sub.example.com/sub", username: "u@example.com", password: "p" },
      },
    ]);
    expect(badUrlRes.status).toBe(400);

    const missingPassRes = await saveSources(h, [
      {
        name: "FC",
        kind: "remote",
        url: "https://sub.example.com/sub",
        activation: { enabled: true, productUrl, username: "u@example.com" },
      },
    ]);
    expect(missingPassRes.status).toBe(400);

    const manualRes = await saveSources(h, [
      {
        name: "Manual",
        kind: "manual",
        manualText: SS,
        activation: { enabled: true, productUrl, username: "u@example.com", password: "p" },
      },
    ]);
    expect(manualRes.status).toBe(400);

    // 合法创建并保存加密密码
    const createRes = await saveSources(h, [
      {
        name: "FC",
        kind: "remote",
        url: "https://sub.example.com/sub",
        activation: { enabled: true, productUrl, username: "u@example.com", password: "secret-fc-password" },
      },
    ]);
    expect(createRes.status).toBe(200);
    const createdText = await createRes.text();
    expect(createdText).not.toContain("secret-fc-password");
    const created = JSON.parse(createdText) as {
      sources: Array<{ id: string; activation?: { enabled: boolean; productUrl: string; username: string; hasPassword: boolean } }>;
    };
    expect(created.sources[0].activation).toEqual({
      enabled: true,
      productUrl,
      username: "u@example.com",
      hasPassword: true,
    });

    // KV 原始存储不得含明文密码
    const rawKv = await h.kv.get("meta:sources", "text");
    expect(rawKv).not.toContain("secret-fc-password");

    // GET /api/state 也不包含密码，仅返回 hasPassword: true
    const stateRes = await route(apiRequest("/api/state"), h.env, h.deps);
    const stateText = await stateRes.text();
    expect(stateText).not.toContain("secret-fc-password");

    // 留空密码更新其他字段时保留原有加密密码
    const updateRes = await saveSources(h, [
      {
        id: created.sources[0].id,
        name: "FC Renamed",
        kind: "remote",
        url: "https://sub.example.com/sub",
        activation: { enabled: true, productUrl, username: "u@example.com" },
      },
    ]);
    expect(updateRes.status).toBe(200);

    const creds = await h.store.getSourceActivationCredentials(created.sources[0].id);
    expect(creds).toEqual({
      productUrl,
      username: "u@example.com",
      password: "secret-fc-password",
    });
  });

  it("accepts at most one challenge solver address and clears it when saved blank", async () => {
    const h = createHarness();
    const productUrl = "https://panel.example.com/clientarea.php?action=productdetails&id=123456";
    const source = {
      name: "FC",
      kind: "remote",
      url: "https://sub.example.com/sub",
      activation: {
        enabled: true,
        productUrl,
        username: "u@example.com",
        password: "localtest-password",
      },
    };

    const bothRes = await saveSources(h, [
      {
        ...source,
        activation: {
          ...source.activation,
          flaresolverrUrl: "https://flaresolverr.example.com/v1",
          byparrUrl: "https://byparr.example.com/v1",
        },
      },
    ]);
    expect(bothRes.status).toBe(400);
    expect(await bothRes.text()).toContain("FlareSolverr、Byparr 与 flowercloud-fetcher 地址只能填写一个");

    const fetcherMixRes = await saveSources(h, [
      {
        ...source,
        activation: {
          ...source.activation,
          byparrUrl: "https://byparr.example.com/v1",
          fetcherUrl: "https://flowercloud-fetcher.example.com/flowercloud/activate",
        },
      },
    ]);
    expect(fetcherMixRes.status).toBe(400);
    expect(await fetcherMixRes.text()).toContain("只能填写一个");

    const privateRes = await saveSources(h, [
      { ...source, activation: { ...source.activation, byparrUrl: "http://127.0.0.1:8191/v1" } },
    ]);
    expect(privateRes.status).toBe(400);

    const createRes = await saveSources(h, [
      { ...source, activation: { ...source.activation, byparrUrl: "https://byparr.example.com/v1" } },
    ]);
    expect(createRes.status).toBe(200);
    type ActivationDto = Record<string, unknown>;
    const created = JSON.parse(await createRes.text()) as { sources: Array<{ id: string; activation?: ActivationDto }> };
    expect(created.sources[0].activation).toMatchObject({ enabled: true, byparrUrl: "https://byparr.example.com/v1" });
    expect(created.sources[0].activation).not.toHaveProperty("flaresolverrUrl");
    expect(await h.store.getSourceActivationCredentials(created.sources[0].id)).toMatchObject({
      byparrUrl: "https://byparr.example.com/v1",
    });

    // 地址留空保存即切回直连，DTO 不再带回任何认证处理服务地址
    const updateRes = await saveSources(h, [
      {
        ...source,
        id: created.sources[0].id,
        activation: { enabled: true, productUrl, username: "u@example.com" },
      },
    ]);
    expect(updateRes.status).toBe(200);
    const updated = JSON.parse(await updateRes.text()) as { sources: Array<{ activation?: ActivationDto }> };
    expect(updated.sources[0].activation).not.toHaveProperty("byparrUrl");
    expect(updated.sources[0].activation).not.toHaveProperty("flaresolverrUrl");
    expect(await h.store.getSourceActivationCredentials(created.sources[0].id)).not.toHaveProperty("byparrUrl");
  });
});

describe("POST /api/monitor/servers", () => {
  const MONITOR_PAYLOAD = JSON.stringify({
    servers: [
      {
        id: "srv-1",
        name: "香港 01",
        region: "HK",
        traffic_limit: "1000",
        traffic_calc_type: "total",
        net_rx_monthly: 100 * 1024 ** 3,
        net_tx_monthly: 0,
      },
      { id: "srv-2", name: "无上限", traffic_limit: "1TB", net_rx_monthly: 10 * 1024 ** 3 },
    ],
  });

  function monitorHarness(): Harness {
    const h = createHarness();
    h.deps.pipeline.fetchText = (async () => ({
      status: 200,
      headers: {},
      text: MONITOR_PAYLOAD,
      finalUrl: "https://monitor.example.com/api/servers",
    })) as unknown as PipelineDeps["fetchText"];
    return h;
  }

  it("returns server ids with a ready-to-show node name preview", async () => {
    const h = monitorHarness();
    const response = await route(
      apiRequest("/api/monitor/servers", {
        method: "POST",
        body: JSON.stringify({ baseUrl: "https://monitor.example.com" }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      servers: Array<{ id: string; region?: string; limitGb?: number; preview: string }>;
    };
    expect(body.servers).toHaveLength(2);
    // id 必须回传：用户就是靠它勾选服务器
    expect(body.servers[0]).toMatchObject({ id: "srv-1", region: "HK", limitGb: 1000 });
    expect(body.servers[0].preview).toBe("🇭🇰 HK 香港 01 ｜ 100G/1T");
    // 上限不是纯数字时不产出 limitGb，但预览仍给出「只有已用」的文案
    expect(body.servers[1].limitGb).toBeUndefined();
    expect(body.servers[1].preview).toBe("无上限 ｜ 10G");
  });

  it("forwards the app password as X-App-Password", async () => {
    const h = createHarness();
    let seen: Record<string, string> | undefined;
    h.deps.pipeline.fetchText = (async (_url: string, options: { headers?: Record<string, string> }) => {
      seen = options.headers;
      return {
        status: 200,
        headers: {},
        text: JSON.stringify({ servers: [] }),
        finalUrl: "https://monitor.example.com/api/servers",
      };
    }) as unknown as PipelineDeps["fetchText"];

    const response = await route(
      apiRequest("/api/monitor/servers", {
        method: "POST",
        body: JSON.stringify({ baseUrl: "https://monitor.example.com", appPassword: "secret-1" }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    expect(seen).toMatchObject({ "X-App-Password": "secret-1" });
  });

  it("rejects private addresses before calling upstream", async () => {
    const h = createHarness();
    const fetchText = h.deps.pipeline.fetchText;
    let called = false;
    h.deps.pipeline.fetchText = (async (...args: Parameters<typeof fetchText>) => {
      called = true;
      return fetchText(...args);
    }) as unknown as PipelineDeps["fetchText"];

    const response = await route(
      apiRequest("/api/monitor/servers", {
        method: "POST",
        body: JSON.stringify({ baseUrl: "http://169.254.169.254" }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(400);
    expect(called).toBe(false);
  });

  it("reports an unreachable monitor as 400 instead of 500", async () => {
    const h = createHarness();
    h.deps.pipeline.fetchText = (async () => {
      throw new Error("boom");
    }) as unknown as PipelineDeps["fetchText"];

    const response = await route(
      apiRequest("/api/monitor/servers", {
        method: "POST",
        body: JSON.stringify({ baseUrl: "https://monitor.example.com" }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(400);
  });
});
