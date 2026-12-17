import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildDefaultUserConfig } from "@subboost/core/config/defaults";
import {
  ageTokenIndexKey,
  cacheKey,
  createStore,
  shortCodeKey,
  snapshotKey,
  tokenIndexKey,
} from "./store";
import { MemoryKV } from "./test-utils/memory-kv";
import { KEY_SOURCES, TTL_CACHE, TTL_LOCK, TTL_SNAPSHOT, type SnapshotRecord } from "./types";

const ENCRYPTION_KEY = "unit-test-encryption-key-0123456789";

function createEnv(): { env: Env; kv: MemoryKV } {
  const kv = new MemoryKV();
  const env = { SUBBOOST_KV: kv as unknown as KVNamespace, ENCRYPTION_KEY } as unknown as Env;
  return { env, kv };
}

/** 测试节点：只用保留地址与占位凭据 */
function demoSnapshot(sourceId: string): SnapshotRecord {
  return {
    sourceId,
    nodes: [
      {
        name: "演示节点",
        type: "ss",
        server: "192.0.2.1",
        port: 8388,
        cipher: "aes-256-gcm",
        password: "<password>",
      },
    ],
    nodeCount: 1,
    fetchedAt: "2026-10-12T00:00:00.000Z",
    parseErrors: [],
  };
}

describe("createStore sources", () => {
  let kv: MemoryKV;
  let store: ReturnType<typeof createStore>;

  beforeEach(() => {
    const created = createEnv();
    kv = created.kv;
    store = createStore(created.env);
  });

  it("encrypts payload at rest and decrypts on read", async () => {
    const [saved] = await store.saveSources([
      { name: "remote", kind: "remote", url: "https://example.com/sub?token=abc" },
    ]);
    expect(saved.url).toBe("https://example.com/sub?token=abc");

    const raw = JSON.parse(kv.raw(KEY_SOURCES) as string) as Array<{ payloadEnc: string }>;
    expect(raw).toHaveLength(1);
    expect(raw[0].payloadEnc.startsWith("v2:")).toBe(true);
    expect(raw[0].payloadEnc).not.toContain("example.com");

    const listed = await store.listSources();
    expect(listed[0].url).toBe("https://example.com/sub?token=abc");
  });

  it("stores manual text encrypted and returns manualText", async () => {
    const [saved] = await store.saveSources([
      { name: "manual", kind: "manual", manualText: "ss://abc" },
    ]);
    expect(saved.manualText).toBe("ss://abc");
    expect(saved.url).toBeUndefined();
    const listed = await store.listSources();
    expect(listed[0].manualText).toBe("ss://abc");
  });

  it("deletes snapshots for removed sources and keeps snapshots of retained sources", async () => {
    const [first, second] = await store.saveSources([
      { name: "a", kind: "manual", manualText: "ss://a" },
      { name: "b", kind: "manual", manualText: "ss://b" },
    ]);
    for (const source of [first, second]) {
      await store.putSnapshot({
        sourceId: source.id,
        nodes: [],
        nodeCount: 0,
        fetchedAt: new Date().toISOString(),
        parseErrors: [],
      });
    }
    expect(kv.has(snapshotKey(first.id))).toBe(true);
    expect(kv.has(snapshotKey(second.id))).toBe(true);

    await store.saveSources([{ id: first.id, name: "a", kind: "manual", manualText: "ss://a" }]);
    const remaining = await store.listStoredSources();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe(first.id);
    // 被移除源的快照删除，保留源的快照仍在
    expect(kv.has(snapshotKey(second.id))).toBe(false);
    expect(kv.has(snapshotKey(first.id))).toBe(true);
  });

  it("keeps ids stable when inputs carry an id", async () => {
    const [first] = await store.saveSources([{ name: "a", kind: "manual", manualText: "ss://a" }]);
    const [updated] = await store.saveSources([
      { id: first.id, name: "a2", kind: "manual", manualText: "ss://a2" },
    ]);
    expect(updated.id).toBe(first.id);
    expect(updated.createdAt).toBe(first.createdAt);
  });

  it("reorders sources without changing ciphertext, timestamps, snapshot or subscription cache", async () => {
    const [first, second] = await store.saveSources([
      { name: "a", kind: "manual", manualText: "ss://a" },
      { name: "b", kind: "manual", manualText: "ss://b" },
    ]);
    const { dto } = await store.createSubscription({ name: "sample", sourceIds: [first.id] });
    await store.putCache({ subscriptionId: dto.id, yaml: "proxies: []", nodeCount: 0, generatedAt: first.createdAt, configHash: "test" });
    await store.putSnapshot({ sourceId: first.id, nodes: [], nodeCount: 0, fetchedAt: first.createdAt, parseErrors: [] });
    const original = JSON.parse(kv.raw(KEY_SOURCES) as string) as Array<{ id: string }>;
    expect((await store.reorderSources([second.id, first.id])).map((item) => item.id)).toEqual([second.id, first.id]);
    expect(JSON.parse(kv.raw(KEY_SOURCES) as string)).toEqual([...original].reverse());
    expect(kv.has(snapshotKey(first.id))).toBe(true);
    expect(await store.getCache(dto.id)).toMatchObject({ yaml: "proxies: []" });
    for (const ids of [[first.id], [first.id, first.id], [first.id, "missing"]]) {
      await expect(store.reorderSources(ids)).rejects.toMatchObject({ status: 409 });
    }
  });

  it("throws CONFIGURATION_ERROR when ENCRYPTION_KEY is missing", async () => {
    const kvOnly = new MemoryKV();
    const storeWithoutKey = createStore({ SUBBOOST_KV: kvOnly as unknown as KVNamespace } as unknown as Env);
    await expect(storeWithoutKey.listSources()).rejects.toMatchObject({
      status: 503,
      code: "CONFIGURATION_ERROR",
    });
  });
});

describe("createStore subscriptions", () => {
  let kv: MemoryKV;
  let store: ReturnType<typeof createStore>;

  beforeEach(() => {
    const created = createEnv();
    kv = created.kv;
    store = createStore(created.env);
  });

  it("creates a subscription with independent plain and age tokens", async () => {
    const { dto, token, ageToken } = await store.createSubscription({ name: "default", sourceIds: [] });
    expect(token).toHaveLength(43);
    expect(ageToken).toHaveLength(43);
    expect(ageToken).not.toBe(token);
    expect(dto.link).toBe(`/sub/${token}`);
    expect(dto.ageLink).toBe(`/age/${ageToken}`);

    const storedRaw = JSON.parse(kv.raw("meta:subs") as string) as Array<{
      tokenHash: string;
      tokenEnc: string;
      ageTokenHash: string;
      ageTokenEnc: string;
    }>;
    expect(storedRaw).toHaveLength(1);
    expect(storedRaw[0].tokenEnc.startsWith("v2:")).toBe(true);
    expect(storedRaw[0].ageTokenEnc.startsWith("v2:")).toBe(true);
    expect(kv.has(tokenIndexKey(storedRaw[0].tokenHash))).toBe(true);
    expect(kv.has(ageTokenIndexKey(storedRaw[0].ageTokenHash))).toBe(true);

    expect((await store.findSubscriptionByToken(token))?.id).toBe(dto.id);
    expect((await store.findSubscriptionByAgeToken(ageToken))?.id).toBe(dto.id);
    // 两种凭据互不串用
    expect(await store.findSubscriptionByAgeToken(token)).toBeNull();
    expect(await store.findSubscriptionByToken(ageToken)).toBeNull();
  });

  it("backfills independent age tokens for legacy subscriptions on list", async () => {
    const { dto, token } = await store.createSubscription({ name: "legacy", sourceIds: [] });
    const raw = JSON.parse(kv.raw("meta:subs") as string) as Array<Record<string, unknown>>;
    const oldAgeHash = raw[0].ageTokenHash as string;
    delete raw[0].ageTokenHash;
    delete raw[0].ageTokenEnc;
    await kv.put("meta:subs", JSON.stringify(raw));
    await kv.delete(ageTokenIndexKey(oldAgeHash));

    const listed = await store.listSubscriptions("https://worker.example.com");
    expect(listed[0].link).toBe(`https://worker.example.com/sub/${token}`);
    expect(listed[0].ageLink).toMatch(/^https:\/\/worker\.example\.com\/age\/[A-Za-z0-9_-]{43}$/);
    const migratedAgeToken = listed[0].ageLink.split("/age/")[1];
    expect(migratedAgeToken).not.toBe(token);
    expect((await store.findSubscriptionByAgeToken(migratedAgeToken))?.id).toBe(dto.id);
  });

  it("reorders subscriptions without rotating credentials or invalidating cache", async () => {
    const first = await store.createSubscription({ name: "a", sourceIds: [] });
    const second = await store.createSubscription({ name: "b", sourceIds: [] });
    await store.putCache({ subscriptionId: first.dto.id, yaml: "proxies: []", nodeCount: 0, generatedAt: first.dto.createdAt, configHash: "test" });
    const raw = JSON.parse(kv.raw("meta:subs") as string) as Array<{ id: string }>;
    expect((await store.reorderSubscriptions([second.dto.id, first.dto.id], "https://example.com")).map((item) => item.id))
      .toEqual([second.dto.id, first.dto.id]);
    expect(JSON.parse(kv.raw("meta:subs") as string)).toEqual([...raw].reverse());
    expect(await store.findSubscriptionByToken(first.token)).toMatchObject({ id: first.dto.id });
    expect(await store.getCache(first.dto.id)).toMatchObject({ yaml: "proxies: []" });
    await expect(store.reorderSubscriptions([first.dto.id, first.dto.id], "https://example.com"))
      .rejects.toMatchObject({ status: 409 });
  });

  it("rotates the token so old plain and age tokens stop resolving", async () => {
    const { dto, token, ageToken } = await store.createSubscription({ name: "default", sourceIds: [] });
    const rotated = await store.rotateSubscriptionToken(dto.id, "https://worker.example.com");
    expect(rotated).not.toBeNull();
    expect(rotated?.link.startsWith("https://worker.example.com/sub/")).toBe(true);
    expect(rotated?.ageLink.startsWith("https://worker.example.com/age/")).toBe(true);

    await expect(store.findSubscriptionByToken(token)).resolves.toBeNull();
    await expect(store.findSubscriptionByAgeToken(ageToken)).resolves.toBeNull();
    const newToken = rotated?.link.split("/sub/")[1] as string;
    const newAgeToken = rotated?.ageLink.split("/age/")[1] as string;
    await expect(store.findSubscriptionByToken(newToken)).resolves.toMatchObject({ id: dto.id });
    await expect(store.findSubscriptionByAgeToken(newAgeToken)).resolves.toMatchObject({ id: dto.id });
  });

  it("deletes subscription, token indexes and cache", async () => {
    const { dto, token, ageToken } = await store.createSubscription({ name: "default", sourceIds: [] });
    await store.putCache({
      subscriptionId: dto.id,
      yaml: "proxies: []",
      nodeCount: 0,
      generatedAt: new Date().toISOString(),
      configHash: "hash",
    });
    await expect(store.deleteSubscription(dto.id)).resolves.toBe(true);
    await expect(store.findSubscriptionByToken(token)).resolves.toBeNull();
    await expect(store.findSubscriptionByAgeToken(ageToken)).resolves.toBeNull();
    await expect(store.getCache(dto.id)).resolves.toBeNull();
  });

  it("creates an idempotent short link and indexes the code", async () => {
    const { dto } = await store.createSubscription({ name: "default", sourceIds: [] });
    const origin = "https://worker.example.com";

    const first = await store.createShortLink(dto.id, origin);
    expect(first?.shortLink).toMatch(/^https:\/\/worker\.example\.com\/s\/[A-Za-z0-9_-]{16}$/);
    const code = (first?.shortLink as string).split("/s/").pop() as string;
    expect(kv.raw(shortCodeKey(code))).toBe(dto.id);
    await expect(store.findSubscriptionByShortCode(code)).resolves.toMatchObject({ id: dto.id });

    // 幂等：重复生成返回同一个短码，也不会多出一条订阅记录
    const second = await store.createShortLink(dto.id, origin);
    expect(second?.shortLink).toBe(first?.shortLink);
    await expect(store.listStoredSubscriptions()).resolves.toHaveLength(1);
  });

  it("revokes the short link and drops its index", async () => {
    const { dto } = await store.createSubscription({ name: "default", sourceIds: [] });
    const origin = "https://worker.example.com";
    const created = await store.createShortLink(dto.id, origin);
    const code = (created?.shortLink as string).split("/s/").pop() as string;

    const revoked = await store.revokeShortLink(dto.id, origin);
    expect(revoked?.shortLink).toBeUndefined();
    expect(kv.has(shortCodeKey(code))).toBe(false);
    await expect(store.findSubscriptionByShortCode(code)).resolves.toBeNull();

    // 重复撤销与未知订阅
    await expect(store.revokeShortLink(dto.id, origin)).resolves.toMatchObject({ id: dto.id });
    await expect(store.createShortLink("missing", origin)).resolves.toBeNull();
    await expect(store.revokeShortLink("missing", origin)).resolves.toBeNull();
  });

  it("rotates the short link to a fresh code and drops the old index", async () => {
    const { dto } = await store.createSubscription({ name: "default", sourceIds: [] });
    const origin = "https://worker.example.com";
    const created = await store.createShortLink(dto.id, origin);
    const oldCode = (created?.shortLink as string).split("/s/").pop() as string;

    const rotated = await store.rotateShortLink(dto.id, origin);
    expect(rotated?.shortLink).toMatch(/^https:\/\/worker\.example\.com\/s\/[A-Za-z0-9_-]{16}$/);
    const newCode = (rotated?.shortLink as string).split("/s/").pop() as string;
    expect(newCode).not.toBe(oldCode);
    // 轮换只换分享入口：token 链接必须原样保留
    expect(rotated?.link).toBe(created?.link);

    expect(kv.has(shortCodeKey(oldCode))).toBe(false);
    await expect(store.findSubscriptionByShortCode(oldCode)).resolves.toBeNull();
    await expect(store.findSubscriptionByShortCode(newCode)).resolves.toMatchObject({ id: dto.id });
    await expect(store.listStoredSubscriptions()).resolves.toHaveLength(1);
  });

  it("creates a short link when rotating a subscription that has none", async () => {
    const { dto } = await store.createSubscription({ name: "default", sourceIds: [] });
    const rotated = await store.rotateShortLink(dto.id, "https://worker.example.com");
    expect(rotated?.shortLink).toMatch(/^https:\/\/worker\.example\.com\/s\/[A-Za-z0-9_-]{16}$/);
    const code = (rotated?.shortLink as string).split("/s/").pop() as string;
    await expect(store.findSubscriptionByShortCode(code)).resolves.toMatchObject({ id: dto.id });
  });

  it("returns null when rotating the short link of an unknown subscription", async () => {
    await expect(store.rotateShortLink("missing", "https://worker.example.com")).resolves.toBeNull();
  });

  it("drops the short link when rotating the token", async () => {
    const { dto } = await store.createSubscription({ name: "default", sourceIds: [] });
    const created = await store.createShortLink(dto.id, "https://worker.example.com");
    const code = (created?.shortLink as string).split("/s/").pop() as string;

    const rotated = await store.rotateSubscriptionToken(dto.id, "https://worker.example.com");
    expect(rotated?.shortLink).toBeUndefined();
    await expect(store.findSubscriptionByShortCode(code)).resolves.toBeNull();
    expect(kv.has(shortCodeKey(code))).toBe(false);
  });

  it("drops the short link when deleting the subscription", async () => {
    const { dto } = await store.createSubscription({ name: "default", sourceIds: [] });
    const created = await store.createShortLink(dto.id, "https://worker.example.com");
    const code = (created?.shortLink as string).split("/s/").pop() as string;

    await expect(store.deleteSubscription(dto.id)).resolves.toBe(true);
    expect(kv.has(shortCodeKey(code))).toBe(false);
    await expect(store.findSubscriptionByShortCode(code)).resolves.toBeNull();
  });

  it("rejects malformed short codes without a KV read", async () => {
    const before = kv.operationCount;
    await expect(store.findSubscriptionByShortCode("../../etc/passwd")).resolves.toBeNull();
    await expect(store.findSubscriptionByShortCode("short")).resolves.toBeNull();
    expect(kv.operationCount).toBe(before);
  });

  it("still resolves short codes issued before the upgrade (8 characters)", async () => {
    const { dto } = await store.createSubscription({ name: "default", sourceIds: [] });
    // 模拟存量记录：升级前签发的短码是 8 字符
    const legacyCode = "LegacyCd";
    const raw = JSON.parse(kv.raw("meta:subs") as string) as Array<Record<string, unknown>>;
    raw[0].shortCode = legacyCode;
    await kv.put("meta:subs", JSON.stringify(raw));
    await kv.put(shortCodeKey(legacyCode), dto.id);

    await expect(store.findSubscriptionByShortCode(legacyCode)).resolves.toMatchObject({ id: dto.id });
    // 从未签发过的中间长度不接受，免得把任意路径段当成短码去读 KV
    await expect(store.findSubscriptionByShortCode("LegacyCdE")).resolves.toBeNull();
  });

});

describe("createStore 快照与缓存的静态加密", () => {
  let kv: MemoryKV;
  let store: ReturnType<typeof createStore>;

  beforeEach(() => {
    const created = createEnv();
    kv = created.kv;
    store = createStore(created.env);
  });

  it("encrypts snapshots at rest and returns the same record on read", async () => {
    const record = demoSnapshot("s1");
    await store.putSnapshot(record);

    const raw = kv.raw(snapshotKey("s1")) as string;
    expect(raw.startsWith("v2:")).toBe(true);
    // 与源 payload 同一威胁模型：KV 里不得留明文 server / 密码
    expect(raw).not.toContain("192.0.2.1");
    expect(raw).not.toContain("<password>");

    await expect(store.getSnapshot("s1")).resolves.toEqual(record);
  });

  it("encrypts the subscription cache at rest", async () => {
    const record = {
      subscriptionId: "sub1",
      yaml: "proxies:\n  - name: 演示节点\n    server: 192.0.2.1\n    port: 8388\n    password: <password>\n",
      nodeCount: 1,
      generatedAt: "2026-10-12T00:00:00.000Z",
      configHash: "h",
    };
    await store.putCache(record);

    const raw = kv.raw(cacheKey("sub1")) as string;
    expect(raw.startsWith("v2:")).toBe(true);
    expect(raw).not.toContain("192.0.2.1");
    expect(raw).not.toContain("<password>");

    await expect(store.getCache("sub1")).resolves.toEqual(record);
  });

  it("treats plaintext records written before the upgrade as a miss", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await kv.put(snapshotKey("s1"), JSON.stringify(demoSnapshot("s1")));
    await kv.put(
      cacheKey("sub1"),
      JSON.stringify({
        subscriptionId: "sub1",
        yaml: "proxies: []",
        nodeCount: 0,
        generatedAt: "2026-10-12T00:00:00.000Z",
        configHash: "h",
      })
    );

    // 解不出来就当未命中：调用方会重新抓取 / 重新生成，订阅不会 500
    await expect(store.getSnapshot("s1")).resolves.toBeNull();
    await expect(store.getCache("sub1")).resolves.toBeNull();
    await expect(store.getSnapshots(["s1", "missing"])).resolves.toEqual([null, null]);
    // 同一条记录只记一次日志，热路径不刷屏
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("reads many snapshots with a single bulk KV operation", async () => {
    for (const id of ["s1", "s2", "s3"]) await store.putSnapshot(demoSnapshot(id));

    const before = kv.operationCount;
    const snapshots = await store.getSnapshots(["s1", "s2", "s3", "missing"]);

    // 加密后仍是「一次批量读 + 本地解密」，不能退化成 N 次往返
    expect(kv.operationCount - before).toBe(1);
    expect(snapshots.map((item) => item?.sourceId ?? null)).toEqual(["s1", "s2", "s3", null]);
  });
});

describe("createStore 密钥轮换", () => {
  it("reads data written with the previous key while both keys are configured", async () => {
    const kv = new MemoryKV();
    const previousKey = "test-fixture-previous-key";
    const currentKey = "test-fixture-current-key";
    const namespace = kv as unknown as KVNamespace;
    const writer = createStore({ SUBBOOST_KV: namespace, ENCRYPTION_KEY: previousKey } as unknown as Env);
    // 新密钥在前、旧密钥在后：新写入用新密钥，存量数据仍按 key id 选回旧密钥
    const rotated = createStore({
      SUBBOOST_KV: namespace,
      ENCRYPTION_KEY: `${currentKey}, ${previousKey}`,
    } as unknown as Env);

    const [source] = await writer.saveSources([
      { name: "m", kind: "manual", manualText: "ss://example" },
    ]);
    await writer.putSnapshot(demoSnapshot(source.id));

    await expect(rotated.listSources()).resolves.toMatchObject([{ manualText: "ss://example" }]);
    await expect(rotated.getSnapshot(source.id)).resolves.toEqual(demoSnapshot(source.id));

    await rotated.putSnapshot(demoSnapshot("s2"));
    const keyIds = new Set(
      [snapshotKey(source.id), snapshotKey("s2")].map((key) => (kv.raw(key) as string).split(":")[1])
    );
    expect(keyIds.size).toBe(2);
  });
});

describe("createStore TTLs and config", () => {
  let kv: MemoryKV;
  let store: ReturnType<typeof createStore>;

  beforeEach(() => {
    const created = createEnv();
    kv = created.kv;
    store = createStore(created.env);
  });

  it("uses the documented TTLs", async () => {
    await store.putSnapshot({
      sourceId: "s1",
      nodes: [],
      nodeCount: 0,
      fetchedAt: new Date().toISOString(),
      parseErrors: [],
    });
    await store.putCache({
      subscriptionId: "sub1",
      yaml: "proxies: []",
      nodeCount: 0,
      generatedAt: new Date().toISOString(),
      configHash: "h",
    });
    await store.acquireLock("owner");

    expect(kv.expirationTtls.get(snapshotKey("s1"))).toBe(TTL_SNAPSHOT);
    expect(kv.expirationTtls.get("cache:sub1")).toBe(TTL_CACHE);
    expect(kv.expirationTtls.get("meta:refresh-lock")).toBe(TTL_LOCK);
  });

  it("returns the standard default config when unset", async () => {
    const result = await store.getConfig();
    expect(result.isDefault).toBe(true);
    expect(result.config).toEqual(buildDefaultUserConfig("standard"));
  });

  it("round-trips a custom config and resets to default", async () => {
    await store.putConfig({ mixedPort: 1234 });
    const stored = await store.getConfig();
    expect(stored.isDefault).toBe(false);
    expect(stored.config.mixedPort).toBe(1234);
    await store.resetConfig();
    const reset = await store.getConfig();
    expect(reset.isDefault).toBe(true);
  });

  it("acquires and releases the refresh lock", async () => {
    await expect(store.acquireLock("a")).resolves.toBe(true);
    await expect(store.acquireLock("b")).resolves.toBe(false);
    await store.releaseLock("b");
    await expect(store.acquireLock("b")).resolves.toBe(false);
    await store.releaseLock("a");
    await expect(store.acquireLock("b")).resolves.toBe(true);
  });
});


describe("createStore 源绑定方式", () => {
  let kv: MemoryKV;
  let store: ReturnType<typeof createStore>;

  beforeEach(() => {
    const created = createEnv();
    kv = created.kv;
    store = createStore(created.env);
  });

  it("删除源时自动剔掉订阅里的失效绑定，且不退回「全部启用源」", async () => {
    const sources = await store.saveSources([
      { name: "a", kind: "manual", manualText: "ss://a" },
      { name: "b", kind: "manual", manualText: "ss://b" },
    ]);
    await store.createSubscription({ name: "both", sourceIds: [sources[0].id, sources[1].id] });
    await store.createSubscription({ name: "only-a", sourceIds: [sources[0].id] });
    await store.createSubscription({ name: "all", sourceIds: [] });

    // 删掉 a：不需要用户逐条重存订阅
    await store.saveSources([{ id: sources[1].id, name: "b", kind: "manual", manualText: "ss://b" }]);

    const [both, onlyA, all] = await store.listSubscriptions("https://worker.example.com");
    expect(both.sourceIds).toEqual([sources[1].id]);
    expect(both.sourceMode).toBe("explicit");
    // 关键：绑定被删光时保持 explicit 的空绑定（输出占位节点），不能变成 all
    expect(onlyA.sourceIds).toEqual([]);
    expect(onlyA.sourceMode).toBe("explicit");
    expect(all.sourceMode).toBe("all");
  });

  it("老记录没有 sourceMode 时按 sourceIds 是否为空推断", async () => {
    const { dto } = await store.createSubscription({ name: "legacy", sourceIds: [] });
    const raw = JSON.parse(kv.raw("meta:subs") as string) as Array<Record<string, unknown>>;
    delete raw[0].sourceMode;
    await kv.put("meta:subs", JSON.stringify(raw));

    const [subscription] = await store.listSubscriptions("https://worker.example.com");
    expect(subscription.id).toBe(dto.id);
    expect(subscription.sourceMode).toBe("all");
  });

  it("改成「全部启用源」时清空 sourceIds，避免旧勾选在切回 explicit 时复活", async () => {
    const [source] = await store.saveSources([{ name: "a", kind: "manual", manualText: "ss://a" }]);
    const { dto } = await store.createSubscription({ name: "s", sourceIds: [source.id] });

    const updated = await store.updateSubscription(dto.id, { sourceMode: "all" }, "https://worker.example.com");
    expect(updated?.sourceMode).toBe("all");
    expect(updated?.sourceIds).toEqual([]);
  });
});

describe("createStore 并发控制与内联索引", () => {
  let kv: MemoryKV;
  let store: ReturnType<typeof createStore>;

  beforeEach(() => {
    const created = createEnv();
    kv = created.kv;
    store = createStore(created.env, { sleep: async () => {} });
  });

  it("token 与 ageToken 索引内联完整记录且兼容旧版裸 id 索引", async () => {
    const { dto, token, ageToken } = await store.createSubscription({ name: "inline", sourceIds: [] });
    const tokenHash = (JSON.parse(kv.raw("meta:subs") as string) as Array<{ tokenHash: string }>)[0].tokenHash;
    const ageTokenHash = (JSON.parse(kv.raw("meta:subs") as string) as Array<{ ageTokenHash: string }>)[0].ageTokenHash;

    expect(kv.raw(tokenIndexKey(tokenHash))?.startsWith("{")).toBe(true);
    expect(kv.raw(ageTokenIndexKey(ageTokenHash))?.startsWith("{")).toBe(true);

    const before = kv.operationCount;
    await expect(store.findSubscriptionByToken(token)).resolves.toMatchObject({ id: dto.id });
    expect(kv.operationCount - before).toBe(1);

    const beforeAge = kv.operationCount;
    await expect(store.findSubscriptionByAgeToken(ageToken)).resolves.toMatchObject({ id: dto.id });
    expect(kv.operationCount - beforeAge).toBe(1);

    // 模拟旧版裸 id 索引仍能回表找到记录
    await kv.put(tokenIndexKey(tokenHash), dto.id);
    await expect(store.findSubscriptionByToken(token)).resolves.toMatchObject({ id: dto.id });
  });

  it("删除与更新在版本冲突时返回 409，deleteSubscription 先校验版本再判存在性", async () => {
    const [source] = await store.saveSources([{ name: "a", kind: "manual", manualText: "ss://a" }]);
    await expect(
      store.saveSources([{ id: source.id, name: "b", kind: "manual", manualText: "ss://b" }], {
        baseUpdatedAt: "2000-01-01T00:00:00.000Z",
      })
    ).rejects.toMatchObject({ status: 409, code: "CONFLICT" });

    const { dto } = await store.createSubscription({ name: "s1", sourceIds: [] });
    await store.createSubscription({ name: "s2", sourceIds: [] });
    await expect(
      store.deleteSubscription(dto.id, { baseUpdatedAt: "2000-01-01T00:00:00.000Z" })
    ).rejects.toMatchObject({ status: 409, code: "CONFLICT" });

    // 删除不存在的 id 但版本过期时同样先报 409，方便前端重拉最新列表
    await expect(
      store.deleteSubscription("missing-id", { baseUpdatedAt: "2000-01-01T00:00:00.000Z" })
    ).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
  });

  it("acquireLock 在写入后被其他实例覆盖时返回 false 且不误删对方的锁", async () => {
    const originalPut = kv.put.bind(kv);
    vi.spyOn(kv, "put").mockImplementationOnce(async (key, value, opts) => {
      await originalPut(key, value, opts);
      await originalPut(key, "other-owner", opts);
    });

    await expect(store.acquireLock("self-owner")).resolves.toBe(false);
    await expect(store.getLockOwner()).resolves.toBe("other-owner");
  });
});
