import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  API_AUTH_FAILURE_POLICY,
  API_RATE_LIMIT_POLICY,
  rateLimitWindow,
  type RateLimitBinding,
  type RateLimitPolicy,
} from "./rate-limit";
import { route } from "./router";
import { MemoryKV } from "./test-utils/memory-kv";

/**
 * wrangler.jsonc 的限流绑定与代码里的策略必须说同一件事。
 *
 * 守的是一次真实事故：代码写着「5 分钟 10 次锁定」，但线上真正生效的额度来自
 * wrangler.jsonc 的 `simple.limit`（当时是 60 次 / 60 秒），于是「爆破锁定」等于没锁——
 * 有 binding 时 policy 只用来算 retry-after。两处只能靠断言钉在一起。
 */

const CONFIG_PATH = fileURLToPath(new URL("../../wrangler.jsonc", import.meta.url));

type RateLimitEntry = {
  name: string;
  namespace_id: string;
  simple: { limit: number; period: number };
};

type WranglerConfig = {
  ratelimits?: RateLimitEntry[];
  observability?: { enabled?: boolean; logs?: { invocation_logs?: boolean } };
};

/** wrangler.jsonc 只用了整行注释，去掉它们就是合法 JSON；换成行尾注释时这里会明确报错 */
function readWranglerConfig(): WranglerConfig {
  const text = readFileSync(CONFIG_PATH, "utf8");
  const stripped = text.replace(/^\s*\/\/.*$/gm, "");
  try {
    return JSON.parse(stripped) as WranglerConfig;
  } catch {
    throw new Error(
      "wrangler.jsonc 里出现了整行注释之外的 JSONC 语法（例如行尾注释），请改回整行注释或同步更新本测试的解析方式"
    );
  }
}

function entriesByName(): Map<string, RateLimitEntry> {
  return new Map((readWranglerConfig().ratelimits ?? []).map((entry) => [entry.name, entry]));
}

function expectEntry(name: string, policy: RateLimitPolicy): RateLimitEntry {
  const entry = entriesByName().get(name);
  if (!entry) throw new Error(`wrangler.jsonc 缺少 ${name} 绑定`);
  expect(entry.simple).toEqual({ limit: policy.limit, period: policy.windowSeconds });
  return entry;
}

describe("wrangler.jsonc 限流绑定与代码策略一致", () => {
  it("业务配额：RATE_LIMITER 与 API_RATE_LIMIT_POLICY 相同", () => {
    expectEntry("RATE_LIMITER", API_RATE_LIMIT_POLICY);
  });

  it("爆破锁定：RATE_LIMITER_AUTH 与 API_AUTH_FAILURE_POLICY 相同，且是 5 次/分钟", () => {
    // 单独钉住绝对值：策略被悄悄放宽时这里先红，而不是等线上被爆破
    expect(API_AUTH_FAILURE_POLICY).toEqual({ limit: 5, windowSeconds: 60 });
    expectEntry("RATE_LIMITER_AUTH", API_AUTH_FAILURE_POLICY);
  });

  it("binding 名与 namespace 唯一，period 只能是平台允许的 10 或 60", () => {
    const entries = readWranglerConfig().ratelimits ?? [];
    expect(new Set(entries.map((entry) => entry.name)).size).toBe(entries.length);
    expect(new Set(entries.map((entry) => entry.namespace_id)).size).toBe(entries.length);
    for (const entry of entries) expect([10, 60]).toContain(entry.simple.period);
  });

  it("开启 invocation logs：与线上控制台排障设置保持一致", () => {
    const config = readWranglerConfig();
    expect(config.observability?.enabled).toBe(true);
    expect(config.observability?.logs?.invocation_logs).toBe(true);
  });
});

/**
 * 用 wrangler.jsonc 里的额度造一个真正计数的 binding：配置或策略任一侧改动，
 * 下面的端到端断言都会跟着变，而不是靠人记住两处要一起改。
 */
function bindingFromConfig(entry: RateLimitEntry, now: Date): RateLimitBinding {
  const windowIndex = Math.floor(now.getTime() / (entry.simple.period * 1000));
  const counts = new Map<string, number>();
  return {
    async limit({ key }) {
      const bucket = `${key}@${windowIndex}`;
      const next = (counts.get(bucket) ?? 0) + 1;
      counts.set(bucket, next);
      return { success: next <= entry.simple.limit };
    },
  };
}

describe("按配置额度跑真实路由", () => {
  const NOW = new Date("2026-10-12T00:00:00.000Z");
  const ADMIN_TOKEN = "test-admin-token";

  function createEnv(): Env {
    const entries = entriesByName();
    return {
      SUBBOOST_KV: new MemoryKV() as unknown as KVNamespace,
      ASSETS: { fetch: async () => new Response("asset") } as unknown as Fetcher,
      ADMIN_TOKEN,
      ENCRYPTION_KEY: "localtest-fixture-encryption",
      APP_NAME: "SubBoost Lite",
      RATE_LIMITER: bindingFromConfig(entries.get("RATE_LIMITER") as RateLimitEntry, NOW),
      RATE_LIMITER_AUTH: bindingFromConfig(entries.get("RATE_LIMITER_AUTH") as RateLimitEntry, NOW),
    } as unknown as Env;
  }

  function request(token: string | null): Request {
    const headers = new Headers({ "cf-connecting-ip": "203.0.113.61" });
    if (token) headers.set("authorization", `Bearer ${token}`);
    return new Request("https://worker.example.com/api/state", { headers });
  }

  it("第 6 次错误 token 返回 429，紧接着的正确 token 仍然 200", async () => {
    const env = createEnv();
    const deps = { now: () => NOW };

    for (let index = 0; index < API_AUTH_FAILURE_POLICY.limit; index += 1) {
      expect((await route(request("wrong-token"), env, deps)).status).toBe(401);
    }

    const locked = await route(request("wrong-token"), env, deps);
    expect(locked.status).toBe(429);
    expect(locked.headers.get("retry-after")).toBe(
      String(rateLimitWindow(API_AUTH_FAILURE_POLICY, NOW).retryAfterSeconds)
    );

    // 锁定只挂在失败分支上：正确凭据不受影响，避免伪造 IP 把管理员自己锁在门外
    expect((await route(request(ADMIN_TOKEN), env, deps)).status).toBe(200);
  });
});
