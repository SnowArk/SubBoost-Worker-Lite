// Cloudflare Workers 绑定类型的最小本地声明。
// 说明（对应 Plan U10 / K13）：不把 @cloudflare/workers-types 放进 tsconfig 的 types，
// 避免它与被 import 的 packages/core（TextDecoder / URLSearchParams / Buffer）产生类型冲突；
// 这里只声明 Worker 运行时实际用到的少数全局类型，且不修改 packages/core。
interface KVNamespace {
  get(key: string, type?: "text"): Promise<string | null>;
  get(key: string, type: "json"): Promise<unknown>;
  // 批量读：一次操作返回多个 key，未命中的 key 值为 null（Workers 上限 100 个 key）
  get(keys: string[], type: "json"): Promise<Map<string, unknown>>;
  // 批量读的 text 形态：快照与缓存的记录是密文，只能按 text 取回再本地解密
  get(keys: string[], type: "text"): Promise<Map<string, string | null>>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string }): Promise<{
    keys: Array<{ name: string }>;
    list_complete: boolean;
  }>;
}

interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

/** Analytics Engine 数据集的最小写入接口，未绑定时由 metrics 模块静默跳过。 */
interface AnalyticsEngineDataset {
  writeDataPoint(event: {
    blobs?: string[];
    doubles?: number[];
    indexes?: string[];
  }): void;
}

interface ScheduledController {
  readonly cron: string;
}

interface Env {
  SUBBOOST_KV: KVNamespace;
  ASSETS: Fetcher;
  // Secret：管理 API 的唯一凭证
  ADMIN_TOKEN?: string;
  // Secret：AES-256-GCM 派生密钥的原始材料
  ENCRYPTION_KEY?: string;
  // var：应用展示名，缺省 "SubBoost Lite"
  APP_NAME?: string;
  // var：覆盖默认上游抓取 UA
  DEFAULT_USER_AGENT?: string;
  // var：订阅 age 加密通道的收件公钥（`age1…` 或 `age1pq1…`，逗号/空白分隔，可多把且不可混用）
  AGE_RECIPIENT?: string;
  // var：设为 1/true 时只输出 age 密文，明文入口与一键导入一律 403
  AGE_ONLY?: string;
  // Secret：认证处理服务（FlareSolverr 或 Byparr）端点受 Cloudflare Access 保护时的 Service Token，
  // 两个都已配置时才会随每个认证处理服务请求发送 Access 认证头
  CF_ACCESS_CLIENT_ID?: string;
  CF_ACCESS_CLIENT_SECRET?: string;
  // Secret：自建 flowercloud-fetcher 服务的共享 token，配置后才会调用该服务完成花云登录与激活
  FLOWERCLOUD_FETCHER_TOKEN?: string;
  // binding：Workers 原生 Rate Limiting（见 wrangler.jsonc 的 ratelimits）。
  // 可选：本地 wrangler dev、浏览器内演示后端都可能没有它，调用方必须优雅降级而不是 500。
  RATE_LIMITER?: {
    limit(options: { key: string }): Promise<{ success: boolean }>;
  };
  // binding：独立的鉴权失败限流（5 次/分钟，见 wrangler.jsonc 的 RATE_LIMITER_AUTH）。
  // 可选：缺失时退回 RATE_LIMITER，再退回 KV。
  RATE_LIMITER_AUTH?: {
    limit(options: { key: string }): Promise<{ success: boolean }>;
  };
  // 可选的 Analytics Engine 指标数据集，未绑定时静默跳过
  ANALYTICS?: AnalyticsEngineDataset;
}
