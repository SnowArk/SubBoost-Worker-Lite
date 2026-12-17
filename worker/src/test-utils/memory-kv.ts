/** 与线上 Workers KV 一致的三条硬限制：单值 25 MiB、key 512 字节、expirationTtl 最小 60 秒 */
export const MEMORY_KV_MAX_VALUE_BYTES = 25 * 1024 * 1024;
export const MEMORY_KV_MIN_TTL_SECONDS = 60;
export const MEMORY_KV_MAX_KEY_BYTES = 512;

const UTF8_ENCODER = new TextEncoder();

function utf8Bytes(value: string): number {
  return UTF8_ENCODER.encode(value).byteLength;
}

type MemoryEntry = {
  value: string;
  expirationTtl?: number;
};

// 内存 KV 假实现，供单元测试使用（不模拟真实过期时间）
export class MemoryKV {
  private readonly entries = new Map<string, MemoryEntry>();
  readonly expirationTtls = new Map<string, number | undefined>();
  // 模拟 Workers 的「外部操作次数」：批量读算 1 次，与真实 KV 计费/限制口径一致
  operationCount = 0;

  async get(key: string | string[], type?: "text" | "json"): Promise<unknown> {
    this.operationCount += 1;

    if (Array.isArray(key)) {
      const result = new Map<string, unknown>();
      for (const item of key) {
        result.set(item, this.readEntry(item, type));
      }
      return result;
    }

    return this.readEntry(key, type);
  }

  private readEntry(key: string, type?: "text" | "json"): unknown {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (type === "json") {
      try {
        return JSON.parse(entry.value);
      } catch {
        return null;
      }
    }
    return entry.value;
  }

  async put(
    key: string,
    value: string,
    options?: { expirationTtl?: number }
  ): Promise<void> {
    if (utf8Bytes(key) > MEMORY_KV_MAX_KEY_BYTES) {
      throw new Error(`KV key 超过 ${MEMORY_KV_MAX_KEY_BYTES} 字节上限`);
    }
    if (utf8Bytes(value) > MEMORY_KV_MAX_VALUE_BYTES) {
      throw new Error(`KV value 超过 ${MEMORY_KV_MAX_VALUE_BYTES} 字节上限（25 MiB）`);
    }
    const ttl = options?.expirationTtl;
    if (ttl !== undefined && ttl < MEMORY_KV_MIN_TTL_SECONDS) {
      throw new Error(`KV expirationTtl 不得小于 ${MEMORY_KV_MIN_TTL_SECONDS} 秒`);
    }

    this.operationCount += 1;
    this.entries.set(key, { value, expirationTtl: ttl });
    this.expirationTtls.set(key, ttl);
  }

  async delete(key: string): Promise<void> {
    this.operationCount += 1;
    this.entries.delete(key);
    this.expirationTtls.delete(key);
  }

  async list(options?: { prefix?: string }): Promise<{ keys: Array<{ name: string }>; list_complete: boolean }> {
    this.operationCount += 1;
    const prefix = options?.prefix ?? "";
    const keys = Array.from(this.entries.keys())
      .filter((key) => key.startsWith(prefix))
      .map((name) => ({ name }));
    return { keys, list_complete: true };
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  raw(key: string): string | undefined {
    return this.entries.get(key)?.value;
  }
}

export function createExecutionContext(): ExecutionContext {
  const promises: Promise<unknown>[] = [];
  return {
    waitUntil(promise: Promise<unknown>) {
      promises.push(promise);
    },
    passThroughOnException() {},
    props: {},
    promises,
  } as unknown as ExecutionContext;
}
