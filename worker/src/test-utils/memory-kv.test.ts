import { describe, expect, it } from "vitest";
import {
  MemoryKV,
  MEMORY_KV_MAX_KEY_BYTES,
  MEMORY_KV_MAX_VALUE_BYTES,
  MEMORY_KV_MIN_TTL_SECONDS,
} from "./memory-kv";

describe("MemoryKV 与线上 KV 一致的限制", () => {
  it("value 超过 25 MiB 时抛错且不写入", async () => {
    const kv = new MemoryKV();
    const oversized = "a".repeat(MEMORY_KV_MAX_VALUE_BYTES + 1);

    await expect(kv.put("meta:sources", oversized)).rejects.toThrow(
      `KV value 超过 ${MEMORY_KV_MAX_VALUE_BYTES} 字节上限（25 MiB）`
    );

    expect(kv.has("meta:sources")).toBe(false);
    expect(kv.operationCount).toBe(0);
  });

  it("expirationTtl 小于 60 秒时抛错，恰好 60 秒通过", async () => {
    const kv = new MemoryKV();

    await expect(kv.put("k", "v", { expirationTtl: MEMORY_KV_MIN_TTL_SECONDS - 1 })).rejects.toThrow(
      `KV expirationTtl 不得小于 ${MEMORY_KV_MIN_TTL_SECONDS} 秒`
    );
    expect(kv.has("k")).toBe(false);

    await expect(
      kv.put("k", "v", { expirationTtl: MEMORY_KV_MIN_TTL_SECONDS })
    ).resolves.toBeUndefined();
    expect(kv.expirationTtls.get("k")).toBe(MEMORY_KV_MIN_TTL_SECONDS);

    await expect(kv.put("k2", "v")).resolves.toBeUndefined();
    expect(kv.expirationTtls.get("k2")).toBeUndefined();
  });

  it("key 超过 512 字节时抛错（按 UTF-8 字节算）", async () => {
    const kv = new MemoryKV();

    await expect(kv.put(`${"k".repeat(MEMORY_KV_MAX_KEY_BYTES)}x`, "v")).rejects.toThrow(
      `KV key 超过 ${MEMORY_KV_MAX_KEY_BYTES} 字节上限`
    );
    await expect(kv.put("键".repeat(171), "v")).rejects.toThrow("字节上限");

    await expect(kv.put("k".repeat(MEMORY_KV_MAX_KEY_BYTES), "v")).resolves.toBeUndefined();
    expect(kv.has("k".repeat(MEMORY_KV_MAX_KEY_BYTES))).toBe(true);
  });
});
