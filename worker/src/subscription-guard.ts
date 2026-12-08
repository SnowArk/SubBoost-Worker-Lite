import {
  consumeBindingRateLimit,
  consumeInMemoryRateLimit,
  type RateLimitBinding,
  type RateLimitOutcome,
  type RateLimitPolicy,
} from "./rate-limit";

/**
 * `/sub/<token>` 与 `/s/<code>` 的入口保护。
 *
 * 两条入口不带鉴权：凭据本身就是 URL，任何人都能拿着任意字符串来试。
 * 未知凭据的一跳要读 `tokidx:*` + 整张 `meta:subs`，命中后还可能触发上游抓取，
 * 所以这里做两件事，都不消耗 KV 写配额：
 *
 * 1. 「IP + 凭据」两个维度的固定窗口限流：优先原生 Rate Limiting binding，其次 isolate 内存计数；
 * 2. 404（未知凭据）与 503（无可用节点）的 60 秒负缓存，用 Cache API 存放，命中后完全不碰 KV。
 *
 * 成功路径不做任何缓存或改写：ETag、cache-control、x-robots-tag 的语义都留在 router 里，
 * 这里只对「还没解析成功」的结果做短路。
 */

/** IP 维度：60 秒 120 次。正常订阅客户端一小时也就拉几次。 */
export const SUBSCRIPTION_IP_POLICY: RateLimitPolicy = { limit: 120, windowSeconds: 60 };

/** 凭据维度：60 秒 30 次。挡「逮住一条链接猛拉」，同时给同一出口 IP 后面的多台设备留余量。 */
export const SUBSCRIPTION_CREDENTIAL_POLICY: RateLimitPolicy = { limit: 30, windowSeconds: 60 };

/** 负缓存时长：60 秒足够压掉枚举与故障重试，又不会让「刚建好的订阅」等太久 */
export const SUBSCRIPTION_NEGATIVE_CACHE_SECONDS = 60;

/**
 * 负缓存 key 的占位主机名。
 * Cache API 只认 URL，这里的主机名不解析、不发请求，只是同 colo 缓存里的键。
 */
export const NEGATIVE_CACHE_ORIGIN = "https://subboost-cache.internal";

export type NegativeCacheKind = "not-found" | "no-nodes";
export type NegativeCacheCredentialKind = "token" | "short-code" | "age-token";

/** Cache API 的最小结构：测试里可以注入内存实现，运行时没有它就只能透传 */
export type NegativeCache = {
  match(key: string): Promise<Response | undefined>;
  put(key: string, response: Response): Promise<void>;
};

/**
 * 取运行时默认的 Cache API。
 *
 * `wrangler dev` 与线上都提供 `caches.default`；Node 测试环境与浏览器演示后端没有，
 * 拿不到时返回 null，调用方直接透传（不做负缓存，绝不因此报错）。
 */
export function resolveNegativeCache(): NegativeCache | null {
  if (typeof caches === "undefined") return null;
  const storage = caches as unknown as { default?: NegativeCache };
  return storage.default ?? null;
}

export function negativeCacheKey(kind: NegativeCacheCredentialKind, credential: string): string {
  return `${NEGATIVE_CACHE_ORIGIN}/negative/v1/${kind}/${encodeURIComponent(credential)}`;
}

function isNegativeCacheKind(value: string): value is NegativeCacheKind {
  return value === "not-found" || value === "no-nodes";
}

export async function readNegativeCache(
  cache: NegativeCache | null | undefined,
  key: string
): Promise<NegativeCacheKind | null> {
  if (!cache) return null;
  try {
    const hit = await cache.match(key);
    if (!hit) return null;
    const body = (await hit.text()).trim();
    return isNegativeCacheKind(body) ? body : null;
  } catch {
    return null;
  }
}

export async function writeNegativeCache(
  cache: NegativeCache | null | undefined,
  key: string,
  kind: NegativeCacheKind,
  ttlSeconds: number = SUBSCRIPTION_NEGATIVE_CACHE_SECONDS
): Promise<void> {
  if (!cache) return;
  try {
    await cache.put(
      key,
      new Response(kind, {
        status: 200,
        headers: {
          "content-type": "text/plain;charset=utf-8",
          // Cache API 只看 max-age/Expires：没有可缓存声明时 put 进去也读不回来
          "cache-control": `public, max-age=${Math.max(1, Math.floor(ttlSeconds))}`,
        },
      })
    );
  } catch {
    // 写失败只影响下一跳的 KV 读，不影响本次响应
  }
}

/**
 * 带负缓存的订阅查找。
 *
 * 只有「未命中」与「无节点」会被缓存并回放成同样的 kind，router 那边仍用原有分支生成
 * 404 / 503 响应，所以错误正文与 `Retry-After` 都不会因为走了缓存而变。
 */
export async function guardSubscriptionLookup<T extends { kind: string }>(options: {
  load: () => Promise<T>;
  key: string;
  cache: NegativeCache | null | undefined;
}): Promise<T | { kind: NegativeCacheKind }> {
  const cached = await readNegativeCache(options.cache, options.key);
  if (cached) return { kind: cached };

  const result = await options.load();
  if (result.kind === "not-found" || result.kind === "no-nodes") {
    await writeNegativeCache(options.cache, options.key, result.kind);
  }
  return result;
}

/**
 * 订阅入口限流决策。
 *
 * 凭据维度始终走内存计数：键空间由外部输入决定（任意 token 都能造一个键），
 * 不能进 KV，也不适合进 Cache。IP 维度优先用原生 binding，缺失时退回内存计数。
 *
 * 拿不到可信客户端 IP（本地 `wrangler dev`、浏览器演示后端）时只保留凭据维度，
 * 避免本地预览被误锁。
 */
export async function consumeSubscriptionRateLimit(options: {
  ip: string | null;
  credential: string;
  binding?: RateLimitBinding | null;
  now: Date;
}): Promise<RateLimitOutcome> {
  const credentialOutcome = consumeInMemoryRateLimit({
    bucket: "sub-credential",
    subject: options.credential,
    policy: SUBSCRIPTION_CREDENTIAL_POLICY,
    now: options.now,
  });
  if (!credentialOutcome.allowed) return credentialOutcome;

  if (!options.ip) return { allowed: true };

  if (options.binding) {
    return consumeBindingRateLimit(options.binding, `sub-ip:${options.ip}`, options.now, SUBSCRIPTION_IP_POLICY);
  }

  return consumeInMemoryRateLimit({
    bucket: "sub-ip",
    subject: options.ip,
    policy: SUBSCRIPTION_IP_POLICY,
    now: options.now,
  });
}
