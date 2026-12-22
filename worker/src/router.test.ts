import yaml from "js-yaml";
import { describe, expect, it, vi } from "vitest";
import { nodeRenameKey } from "@subboost/core/node-rename-key";
import { parseNodeLink } from "@subboost/core/parser";
import { decryptAgeFile } from "@subboost/server-core/crypto/age";
import { dearmorAge } from "@subboost/server-core/crypto/age-armor";
import { bech32Encode, encodeAgeRecipient } from "@subboost/server-core/crypto/bech32";
import { x25519PublicKeyFromSecret } from "@subboost/server-core/crypto/x25519";
import { route } from "./router";
import { createStore } from "./store";
import { MemoryKV } from "./test-utils/memory-kv";
import { refreshAll, type PipelineDeps } from "./pipeline";
import { resolveDefaultUserAgent } from "./sources";
import { BODY_LIMITS } from "./errors";
import { MAX_TOTAL_MANUAL_TEXT_BYTES } from "./types";
import { SUBSCRIPTION_CREDENTIAL_POLICY } from "./subscription-guard";

const ADMIN_TOKEN = "test-admin-token";
const ENCRYPTION_KEY = "router-test-key-0123456789";

const SS = "ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@example.com:8388#NodeA";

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

function apiRequest(path: string, init: RequestInit = {}, token: string | null = ADMIN_TOKEN): Request {
  const headers = new Headers(init.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  return new Request(`https://worker.example.com${path}`, { ...init, headers });
}

describe("router auth", () => {
  it("exposes health without auth", async () => {
    const h = createHarness();
    const response = await route(apiRequest("/api/health", {}, null), h.env, h.deps);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("rejects /api/state without a token", async () => {
    const h = createHarness();
    const response = await route(apiRequest("/api/state", {}, null), h.env, h.deps);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized", code: "UNAUTHORIZED" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects a wrong token", async () => {
    const h = createHarness();
    const response = await route(apiRequest("/api/state", {}, "wrong"), h.env, h.deps);
    expect(response.status).toBe(401);
  });

  it("returns 503 CONFIGURATION_ERROR when ADMIN_TOKEN is missing", async () => {
    const h = createHarness();
    const env = { ...h.env, ADMIN_TOKEN: undefined } as unknown as Env;
    const response = await route(apiRequest("/api/state"), env, h.deps);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "CONFIGURATION_ERROR" });
  });

  it("accepts the correct token and returns state", async () => {
    const h = createHarness();
    const response = await route(apiRequest("/api/state"), h.env, h.deps);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.app).toMatchObject({ name: "SubBoost Lite", version: "1.31.0" });
    expect(body.subscriptions).toEqual([]);
    expect(body.status).toBeNull();
    expect(body.statusStaleAfterMs).toBe(24 * 60 * 60 * 1000);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("router update check", () => {
  /**
   * 换掉 pipeline 里的 fetchText，模拟上游 package.json 的不同回应。
   *
   * 上游版本号固定用 99.x：`check-version.cjs` 会按根 package.json 改写
   * `version: "x.y.z"` 形式的字面量，写成当前版本号的话每次发版这条用例都会翻红。
   */
  const UPSTREAM_VERSION = "99.0.0";

  function harnessWithUpstream(body: string, status = 200) {
    const h = createHarness();
    const pipeline: PipelineDeps = {
      ...h.deps.pipeline,
      fetchText: (async () => ({ status, headers: {}, text: body, finalUrl: "" })) as unknown as PipelineDeps["fetchText"],
    };
    return { ...h, deps: { pipeline } };
  }

  it("reports the upstream version when it is newer", async () => {
    const h = harnessWithUpstream(JSON.stringify({ version: UPSTREAM_VERSION }));
    const response = await route(apiRequest("/api/update-check"), h.env, h.deps);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    // 当前版本号直接来自 package.json，这里只断言形状，避免发版时跟着改字面量
    expect(String(body.currentVersion)).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(body).toMatchObject({ latestVersion: UPSTREAM_VERSION, updateAvailable: true });
    expect(String(body.releaseUrl)).toContain("/releases");
    expect(body.checkedAt).toBe("2026-10-12T00:00:00.000Z");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("caches the result so a second request does not refetch", async () => {
    const h = harnessWithUpstream(JSON.stringify({ version: UPSTREAM_VERSION }));
    await route(apiRequest("/api/update-check"), h.env, h.deps);
    // 第二次把上游换成会抛错的实现：命中缓存时结果不受影响
    const failing: PipelineDeps = {
      ...h.deps.pipeline,
      fetchText: (async () => {
        throw new Error("upstream down");
      }) as unknown as PipelineDeps["fetchText"],
    };
    const response = await route(apiRequest("/api/update-check"), h.env, { pipeline: failing });
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.latestVersion).toBe(UPSTREAM_VERSION);
    expect(h.kv.has("meta:update-check")).toBe(true);
    expect(h.kv.expirationTtls.get("meta:update-check")).toBe(21600);
  });

  it("stays quiet when upstream cannot be read", async () => {
    const h = harnessWithUpstream("", 503);
    const response = await route(apiRequest("/api/update-check"), h.env, h.deps);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ latestVersion: null, updateAvailable: false, checkedAt: null });
    expect(h.kv.has("meta:update-check")).toBe(false);
  });

  it("requires the admin token", async () => {
    const h = harnessWithUpstream(JSON.stringify({ version: UPSTREAM_VERSION }));
    const response = await route(apiRequest("/api/update-check", {}, null), h.env, h.deps);
    expect(response.status).toBe(401);
  });
});

describe("router sources", () => {
  it("rejects 51 sources", async () => {
    const h = createHarness();
    const sources = Array.from({ length: 51 }, (_, i) => ({
      name: `s${i}`,
      kind: "manual",
      manualText: SS,
    }));
    const response = await route(
      apiRequest("/api/sources", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sources }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("拒绝手动文本合计超预算（单源各自合规也不行）", async () => {
    const h = createHarness();
    // 每个源约 480 KiB（行尾空格填充，仍然只解析出 1 个节点），9 个累计超过 4 MiB 预算。
    // 用空格而不是空行：JSON 不转义空格，body 体积与文本体积同量级（换行会被转义成 2 字符）。
    const padding = " ".repeat(480 * 1024);
    const sources = Array.from({ length: 9 }, (_, i) => ({
      name: `manual-${i}`,
      kind: "manual",
      manualText: `${SS}${padding}`,
    }));
    const response = await route(
      apiRequest("/api/sources", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sources }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("接受 monitor 源并把配置原样存回", async () => {
    const h = createHarness();
    const response = await route(
      apiRequest("/api/sources", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sources: [
            {
              name: "监控",
              kind: "monitor",
              monitorConfig: {
                baseUrl: "https://monitor.example.com/",
                appPassword: "demo-app-password",
                serverIds: ["srv-a", "srv-a", " srv-b "],
              },
            },
          ],
        }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      sources: Array<{ kind: string; monitorConfig?: Record<string, unknown> }>;
    };
    expect(body.sources[0].kind).toBe("monitor");
    expect(body.sources[0].monitorConfig).toEqual({
      // 末尾斜杠被去掉，serverIds 去重并 trim
      baseUrl: "https://monitor.example.com",
      appPassword: "demo-app-password",
      serverIds: ["srv-a", "srv-b"],
    });
  });

  it("monitor 源缺地址或地址非法时拒绝保存", async () => {
    const h = createHarness();
    const cases = [
      { name: "缺地址", kind: "monitor", monitorConfig: {} },
      { name: "缺配置", kind: "monitor" },
      { name: "非法地址", kind: "monitor", monitorConfig: { baseUrl: "not-a-url" } },
      // 内网地址必须被 SSRF 校验拦住，否则 Worker 会被当成内网探针
      { name: "内网地址", kind: "monitor", monitorConfig: { baseUrl: "http://127.0.0.1:8787" } },
      { name: "元数据地址", kind: "monitor", monitorConfig: { baseUrl: "http://169.254.169.254" } },
    ];
    for (const source of cases) {
      const response = await route(
        apiRequest("/api/sources", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sources: [source] }),
        }),
        h.env,
        h.deps
      );
      expect(response.status, `${source.name} 应被拒绝`).toBe(400);
    }
  });

  it("拒绝未知的源类型", async () => {
    const h = createHarness();
    const response = await route(
      apiRequest("/api/sources", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sources: [{ name: "x", kind: "unknown" }] }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("源的 body 上限必须大于手动文本合计预算", () => {
    expect(BODY_LIMITS.sources).toBeGreaterThan(MAX_TOTAL_MANUAL_TEXT_BYTES);
  });

  it("rejects a private remote URL and mentions the index", async () => {
    const h = createHarness();
    const response = await route(
      apiRequest("/api/sources", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sources: [{ name: "bad", kind: "remote", url: "http://127.0.0.1/x" }] }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string; code: string };
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.error).toContain("第 1 个源");
  });

  it("saves a valid source and returns it decrypted", async () => {
    const h = createHarness();
    const response = await route(
      apiRequest("/api/sources", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sources: [{ name: "good", kind: "remote", url: "https://example.com/sub?token=x" }],
        }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { sources: Array<{ url?: string }> };
    expect(body.sources[0].url).toBe("https://example.com/sub?token=x");
  });

  /**
   * 回归：删掉一个源之后，订阅里指向它的绑定由 `store.saveSources` 剔掉。
   * 响应只回 `sources` 时，管理端会一直拿着旧 `sourceIds`，订阅卡片与「修改订阅」弹窗
   * 持续提示「该订阅原本还挂着 1 个已被删除的源」，要整页刷新才消失。
   */
  it("保存源时一并返回剔除失效绑定后的订阅", async () => {
    const h = createHarness();
    const sources = await h.store.saveSources([
      { name: "a", kind: "manual", manualText: SS },
      { name: "b", kind: "manual", manualText: SS },
    ]);
    const { dto } = await h.store.createSubscription({
      name: "both",
      sourceIds: [sources[0].id, sources[1].id],
    });
    // 绑定被删光的订阅保持 explicit 的空绑定；`all` 模式本来就不看 sourceIds
    const { dto: onlyA } = await h.store.createSubscription({
      name: "only-a",
      sourceIds: [sources[0].id],
    });
    const { dto: all } = await h.store.createSubscription({
      name: "all",
      sourceIds: [],
      sourceMode: "all",
    });

    const response = await route(
      apiRequest("/api/sources", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sources: [{ id: sources[1].id, name: "b", kind: "manual", manualText: SS }],
        }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      sources: Array<{ id: string }>;
      subscriptions: Array<{ id: string; sourceIds: string[]; sourceMode: string; link: string }>;
    };
    expect(body.sources.map((source) => source.id)).toEqual([sources[1].id]);
    expect(body.subscriptions).toHaveLength(3);
    const byId = new Map(body.subscriptions.map((subscription) => [subscription.id, subscription]));
    // 绑定同步到现存源，链接仍然可用
    expect(byId.get(dto.id)).toMatchObject({ sourceIds: [sources[1].id], sourceMode: "explicit" });
    // 关键：绑定被删光也不退回「全部启用源」
    expect(byId.get(onlyA.id)).toMatchObject({ sourceIds: [], sourceMode: "explicit" });
    expect(byId.get(all.id)).toMatchObject({ sourceIds: [], sourceMode: "all" });
    expect(byId.get(dto.id)?.link.startsWith("https://worker.example.com/sub/")).toBe(true);
  });

  /**
   * 订阅只是保存源的附带信息：某条记录解不开（换过 ENCRYPTION_KEY 又丢了旧密钥）时，
   * 已经写成功的保存不能因此变成 500，退回旧响应形状即可。
   */
  it("订阅读不出来时保存源仍然成功，只是省略 subscriptions", async () => {
    const h = createHarness();
    const [source] = await h.store.saveSources([{ name: "a", kind: "manual", manualText: SS }]);
    await h.store.createSubscription({ name: "broken", sourceIds: [source.id] });
    // 模拟存量密文：tokenEnc 既不是 v1 也不是 v2，解密必然抛错
    const raw = JSON.parse(h.kv.raw("meta:subs") as string) as Array<Record<string, unknown>>;
    raw[0].tokenEnc = "not-a-cipher";
    await h.kv.put("meta:subs", JSON.stringify(raw));
    // 前提守护：这条记录确实读不出来（否则下面「降级成功」的断言就是空转）
    await expect(h.store.listSubscriptions("https://worker.example.com")).rejects.toMatchObject({
      status: 500,
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const response = await route(
      apiRequest("/api/sources", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sources: [{ id: source.id, name: "a2", kind: "manual", manualText: SS }],
        }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      sources: Array<{ name: string }>;
      subscriptions?: unknown;
    };
    expect(body.sources[0].name).toBe("a2");
    expect(body.subscriptions).toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("rejects manual text that parses to zero nodes", async () => {
    const h = createHarness();
    const response = await route(
      apiRequest("/api/sources", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sources: [{ name: "bad", kind: "manual", manualText: "hello" }] }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(400);
  });
});

describe("router card order", () => {
  it("authenticates, validates and persists source and subscription order", async () => {
    const h = createHarness();
    const sources = await h.store.saveSources([
      { name: "first", kind: "manual", manualText: SS },
      { name: "second", kind: "manual", manualText: SS },
    ]);
    const subs = [
      await h.store.createSubscription({ name: "first", sourceIds: [] }),
      await h.store.createSubscription({ name: "second", sourceIds: [] }),
    ];
    const send = (path: string, body: unknown, token: string | null = ADMIN_TOKEN) => route(
      apiRequest(path, { method: "PUT", body: JSON.stringify(body) }, token), h.env, h.deps
    );
    expect((await send("/api/sources/order", { ids: sources.map((source) => source.id).reverse() }, null)).status).toBe(401);
    expect((await send("/api/sources/order", { ids: [1, 2] })).status).toBe(400);
    expect((await send("/api/subscriptions/order", { ids: [subs[0].dto.id, subs[0].dto.id] })).status).toBe(409);
    expect((await send("/api/sources/order", { ids: sources.map((source) => source.id).reverse() })).status).toBe(200);
    expect((await send("/api/subscriptions/order", { ids: subs.map((sub) => sub.dto.id).reverse() })).status).toBe(200);
    const state = (await (await route(apiRequest("/api/state"), h.env, h.deps)).json()) as {
      sources: Array<{ id: string }>; subscriptions: Array<{ id: string }>;
    };
    expect(state.sources.map((source) => source.id)).toEqual(sources.map((source) => source.id).reverse());
    expect(state.subscriptions.map((sub) => sub.id)).toEqual(subs.map((sub) => sub.dto.id).reverse());
  });
});

describe("router config", () => {
  it("rejects a non-object config body", async () => {
    const h = createHarness();
    const { dto } = await h.store.createSubscription({ name: "sub", sourceIds: [] });
    const response = await route(
      apiRequest(`/api/subscriptions/${dto.id}/config`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: "[]",
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("rejects wrong field types without persisting them", async () => {
    const h = createHarness();
    const { dto } = await h.store.createSubscription({ name: "sub", sourceIds: [] });
    const response = await route(
      apiRequest(`/api/subscriptions/${dto.id}/config`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mixedPort: "7897", allowLan: "false" }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; error: string };
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.error).toContain("mixedPort 必须是数字");
    // 非法配置不能落库：配置仍保持内置默认值
    const state = (await (await route(apiRequest("/api/state"), h.env, h.deps)).json()) as {
      subscriptions: Array<{ config: Record<string, unknown> }>;
    };
    expect(state.subscriptions[0].config.mixedPort).toBe(7897);
  });

  it("keeps unknown config keys alongside validated ones", async () => {
    const h = createHarness();
    const { dto } = await h.store.createSubscription({ name: "sub", sourceIds: [] });
    const response = await route(
      apiRequest(`/api/subscriptions/${dto.id}/config`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mixedPort: 7897, legacyField: { keep: true } }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { subscription: { config: Record<string, unknown> } };
    expect(body.subscription.config).toMatchObject({ mixedPort: 7897, legacyField: { keep: true } });
  });

  it("saves and resets a subscription config", async () => {
    const h = createHarness();
    const { dto } = await h.store.createSubscription({ name: "sub", sourceIds: [] });
    const put = await route(
      apiRequest(`/api/subscriptions/${dto.id}/config`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mixedPort: 1234 }),
      }),
      h.env,
      h.deps
    );
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ subscription: { config: { mixedPort: 1234 } } });

    const del = await route(
      apiRequest(`/api/subscriptions/${dto.id}/config`, { method: "DELETE" }),
      h.env,
      h.deps
    );
    expect(del.status).toBe(200);
    expect(await del.json()).toMatchObject({ subscription: { config: { mixedPort: 7897 } } });
  });

  it("previews a draft config without saving it", async () => {
    const h = createHarness();
    const { dto } = await h.store.createSubscription({ name: "sub", sourceIds: [] });
    const response = await route(
      apiRequest("/api/config/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          subscriptionId: dto.id,
          config: {
            enabledGroups: ["select", "auto"],
            // 这条用例断言 mihomo 完整规则表，显式用 Clash 专用模式
            ruleMode: "clash-meta",
            customRules: [{ id: "r1", type: "DOMAIN-SUFFIX", value: "example.org", target: "DIRECT" }],
          },
        }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      nodeCount: 0,
      rules: [
        "DOMAIN-SUFFIX,example.org,DIRECT",
        "MATCH,🚀 节点选择",
      ],
    });

    const state = (await (await route(apiRequest("/api/state"), h.env, h.deps)).json()) as {
      subscriptions: Array<{ config: { customRules: unknown[] } }>;
    };
    expect(state.subscriptions[0].config.customRules).toEqual([]);
  });

  it("rejects a preview without a config object or subscriptionId and reports generation errors", async () => {
    const h = createHarness();
    const { dto } = await h.store.createSubscription({ name: "sub", sourceIds: [] });
    const post = (body: unknown) =>
      route(
        apiRequest("/api/config/preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        h.env,
        h.deps
      );

    for (const body of [{}, { config: [] }, { config: "x" }, { config: {} }]) {
      const response = await post(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    }

    const broken = await post({ subscriptionId: dto.id, config: { dnsYaml: "dns: [" } });
    expect(broken.status).toBe(400);
    const error = (await broken.json()) as { error: string; code: string };
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.error).toContain("YAML");
  });

  it("requires the admin token for previews", async () => {
    const h = createHarness();
    const response = await route(
      apiRequest("/api/config/preview", { method: "POST", body: JSON.stringify({ config: {} }) }, null),
      h.env,
      h.deps
    );
    expect(response.status).toBe(401);
  });
});

describe("router custom rules", () => {
  it("handles CORS preflight without auth and sets CORS headers on API responses", async () => {
    const h = createHarness();
    const preflight = await route(
      new Request("https://worker.example.com/api/config/custom-rules", {
        method: "OPTIONS",
        headers: {
          origin: "chrome-extension://exampleid",
          "access-control-request-method": "POST",
          "access-control-request-headers": "authorization,content-type",
        },
      }),
      h.env,
      h.deps
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("Authorization");

    const unauthorized = await route(apiRequest("/api/config/custom-rules", {}, null), h.env, h.deps);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("lists, adds, upserts, matches, and deletes custom rules while updating subscription output", async () => {
    const h = createHarness();
    await h.store.saveSources([{ name: "manual", kind: "manual", manualText: SS }]);
    const { dto, token } = await h.store.createSubscription({ name: "sub", sourceIds: [] });
    const q = `subscriptionId=${encodeURIComponent(dto.id)}`;

    // 1. 初始读取返回空规则与可用分流组列表
    const initialRes = await route(apiRequest(`/api/config/custom-rules?${q}`), h.env, h.deps);
    expect(initialRes.status).toBe(200);
    const initialBody = (await initialRes.json()) as {
      rules: unknown[];
      lines: string[];
      targets: Array<{ name: string; value: string }>;
    };
    expect(initialBody.rules).toEqual([]);
    expect(initialBody.lines).toEqual([]);
    expect(initialBody.targets.some((item) => item.name === "🚀 节点选择")).toBe(true);
    expect(initialBody.targets.some((item) => item.name === "DIRECT")).toBe(true);

    // 2. 通过规则文本新增规则（默认置顶，优先级最高）
    const addRes = await route(
      apiRequest(`/api/config/custom-rules?${q}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          lines: "DOMAIN-SUFFIX,example.com,DIRECT\nIP-CIDR,192.0.2.0/24,REJECT,no-resolve",
        }),
      }),
      h.env,
      h.deps
    );
    expect(addRes.status).toBe(200);
    const addBody = (await addRes.json()) as {
      changed: boolean;
      added: Array<{ id: string; line: string; generatedLine: number }>;
      lines: string[];
    };
    expect(addBody.changed).toBe(true);
    expect(addBody.added).toHaveLength(2);
    expect(addBody.added[0]).toMatchObject({ line: "DOMAIN-SUFFIX,example.com,DIRECT", generatedLine: 1 });
    expect(addBody.lines).toEqual([
      "DOMAIN-SUFFIX,example.com,DIRECT",
      "IP-CIDR,192.0.2.0/24,REJECT,no-resolve",
    ]);

    // 3. 覆盖更新同一域名的目标分组
    const upsertRes = await route(
      apiRequest(`/api/config/custom-rules?${q}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          rule: { type: "DOMAIN-SUFFIX", value: "example.com", target: "🚀 节点选择" },
        }),
      }),
      h.env,
      h.deps
    );
    expect(upsertRes.status).toBe(200);
    const upsertBody = (await upsertRes.json()) as {
      changed: boolean;
      updated: Array<{ id: string; line: string }>;
      lines: string[];
    };
    expect(upsertBody.changed).toBe(true);
    expect(upsertBody.updated).toHaveLength(1);
    expect(upsertBody.updated[0].id).toBe(addBody.added[0].id);
    expect(upsertBody.lines).toEqual([
      "DOMAIN-SUFFIX,example.com,🚀 节点选择",
      "IP-CIDR,192.0.2.0/24,REJECT,no-resolve",
    ]);

    // 4. 重复提交完全相同的规则：幂等且 changed 为 false
    const retryRes = await route(
      apiRequest(`/api/config/custom-rules?${q}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lines: "DOMAIN-SUFFIX,example.com,🚀 节点选择" }),
      }),
      h.env,
      h.deps
    );
    expect(retryRes.status).toBe(200);
    expect(await retryRes.json()).toMatchObject({ changed: false });

    // 5. 立即反映到订阅 YAML 生成结果
    const subRes = await route(new Request(`https://worker.example.com/sub/${token}`), h.env, h.deps);
    expect(subRes.status).toBe(200);
    const parsedSub = yaml.load(await subRes.text()) as { rules: string[] };
    expect(parsedSub.rules.slice(0, 2)).toEqual([
      "DOMAIN-SUFFIX,example.com,🚀 节点选择",
      "IP-CIDR,192.0.2.0/24,REJECT,no-resolve",
    ]);

    // 6. 查询页面匹配规则
    const matchRes = await route(
      apiRequest(
        `/api/config/custom-rules/match?${q}&url=${encodeURIComponent("https://sub.example.com/path")}`
      ),
      h.env,
      h.deps
    );
    expect(matchRes.status).toBe(200);
    expect(await matchRes.json()).toMatchObject({
      exact: true,
      matched: {
        line: 1,
        text: "DOMAIN-SUFFIX,example.com,🚀 节点选择",
        target: "🚀 节点选择",
      },
    });

    // 7. 按 id 删除与按规则行删除
    const delById = await route(
      apiRequest(`/api/config/custom-rules/${encodeURIComponent(addBody.added[0].id)}?${q}`, {
        method: "DELETE",
      }),
      h.env,
      h.deps
    );
    expect(delById.status).toBe(200);
    expect(await delById.json()).toMatchObject({
      lines: ["IP-CIDR,192.0.2.0/24,REJECT,no-resolve"],
    });

    const delByBody = await route(
      apiRequest(`/api/config/custom-rules?${q}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "IP-CIDR", value: "192.0.2.0/24" }),
      }),
      h.env,
      h.deps
    );
    expect(delByBody.status).toBe(200);
    expect(await delByBody.json()).toMatchObject({ lines: [] });
  });

  it("returns 400 on invalid rules and 404 when deleting a non-existent rule", async () => {
    const h = createHarness();
    const { dto } = await h.store.createSubscription({ name: "sub", sourceIds: [] });
    const q = `subscriptionId=${encodeURIComponent(dto.id)}`;
    const invalidRes = await route(
      apiRequest(`/api/config/custom-rules?${q}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lines: "DOMAIN,example.com,UnknownGroup" }),
      }),
      h.env,
      h.deps
    );
    expect(invalidRes.status).toBe(400);
    expect(await invalidRes.json()).toMatchObject({ code: "VALIDATION_ERROR" });

    const notFoundRes = await route(
      apiRequest(`/api/config/custom-rules/missing-id?${q}`, { method: "DELETE" }),
      h.env,
      h.deps
    );
    expect(notFoundRes.status).toBe(404);
    expect(await notFoundRes.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("returns enabled proxy groups, policies, and optional disabled groups for dropdown polling", async () => {
    const h = createHarness();
    const { dto } = await h.store.createSubscription({ name: "sub", sourceIds: [] });
    await h.store.saveSubscriptionConfig(
      dto.id,
      {
        ...dto.config,
        enabledGroups: ["select", "ai", "final"],
        customProxyGroups: [
          { id: "media", name: "Media Hub", emoji: "📺", groupType: "select" },
          { id: "paused", name: "Paused Group", emoji: "", enabled: false, groupType: "select" },
        ],
      },
      ""
    );
    const q = `subscriptionId=${encodeURIComponent(dto.id)}`;

    const preflight = await route(
      new Request("https://worker.example.com/api/config/proxy-groups", {
        method: "OPTIONS",
        headers: {
          origin: "chrome-extension://exampleid",
          "access-control-request-method": "GET",
          "access-control-request-headers": "authorization",
        },
      }),
      h.env,
      h.deps
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");

    const activeRes = await route(apiRequest(`/api/config/proxy-groups?${q}`), h.env, h.deps);
    expect(activeRes.status).toBe(200);
    expect(activeRes.headers.get("access-control-allow-origin")).toBe("*");
    const activeBody = (await activeRes.json()) as {
      groups: Array<{ id: string; name: string; value: string; enabled: boolean }>;
      policies: Array<{ id: string; name: string; value: string }>;
      targets: Array<{ name: string; value: string }>;
      fallbackTarget: string;
    };
    expect(activeBody.groups.map((item) => item.name)).toEqual([
      "🚀 节点选择",
      "🐟 漏网之鱼",
      "🤖 AI 服务",
      "Media Hub",
    ]);
    expect(activeBody.policies.map((item) => item.name)).toEqual(["DIRECT", "REJECT"]);
    expect(activeBody.targets.map((item) => item.name)).toEqual([
      "🚀 节点选择",
      "🐟 漏网之鱼",
      "🤖 AI 服务",
      "Media Hub",
      "DIRECT",
      "REJECT",
    ]);
    expect(activeBody.fallbackTarget).toBe("🐟 漏网之鱼");

    const allRes = await route(apiRequest(`/api/config/proxy-groups?${q}&includeDisabled=1`), h.env, h.deps);
    expect(allRes.status).toBe(200);
    const allBody = (await allRes.json()) as {
      groups: Array<{ id: string; enabled: boolean }>;
      targets: Array<{ value: string }>;
    };
    expect(allBody.groups.some((item) => item.id === "paused" && item.enabled === false)).toBe(true);
    expect(allBody.groups.some((item) => item.id === "youtube" && item.enabled === false)).toBe(true);
    expect(allBody.targets).toEqual(activeBody.targets);
  });

  it("deduplicates redundant and conflicting custom rules via POST /api/config/custom-rules/dedupe", async () => {
    const h = createHarness();
    const { dto } = await h.store.createSubscription({ name: "sub", sourceIds: [] });
    await h.store.saveSubscriptionConfig(
      dto.id,
      {
        ...dto.config,
        customRules: [
          { id: "win", type: "DOMAIN-SUFFIX", value: "example.com", target: "DIRECT" },
          { id: "dup", type: "DOMAIN-SUFFIX", value: "example.com", target: "REJECT" },
        ],
      },
      ""
    );
    const q = `subscriptionId=${encodeURIComponent(dto.id)}`;

    const badScope = await route(
      apiRequest(`/api/config/custom-rules/dedupe?${q}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "invalid" }),
      }),
      h.env,
      h.deps
    );
    expect(badScope.status).toBe(400);

    const res = await route(
      apiRequest(`/api/config/custom-rules/dedupe?${q}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
      h.env,
      h.deps
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      changed: true,
      removedCount: 1,
      lines: ["DOMAIN-SUFFIX,example.com,DIRECT"],
    });
  });
});

describe("router subscriptions", () => {
  it("creates a subscription with a 43-char token link", async () => {
    const h = createHarness();
    const response = await route(
      apiRequest("/api/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "default" }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as { subscription: { link: string } };
    expect(body.subscription.link).toMatch(
      /^https:\/\/worker\.example\.com\/sub\/[A-Za-z0-9_-]{43}$/
    );
  });

  it("接受显式空绑定：sourceMode=explicit 不再被当成「全部启用源」", async () => {
    const h = createHarness();
    const created = await route(
      apiRequest("/api/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "empty", sourceMode: "explicit", sourceIds: [] }),
      }),
      h.env,
      h.deps
    );
    expect(created.status).toBe(201);
    const { subscription } = (await created.json()) as {
      subscription: { id: string; sourceIds: string[]; sourceMode: string };
    };
    expect(subscription.sourceMode).toBe("explicit");
    expect(subscription.sourceIds).toEqual([]);

    const patched = await route(
      apiRequest(`/api/subscriptions/${subscription.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sourceMode: "all" }),
      }),
      h.env,
      h.deps
    );
    expect(patched.status).toBe(200);
    const { subscription: after } = (await patched.json()) as {
      subscription: { sourceIds: string[]; sourceMode: string };
    };
    expect(after.sourceMode).toBe("all");
    expect(after.sourceIds).toEqual([]);
  });

  it("拒绝非法的 sourceMode", async () => {
    const h = createHarness();
    const response = await route(
      apiRequest("/api/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "bad", sourceMode: "some" }),
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("returns the newly created subscription when several exist", async () => {
    const h = createHarness();
    const first = await route(
      apiRequest("/api/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "first" }),
      }),
      h.env,
      h.deps
    );
    const firstBody = (await first.json()) as { subscription: { id: string; link: string } };
    const second = await route(
      apiRequest("/api/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "second" }),
      }),
      h.env,
      h.deps
    );
    const secondBody = (await second.json()) as { subscription: { id: string; link: string } };
    expect(secondBody.subscription.id).not.toBe(firstBody.subscription.id);
    expect(secondBody.subscription.link).not.toBe(firstBody.subscription.link);
    // 返回的 link 必须能在 /sub 上解析到该订阅
    const served = await route(
      new Request(secondBody.subscription.link),
      h.env,
      h.deps
    );
    expect(served.status).not.toBe(404);
  });

  it("deletes a subscription with no-store on the 204 response", async () => {
    const h = createHarness();
    const created = await route(
      apiRequest("/api/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "default" }),
      }),
      h.env,
      h.deps
    );
    const { subscription } = (await created.json()) as { subscription: { id: string } };
    const deleted = await route(
      apiRequest(`/api/subscriptions/${subscription.id}`, { method: "DELETE" }),
      h.env,
      h.deps
    );
    expect(deleted.status).toBe(204);
    expect(deleted.headers.get("cache-control")).toBe("no-store");
  });

  it("rotates a subscription token", async () => {
    const h = createHarness();
    const created = await route(
      apiRequest("/api/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "default" }),
      }),
      h.env,
      h.deps
    );
    const { subscription } = (await created.json()) as { subscription: { id: string; link: string } };
    const rotated = await route(
      apiRequest(`/api/subscriptions/${subscription.id}/rotate`, { method: "POST" }),
      h.env,
      h.deps
    );
    expect(rotated.status).toBe(200);
    const body = (await rotated.json()) as { subscription: { link: string } };
    expect(body.subscription.link).not.toBe(subscription.link);
  });
});

describe("router /sub", () => {
  async function createManualSubscription(h: Harness) {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: SS }]);
    const { dto, token } = await h.store.createSubscription({ name: "myprofile", sourceIds: [] });
    return { dto, token };
  }

  it("returns 404 Not found for an unknown token", async () => {
    const h = createHarness();
    const response = await route(new Request("https://worker.example.com/sub/unknown"), h.env, h.deps);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Not found");
  });

  it("returns 404 with an empty body for HEAD", async () => {
    const h = createHarness();
    const response = await route(
      new Request("https://worker.example.com/sub/unknown", { method: "HEAD" }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
  });

  it("serves YAML with the documented headers", async () => {
    const h = createHarness();
    const { token } = await createManualSubscription(h);
    const response = await route(
      new Request(`https://worker.example.com/sub/${token}`),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/yaml");
    expect(response.headers.get("profile-update-interval")).toBe("12");
    // 改前是 no-store：那样客户端无法用 If-None-Match 省流量。
    // 现在是 private + no-cache：可存副本，但每次使用前回源校验（配合 ETag 走 304）。
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(response.headers.get("etag")).toMatch(/^"[0-9a-f]{16}-\d+-\d+"$/);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    expect(response.headers.get("content-disposition")).toContain("myprofile");
    expect(response.headers.get("profile-web-page-url")).toBeNull();
    expect(response.headers.get("plan-name")).toBeNull();
    const parsed = yaml.load(await response.text()) as { proxies: unknown[] };
    expect(parsed.proxies).toHaveLength(1);
  });


  it("returns 304 with no body when If-None-Match matches the ETag", async () => {
    const h = createHarness();
    const { token } = await createManualSubscription(h);
    const first = await route(new Request(`https://worker.example.com/sub/${token}`), h.env, h.deps);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    const second = await route(
      new Request(`https://worker.example.com/sub/${token}`, {
        headers: { "if-none-match": etag as string },
      }),
      h.env,
      h.deps
    );
    expect(second.status).toBe(304);
    expect(await second.text()).toBe("");
    // 304 仍要带上同样的 ETag，方便客户端继续复用
    expect(second.headers.get("etag")).toBe(etag);
  });

  it("returns a full body when If-None-Match does not match", async () => {
    const h = createHarness();
    const { token } = await createManualSubscription(h);
    const response = await route(
      new Request(`https://worker.example.com/sub/${token}`, {
        headers: { "if-none-match": '"stale-etag"' },
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("proxies:");
  });

  it("accepts a weak or wildcard If-None-Match", async () => {
    const h = createHarness();
    const { token } = await createManualSubscription(h);
    const first = await route(new Request(`https://worker.example.com/sub/${token}`), h.env, h.deps);
    const etag = first.headers.get("etag") as string;

    for (const header of [`W/${etag}`, `"nope", ${etag}`, "*"]) {
      const response = await route(
        new Request(`https://worker.example.com/sub/${token}`, { headers: { "if-none-match": header } }),
        h.env,
        h.deps
      );
      expect(response.status).toBe(304);
    }
  });

  it("changes the ETag when the config changes", async () => {
    const h = createHarness();
    const { token } = await createManualSubscription(h);
    const sub = (await h.store.findSubscriptionByToken(token))!;
    const first = await route(new Request(`https://worker.example.com/sub/${token}`), h.env, h.deps);
    const firstEtag = first.headers.get("etag") as string;

    await h.store.saveSubscriptionConfig(sub.id, { mixedPort: 45678 }, "");
    const second = await route(
      new Request(`https://worker.example.com/sub/${token}`, { headers: { "if-none-match": firstEtag } }),
      h.env,
      h.deps
    );
    expect(second.status).toBe(200);
    expect(second.headers.get("etag")).not.toBe(firstEtag);
  });
  /**
   * 回归：源节点内容更新后（节点数与 YAML 长度都没变），客户端带旧 ETag 重新拉取时
   * 必须拿到 200 + 新节点。旧实现只按「configHash + 节点数 + YAML 长度」算 ETag，
   * 这里会错误地返回 304，让客户端一直沿用旧配置（用户侧表现为「要重新绑定源才更新」）。
   */
  it("源节点内容变化后同一 ETag 不再命中 304", async () => {
    const h = createHarness();
    const upstreamText = (host: string) =>
      Buffer.from(
        [
          `ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@${host}:8388#NodeA`,
          `ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@${host}:8389#NodeB`,
        ].join("\n")
      ).toString("base64");
    const mockUpstream = (host: string) =>
      (async (url: string) => ({
        status: 200,
        headers: {},
        text: upstreamText(host),
        finalUrl: url,
      })) as unknown as PipelineDeps["fetchText"];

    h.deps.pipeline.fetchText = mockUpstream("a1.example.com");
    await h.store.saveSources([{ name: "up", kind: "remote", url: "https://up.example.com/sub" }]);
    const { token } = await h.store.createSubscription({ name: "up-sub", sourceIds: [] });

    const first = await route(new Request(`https://worker.example.com/sub/${token}`), h.env, h.deps);
    expect(first.status).toBe(200);
    const firstEtag = first.headers.get("etag") as string;
    const firstBody = await first.text();
    expect(firstBody).toContain("a1.example.com");

    // 上游换内容：节点数与 YAML 字节长度都不变，只有节点内容不同
    h.deps.pipeline.fetchText = mockUpstream("b1.example.com");
    const refreshed = await refreshAll(h.deps.pipeline, { trigger: "manual" });
    expect("status" in refreshed).toBe(true);

    const second = await route(
      new Request(`https://worker.example.com/sub/${token}`, {
        headers: { "if-none-match": firstEtag },
      }),
      h.env,
      h.deps
    );
    expect(second.status).toBe(200);
    const secondBody = await second.text();
    expect(secondBody).toContain("b1.example.com");
    // 前提守护：长度相同，旧实现正因如此给出同一个 ETag 并回 304
    expect(secondBody.length).toBe(firstBody.length);
    expect(second.headers.get("etag")).not.toBe(firstEtag);
  });
  it("emits subscription-userinfo only when every remote source provides the fields", async () => {
    const h = createHarness();
    const SS_LINK = "ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@example.com:8388#NodeA";
    h.deps.pipeline.fetchText = (async (url: string) => {
      if (url === "https://a.example.com/sub") {
        return {
          status: 200,
          headers: { "subscription-userinfo": "upload=1; download=2; total=3; expire=1900000000" },
          text: Buffer.from(SS_LINK).toString("base64"),
          finalUrl: url,
        };
      }
      return {
        status: 200,
        headers: { "subscription-userinfo": "upload=10; download=20; total=30; expire=1800000000" },
        text: Buffer.from(SS_LINK).toString("base64"),
        finalUrl: url,
      };
    }) as unknown as PipelineDeps["fetchText"];

    const sources = await h.store.saveSources([
      { name: "a", kind: "remote", url: "https://a.example.com/sub" },
      { name: "b", kind: "remote", url: "https://b.example.com/sub" },
    ]);
    const { token } = await h.store.createSubscription({ name: "agg", sourceIds: [] });
    const response = await route(new Request(`https://worker.example.com/sub/${token}`), h.env, h.deps);
    expect(response.status).toBe(200);
    expect(response.headers.get("subscription-userinfo")).toBe(
      "upload=11; download=22; total=33; expire=1800000000"
    );

    // 只有一个源提供 userinfo 时不输出该头（用干净环境，避免旧快照干扰）
    const partial = createHarness();
    partial.deps.pipeline.fetchText = (async (url: string) => ({
      status: 200,
      headers: url.includes("/with-info")
        ? { "subscription-userinfo": "upload=1; download=2; total=3; expire=1900000000" }
        : {},
      text: Buffer.from(SS_LINK).toString("base64"),
      finalUrl: url,
    })) as unknown as PipelineDeps["fetchText"];
    await partial.store.saveSources([
      { name: "with-info", kind: "remote", url: "https://a.example.com/with-info" },
      { name: "no-info", kind: "remote", url: "https://b.example.com/no-info" },
    ]);
    const partialSub = await partial.store.createSubscription({ name: "partial", sourceIds: [] });
    const second = await route(
      new Request(`https://worker.example.com/sub/${partialSub.token}`),
      partial.env,
      partial.deps
    );
    expect(second.status).toBe(200);
    expect(second.headers.get("subscription-userinfo")).toBeNull();
  });

  it("returns 409 REFRESH_IN_PROGRESS when a refresh is already running", async () => {
    const h = createHarness();
    await h.store.acquireLock("someone-else");
    const response = await route(apiRequest("/api/refresh", { method: "POST" }), h.env, h.deps);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "REFRESH_IN_PROGRESS" });
  });

  it("returns plain-text Internal error when generation throws without cache", async () => {
    const h = createHarness();
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: SS }]);
    const { dto, token } = await h.store.createSubscription({ name: "broken", sourceIds: [] });
    await h.store.putSubscriptionConfig(dto.id, { mixedPort: 1234, dnsYaml: "proxies: []" });
    const response = await route(
      new Request(`https://worker.example.com/sub/${token}`),
      h.env,
      h.deps
    );
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toBe("Internal error");
  });

  it("returns 503 with Retry-After when no nodes are available", async () => {
    const h = createHarness();
    await h.store.saveSources([{ name: "bad", kind: "manual", manualText: SS }]);
    const { token } = await h.store.createSubscription({ name: "empty", sourceIds: [] });
    // 手动源可解析，改为清空节点来源：直接删除源但保留订阅
    await h.store.saveSources([]);
    const response = await route(
      new Request(`https://worker.example.com/sub/${token}`),
      h.env,
      h.deps
    );
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("No nodes available");
    expect(response.headers.get("Retry-After")).toBe("600");
  });

  it("supports HEAD on an existing subscription", async () => {
    const h = createHarness();
    const { token } = await createManualSubscription(h);
    const response = await route(
      new Request(`https://worker.example.com/sub/${token}`, { method: "HEAD" }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
  });
});

describe("router short links", () => {
  async function createSubscription(h: Harness) {
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: SS }]);
    const { dto, token } = await h.store.createSubscription({ name: "myprofile", sourceIds: [] });
    return { dto, token };
  }

  async function createShortLink(h: Harness, id: string): Promise<string> {
    const response = await route(
      apiRequest(`/api/subscriptions/${id}/short-link`, { method: "POST" }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    const { subscription } = (await response.json()) as { subscription: { shortLink: string } };
    return subscription.shortLink;
  }

  function shortCodeOf(shortLink: string): string {
    return shortLink.split("/s/").pop() as string;
  }

  it("creates a short link, is idempotent, and exposes it in /api/state", async () => {
    const h = createHarness();
    const { dto } = await createSubscription(h);

    const shortLink = await createShortLink(h, dto.id);
    // 短码是 16 字符（96 bit）；存量 8 字符短码仍可解析，见 SHORT_CODE_PATTERN
    expect(shortLink).toMatch(/^https:\/\/worker\.example\.com\/s\/[A-Za-z0-9_-]{16}$/);
    // 幂等：重复生成返回同一个短码
    await expect(createShortLink(h, dto.id)).resolves.toBe(shortLink);

    const state = await route(apiRequest("/api/state"), h.env, h.deps);
    const body = (await state.json()) as { subscriptions: Array<{ shortLink?: string }> };
    expect(body.subscriptions[0]?.shortLink).toBe(shortLink);
  });

  it("serves the same YAML, ETag and headers as /sub/<token>", async () => {
    const h = createHarness();
    const { dto, token } = await createSubscription(h);
    const code = shortCodeOf(await createShortLink(h, dto.id));

    const viaToken = await route(
      new Request(`https://worker.example.com/sub/${token}`),
      h.env,
      h.deps
    );
    const viaShort = await route(
      new Request(`https://worker.example.com/s/${code}`),
      h.env,
      h.deps
    );

    expect(viaShort.status).toBe(200);
    expect(viaShort.headers.get("content-type")).toContain("text/yaml");
    expect(viaShort.headers.get("cache-control")).toBe("private, no-cache");
    expect(viaShort.headers.get("x-robots-tag")).toBe("noindex");
    expect(viaShort.headers.get("content-disposition")).toContain("myprofile");
    // 两条链接指向同一份缓存，ETag 必须一致，客户端才拿得到 304
    expect(viaShort.headers.get("etag")).toBe(viaToken.headers.get("etag"));

    const parsed = yaml.load(await viaShort.text()) as { proxies: unknown[] };
    expect(parsed.proxies).toHaveLength(1);
  });

  it("returns 304 for a matching If-None-Match and an empty body for HEAD", async () => {
    const h = createHarness();
    const { dto } = await createSubscription(h);
    const code = shortCodeOf(await createShortLink(h, dto.id));

    const first = await route(new Request(`https://worker.example.com/s/${code}`), h.env, h.deps);
    const etag = first.headers.get("etag") as string;
    const second = await route(
      new Request(`https://worker.example.com/s/${code}`, { headers: { "if-none-match": etag } }),
      h.env,
      h.deps
    );
    expect(second.status).toBe(304);
    expect(await second.text()).toBe("");

    const head = await route(
      new Request(`https://worker.example.com/s/${code}`, { method: "HEAD" }),
      h.env,
      h.deps
    );
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("returns 404 Not found for unknown or malformed codes", async () => {
    const h = createHarness();
    // 长度不足、长度超限与含非法字符：都必须在查 KV 之前被拒
    for (const bad of ["short", "abcdefghi", "abc.def1"]) {
      const response = await route(
        new Request(`https://worker.example.com/s/${bad}`),
        h.env,
        h.deps
      );
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("Not found");
    }
  });

  it("stops serving the short link after revoking but keeps /sub/<token> alive", async () => {
    const h = createHarness();
    const { dto, token } = await createSubscription(h);
    const code = shortCodeOf(await createShortLink(h, dto.id));

    const revoked = await route(
      apiRequest(`/api/subscriptions/${dto.id}/short-link`, { method: "DELETE" }),
      h.env,
      h.deps
    );
    expect(revoked.status).toBe(200);
    const body = (await revoked.json()) as { subscription: { shortLink?: string } };
    expect(body.subscription.shortLink).toBeUndefined();

    const gone = await route(new Request(`https://worker.example.com/s/${code}`), h.env, h.deps);
    expect(gone.status).toBe(404);

    const stillWorks = await route(
      new Request(`https://worker.example.com/sub/${token}`),
      h.env,
      h.deps
    );
    expect(stillWorks.status).toBe(200);
  });

  it("rotates the short link and stops serving the old code", async () => {
    const h = createHarness();
    const { dto, token } = await createSubscription(h);
    const oldCode = shortCodeOf(await createShortLink(h, dto.id));

    const rotated = await route(
      apiRequest(`/api/subscriptions/${dto.id}/short-link/rotate`, { method: "POST" }),
      h.env,
      h.deps
    );
    expect(rotated.status).toBe(200);
    const body = (await rotated.json()) as { subscription: { shortLink?: string } };
    const newCode = shortCodeOf(body.subscription.shortLink as string);
    expect(newCode).not.toBe(oldCode);
    expect(body.subscription.shortLink).toMatch(
      /^https:\/\/worker\.example\.com\/s\/[A-Za-z0-9_-]{16}$/
    );

    // 旧码立即失效，新码照常输出，token 链接全程不变
    const oldGone = await route(
      new Request(`https://worker.example.com/s/${oldCode}`),
      h.env,
      h.deps
    );
    expect(oldGone.status).toBe(404);

    const newWorks = await route(
      new Request(`https://worker.example.com/s/${newCode}`),
      h.env,
      h.deps
    );
    expect(newWorks.status).toBe(200);

    const stillWorks = await route(
      new Request(`https://worker.example.com/sub/${token}`),
      h.env,
      h.deps
    );
    expect(stillWorks.status).toBe(200);
  });

  it("drops the short link when the token is rotated", async () => {
    const h = createHarness();
    const { dto } = await createSubscription(h);
    const code = shortCodeOf(await createShortLink(h, dto.id));

    const rotated = await route(
      apiRequest(`/api/subscriptions/${dto.id}/rotate`, { method: "POST" }),
      h.env,
      h.deps
    );
    expect(rotated.status).toBe(200);
    const body = (await rotated.json()) as { subscription: { shortLink?: string } };
    expect(body.subscription.shortLink).toBeUndefined();

    const gone = await route(new Request(`https://worker.example.com/s/${code}`), h.env, h.deps);
    expect(gone.status).toBe(404);
  });

  it("returns 404 JSON for an unknown subscription", async () => {
    const h = createHarness();
    for (const method of ["POST", "DELETE"]) {
      const response = await route(
        apiRequest("/api/subscriptions/missing/short-link", { method }),
        h.env,
        h.deps
      );
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
    }

    const rotated = await route(
      apiRequest("/api/subscriptions/missing/short-link/rotate", { method: "POST" }),
      h.env,
      h.deps
    );
    expect(rotated.status).toBe(404);
    expect(await rotated.json()).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("router fallthrough", () => {
  it("returns 404 JSON for an unknown /api route", async () => {
    const h = createHarness();
    const response = await route(apiRequest("/api/x"), h.env, h.deps);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("delegates non-api paths to static assets", async () => {
    const h = createHarness();
    const assetsFetch = vi.fn(async () => new Response("asset-body"));
    const env = { ...h.env, ASSETS: { fetch: assetsFetch } as unknown as Fetcher } as unknown as Env;
    const response = await route(new Request("https://worker.example.com/"), env, h.deps);
    expect(await response.text()).toBe("asset-body");
    expect(assetsFetch).toHaveBeenCalledTimes(1);
  });
});







const AGE_SECRET = new Uint8Array(32).fill(11);
const AGE_IDENTITY = bech32Encode("age-secret-key-", AGE_SECRET).toUpperCase();
const AGE_RECIPIENT = encodeAgeRecipient(x25519PublicKeyFromSecret(AGE_SECRET));

function envWithAge(h: Harness, overrides: Record<string, string> = {}): Env {
  return { ...h.env, AGE_RECIPIENT, ...overrides } as unknown as Env;
}

async function seedSubscription(h: Harness) {
  await h.store.saveSources([{ name: "m", kind: "manual", manualText: SS }]);
  return h.store.createSubscription({ name: "ageprofile", sourceIds: [] });
}

describe("router age encrypted output", () => {
  it("serves binary age ciphertext on /age/<ageToken> without query params and blocks plaintext params", async () => {
    const h = createHarness();
    const { token, ageToken } = await seedSubscription(h);
    expect(ageToken).not.toBe(token);

    const plain = await route(new Request(`https://worker.example.com/sub/${token}`), h.env, h.deps);
    const plainText = await plain.text();

    const response = await route(
      new Request(`https://worker.example.com/age/${ageToken}`),
      envWithAge(h),
      h.deps
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("content-disposition")).toContain(".yaml.age");
    // 密文每次都不同，因此不发 ETag、也不允许缓存
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("etag")).toBeNull();
    expect(response.headers.get("x-robots-tag")).toBe("noindex");

    const decrypted = await decryptAgeFile(new Uint8Array(await response.arrayBuffer()), [
      AGE_IDENTITY,
    ]);
    expect(new TextDecoder().decode(decrypted)).toBe(plainText);

    // 尝试在 /age/ 链接后拼 ?format=yaml 或 ?format=b64 也绝不出明文
    for (const suffix of ["?format=yaml", "?format=b64", "?target=clash"]) {
      const attempt = await route(
        new Request(`https://worker.example.com/age/${ageToken}${suffix}`),
        envWithAge(h),
        h.deps
      );
      expect(attempt.status).toBe(200);
      expect(attempt.headers.get("content-type")).toBe("application/octet-stream");
    }

    // 两个凭据互不串用
    const wrongSub = await route(
      new Request(`https://worker.example.com/sub/${ageToken}`),
      envWithAge(h),
      h.deps
    );
    expect(wrongSub.status).toBe(404);
    const wrongAge = await route(
      new Request(`https://worker.example.com/age/${token}`),
      envWithAge(h),
      h.deps
    );
    expect(wrongAge.status).toBe(404);
  });

  it("serves armored ciphertext for ?format=armor and ?format=age-armor on /age/<ageToken>", async () => {
    const h = createHarness();
    const { ageToken } = await seedSubscription(h);

    for (const format of ["armor", "age-armor"]) {
      const response = await route(
        new Request(`https://worker.example.com/age/${ageToken}?format=${format}`),
        envWithAge(h),
        h.deps
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/plain");
      const text = await response.text();
      expect(text.startsWith("-----BEGIN AGE ENCRYPTED FILE-----")).toBe(true);
      const decrypted = await decryptAgeFile(dearmorAge(text), [AGE_IDENTITY]);
      expect(new TextDecoder().decode(decrypted)).toContain("proxies:");
    }
  });

  it("keeps /sub/<token> plain even if ?format=age is passed", async () => {
    const h = createHarness();
    const { token } = await seedSubscription(h);
    const response = await route(
      new Request(`https://worker.example.com/sub/${token}?format=age`),
      envWithAge(h),
      h.deps
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/yaml");
    expect(response.headers.get("etag")).toMatch(/^"[0-9a-f]{16}-\d+-\d+"$/);
  });

  it("returns 503 when AGE_RECIPIENT is missing or invalid", async () => {
    const h = createHarness();
    const { ageToken } = await seedSubscription(h);

    const missing = await route(
      new Request(`https://worker.example.com/age/${ageToken}`),
      h.env,
      h.deps
    );
    expect(missing.status).toBe(503);
    expect(await missing.text()).toBe("Age recipient not configured");

    const invalid = await route(
      new Request(`https://worker.example.com/age/${ageToken}`),
      envWithAge(h, { AGE_RECIPIENT: "age1broken" }),
      h.deps
    );
    expect(invalid.status).toBe(503);
    expect(await invalid.text()).toBe("Age recipient invalid");
  });

  it("serves binary and armored ciphertext for age1pq1 post-quantum recipients", async () => {
    const h = createHarness();
    const { token, ageToken } = await seedSubscription(h);
    const { encodeAgePqRecipient } = await import("@subboost/server-core/crypto/bech32");
    const { xwingKeyPairFromSeed } = await import("@subboost/server-core/crypto/xwing");
    const pqSeed = new Uint8Array(32).fill(13);
    const pqIdentity = bech32Encode("age-secret-key-pq-", pqSeed).toUpperCase();
    const pqRecipient = encodeAgePqRecipient(xwingKeyPairFromSeed(pqSeed).publicKey);

    const plainText = await (
      await route(new Request(`https://worker.example.com/sub/${token}`), h.env, h.deps)
    ).text();

    const binaryResponse = await route(
      new Request(`https://worker.example.com/age/${ageToken}`),
      envWithAge(h, { AGE_RECIPIENT: pqRecipient }),
      h.deps
    );
    expect(binaryResponse.status).toBe(200);
    const decryptedBinary = await decryptAgeFile(
      new Uint8Array(await binaryResponse.arrayBuffer()),
      [pqIdentity]
    );
    expect(new TextDecoder().decode(decryptedBinary)).toBe(plainText);

    const armorResponse = await route(
      new Request(`https://worker.example.com/age/${ageToken}?format=armor`),
      envWithAge(h, { AGE_RECIPIENT: pqRecipient }),
      h.deps
    );
    expect(armorResponse.status).toBe(200);
    const decryptedArmor = await decryptAgeFile(dearmorAge(await armorResponse.text()), [pqIdentity]);
    expect(new TextDecoder().decode(decryptedArmor)).toBe(plainText);
  });

  it("exposes age capabilities on /api/state", async () => {
    const h = createHarness();
    const response = await route(apiRequest("/api/state"), envWithAge(h), h.deps);
    const body = (await response.json()) as { capabilities: { age: unknown } };
    expect(body.capabilities.age).toEqual({
      enabled: true,
      only: false,
      recipients: [AGE_RECIPIENT],
      misconfigured: false,
    });
  });
});

describe("router share-link (b64) output", () => {
  it("serves Base64 share links that decode to one node per line", async () => {
    const h = createHarness();
    const { token } = await seedSubscription(h);

    const response = await route(
      new Request(`https://worker.example.com/sub/${token}?format=b64`),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain;charset=utf-8");
    expect(response.headers.get("content-disposition")).toContain(".txt");
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");

    const lines = atob(await response.text()).split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0].startsWith("ss://")).toBe(true);
    // 与 YAML 同一批节点：链接里必须还是那台服务器
    expect(lines[0]).toContain("@example.com:8388");
  });

  it("短链同样支持 ?format=b64", async () => {
    const h = createHarness();
    const { dto } = await seedSubscription(h);
    const withShort = await h.store.createShortLink(dto.id, "https://worker.example.com");
    const code = withShort?.shortLink?.split("/s/")[1] as string;

    const response = await route(
      new Request(`https://worker.example.com/s/${code}?format=b64`),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    expect(atob(await response.text())).toContain("ss://");
  });

  it("没有可序列化的节点时回 503，而不是让客户端导入空订阅", async () => {
    const h = createHarness();
    // 没有任何源：生成出来的只是占位节点，分享链接表达不了
    const { token } = await h.store.createSubscription({ name: "emptyprofile", sourceIds: [] });
    const response = await route(
      new Request(`https://worker.example.com/sub/${token}?format=b64`),
      h.env,
      h.deps
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("600");
  });

  it("未知 format 回落到 YAML", async () => {
    const h = createHarness();
    const { token } = await seedSubscription(h);
    const response = await route(
      new Request(`https://worker.example.com/sub/${token}?format=base64`),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/yaml");
  });

  it("serves v2rayN inner links that keep hop-interval and bandwidth", async () => {
    const h = createHarness();
    await h.store.saveSources([
      {
        name: "m",
        kind: "manual",
        manualText:
          "hysteria2://demo-password@192.0.2.53:8443?sni=hy2.example.com&mport=50000-51000&hop-interval=30&up=50&down=200#HY2",
      },
    ]);
    const { token } = await h.store.createSubscription({ name: "innerprofile", sourceIds: [] });

    const response = await route(
      new Request(`https://worker.example.com/sub/${token}?format=v2rayn`),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain;charset=utf-8");
    expect(response.headers.get("content-disposition")).toContain(".txt");

    const lines = atob(await response.text()).split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0].startsWith("v2rayn://hysteria2/")).toBe(true);

    // v2rayN 的 Hysteria2Fmt 不读 up/down/hop-interval，只有内部格式能把它们带进客户端
    const payload = lines[0].slice("v2rayn://hysteria2/".length);
    const json = JSON.parse(
      Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")
    ) as Record<string, unknown>;
    expect(json).toMatchObject({
      ConfigType: 7,
      ConfigVersion: 4,
      Address: "192.0.2.53",
      Port: 8443,
      Password: "demo-password",
      Sni: "hy2.example.com",
      ProtoExtraObj: { Ports: "50000-51000", HopInterval: "30", UpMbps: 50, DownMbps: 200 },
    });
  });

  it("socks5 与 http 代理节点不再被分享链接格式丢掉（b64 与 v2rayn 都要有）", async () => {
    const h = createHarness();
    await h.store.saveSources([
      {
        name: "m",
        kind: "manual",
        manualText: [
          `socks://Og@192.0.2.95:6666#${encodeURIComponent("演示 SOCKS")}`,
          `http://demo-user:demo-socks-secret@192.0.2.96:8080#${encodeURIComponent("演示 HTTP")}`,
        ].join("\n"),
      },
    ]);
    const { token } = await h.store.createSubscription({ name: "socksprofile", sourceIds: [] });

    for (const format of ["b64", "v2rayn"] as const) {
      const response = await route(
        new Request(`https://worker.example.com/sub/${token}?format=${format}`),
        h.env,
        h.deps
      );
      expect(response.status).toBe(200);
      const lines = atob(await response.text()).split("\n");
      // 顺序与源一致：socks 在前、http 在后，两条都不许丢
      expect(lines).toHaveLength(2);
      expect(lines[0].startsWith("socks://")).toBe(true);
      expect(lines[0]).toContain("@192.0.2.95:6666#");
      expect(lines[1].startsWith("http://")).toBe(true);
      expect(lines[1]).toContain("demo-user:demo-socks-secret@192.0.2.96:8080");
    }
  });

  it("分享链接的行顺序跟 config.nodeOrder 一致，不按协议分组", async () => {
    const h = createHarness();
    const ssLine = "ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@192.0.2.10:8388#SS-A";
    const hy2Line = "hysteria2://demo-password@192.0.2.53:8443?sni=hy2.example.com#HY2-B";
    await h.store.saveSources([
      { name: "m", kind: "manual", manualText: `${ssLine}\n${hy2Line}` },
    ]);

    const ssKey = nodeRenameKey(parseNodeLink(ssLine) as never);
    const hy2Key = nodeRenameKey(parseNodeLink(hy2Line) as never);
    expect(ssKey).not.toBe(hy2Key);
    const { token } = await h.store.createSubscription({
      name: "orderprofile",
      sourceIds: [],
      config: { nodeOrder: [hy2Key, ssKey] },
    });

    for (const format of ["b64", "v2rayn"] as const) {
      const response = await route(
        new Request(`https://worker.example.com/sub/${token}?format=${format}`),
        h.env,
        h.deps
      );
      expect(response.status).toBe(200);
      const lines = atob(await response.text()).split("\n");
      expect(lines).toHaveLength(2);
      // 面板把 hy2 排到前面：输出必须跟着排序走，而不是按协议聚类
      expect(lines[0]).toContain("hysteria2");
      expect(lines[1].startsWith("ss://")).toBe(true);
    }
  });
});

describe("router one-click import", () => {
  it("redirects to the client deep link and drops the target parameter", async () => {
    const h = createHarness();
    const { token } = await seedSubscription(h);
    const response = await route(
      new Request(`https://worker.example.com/sub/${token}?target=clash`),
      h.env,
      h.deps
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      `clash://install-config?url=${encodeURIComponent(
        `https://worker.example.com/sub/${token}`
      )}`
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    expect(await response.text()).toBe("");
  });

  it("works through the short link form", async () => {
    const h = createHarness();
    const { dto } = await seedSubscription(h);
    const withShort = await h.store.createShortLink(dto.id, "https://worker.example.com");
    const code = withShort?.shortLink?.split("/s/")[1] as string;

    const response = await route(
      new Request(`https://worker.example.com/s/${code}?target=singbox`),
      h.env,
      h.deps
    );
    expect(response.status).toBe(302);
    const location = response.headers.get("location") ?? "";
    expect(location.startsWith("sing-box://import-remote-profile?url=")).toBe(true);
    expect(decodeURIComponent(location)).toContain(`https://worker.example.com/s/${code}`);
    expect(decodeURIComponent(location)).toContain("#ageprofile");
  });

  it("v2rayNG 深链指向 B64 输出（它不认 Clash YAML）", async () => {
    const h = createHarness();
    const { token } = await seedSubscription(h);
    const response = await route(
      new Request(`https://worker.example.com/sub/${token}?target=v2rayng`),
      h.env,
      h.deps
    );
    expect(response.status).toBe(302);
    const location = response.headers.get("location") ?? "";
    expect(location.startsWith("v2rayng://install-sub?url=")).toBe(true);
    const target = decodeURIComponent(
      location.slice("v2rayng://install-sub?url=".length).split("#")[0]
    );
    // 指向 YAML 的话 v2rayNG 会「导入成功但节点列表为空」
    expect(target).toBe(`https://worker.example.com/sub/${token}?format=b64`);
  });
  it("浏览器请求给可点击的落地页，而不是跨 scheme 的 302（issue #60）", async () => {
    const h = createHarness();
    const { token } = await seedSubscription(h);
    const response = await route(
      new Request(`https://worker.example.com/sub/${token}?target=clash`, {
        headers: {
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,*/*;q=0.8",
        },
      }),
      h.env,
      h.deps
    );

    const plain = `https://worker.example.com/sub/${token}`;
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("content-type")).toBe("text/html;charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-robots-tag")).toBe("noindex");

    const html = await response.text();
    // 主按钮必须是客户端深链（用户手势），明文链接要自动去掉 target
    expect(html).toContain(
      `<a class="open" href="clash://install-config?url=${encodeURIComponent(plain)}"`
    );
    expect(html).toContain(`<code>${plain}</code>`);
    expect(html).not.toContain("target=");
    expect(html).toContain("ageprofile");
  });

  it("落地页对 HEAD 只回头部，不带 body", async () => {
    const h = createHarness();
    const { token } = await seedSubscription(h);
    const response = await route(
      new Request(`https://worker.example.com/sub/${token}?target=stash`, {
        method: "HEAD",
        headers: { accept: "text/html" },
      }),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html;charset=utf-8");
    expect(await response.text()).toBe("");
  });

  it("短链的落地页把短链本身交给客户端", async () => {
    const h = createHarness();
    const { dto } = await seedSubscription(h);
    const withShort = await h.store.createShortLink(dto.id, "https://worker.example.com");
    const code = withShort?.shortLink?.split("/s/")[1] as string;

    const response = await route(
      new Request(`https://worker.example.com/s/${code}?target=hiddify`, {
        headers: { accept: "text/html" },
      }),
      h.env,
      h.deps
    );
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain(
      `href="hiddify://import/${encodeURIComponent(`https://worker.example.com/s/${code}`)}#ageprofile"`
    );
    expect(html).toContain(`<code>https://worker.example.com/s/${code}</code>`);
  });

  it("falls back to the normal subscription output for an unknown target", async () => {
    const h = createHarness();
    const { token } = await seedSubscription(h);
    const response = await route(
      new Request(`https://worker.example.com/sub/${token}?target=clashx`),
      h.env,
      h.deps
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/yaml");
  });

  it("returns 404 for an unknown subscription without calling the app", async () => {
    const h = createHarness();
    const response = await route(
      new Request("https://worker.example.com/sub/unknown?target=clash"),
      h.env,
      h.deps
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).toBe("Not found");
  });
});

describe("router age-only mode", () => {
  it("blocks all non-AGE addresses (/sub and /s) and only allows /age/<ageToken>", async () => {
    const h = createHarness();
    const { dto, token, ageToken } = await seedSubscription(h);
    const withShort = await h.store.createShortLink(dto.id, "https://worker.example.com");
    const shortCode = (withShort?.shortLink as string).split("/s/")[1];
    const env = envWithAge(h, { AGE_ONLY: "1" });

    for (const forbiddenUrl of [
      `https://worker.example.com/sub/${token}`,
      `https://worker.example.com/sub/${token}?format=age`,
      `https://worker.example.com/sub/${token}?format=b64`,
      `https://worker.example.com/sub/${token}?target=clash`,
      `https://worker.example.com/s/${shortCode}`,
    ]) {
      const blocked = await route(new Request(forbiddenUrl), env, h.deps);
      expect(blocked.status).toBe(403);
      expect(await blocked.text()).toBe("Encrypted output only");
    }

    const encrypted = await route(
      new Request(`https://worker.example.com/age/${ageToken}`),
      env,
      h.deps
    );
    expect(encrypted.status).toBe(200);
  });

  it("does not lock the plain output when the recipient is misconfigured", async () => {
    const h = createHarness();
    const { token } = await seedSubscription(h);
    const env = { ...h.env, AGE_RECIPIENT: "age1broken", AGE_ONLY: "1" } as unknown as Env;
    const response = await route(
      new Request(`https://worker.example.com/sub/${token}`),
      env,
      h.deps
    );
    // 配置错误时不能把实例锁死：明文照常输出，加密通道报 503
    expect(response.status).toBe(200);
  });
});

describe("router 订阅入口限流与负缓存", () => {
  /** 内存版 Cache API：只实现负缓存用到的 match/put */
  function createMemoryNegativeCache() {
    const entries = new Map<string, string>();
    return {
      entries,
      match: async (key: string) => {
        const body = entries.get(key);
        return body === undefined ? undefined : new Response(body, { status: 200 });
      },
      put: async (key: string, response: Response) => {
        entries.set(key, await response.text());
      },
    };
  }

  it("未知 token 的第二次请求命中负缓存，不再读 KV", async () => {
    const h = createHarness();
    const deps = { ...h.deps, negativeCache: createMemoryNegativeCache() };

    const first = await route(new Request("https://worker.example.com/sub/unknown"), h.env, deps);
    expect(first.status).toBe(404);
    expect(await first.text()).toBe("Not found");

    const operationsAfterFirst = h.kv.operationCount;
    const second = await route(new Request("https://worker.example.com/sub/unknown"), h.env, deps);
    expect(second.status).toBe(404);
    expect(await second.text()).toBe("Not found");
    expect(h.kv.operationCount).toBe(operationsAfterFirst);
  });

  it("未知短码同样进负缓存，且不影响 404 语义", async () => {
    const h = createHarness();
    const deps = { ...h.deps, negativeCache: createMemoryNegativeCache() };

    const first = await route(new Request("https://worker.example.com/s/AAAAAAAA"), h.env, deps);
    expect(first.status).toBe(404);
    expect(await first.text()).toBe("Not found");

    const operationsAfterFirst = h.kv.operationCount;
    const second = await route(new Request("https://worker.example.com/s/AAAAAAAA"), h.env, deps);
    expect(second.status).toBe(404);
    expect(await second.text()).toBe("Not found");
    expect(h.kv.operationCount).toBe(operationsAfterFirst);
  });

  it("no-nodes 的 503 也进负缓存，Retry-After 保持 600", async () => {
    const h = createHarness();
    const deps = { ...h.deps, negativeCache: createMemoryNegativeCache() };
    const { token } = await h.store.createSubscription({ name: "empty", sourceIds: [] });

    const first = await route(new Request(`https://worker.example.com/sub/${token}`), h.env, deps);
    expect(first.status).toBe(503);
    expect(first.headers.get("retry-after")).toBe("600");

    const operationsAfterFirst = h.kv.operationCount;
    const second = await route(new Request(`https://worker.example.com/sub/${token}`), h.env, deps);
    expect(second.status).toBe(503);
    expect(await second.text()).toBe("No nodes available");
    expect(second.headers.get("retry-after")).toBe("600");
    expect(h.kv.operationCount).toBe(operationsAfterFirst);
  });

  it("成功响应不写负缓存：ETag 与 headers 语义不变", async () => {
    const h = createHarness();
    const deps = { ...h.deps, negativeCache: createMemoryNegativeCache() };
    await h.store.saveSources([{ name: "m", kind: "manual", manualText: SS }]);
    const { token } = await h.store.createSubscription({ name: "myprofile", sourceIds: [] });

    const first = await route(new Request(`https://worker.example.com/sub/${token}`), h.env, deps);
    const etag = first.headers.get("etag");
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    expect(first.headers.get("x-robots-tag")).toBe("noindex");

    const second = await route(
      new Request(`https://worker.example.com/sub/${token}`, { headers: { "if-none-match": etag as string } }),
      h.env,
      deps
    );
    expect(second.status).toBe(304);
    expect(second.headers.get("etag")).toBe(etag);
  });

  it("同一凭据连续请求超过阈值后返回 429，并带 retry-after", async () => {
    const h = createHarness();
    const deps = { ...h.deps, negativeCache: createMemoryNegativeCache() };
    const token = "flood-credential";

    for (let index = 0; index < SUBSCRIPTION_CREDENTIAL_POLICY.limit; index += 1) {
      const response = await route(new Request(`https://worker.example.com/sub/${token}`), h.env, deps);
      expect(response.status).toBe(404);
    }

    const blocked = await route(new Request(`https://worker.example.com/sub/${token}`), h.env, deps);
    expect(blocked.status).toBe(429);
    expect(await blocked.text()).toBe("Too many requests");
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  });
});

describe("single source & subscription refresh routes", () => {
  it("POST /api/sources/:id/refresh 单独刷新源并返回状态，未知源回 404，加锁回 409", async () => {
    const h = createHarness();
    const [source] = await h.store.saveSources([{ name: "手动源", kind: "manual", manualText: SS }]);

    const ok = await route(
      apiRequest(`/api/sources/${source.id}/refresh`, { method: "POST" }),
      h.env,
      h.deps
    );
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { status: { sources: Array<{ sourceId: string; ok: boolean; nodeCount?: number }> } };
    expect(body.status.sources).toEqual([{ sourceId: source.id, ok: true, nodeCount: 1 }]);

    const missing = await route(
      apiRequest("/api/sources/not-found/refresh", { method: "POST" }),
      h.env,
      h.deps
    );
    expect(missing.status).toBe(404);

    await h.store.acquireLock("busy");
    const locked = await route(
      apiRequest(`/api/sources/${source.id}/refresh`, { method: "POST" }),
      h.env,
      h.deps
    );
    expect(locked.status).toBe(409);
    expect(await locked.json()).toMatchObject({ code: "REFRESH_IN_PROGRESS" });
  });

  it("POST /api/subscriptions/:id/refresh 单独刷新订阅并返回状态，未知订阅回 404，加锁回 409", async () => {
    const h = createHarness();
    await h.store.saveSources([{ name: "手动源", kind: "manual", manualText: SS }]);
    const { dto } = await h.store.createSubscription({ name: "默认订阅", sourceIds: [] });

    await route(
      apiRequest(`/api/sources/${(await h.store.listSources())[0].id}/refresh`, { method: "POST" }),
      h.env,
      h.deps
    );

    const ok = await route(
      apiRequest(`/api/subscriptions/${dto.id}/refresh`, { method: "POST" }),
      h.env,
      h.deps
    );
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as {
      status: { subscriptions: Array<{ subscriptionId: string; ok: boolean; nodeCount?: number }> };
    };
    expect(body.status.subscriptions).toEqual([
      { subscriptionId: dto.id, ok: true, nodeCount: 1, filteredCount: 0 },
    ]);

    const missing = await route(
      apiRequest("/api/subscriptions/not-found/refresh", { method: "POST" }),
      h.env,
      h.deps
    );
    expect(missing.status).toBe(404);

    await h.store.acquireLock("busy");
    const locked = await route(
      apiRequest(`/api/subscriptions/${dto.id}/refresh`, { method: "POST" }),
      h.env,
      h.deps
    );
    expect(locked.status).toBe(409);
    expect(await locked.json()).toMatchObject({ code: "REFRESH_IN_PROGRESS" });
  });
});

describe("state refreshInProgress and optimistic concurrency", () => {
  it("GET /api/state 返回当前刷新锁状态 refreshInProgress", async () => {
    const h = createHarness();
    const idleRes = await route(apiRequest("/api/state"), h.env, h.deps);
    expect(idleRes.status).toBe(200);
    expect(await idleRes.json()).toMatchObject({ refreshInProgress: false });

    await h.store.acquireLock("worker-1");
    const busyRes = await route(apiRequest("/api/state"), h.env, h.deps);
    expect(busyRes.status).toBe(200);
    expect(await busyRes.json()).toMatchObject({ refreshInProgress: true });
  });

  it("PUT /api/sources 支持查询串与 body 里的 baseUpdatedAt 冲突检测", async () => {
    const h = createHarness();
    const [saved] = await h.store.saveSources([{ name: "a", kind: "manual", manualText: SS }]);

    const conflict = await route(
      apiRequest("/api/sources?baseUpdatedAt=2000-01-01T00:00:00.000Z", {
        method: "PUT",
        body: JSON.stringify({
          sources: [{ id: saved.id, name: "a", kind: "manual", manualText: SS }],
        }),
      }),
      h.env,
      h.deps
    );
    expect(conflict.status).toBe(409);

    const mismatch = await route(
      apiRequest("/api/sources?baseUpdatedAt=2000-01-01T00:00:00.000Z", {
        method: "PUT",
        body: JSON.stringify({
          baseUpdatedAt: saved.updatedAt,
          sources: [{ id: saved.id, name: "a", kind: "manual", manualText: SS }],
        }),
      }),
      h.env,
      h.deps
    );
    expect(mismatch.status).toBe(400);

    const ok = await route(
      apiRequest(`/api/sources?baseUpdatedAt=${encodeURIComponent(saved.updatedAt)}`, {
        method: "PUT",
        body: JSON.stringify({
          sources: [{ id: saved.id, name: "a2", kind: "manual", manualText: SS }],
        }),
      }),
      h.env,
      h.deps
    );
    expect(ok.status).toBe(200);
  });
});