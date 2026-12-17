import { parseSubscription } from "@subboost/core/parser";
import { encryptAge } from "@subboost/server-core/crypto/age";
import { armorAge } from "@subboost/server-core/crypto/age-armor";
import { buildSubscriptionResponseHeaders } from "@subboost/server-core/subscription/response-headers";
import {
  buildImportDeepLink,
  parseImportTarget,
  type ImportTargetId,
} from "@subboost/server-core/subscription/import-targets";
import { buildImportLandingPage } from "@subboost/server-core/subscription/import-landing";
import pkg from "../package.json";
import { ageCapabilities, resolveAgeConfig, type AgeResolution } from "./age";
import { requireAdmin } from "./auth";
import { ApiError, BODY_LIMITS } from "./errors";
import { buildApiErrorBody } from "@subboost/server-core/http";
import { error, json, readJsonBody, withSecurityHeaders, WORKER_DOCUMENT_CSP } from "./http";
import { logRequest, SLOW_REQUEST_MS } from "./log";
import { recordMetric } from "./metrics";
import {
  API_AUTH_FAILURE_POLICY,
  API_RATE_LIMIT_POLICY,
  consumeApiRateLimit,
  recordAuthFailure,
  resolveClientIp,
  resolveRateLimiterBinding,
} from "./rate-limit";
import {
  consumeSubscriptionRateLimit,
  guardSubscriptionLookup,
  negativeCacheKey,
  resolveNegativeCache,
  type NegativeCache,
} from "./subscription-guard";
import {
  buildCacheETag,
  getOrGenerateSubscription,
  getOrGenerateSubscriptionByAgeToken,
  getOrGenerateSubscriptionByShortCode,
  loadSubscriptionNodes,
  previewConfig,
  rebuildManualSourceSnapshots,
  refreshAll,
  refreshSingleSource,
  refreshSingleSubscription,
  type GetOrGenerateResult,
  type PipelineDeps,
} from "./pipeline";
import { buildDashboardStats } from "./dashboard";
import { ensureIpCountryReady } from "@subboost/core/geo/ip-country";
import { collectNodeSummaries, countRenamedNodes, getResolvedNodeName, resolveNodeNames, sanitizeNodeRenames } from "./node-renames";
import { monitorServerIdOf } from "@subboost/core/subscription/node-order";
import { monitorNameCore } from "@subboost/core/subscription/info-node-name";
import { validateNodeNameTemplate } from "@subboost/core/node-name-template";
import {
  normalizeNodeNameFilterConfig,
  resolveNodeNameFilter,
  validateNodeNameFilterConfig,
  type NodeNameFilterConfig,
} from "@subboost/core/subscription/node-name-filter";
import {
  computeTrafficUsageBytes,
  formatMonitorTrafficNodeName,
  parseTrafficLimitGb,
  type MonitorSourceConfig,
} from "@subboost/core/subscription/monitor-traffic-nodes";
import { fetchText } from "./safe-fetch";
import { parseFlowerCloudProductUrl } from "./flowercloud";
import { fetchMonitorServers, resolveDefaultUserAgent } from "./sources";
import { validatePublicHttpUrl } from "./ssrf";
import { createStore, latestUpdatedAt, type Store } from "./store";
import { normalizeProxyChains } from "@subboost/core/subscription/config-utils";
import { validateConfigInput } from "@subboost/core/config/validate";
import {
  dedupeCustomRulesInConfig,
  deleteCustomRulesFromConfig,
  describeCustomRules,
  describeProxyGroups,
  matchConfigRules,
  upsertCustomRulesInConfig,
} from "@subboost/core/rules/custom-rule-api";
import { isNewerVersion } from "@subboost/server-core/update/latest-version";
import { REPOSITORY_RELEASES_URL } from "@subboost/server-core/repository";
import { checkForUpdate } from "./update-check";
import {
  MAX_MANUAL_TEXT_BYTES,
  MAX_MONITOR_NODE_IDS,
  MAX_MONITOR_SERVER_IDS,
  MAX_MONITOR_APP_PASSWORD_LENGTH,
  MAX_TOTAL_MANUAL_TEXT_BYTES,
  MAX_PARSE_ERRORS,
  MAX_SOURCE_NAME_LENGTH,
  MAX_SOURCES,
  MAX_SUBSCRIPTIONS,
  MAX_USER_AGENT_LENGTH,
  SHORT_CODE_PATTERN,
  STATUS_STALE_AFTER_MS,
  resolveSourceMode,
  type SnapshotRecord,
  type SourceInput,
  type StoredSubscription,
  type SubscriptionConfig,
  type SubscriptionDto,
  type SubscriptionSourceMode,
} from "./types";

export type RouterDeps = {
  pipeline?: PipelineDeps;
  now?: () => Date;
  /** 订阅入口的负缓存实现：缺省读运行时的 Cache API，测试注入内存实现，null 表示直接透传 */
  negativeCache?: NegativeCache | null;
};

const APP_NAME_FALLBACK = "SubBoost Lite";
const SUBSCRIPTION_NAME_MAX_LENGTH = 80;
const API_CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": "Authorization, Content-Type",
  "access-control-max-age": "86400",
};

function withApiCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(API_CORS_HEADERS)) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function appName(env: Env): string {
  return env.APP_NAME?.trim() || APP_NAME_FALLBACK;
}

function buildPipelineDeps(env: Env, overrides: RouterDeps): PipelineDeps {
  const now = overrides.now ?? (() => new Date());
  const activationFlareSolverrAccess =
    env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET
      ? { clientId: env.CF_ACCESS_CLIENT_ID, clientSecret: env.CF_ACCESS_CLIENT_SECRET }
      : undefined;
  return (
    overrides.pipeline ?? {
      store: createStore(env),
      fetchText,
      now,
      defaultUserAgent: resolveDefaultUserAgent(env),
      env,
      ...(activationFlareSolverrAccess ? { activationFlareSolverrAccess } : {}),
    }
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}
function readOrderIds(body: unknown): string[] {
  if (!isPlainObject(body) || !Array.isArray(body.ids) || !body.ids.every((id) => typeof id === "string")) {
    throw new ApiError(400, "VALIDATION_ERROR", "请求体必须包含字符串 ids 数组");
  }
  return body.ids as string[];
}

/**
 * 校验并去重订阅勾选的链。
 *
 * 链存在配置里，`chain:<id>` 又是规则目标的引用键，所以未知 id 必须显式拒绝：
 * 静默忽略会让用户以为勾上了，实际什么都没生成。
 * `config` 是这条订阅保存后实际生效的那份：链可以只定义在它的自定义配置里。
 */
function validateChainIds(input: unknown, config: Record<string, unknown>): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) {
    throw new ApiError(400, "VALIDATION_ERROR", "chainIds 必须是数组");
  }
  const chainIds = [...new Set(input.filter((value): value is string => typeof value === "string"))];
  if (chainIds.length === 0) return chainIds;
  const known = new Set(normalizeProxyChains(config.proxyChains).map((chain) => chain.id));
  const unknown = chainIds.filter((chainId) => !known.has(chainId));
  if (unknown.length > 0) {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      `链不存在：${unknown.slice(0, 3).join("、")}（链可能已被删除，请刷新页面后重新选择）`
    );
  }
  return chainIds;
}

/**
 * `/api/config/*` 的操作对象。
 *
 * 不带 `subscriptionId` 时是默认配置；带了就是某条订阅的配置：
 * 读出生效的那份（没开自定义配置时即默认配置），写入则开启或更新它的自定义配置。
 */
type ConfigTarget = {
  subscriptionId: string | null;
  config: Record<string, unknown>;
};

async function readConfigTarget(store: Store, url: URL): Promise<ConfigTarget> {
  const subscriptionId = url.searchParams.get("subscriptionId");
  if (!subscriptionId) return { subscriptionId: null, config: (await store.getConfig()).config };
  const stored = (await store.listStoredSubscriptions()).find((item) => item.id === subscriptionId);
  if (!stored) throw new ApiError(404, "NOT_FOUND", "订阅不存在");
  return { subscriptionId, config: await store.effectiveSubscriptionConfig(stored) };
}

async function writeConfigTarget(
  store: Store,
  target: ConfigTarget,
  config: Record<string, unknown>
): Promise<void> {
  if (target.subscriptionId === null) {
    await store.putConfig(config);
    return;
  }
  await store.updateSubscription(
    target.subscriptionId,
    { customConfigEnabled: true, customConfig: config },
    ""
  );
}

/**
 * 读取修改订阅请求里的生成配置字段。
 *
 * `customConfigEnabled` 是开关，`customConfig` 是整份配置内容，字段校验与 `PUT /api/config` 同一套。
 * 配置内容只在开启时才有意义：关闭时带着配置、或在没开启的情况下只提交配置，都是自相矛盾的请求。
 */
function readCustomConfigPatch(
  body: Record<string, unknown>,
  previous: StoredSubscription
): { customConfigEnabled?: boolean; customConfig?: SubscriptionConfig } {
  if (body.customConfigEnabled !== undefined && typeof body.customConfigEnabled !== "boolean") {
    throw new ApiError(400, "VALIDATION_ERROR", "customConfigEnabled 必须是布尔值");
  }
  const customConfigEnabled = body.customConfigEnabled as boolean | undefined;

  if (body.customConfig === undefined) {
    return customConfigEnabled === undefined ? {} : { customConfigEnabled };
  }
  if (!isPlainObject(body.customConfig)) {
    throw new ApiError(400, "VALIDATION_ERROR", "customConfig 必须是 JSON 对象");
  }
  // 生成侧对脏值一律回退默认值，所以必须在写入前拦下明显不对的类型
  const validation = validateConfigInput(body.customConfig);
  if (!validation.ok) {
    const detail = validation.issues
      .map((item) => (item.path ? `${item.path} ${item.message}` : item.message))
      .join("；");
    throw new ApiError(400, "VALIDATION_ERROR", `配置校验失败：${detail}`);
  }
  if (customConfigEnabled === false) {
    throw new ApiError(400, "VALIDATION_ERROR", "关闭自定义配置时不能同时提交 customConfig");
  }
  if (customConfigEnabled !== true && previous.customConfigEnabled !== true) {
    throw new ApiError(400, "VALIDATION_ERROR", "请先开启自定义配置，再提交配置内容");
  }
  return { ...(customConfigEnabled === undefined ? {} : { customConfigEnabled }), customConfig: validation.config };
}

/**
 * 校验订阅级监控节点白名单。
 *
 * 存的是节点展示名（用户在订阅里勾选时看到的就是它），不是上游服务器 id：
 * 源可能被改过白名单，用 id 会在改名后全部失效。上限与单源节点上限对齐，
 * 避免有人把整份订阅的节点名都塞进来。
 */
function validateMonitorNodeIds(input: unknown): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) {
    throw new ApiError(400, "VALIDATION_ERROR", "monitorNodeIds 必须是数组");
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item !== "string") continue;
    const name = item.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    ids.push(name);
    if (ids.length >= MAX_MONITOR_NODE_IDS) break;
  }
  return ids;
}

/**
 * 源绑定方式。缺省值由调用方给：创建时按「空 sourceIds = 全部启用源」推断，
 * 修改时沿用订阅当前模式（老客户端不传该字段）。
 */
function parseSourceMode(value: unknown, fallback: SubscriptionSourceMode): SubscriptionSourceMode {
  if (value === undefined) return fallback;
  if (value === "all" || value === "explicit") return value;
  throw new ApiError(400, "VALIDATION_ERROR", "sourceMode 必须是 all 或 explicit");
}

/**
 * 一条订阅实际会用到的监控源：与生成管线同一套「全部启用源 / 只取点名源」规则，
 * 但只留 `kind === "monitor"`。链引用的源不算在内——链引用的是普通节点。
 */
function targetMonitorSources<T extends { id: string; kind: string; enabled: boolean }>(
  sub: Pick<StoredSubscription, "sourceIds"> & { sourceMode?: SubscriptionSourceMode },
  sources: T[]
): T[] {
  const enabled = sources.filter((source) => source.kind === "monitor" && source.enabled);
  if (resolveSourceMode(sub) === "all") return enabled;
  const byId = new Map(enabled.map((source) => [source.id, source]));
  return sub.sourceIds
    .map((id) => byId.get(id))
    .filter((source): source is T => Boolean(source));
}

async function validateSources(input: unknown): Promise<SourceInput[]> {
  if (!isPlainObject(input) || !Array.isArray(input.sources)) {
    throw new ApiError(400, "VALIDATION_ERROR", "请求体必须包含 sources 数组");
  }
  const raw = input.sources;
  if (raw.length > MAX_SOURCES) {
    throw new ApiError(400, "VALIDATION_ERROR", `最多允许 ${MAX_SOURCES} 个源`);
  }

  const sources: SourceInput[] = [];
  let totalManualTextBytes = 0;
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    const prefix = `第 ${index + 1} 个源：`;
    if (!isPlainObject(item)) {
      throw new ApiError(400, "VALIDATION_ERROR", `${prefix}格式不正确`);
    }

    const name = stringField(item.name).trim();
    if (name.length < 1 || name.length > MAX_SOURCE_NAME_LENGTH) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        `${prefix}名称长度必须在 1 到 ${MAX_SOURCE_NAME_LENGTH} 字符之间`
      );
    }

    const kind = item.kind;
    if (kind !== "remote" && kind !== "manual" && kind !== "monitor") {
      throw new ApiError(400, "VALIDATION_ERROR", `${prefix}类型必须是 remote、manual 或 monitor`);
    }

    const userAgent = typeof item.userAgent === "string" ? item.userAgent.trim() : "";
    if (userAgent && (userAgent.length < 1 || userAgent.length > MAX_USER_AGENT_LENGTH)) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        `${prefix}User-Agent 长度必须在 1 到 ${MAX_USER_AGENT_LENGTH} 字符之间`
      );
    }

    if (item.refreshEnabled !== undefined && typeof item.refreshEnabled !== "boolean") {
      throw new ApiError(400, "VALIDATION_ERROR", `${prefix}refreshEnabled 必须是布尔值`);
    }

    const enabled = item.enabled !== false;
    const refreshEnabled = typeof item.refreshEnabled === "boolean" ? item.refreshEnabled : undefined;

    const nodeRenames = sanitizeNodeRenames(item.nodeRenames);
    const nodeNameTemplate = readNodeNameTemplate(item.nodeNameTemplate, prefix);
    const nodeNameFilter = readSourceNodeNameFilter(item.nodeNameFilter, prefix);
    const activation = readSourceActivation(item.activation, kind, prefix);

    // monitor 源只存一份监控配置，不产出节点文本：先单独处理并 continue，
    // 免得它空的 manualText 被当成「手动源」走解析校验
    if (kind === "monitor") {
      const monitorConfig = readMonitorConfig(item.monitorConfig, prefix);
      sources.push({
        ...(typeof item.id === "string" && item.id ? { id: item.id } : {}),
        name,
        kind,
        monitorConfig,
        enabled,
        ...(refreshEnabled !== undefined ? { refreshEnabled } : {}),
        ...(userAgent ? { userAgent } : {}),
        ...(nodeRenames ? { nodeRenames } : {}),
        ...(nodeNameTemplate ? { nodeNameTemplate } : {}),
        ...(nodeNameFilter ? { nodeNameFilter } : {}),
      });
      continue;
    }
    if (kind === "remote") {
      const url = stringField(item.url).trim();
      const validation = validatePublicHttpUrl(url);
      if (!validation.ok) {
        throw new ApiError(400, "VALIDATION_ERROR", `${prefix}${validation.reason}`);
      }
      sources.push({
        ...(typeof item.id === "string" && item.id ? { id: item.id } : {}),
        name,
        kind,
        url,
        enabled,
        ...(refreshEnabled !== undefined ? { refreshEnabled } : {}),
        ...(userAgent ? { userAgent } : {}),
        ...(activation ? { activation } : {}),
        ...(nodeRenames ? { nodeRenames } : {}),
        ...(nodeNameTemplate ? { nodeNameTemplate } : {}),
        ...(nodeNameFilter ? { nodeNameFilter } : {}),
      });
      continue;
    }

    const manualText = stringField(item.manualText);
    const manualTextBytes = new TextEncoder().encode(manualText).byteLength;
    if (manualTextBytes > MAX_MANUAL_TEXT_BYTES) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        `${prefix}手动节点文本超过 ${Math.floor(MAX_MANUAL_TEXT_BYTES / 1024)} KiB`
      );
    }
    // 单源合规不代表合计合规：所有源存在同一个 KV 值里，合计超限时写入必然失败
    totalManualTextBytes += manualTextBytes;
    if (totalManualTextBytes > MAX_TOTAL_MANUAL_TEXT_BYTES) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        `所有手动源文本合计超过 ${Math.floor(MAX_TOTAL_MANUAL_TEXT_BYTES / 1024 / 1024)} MiB` +
          `（第 ${index + 1} 个源处触顶），请精简节点文本或改用远程订阅源`
      );
    }
    let parsed;
    try {
      parsed = parseSubscription(manualText);
    } catch (err) {
      const errorName = err instanceof Error ? err.name : "Error";
      throw new ApiError(400, "VALIDATION_ERROR", `${prefix}解析失败: ${errorName}`);
    }
    if (parsed.nodes.length === 0) {
      const summary = parsed.errors.slice(0, 3).join("；") || "未解析到任何节点";
      throw new ApiError(400, "VALIDATION_ERROR", `${prefix}${summary}`);
    }
    sources.push({
      ...(typeof item.id === "string" && item.id ? { id: item.id } : {}),
      name,
      kind,
      manualText,
      enabled,
      ...(refreshEnabled !== undefined ? { refreshEnabled } : {}),
      ...(userAgent ? { userAgent } : {}),
      ...(nodeRenames ? { nodeRenames } : {}),
      ...(nodeNameTemplate ? { nodeNameTemplate } : {}),
      ...(nodeNameFilter ? { nodeNameFilter } : {}),
    });
  }

  return sources;
}


/**
 * 读取并校验监控源配置。
 *
 * `baseUrl` 必须过与远程源同一套 SSRF 校验：监控实例的地址同样是用户可填的任意 URL，
 * 少了这一步就能让 Worker 去访问内网与元数据服务。
 */
function readMonitorConfig(input: unknown, prefix: string): MonitorSourceConfig {
  if (!isPlainObject(input)) {
    throw new ApiError(400, "VALIDATION_ERROR", `${prefix}监控配置格式不正确`);
  }
  const baseUrl = stringField(input.baseUrl).trim();
  if (!baseUrl) {
    throw new ApiError(400, "VALIDATION_ERROR", `${prefix}监控地址不能为空`);
  }
  const validation = validatePublicHttpUrl(baseUrl);
  if (!validation.ok) {
    throw new ApiError(400, "VALIDATION_ERROR", `${prefix}${validation.reason}`);
  }

  const rawPassword = typeof input.appPassword === "string" ? input.appPassword.trim() : "";
  if (rawPassword.length > MAX_MONITOR_APP_PASSWORD_LENGTH) {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      `${prefix}访问口令长度不能超过 ${MAX_MONITOR_APP_PASSWORD_LENGTH} 字符`
    );
  }

  const rawIds = Array.isArray(input.serverIds) ? input.serverIds : [];
  const serverIds: string[] = [];
  const seen = new Set<string>();
  for (const item of rawIds) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    serverIds.push(id);
    if (serverIds.length >= MAX_MONITOR_SERVER_IDS) break;
  }

  // 去掉末尾斜杠：拼 `/api/servers` 时不产生 `//`
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, "");
  return {
    baseUrl: normalizedBaseUrl,
    ...(rawPassword ? { appPassword: rawPassword } : {}),
    ...(serverIds.length > 0 ? { serverIds } : {}),
  };
}

/**
 * 读取并校验客户端提交的命名模板。
 *
 * 与 `sanitizeNodeRenames` 的区别：模板里可能拼错变量名，写坏了不能静默吞掉——
 * 否则用户以为保存成功、生成出来的名字却不对。这里把校验错误翻成 400 并指出哪个变量。
 */
function readNodeNameTemplate(input: unknown, prefix: string): string | undefined {
  const result = validateNodeNameTemplate(input);
  if (!result.ok) throw new ApiError(400, "VALIDATION_ERROR", `${prefix}${result.message}`);
  return result.template;
}

function readSourceNodeNameFilter(input: unknown, prefix: string): NodeNameFilterConfig | undefined {
  if (input === undefined) return undefined;
  const result = validateNodeNameFilterConfig(input);
  if (!result.ok) {
    const first = result.errors[0];
    const fieldLabel = first?.field === "includeRegexes" ? "保留正则" : first ? "排除正则" : "";
    const detail = first
      ? `${fieldLabel ? `${fieldLabel}` : ""}${first.line ? `第 ${first.line} 行` : ""}${fieldLabel || first.line ? "：" : ""}${first.message}`
      : "配置格式无效";
    throw new ApiError(400, "VALIDATION_ERROR", `${prefix}节点筛选无效（${detail}）`);
  }
  const hasRules =
    result.config.excludeRegexes.length > 0 || (result.config.includeRegexes?.length ?? 0) > 0;
  if (!result.config.enabled && !hasRules) return undefined;
  return result.config;
}

function readSourceActivation(
  input: unknown,
  kind: SourceInput["kind"],
  prefix: string
): SourceInput["activation"] {
  if (input === undefined) return undefined;
  if (!isPlainObject(input)) {
    throw new ApiError(400, "VALIDATION_ERROR", `${prefix}自动激活配置格式不正确`);
  }
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
    throw new ApiError(400, "VALIDATION_ERROR", `${prefix}自动激活开关必须是布尔值`);
  }
  const enabled = input.enabled === true;
  if (kind !== "remote") {
    if (enabled) {
      throw new ApiError(400, "VALIDATION_ERROR", `${prefix}仅远程订阅源支持自动激活`);
    }
    return undefined;
  }

  const productUrl = stringField(input.productUrl).trim();
  const username = stringField(input.username).trim();
  if (input.password !== undefined && typeof input.password !== "string") {
    throw new ApiError(400, "VALIDATION_ERROR", `${prefix}登录密码格式不正确`);
  }
  const password = typeof input.password === "string" ? input.password : "";
  const flaresolverrUrl = stringField(input.flaresolverrUrl).trim();

  if (!enabled && !productUrl && !username && !password && !flaresolverrUrl) {
    return undefined;
  }

  if (productUrl || enabled) {
    const parsed = parseFlowerCloudProductUrl(productUrl);
    if (!parsed.ok) {
      throw new ApiError(400, "VALIDATION_ERROR", `${prefix}${parsed.reason}`);
    }
  }
  if (enabled && (!username || username.length > 200)) {
    throw new ApiError(400, "VALIDATION_ERROR", `${prefix}请填写有效的花云登录邮箱（不超过 200 字符）`);
  }
  if (username.length > 200) {
    throw new ApiError(400, "VALIDATION_ERROR", `${prefix}花云登录邮箱不能超过 200 字符`);
  }
  if (password.length > 500) {
    throw new ApiError(400, "VALIDATION_ERROR", `${prefix}花云登录密码不能超过 500 字符`);
  }
  if (flaresolverrUrl.length > 300) {
    throw new ApiError(400, "VALIDATION_ERROR", `${prefix}FlareSolverr 地址不能超过 300 字符`);
  }
  if (flaresolverrUrl) {
    const endpointCheck = validatePublicHttpUrl(flaresolverrUrl);
    if (!endpointCheck.ok) {
      throw new ApiError(400, "VALIDATION_ERROR", `${prefix}FlareSolverr ${endpointCheck.reason}`);
    }
  }

  return {
    enabled,
    productUrl,
    username,
    ...(flaresolverrUrl ? { flaresolverrUrl } : {}),
    ...(password ? { password } : {}),
  };
}

function requireObjectBody(body: unknown): Record<string, unknown> {
  if (!isPlainObject(body)) {
    throw new ApiError(400, "VALIDATION_ERROR", "请求体必须是 JSON 对象");
  }
  return body;
}

function parseBaseUpdatedAt(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "baseUpdatedAt 必须是字符串");
  }
  return value;
}

/** 读取 body 或查询串里的基线时间戳；两处同时给出且不一致时拒绝请求。 */
function readBaseUpdatedAt(body: Record<string, unknown>, url?: URL): string | undefined {
  const fromBody = parseBaseUpdatedAt(body.baseUpdatedAt);
  const fromQuery = parseBaseUpdatedAt(url?.searchParams.get("baseUpdatedAt") ?? undefined);
  if (fromBody !== undefined && fromQuery !== undefined && fromBody !== fromQuery) {
    throw new ApiError(400, "VALIDATION_ERROR", "baseUpdatedAt 不能同时给出两个不同的值");
  }
  return fromBody ?? fromQuery;
}

function rateLimitedResponse(retryAfterSeconds: number): Response {
  return json(buildApiErrorBody("请求过于频繁，请稍后重试", "RATE_LIMITED"), 429, {
    "retry-after": String(retryAfterSeconds),
  });
}

/**
 * `/api/*` 业务限流：按客户端 IP 计固定窗口，放在鉴权之前。
 *
 * 三个刻意的取舍：
 *
 * - 优先用 Workers 原生 Rate Limiting binding，没有绑定就退回 isolate 内存计数，两条路径都不写 KV。
 * - 放在 `requireAdmin` 之前：错误的 Bearer token 也要消耗配额，否则猜 token 的脚本不触发任何计数。
 *   但「能被未授权请求触发的 KV 写入」本身是配额漏洞（免费额度 1000 写/天），
 *   所以只有「鉴权失败」这一种计数落 KV（见 recordUnauthorizedAttempt），键前缀是 `authfail:*`。
 * - 拿不到可信客户端 IP 时直接放行：Cloudflare 边缘一定会带 `CF-Connecting-IP`，
 *   缺它说明是本地 `wrangler dev` 或浏览器内演示后端，不该被限流干扰。
 */
async function enforceApiRateLimit(ip: string | null, env: Env, now: Date): Promise<Response | null> {
  if (!ip) return null;
  const outcome = await consumeApiRateLimit(env, {
    bucket: "api",
    ip,
    policy: API_RATE_LIMIT_POLICY,
    now,
  });
  return outcome.allowed ? null : rateLimitedResponse(outcome.retryAfterSeconds);
}

/**
 * 拿不到可信客户端 IP（本地 `wrangler dev`、演示后端，或 Worker 前面还挂了一层非 Cloudflare 代理）
 * 时共用的计数主体：宁可把这些请求合成一个桶，也不让「没有 IP」变成免检。
 */
const UNKNOWN_CLIENT_SUBJECT = "unknown";

/** 请求是否声明了凭据；不校验格式，`Basic x` 也算一次猜解尝试 */
function hasAuthorizationHeader(request: Request): boolean {
  return Boolean(request.headers.get("authorization")?.trim());
}

/**
 * 记一次鉴权失败，超阈值后把 IP 锁到窗口结束。
 *
 * 由调用方保证「请求确实带了凭据」：没带 token 的 401 不是猜解，不消耗锁定配额。
 * 计数以 KV 为准（binding 的额度线上实测没按 5 次/分钟生效），`RATE_LIMITER_AUTH`
 * 只用来提前拒绝；超限后只读不写，写次数被 policy.limit 卡住。
 * 只锁「正在失败的请求」，正确 token 不受影响。
 */
async function recordUnauthorizedAttempt(ip: string | null, env: Env, now: Date): Promise<Response | null> {
  const outcome = await recordAuthFailure(env, {
    ip: ip ?? UNKNOWN_CLIENT_SUBJECT,
    policy: API_AUTH_FAILURE_POLICY,
    now,
  });
  return outcome.allowed ? null : rateLimitedResponse(outcome.retryAfterSeconds);
}

/**
 * 订阅入口（`/sub/*`、`/s/*`）的限流：IP 与凭据两个维度，同样不写 KV。
 * 429 用纯文本，与这两个入口其余非 200 响应保持一致。
 */
async function enforceSubscriptionRateLimit(
  request: Request,
  env: Env,
  credential: string,
  now: Date
): Promise<Response | null> {
  const outcome = await consumeSubscriptionRateLimit({
    ip: resolveClientIp(request),
    credential,
    binding: resolveRateLimiterBinding(env),
    now,
  });
  if (outcome.allowed) return null;
  return textResponse(
    "Too many requests",
    429,
    { "retry-after": String(outcome.retryAfterSeconds) },
    request.method.toUpperCase() === "HEAD"
  );
}

async function handleApi(request: Request, env: Env, deps: RouterDeps): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const pipelineDeps = buildPipelineDeps(env, deps);
  const store = pipelineDeps.store;

  if (method === "OPTIONS") {
    return withSecurityHeaders(new Response(null, { status: 204 }));
  }

  if (path === "/api/health" && method === "GET") {
    return json({ ok: true });
  }

  const now = (deps.now ?? (() => new Date()))();
  const ip = resolveClientIp(request);

  const limited = await enforceApiRateLimit(ip, env, now);
  if (limited) return limited;

  try {
    await requireAdmin(request, env);
  } catch (err) {
    // 只有带了凭据但不对才计入锁定；没带 Authorization 的请求单独记为未认证
    if (err instanceof ApiError && err.status === 401) {
      if (!hasAuthorizationHeader(request)) {
        recordMetric(env, { name: "auth", result: "unauthenticated" });
      } else {
        const locked = await recordUnauthorizedAttempt(ip, env, now);
        recordMetric(env, { name: "auth", result: locked ? "locked" : "invalid" });
        if (locked) return locked;
      }
    }
    throw err;
  }

  if (path === "/api/state" && method === "GET") {
    const [{ config, isDefault }, sources, subscriptions, status, refreshInProgress] =
      await Promise.all([
        store.getConfig(),
        store.listSources(),
        store.listSubscriptions(url.origin),
        store.getStatus(),
        store
          .getLockOwner()
          .then((owner) => owner !== null)
          .catch(() => false),
      ]);
    return json({
      app: { name: appName(env), version: pkg.version },
      sources,
      subscriptions,
      config,
      configIsDefault: isDefault,
      status,
      refreshInProgress,
      // 陈旧阈值由服务端下发，避免管理端自己写死「多久算久」
      statusStaleAfterMs: STATUS_STALE_AFTER_MS,
      // 管理端据此决定是否显示 age 加密链接与一键导入按钮
      capabilities: { age: ageCapabilities(resolveAgeConfig(env)) },
    });
  }

  /**
   * 新版本检测。
   *
   * 检测在 Worker 侧做而不是浏览器直连 GitHub：出口不受用户网络影响，也不需要在
   * 浏览器里跨域拉第三方域名。结果按 6 小时缓存，前端每次打开页面问一次即可。
   */
  if (path === "/api/update-check" && method === "GET") {
    const result = await checkForUpdate({
      fetchText: pipelineDeps.fetchText,
      readCache: () => store.getUpdateCheck(),
      writeCache: (record) => store.putUpdateCheck(record),
      userAgent: pipelineDeps.defaultUserAgent,
      now: pipelineDeps.now,
    });
    return json({
      currentVersion: pkg.version,
      latestVersion: result.latestVersion,
      updateAvailable: isNewerVersion(result.latestVersion, pkg.version),
      checkedAt: result.checkedAt,
      releaseUrl: REPOSITORY_RELEASES_URL,
    });
  }

  if (path === "/api/sources/order" && method === "PUT") {
    const ids = readOrderIds(await readJsonBody(request, BODY_LIMITS.small));
    return json({ sources: await store.reorderSources(ids) });
  }

  if (path === "/api/sources" && method === "PUT") {
    const body = await readJsonBody(request, BODY_LIMITS.sources);
    const inputs = await validateSources(body);
    const baseUpdatedAt = readBaseUpdatedAt(requireObjectBody(body), url);
    const sources = await store.saveSources(inputs, { baseUpdatedAt });
    await rebuildManualSourceSnapshots(pipelineDeps, sources);
    // 保存源会同步剔除订阅里指向已删除源的绑定，这里一并返回最新订阅列表供管理端立即更新。
    // 若历史订阅因密钥丢失无法解密，不能让已经成功的源保存变成 500，降级省略 subscriptions 字段即可。
    let subscriptions: SubscriptionDto[] | undefined;
    try {
      subscriptions = await store.listSubscriptions(url.origin);
    } catch (err) {
      console.warn(
        `[subboost] 保存源后读取订阅失败，响应省略 subscriptions：${
          err instanceof Error ? err.name : "Error"
        }`
      );
    }
    return json({ sources, ...(subscriptions ? { subscriptions } : {}) });
  }

  if (path === "/api/dashboard" && method === "GET") {
    const [sources, subscriptions, status] = await Promise.all([
      store.listSources(),
      store.listSubscriptions(url.origin),
      store.getStatus(),
    ]);
    // 批量读：N 个源只消耗 ⌈N/100⌉ 次 KV 操作，而不是 N 次往返（store.getSnapshots 分片）
    const snapshotList = await store.getSnapshots(sources.map((source) => source.id));
    const snapshots = new Map<string, SnapshotRecord | null>(
      sources.map((source, index) => [source.id, snapshotList[index] ?? null])
    );
    return json(
      buildDashboardStats({
        sources,
        subscriptions,
        status,
        snapshots,
        generatedAt: pipelineDeps.now().toISOString(),
      })
    );
  }

  // 解析一段节点文本，供「导入节点」时预览名称与协议
  if (path === "/api/nodes/parse" && method === "POST") {
    const body = requireObjectBody(await readJsonBody(request, BODY_LIMITS.large));
    const text = stringField(body.text);
    if (new TextEncoder().encode(text).byteLength > MAX_MANUAL_TEXT_BYTES) {
      throw new ApiError(400, "VALIDATION_ERROR", "节点文本超过 512 KiB");
    }
    if (!text.trim()) {
      return json({ nodes: [], totalParsed: 0, totalFailed: 0, errors: [] });
    }
    await ensureIpCountryReady();
    let parsed;
    try {
      parsed = parseSubscription(text);
    } catch (err) {
      const errorName = err instanceof Error ? err.name : "Error";
      throw new ApiError(400, "VALIDATION_ERROR", `解析失败: ${errorName}`);
    }
    return json({
      nodes: collectNodeSummaries(parsed.nodes, sanitizeNodeRenames(body.renames)),
      totalParsed: parsed.totalParsed,
      totalFailed: parsed.totalFailed,
      errors: parsed.errors.slice(0, MAX_PARSE_ERRORS),
    });
  }


  /*
   * 预览监控实例里有哪些服务器，供「只监控这些服务器」勾选。
   *
   * 服务器 id 是上游生成的 UUID，用户没法从监控面板抄出来，所以必须由后端代拉一次。
   * 这里只读不写：不改任何源、不落快照，失败也只是把上游错误原样回给表单。
   */
  if (path === "/api/monitor/servers" && method === "POST") {
    const body = requireObjectBody(await readJsonBody(request, BODY_LIMITS.small));
    const baseUrl = stringField(body.baseUrl).trim();
    if (!baseUrl) {
      throw new ApiError(400, "VALIDATION_ERROR", "监控地址不能为空");
    }
    const validation = validatePublicHttpUrl(baseUrl);
    if (!validation.ok) {
      throw new ApiError(400, "VALIDATION_ERROR", validation.reason);
    }
    const appPassword = stringField(body.appPassword).trim();
    if (appPassword.length > MAX_MONITOR_APP_PASSWORD_LENGTH) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        `访问口令长度不能超过 ${MAX_MONITOR_APP_PASSWORD_LENGTH} 字符`
      );
    }

    const pipelineDeps = buildPipelineDeps(env, deps);
    const fetched = await fetchMonitorServers(
      { baseUrl: baseUrl.replace(/\/+$/, ""), ...(appPassword ? { appPassword } : {}) },
      pipelineDeps
    );
    if (!fetched.ok) {
      // 上游不可达属于「用户填错了地址或站点没开」，用 400 而不是 500
      throw new ApiError(400, "VALIDATION_ERROR", `拉取服务器列表失败：${fetched.error}`);
    }

    return json({
      servers: fetched.servers.map((server) => {
        const limitGb = parseTrafficLimitGb(server.traffic_limit);
        const usedBytes = computeTrafficUsageBytes(
          server.net_rx_monthly,
          server.net_tx_monthly,
          server.traffic_calc_type
        );
        return {
          id: typeof server.id === "string" ? server.id : "",
          name: typeof server.name === "string" ? server.name : "",
          ...(typeof server.region === "string" && server.region ? { region: server.region } : {}),
          ...(limitGb !== undefined ? { limitGb } : {}),
          usedBytes,
          // 与节点名同源的预览文案，前端不必再实现一遍格式化
          preview: formatMonitorTrafficNodeName(server, 0) ?? "",
        };
      }),
    });
  }
  // 某个源当前的节点列表（含已应用的重命名），用于节点改名与仪表板
  /*
   * 某条订阅可勾选的监控信息节点。
   *
   * 只读快照、不抓上游：这个列表用于「订阅里勾选要哪几台」，而节点集合来自源最近
   * 一次刷新，勾选时再打上游会让打开表单就产生一次外部请求。源还没快照时返回空数组，
   * 前端提示先刷新源。
   */
  const monitorNodesMatch = /^\/api\/subscriptions\/([^/]+)\/monitor-nodes$/.exec(path);
  if (monitorNodesMatch && method === "GET") {
    const subscriptionId = decodeURIComponent(monitorNodesMatch[1]);
    const stored = (await store.listStoredSubscriptions()).find((item) => item.id === subscriptionId);
    if (!stored) throw new ApiError(404, "NOT_FOUND", "订阅不存在");

    const sources = await store.listSources();
    const monitorSources = targetMonitorSources(stored, sources);
    const snapshots = await store.getSnapshots(monitorSources.map((source) => source.id));

    const nodes: Array<{ sourceId: string; sourceName: string; name: string; serverId?: string }> = [];
    await ensureIpCountryReady();
    const storedSelected = stored.monitorNodeIds ?? [];
    // 旧白名单按完整展示名存储，流量刷新或改名后会失配：回显时归一化为服务器 id，
    // 用户在弹窗里保存一次就完成迁移。
    const selectedCores = new Set(storedSelected.map(monitorNameCore));
    const normalizedSelected: string[] = [];
    const seen = new Set<string>();
    for (let index = 0; index < monitorSources.length; index += 1) {
      const source = monitorSources[index];
      const snapshot = snapshots[index];
      if (!snapshot) continue;
      const resolved = resolveNodeNames(
        snapshot.nodes,
        source.nodeRenames,
        source.nodeNameTemplate,
        source.name
      );
      for (const node of snapshot.nodes) {
        const name = getResolvedNodeName(resolved, node)?.name ?? node.name;
        if (typeof name !== "string" || !name || seen.has(name)) continue;
        seen.add(name);
        // 服务器 id 跟着返回：订阅勾选存它，改名或流量刷新都不会失配
        const serverId = monitorServerIdOf(node);
        const value = serverId || name;
        const selected =
          storedSelected.length > 0 &&
          (storedSelected.includes(name) ||
            (serverId !== "" && storedSelected.includes(serverId)) ||
            selectedCores.has(monitorNameCore(name)));
        if (selected && !normalizedSelected.includes(value)) normalizedSelected.push(value);
        nodes.push({
          sourceId: source.id,
          sourceName: source.name,
          name,
          ...(serverId ? { serverId } : {}),
        });
      }
    }

    return json({ nodes, selected: storedSelected.length === 0 ? [] : normalizedSelected });
  }

  const sourceNodesMatch = /^\/api\/sources\/([^/]+)\/nodes$/.exec(path);
  if (sourceNodesMatch && method === "GET") {
    const sourceId = decodeURIComponent(sourceNodesMatch[1]);
    const sources = await store.listSources();
    const source = sources.find((item) => item.id === sourceId);
    if (!source) throw new ApiError(404, "NOT_FOUND", "源不存在");

    const snapshot = await store.getSnapshot(source.id);
    let nodes = snapshot?.nodes ?? [];
    let parseErrors = snapshot?.parseErrors ?? [];
    // 手动源还没快照时直接解析文本，编辑改名时也能立刻看到节点
    if (!snapshot && source.kind === "manual") {
      try {
        const parsed = parseSubscription(source.manualText ?? "");
        nodes = parsed.nodes;
        parseErrors = parsed.errors.slice(0, MAX_PARSE_ERRORS);
      } catch {
        nodes = [];
        parseErrors = [];
      }
    }

    const rawNodes = nodes;
    const rawFilter = source.nodeNameFilter;
    const filterResult = rawFilter?.enabled
      ? resolveNodeNameFilter(rawNodes, normalizeNodeNameFilterConfig(rawFilter))
      : { effectiveNodes: rawNodes, excludedCount: 0, rawCount: rawNodes.length };
    const useRaw = url.searchParams.get("raw") === "1";
    const outputNodes = useRaw ? rawNodes : filterResult.effectiveNodes;

    await ensureIpCountryReady();
    return json({
      source: {
        id: source.id,
        name: source.name,
        kind: source.kind,
        enabled: source.enabled,
        refreshEnabled: source.refreshEnabled ?? source.enabled,
        nodeRenames: source.nodeRenames ?? {},
        nodeNameTemplate: source.nodeNameTemplate ?? "",
        ...(source.nodeNameFilter ? { nodeNameFilter: source.nodeNameFilter } : {}),
      },
      fetchedAt: snapshot?.fetchedAt ?? null,
      nodeCount: outputNodes.length,
      rawNodeCount: filterResult.rawCount,
      excludedCount: filterResult.excludedCount,
      renamedCount: countRenamedNodes(outputNodes, source.nodeRenames, source.nodeNameTemplate, source.name),
      nodes: collectNodeSummaries(outputNodes, source.nodeRenames, source.nodeNameTemplate, source.name),
      parseErrors,
    });
  }

  // 某条订阅的节点列表（按已保存的自定义顺序排好）：生成配置页「节点排序」画布用。
  // 与订阅生成走同一条合并链路，画布序号即输出顺序。
  const subscriptionNodesMatch = /^\/api\/subscriptions\/([^/]+)\/nodes$/.exec(path);
  if (subscriptionNodesMatch && method === "GET") {
    const subscriptionId = decodeURIComponent(subscriptionNodesMatch[1]);
    const subscription = (await store.listStoredSubscriptions()).find((item) => item.id === subscriptionId);
    if (!subscription) throw new ApiError(404, "NOT_FOUND", "订阅不存在");
    // order=source 供画布「重置为源顺序」使用：跳过自定义顺序，与清空 nodeOrder 后的输出一致
    const order = url.searchParams.get("order") === "source" ? "source" : "saved";
    return json(await loadSubscriptionNodes(pipelineDeps, subscription, { order }));
  }

  // 用草稿配置试生成：只读，不抓上游、不写缓存，供管理端保存前校验
  if (path === "/api/config/preview" && method === "POST") {
    const body = requireObjectBody(await readJsonBody(request, BODY_LIMITS.large));
    if (!isPlainObject(body.config)) {
      throw new ApiError(400, "VALIDATION_ERROR", "config 必须是 JSON 对象");
    }
    // 带 subscriptionId 时按这条订阅的节点范围与链勾选试生成，与它实际下发的结果一致
    const subscriptionId = stringField(body.subscriptionId).trim();
    let subscription: StoredSubscription | undefined;
    if (subscriptionId) {
      const stored = (await store.listStoredSubscriptions()).find((item) => item.id === subscriptionId);
      if (!stored) throw new ApiError(404, "NOT_FOUND", "订阅不存在");
      subscription = stored;
    }
    const result = await previewConfig(pipelineDeps, body.config, subscription ? { subscription } : {});
    if (!result.ok) throw new ApiError(400, "VALIDATION_ERROR", result.error);
    return json(result.preview);
  }

  if (path === "/api/config/proxy-groups" && method === "GET") {
    const includeDisabledParam = url.searchParams.get("includeDisabled");
    const includeDisabled = includeDisabledParam === "1" || includeDisabledParam === "true";
    const { config } = await readConfigTarget(store, url);
    return json(describeProxyGroups(config, { includeDisabled }));
  }

  if (path === "/api/config/custom-rules" && method === "GET") {
    const { config } = await readConfigTarget(store, url);
    return json(describeCustomRules(config));
  }

  if (path === "/api/config/custom-rules" && method === "POST") {
    const body = requireObjectBody(await readJsonBody(request, BODY_LIMITS.large));
    const target = await readConfigTarget(store, url);
    const result = upsertCustomRulesInConfig(target.config, body);
    if (!result.ok) {
      throw new ApiError(400, "VALIDATION_ERROR", result.error);
    }
    if (result.changed) {
      await writeConfigTarget(store, target, result.config);
    }
    return json({
      changed: result.changed,
      added: result.added,
      updated: result.updated,
      unchanged: result.unchanged,
      ...result.state,
    });
  }

  if (path === "/api/config/custom-rules" && method === "DELETE") {
    const body = requireObjectBody(await readJsonBody(request, BODY_LIMITS.small));
    const target = await readConfigTarget(store, url);
    const result = deleteCustomRulesFromConfig(target.config, body);
    if (!result.ok) {
      throw new ApiError(
        result.status,
        result.status === 404 ? "NOT_FOUND" : "VALIDATION_ERROR",
        result.error
      );
    }
    await writeConfigTarget(store, target, result.config);
    return json({ deleted: result.deleted, ...result.state });
  }

  if (path === "/api/config/custom-rules/match" && (method === "GET" || method === "POST")) {
    const input =
      method === "GET"
        ? {
            url: url.searchParams.get("url") ?? undefined,
            host: url.searchParams.get("host") ?? undefined,
            port: url.searchParams.get("port") ?? undefined,
          }
        : (() => {
            return readJsonBody(request, BODY_LIMITS.small).then((raw) => {
              const body = requireObjectBody(raw);
              return { url: body.url, host: body.host, port: body.port };
            });
          })();
    const resolvedInput = await input;
    const { config } = await readConfigTarget(store, url);
    const result = matchConfigRules(config, resolvedInput);
    if (!result.ok) {
      throw new ApiError(400, "VALIDATION_ERROR", result.error);
    }
    return json({
      input: result.input,
      exact: result.exact,
      matched: result.matched,
      matches: result.matches,
      precedingRuleSets: result.precedingRuleSets,
      fallback: result.fallback,
      note: result.note,
    });
  }

  if (path === "/api/config/custom-rules/dedupe" && method === "POST") {
    const body = requireObjectBody(await readJsonBody(request, BODY_LIMITS.small));
    const target = await readConfigTarget(store, url);
    const result = dedupeCustomRulesInConfig(target.config, { scope: body.scope });
    if (!result.ok) {
      throw new ApiError(400, "VALIDATION_ERROR", result.error);
    }
    if (result.changed) {
      await writeConfigTarget(store, target, result.config);
    }
    return json({
      changed: result.changed,
      removedCount: result.removedCount,
      removed: result.removed,
      ...result.state,
    });
  }

  const customRuleIdMatch = /^\/api\/config\/custom-rules\/([^/]+)$/.exec(path);
  if (customRuleIdMatch && path !== "/api/config/custom-rules/match" && method === "DELETE") {
    let id: string;
    try {
      id = decodeURIComponent(customRuleIdMatch[1]);
    } catch {
      throw new ApiError(404, "NOT_FOUND", "未找到匹配的自定义规则");
    }
    const target = await readConfigTarget(store, url);
    const result = deleteCustomRulesFromConfig(target.config, { id });
    if (!result.ok) {
      throw new ApiError(
        result.status,
        result.status === 404 ? "NOT_FOUND" : "VALIDATION_ERROR",
        result.error
      );
    }
    await writeConfigTarget(store, target, result.config);
    return json({ deleted: result.deleted, ...result.state });
  }

  if (path === "/api/config" && method === "PUT") {
    const body = await readJsonBody(request, BODY_LIMITS.large);
    const candidate = requireObjectBody(body);
    // 生成侧对脏值一律回退默认值，所以必须在写入前拦下明显不对的类型，
    // 否则非法配置会静默进 KV，只在每次生成时兜底
    const validation = validateConfigInput(candidate);
    if (!validation.ok) {
      const detail = validation.issues
        .map((item) => (item.path ? `${item.path} ${item.message}` : item.message))
        .join("；");
      throw new ApiError(400, "VALIDATION_ERROR", `配置校验失败：${detail}`);
    }
    const config = validation.config;
    await store.putConfig(config);
    return json({ config, configIsDefault: false });
  }

  if (path === "/api/config" && method === "DELETE") {
    await store.resetConfig();
    const { config } = await store.getConfig();
    return json({ config, configIsDefault: true });
  }

  if (path === "/api/subscriptions/order" && method === "PUT") {
    const ids = readOrderIds(await readJsonBody(request, BODY_LIMITS.small));
    return json({ subscriptions: await store.reorderSubscriptions(ids, url.origin) });
  }

  if (path === "/api/subscriptions" && method === "POST") {
    const body = requireObjectBody(await readJsonBody(request, BODY_LIMITS.small));
    const name = stringField(body.name).trim();
    if (name.length < 1 || name.length > SUBSCRIPTION_NAME_MAX_LENGTH) {
      throw new ApiError(400, "VALIDATION_ERROR", "订阅名称长度必须在 1 到 80 字符之间");
    }
    const rawSourceIds = body.sourceIds;
    if (rawSourceIds !== undefined && !Array.isArray(rawSourceIds)) {
      throw new ApiError(400, "VALIDATION_ERROR", "sourceIds 必须是数组");
    }
    const sourceIds = Array.isArray(rawSourceIds)
      ? rawSourceIds.filter((value): value is string => typeof value === "string")
      : [];
    const sourceMode = parseSourceMode(body.sourceMode, sourceIds.length === 0 ? "all" : "explicit");
    // 新建的订阅一律跟随默认配置，可勾选的链也就是默认配置里的链
    const chainIds = validateChainIds(body.chainIds, (await store.getConfig()).config);
    const monitorNodeIds = validateMonitorNodeIds(body.monitorNodeIds);

    const existing = await store.listStoredSubscriptions();
    if (existing.length >= MAX_SUBSCRIPTIONS) {
      throw new ApiError(400, "VALIDATION_ERROR", `最多允许 ${MAX_SUBSCRIPTIONS} 条订阅`);
    }

    const { dto, token, ageToken } = await store.createSubscription(
      {
        name,
        sourceIds,
        sourceMode,
        chainIds,
        monitorNodeIds,
      },
      { baseUpdatedAt: readBaseUpdatedAt(body, url) }
    );
    // 用本次创建的凭据组装链接，避免多订阅时误取列表首项
    return json(
      {
        subscription: {
          ...dto,
          link: `${url.origin}/sub/${token}`,
          ageLink: `${url.origin}/age/${ageToken}`,
        },
      },
      201
    );
  }

  const rotateMatch = /^\/api\/subscriptions\/([^/]+)\/rotate$/.exec(path);
  if (rotateMatch && method === "POST") {
    const subscription = await store.rotateSubscriptionToken(
      decodeURIComponent(rotateMatch[1]),
      url.origin,
      { baseUpdatedAt: readBaseUpdatedAt({}, url) }
    );
    if (!subscription) throw new ApiError(404, "NOT_FOUND", "订阅不存在");
    return json({ subscription });
  }

  // 轮换短链：签发新短码并作废旧码，token 链接不变；每次调用都换新码，与 POST /short-link 的幂等语义不同
  const shortRotateMatch = /^\/api\/subscriptions\/([^/]+)\/short-link\/rotate$/.exec(path);
  if (shortRotateMatch && method === "POST") {
    const subscription = await store.rotateShortLink(
      decodeURIComponent(shortRotateMatch[1]),
      url.origin,
      { baseUpdatedAt: readBaseUpdatedAt({}, url) }
    );
    if (!subscription) throw new ApiError(404, "NOT_FOUND", "订阅不存在");
    return json({ subscription });
  }

  // 短链：每条订阅最多一条，重复生成幂等（返回同一个码），DELETE 为撤销
  const shortLinkMatch = /^\/api\/subscriptions\/([^/]+)\/short-link$/.exec(path);
  if (shortLinkMatch && (method === "POST" || method === "DELETE")) {
    const id = decodeURIComponent(shortLinkMatch[1]);
    const baseUpdatedAt = readBaseUpdatedAt({}, url);
    const subscription =
      method === "POST"
        ? await store.createShortLink(id, url.origin, { baseUpdatedAt })
        : await store.revokeShortLink(id, url.origin, { baseUpdatedAt });
    if (!subscription) throw new ApiError(404, "NOT_FOUND", "订阅不存在");
    return json({ subscription });
  }

  const subscriptionIdMatch = /^\/api\/subscriptions\/([^/]+)$/.exec(path);

  // 随时修改订阅的名称、所含源、绑定方式与生成配置；链接不变，但会丢弃旧缓存以便按新设置重新生成
  if (subscriptionIdMatch && method === "PATCH") {
    const id = decodeURIComponent(subscriptionIdMatch[1]);
    // 请求体可能带着整份生成配置，上限与 PUT /api/config 对齐
    const body = requireObjectBody(await readJsonBody(request, BODY_LIMITS.large));
    const baseUpdatedAt = readBaseUpdatedAt(body, url);
    const subs = await store.listStoredSubscriptions();
    if (baseUpdatedAt !== undefined && baseUpdatedAt !== latestUpdatedAt(subs)) {
      throw new ApiError(409, "CONFLICT", "数据已被其他标签页修改，请刷新后重试");
    }
    const previous = subs.find((item) => item.id === id);
    if (!previous) throw new ApiError(404, "NOT_FOUND", "订阅不存在");
    const patch: {
      name?: string;
      sourceIds?: string[];
      sourceMode?: SubscriptionSourceMode;
      chainIds?: string[];
      monitorNodeIds?: string[];
      customConfigEnabled?: boolean;
      customConfig?: SubscriptionConfig;
    } = readCustomConfigPatch(body, previous);

    if (body.sourceMode !== undefined) {
      patch.sourceMode = parseSourceMode(body.sourceMode, "all");
    }

    if (body.name !== undefined) {
      const name = stringField(body.name).trim();
      if (name.length < 1 || name.length > SUBSCRIPTION_NAME_MAX_LENGTH) {
        throw new ApiError(400, "VALIDATION_ERROR", "订阅名称长度必须在 1 到 80 字符之间");
      }
      patch.name = name;
    }

    if (body.sourceIds !== undefined) {
      if (!Array.isArray(body.sourceIds)) {
        throw new ApiError(400, "VALIDATION_ERROR", "sourceIds 必须是数组");
      }
      const sourceIds = [
        ...new Set(body.sourceIds.filter((value): value is string => typeof value === "string")),
      ];
      const sources = await store.listSources();
      const known = new Set(sources.map((source) => source.id));
      const unknown = sourceIds.filter((sourceId) => !known.has(sourceId));
      if (unknown.length > 0) {
        // 客户端拿到的源列表可能是旧的：指出这些 id 已不存在，提示刷新后重选，避免只看到一串乱码 id
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          `源不存在：${unknown.slice(0, 3).join("、")}（源可能已被删除，请刷新页面后重新选择）`
        );
      }
      patch.sourceIds = sourceIds;
    }

    if (body.chainIds !== undefined) {
      // 链按保存后生效的配置校验：这次请求可能同时改了自定义配置的开关或内容
      const nextEnabled = patch.customConfigEnabled ?? previous.customConfigEnabled === true;
      const nextConfig =
        patch.customConfig ??
        (await store.effectiveSubscriptionConfig({ ...previous, customConfigEnabled: nextEnabled }));
      patch.chainIds = validateChainIds(body.chainIds, nextConfig);
    }

    if (body.monitorNodeIds !== undefined) {
      patch.monitorNodeIds = validateMonitorNodeIds(body.monitorNodeIds);
    }

    const subscription = await store.updateSubscription(id, patch, url.origin, { baseUpdatedAt });
    if (!subscription) throw new ApiError(404, "NOT_FOUND", "订阅不存在");
    return json({ subscription });
  }

  if (subscriptionIdMatch && method === "DELETE") {
    const deleted = await store.deleteSubscription(decodeURIComponent(subscriptionIdMatch[1]), {
      baseUpdatedAt: readBaseUpdatedAt({}, url),
    });
    if (!deleted) throw new ApiError(404, "NOT_FOUND", "订阅不存在");
    return withSecurityHeaders(new Response(null, { status: 204 }));
  }

  if (path === "/api/refresh" && method === "POST") {
    const result = await refreshAll(pipelineDeps, { trigger: "manual" });
    if ("skipped" in result) {
      throw new ApiError(409, "REFRESH_IN_PROGRESS", "刷新进行中");
    }
    return json({ status: result.status });
  }

  const sourceRefreshMatch = /^\/api\/sources\/([^/]+)\/refresh$/.exec(path);
  if (sourceRefreshMatch && method === "POST") {
    let sourceId: string;
    try {
      sourceId = decodeURIComponent(sourceRefreshMatch[1]);
    } catch {
      throw new ApiError(404, "NOT_FOUND", "源不存在");
    }
    const result = await refreshSingleSource(pipelineDeps, {
      sourceId,
      trigger: "manual",
    });
    if ("skipped" in result) {
      throw new ApiError(409, "REFRESH_IN_PROGRESS", "刷新进行中");
    }
    if ("notFound" in result) {
      throw new ApiError(404, "NOT_FOUND", "源不存在");
    }
    return json({ status: result.status });
  }

  const subscriptionRefreshMatch = /^\/api\/subscriptions\/([^/]+)\/refresh$/.exec(path);
  if (subscriptionRefreshMatch && method === "POST") {
    let subscriptionId: string;
    try {
      subscriptionId = decodeURIComponent(subscriptionRefreshMatch[1]);
    } catch {
      throw new ApiError(404, "NOT_FOUND", "订阅不存在");
    }
    const result = await refreshSingleSubscription(pipelineDeps, {
      subscriptionId,
      trigger: "manual",
    });
    if ("skipped" in result) {
      throw new ApiError(409, "REFRESH_IN_PROGRESS", "刷新进行中");
    }
    if ("notFound" in result) {
      throw new ApiError(404, "NOT_FOUND", "订阅不存在");
    }
    return json({ status: result.status });
  }

  if (path.startsWith("/api/")) {
    throw new ApiError(404, "NOT_FOUND", "接口不存在");
  }

  throw new ApiError(404, "NOT_FOUND", "接口不存在");
}

function textResponse(
  body: string,
  status: number,
  extraHeaders?: Record<string, string>,
  omitBody = false
): Response {
  const headers = new Headers({
    "content-type": "text/plain;charset=utf-8",
    ...extraHeaders,
  });
  return withSecurityHeaders(new Response(omitBody ? null : body, { status, headers }));
}

/** 落地页用：`noindex` + 不缓存，避免分享链接被中间层或搜索引擎留存 */
function htmlResponse(body: string, omitBody = false): Response {
  const headers = new Headers({
    "content-type": "text/html;charset=utf-8",
    "content-security-policy": WORKER_DOCUMENT_CSP,
    "x-robots-tag": "noindex",
  });
  return withSecurityHeaders(new Response(omitBody ? null : body, { status: 200, headers }));
}

/**
 * 只有浏览器会带 `text/html` 的 Accept：这类请求要的是能点的页面。
 * 订阅客户端与 curl 的 Accept 里没有 text/html，继续走 302 深链，保持原有行为。
 */
function prefersHtml(request: Request): boolean {
  return (request.headers.get("accept") ?? "").includes("text/html");
}

/**
 * If-None-Match 匹配：支持弱校验前缀（W/）、逗号分隔的多值与 "*"。
 */
function matchesETag(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const normalized = etag.replace(/^W\//, "");
  return ifNoneMatch.split(",").some((raw) => {
    const candidate = raw.trim().replace(/^W\//, "");
    return candidate === "*" || candidate === normalized;
  });
}

type SubscriptionFormat = "yaml" | "b64" | "v2rayn";
type AgeSubscriptionFormat = "age" | "age-armor";

/**
 * 非 AGE 订阅入口的 `?format=` 只认这几个输出形态；其余值（含乱填或旧 `age`）一律按默认 YAML 处理。
 *
 * - `b64`：一行一个标准分享链接，整体 Base64；
 * - `v2rayn`：同上，但能无损表达的节点写成 v2rayN 内部链接（`v2rayn://`），
 *   保留端口跳跃间隔、上下行带宽等标准链接装不下的字段。
 */
function parseSubscriptionFormat(value: string | null): SubscriptionFormat {
  return value === "b64" || value === "v2rayn" ? value : "yaml";
}

/** `/age/<ageToken>` 只支持密文输出：`?format=armor` 或 `?format=age-armor` 返回 PEM 文本，其余一律二进制 */
function parseAgeSubscriptionFormat(value: string | null): AgeSubscriptionFormat {
  return value === "armor" || value === "age-armor" ? "age-armor" : "age";
}

type SubscriptionEntry = {
  /** 应用名（`env.APP_NAME`），落地页页头用 */
  appName: string;
  age: AgeResolution;
  format: SubscriptionFormat;
  target: ImportTargetId | null;
  env: Env;
  /** 按 token / 短码生成或读取订阅缓存 */
  resolve: () => Promise<GetOrGenerateResult>;
  /** 只查订阅是否存在：深链跳转不该触发上游抓取 */
  findStored: () => Promise<StoredSubscription | null>;
};

/**
 * 非 AGE 订阅输出（`/sub/<token>` 与 `/s/<code>` 共用）。
 * 配了合法公钥且打开 `AGE_ONLY` 时禁用全部非 AGE 入口，只允许走独立 `/age/<ageToken>`。
 */
async function handleSubscription(request: Request, entry: SubscriptionEntry): Promise<Response> {
  const isHead = request.method.toUpperCase() === "HEAD";
  const encryptedOnly = entry.age.status === "ok" && entry.age.only;

  if (encryptedOnly) {
    // 在查订阅之前就拒绝，不泄漏某条订阅是否存在
    return textResponse("Encrypted output only", 403, undefined, isHead);
  }

  if (entry.target) {
    // 一键导入只做「订阅存在 + 拼深链」，不生成 YAML、不做加密。
    // 管理端的一键导入按钮直接给客户端 scheme，不走这里；这里服务分享出去的 `?target=` 链接。
    let stored: StoredSubscription | null;
    try {
      stored = await entry.findStored();
    } catch {
      return textResponse("Internal error", 500, undefined, isHead);
    }
    if (!stored) return textResponse("Not found", 404, undefined, isHead);

    const plainUrl = new URL(request.url);
    plainUrl.searchParams.delete("target");
    const link = plainUrl.toString();

    // 浏览器直接打开这条链接时不能 302：跨 scheme 的导航必须有用户手势，否则被静默拦掉，
    // 页面停在空白（issue #60）。给浏览器一个可点击的落地页，302 只留给非浏览器请求。
    if (prefersHtml(request)) {
      return htmlResponse(
        buildImportLandingPage({
          appName: entry.appName,
          link,
          name: stored.name,
          target: entry.target,
        }),
        isHead
      );
    }

    const location = buildImportDeepLink(entry.target, { url: link, name: stored.name });
    return withSecurityHeaders(
      new Response(null, {
        status: 302,
        headers: {
          location,
          "cache-control": "no-store",
          "x-robots-tag": "noindex",
        },
      })
    );
  }

  let result: GetOrGenerateResult;
  try {
    result = await entry.resolve();
  } catch {
    // /sub/* 与 /s/* 的非 200 响应体一律为纯文本，不使用 JSON 错误体
    return textResponse("Internal error", 500, undefined, isHead);
  }

  if (result.kind === "not-found") {
    recordMetric(entry.env, { name: "subscription", result: "not-found" });
    return textResponse("Not found", 404, undefined, isHead);
  }
  if (result.kind === "no-nodes") {
    recordMetric(entry.env, { name: "subscription", result: "no-nodes" });
    return textResponse("No nodes available", 503, { "Retry-After": "600" }, isHead);
  }
  recordMetric(entry.env, { name: "subscription", result: "ok" });

  if (entry.format === "b64") {
    return buildShareLinksSubscriptionResponse(result, result.cache.shareLinks ?? "", isHead);
  }

  if (entry.format === "v2rayn") {
    return buildShareLinksSubscriptionResponse(result, result.cache.v2raynLinks ?? "", isHead);
  }

  const etag = await buildCacheETag(result.cache);
  const headers = buildSubscriptionResponseHeaders(result.sub.name, result.info ?? {}, {
    // 允许客户端/中间层存副本，但每次使用前必须回源校验（配合 ETag 走 304）
    cacheControl: "private, no-cache",
    cacheExpirySeconds: 43200,
    autoUpdateIntervalSeconds: 43200,
    isAdmin: false,
  });
  headers["etag"] = etag;
  headers["x-robots-tag"] = "noindex";

  // 客户端带上 If-None-Match 且内容没变时只回 304，省掉整个 YAML 的传输量
  if (matchesETag(request.headers.get("if-none-match"), etag)) {
    return withSecurityHeaders(new Response(null, { status: 304, headers }));
  }

  const response = new Response(isHead ? null : result.cache.yaml, { status: 200, headers });
  return withSecurityHeaders(response);
}

/** AGE 专用入口（`/age/<ageToken>`）：只返回 age 密文，绝不因参数输出明文 */
async function handleAgeSubscription(
  request: Request,
  entry: {
    age: AgeResolution;
    format: AgeSubscriptionFormat;
    env: Env;
    resolve: () => Promise<GetOrGenerateResult>;
  }
): Promise<Response> {
  const isHead = request.method.toUpperCase() === "HEAD";
  if (entry.age.status === "disabled") {
    return textResponse("Age recipient not configured", 503, undefined, isHead);
  }
  if (entry.age.status === "invalid") {
    return textResponse("Age recipient invalid", 503, undefined, isHead);
  }

  let result: GetOrGenerateResult;
  try {
    result = await entry.resolve();
  } catch {
    return textResponse("Internal error", 500, undefined, isHead);
  }
  if (result.kind === "not-found") {
    recordMetric(entry.env, { name: "subscription", result: "not-found" });
    return textResponse("Not found", 404, undefined, isHead);
  }
  if (result.kind === "no-nodes") {
    recordMetric(entry.env, { name: "subscription", result: "no-nodes" });
    return textResponse("No nodes available", 503, { "Retry-After": "600" }, isHead);
  }
  recordMetric(entry.env, { name: "subscription", result: "ok" });

  return await buildAgeSubscriptionResponse(
    result,
    entry.age.recipients,
    entry.format,
    isHead
  );
}

/** age 加密输出：默认二进制，`?format=armor` 或 `?format=age-armor` 给 PEM 文本 */
async function buildAgeSubscriptionResponse(
  result: Extract<GetOrGenerateResult, { kind: "ok" }>,
  recipients: string[],
  format: AgeSubscriptionFormat,
  isHead: boolean
): Promise<Response> {
  let body: Uint8Array | string;
  try {
    const encrypted = await encryptAge({ plaintext: result.cache.yaml, recipients });
    body = format === "age-armor" ? armorAge(encrypted) : encrypted;
  } catch {
    return textResponse("Internal error", 500, undefined, isHead);
  }

  const headers = buildSubscriptionResponseHeaders(result.sub.name, result.info ?? {}, {
    // 密文每次都不一样（随机 file key 与 payload nonce），不发 ETag、不进任何缓存
    cacheControl: "no-store",
    cacheExpirySeconds: 43200,
    autoUpdateIntervalSeconds: 43200,
    isAdmin: false,
    fileNameSuffix: ".yaml.age",
  });
  headers["content-type"] =
    format === "age-armor" ? "text/plain;charset=utf-8" : "application/octet-stream";
  headers["x-robots-tag"] = "noindex";

  // Uint8Array 在运行时就是合法的 BodyInit，只是 TS 6 的泛型把 buffer 类型收得过窄
  const payload = isHead ? null : (body as BodyInit);
  return withSecurityHeaders(new Response(payload, { status: 200, headers }));
}

/**
 * 只认分享链接的客户端订阅正文（`?format=b64` 与 `?format=v2rayn` 共用）。
 *
 * - `b64`：一行一个标准分享链接（`ss://` / `vmess://` / `hysteria2://` …）；
 * - `v2rayn`：能无损表达的节点写成 v2rayN 内部链接（`v2rayn://`），其余回落标准链接，
 *   这样端口跳跃间隔、上下行带宽、证书这些标准链接里没有的字段也能带过去。
 *
 * 给只认分享链接的客户端用（v2rayN / v2rayNG / Shadowrocket）：它们按 `ss://`
 * `vmess://` 这类前缀分派解析器，喂 Clash YAML 会「导入成功但节点列表为空」。
 * 不发 ETag：正文是 YAML 的派生物，节点没变时客户端多拉一次也只是几十 KB。
 */
function buildShareLinksSubscriptionResponse(
  result: Extract<GetOrGenerateResult, { kind: "ok" }>,
  body: string,
  isHead: boolean
): Response {
  // 一个节点都序列化不了（wireguard / 无源订阅的占位节点）：与 no-nodes 一样回 503，
  // 让客户端继续用旧配置，而不是拿一份空订阅把节点列表清空。
  if (!body) return textResponse("No nodes available", 503, { "Retry-After": "600" }, isHead);

  const headers = buildSubscriptionResponseHeaders(result.sub.name, result.info ?? {}, {
    cacheControl: "private, no-cache",
    cacheExpirySeconds: 43200,
    autoUpdateIntervalSeconds: 43200,
    isAdmin: false,
    fileNameSuffix: ".txt",
  });
  headers["content-type"] = "text/plain;charset=utf-8";
  headers["x-robots-tag"] = "noindex";
  return withSecurityHeaders(new Response(isHead ? null : body, { status: 200, headers }));
}

async function routeOnce(
  request: Request,
  env: Env,
  deps: RouterDeps = {}
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  try {
    // 边缘显式说明这次是明文 HTTP 时立刻跳 HTTPS（308 保留方法与 body）。
    // 同时要求请求 URL 自身就是 http:：某些环境边缘已终止 TLS、URL 是 https，
    // 只按 x-forwarded-proto 跳会在两者之间来回重定向。
    // 只认 `x-forwarded-proto`：本地 wrangler dev 不带这个头，预览不会被踢去 https。
    // 静态页面由 Assets 层直接返回、不经过这里，所以页面本身仍需边缘的 Always Use HTTPS。
    const edgeProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
    if (edgeProto === "http" && url.protocol === "http:") {
      const secureLocation = `https://${url.host}${url.pathname}${url.search}`;
      return withSecurityHeaders(
        new Response(null, {
          status: 308,
          headers: {
            location: secureLocation,
            "cache-control": "no-store",
          },
        })
      );
    }

    const isHead = request.method.toUpperCase() === "HEAD";
    // 负缓存只在运行时提供 Cache API 时生效；测试环境与浏览器演示后端拿不到就透传
    const negativeCache = deps.negativeCache === undefined ? resolveNegativeCache() : deps.negativeCache;
    const now = (deps.now ?? (() => new Date()))();

    if (path.startsWith("/sub/")) {
      let token: string;
      try {
        token = decodeURIComponent(path.slice("/sub/".length));
      } catch {
        return textResponse("Not found", 404, undefined, isHead);
      }
      if (!token || token.includes("/")) {
        return textResponse("Not found", 404, undefined, isHead);
      }
      const limited = await enforceSubscriptionRateLimit(request, env, token, now);
      if (limited) return limited;
      const pipelineDeps = buildPipelineDeps(env, deps);
      return await handleSubscription(request, {
        age: resolveAgeConfig(env),
        appName: appName(env),
        format: parseSubscriptionFormat(url.searchParams.get("format")),
        target: parseImportTarget(url.searchParams.get("target")),
        env,
        // 未命中与无节点会被负缓存，命中后不再读 tokidx:* / meta:subs
        resolve: () =>
          guardSubscriptionLookup({
            load: () => getOrGenerateSubscription(pipelineDeps, token),
            key: negativeCacheKey("token", token),
            cache: negativeCache,
          }),
        findStored: () => pipelineDeps.store.findSubscriptionByToken(token),
      });
    }

    // 短链：非法格式直接 404，不拿任意路径去消耗 KV 读
    if (path.startsWith("/s/")) {
      let code: string;
      try {
        code = decodeURIComponent(path.slice("/s/".length));
      } catch {
        return textResponse("Not found", 404, undefined, isHead);
      }
      if (!SHORT_CODE_PATTERN.test(code)) {
        return textResponse("Not found", 404, undefined, isHead);
      }
      const limited = await enforceSubscriptionRateLimit(request, env, code, now);
      if (limited) return limited;
      const pipelineDeps = buildPipelineDeps(env, deps);
      return await handleSubscription(request, {
        age: resolveAgeConfig(env),
        appName: appName(env),
        format: parseSubscriptionFormat(url.searchParams.get("format")),
        target: parseImportTarget(url.searchParams.get("target")),
        env,
        resolve: () =>
          guardSubscriptionLookup({
            load: () => getOrGenerateSubscriptionByShortCode(pipelineDeps, code),
            key: negativeCacheKey("short-code", code),
            cache: negativeCache,
          }),
        findStored: () => pipelineDeps.store.findSubscriptionByShortCode(code),
      });
    }

    if (path.startsWith("/age/")) {
      let ageToken: string;
      try {
        ageToken = decodeURIComponent(path.slice("/age/".length));
      } catch {
        return textResponse("Not found", 404, undefined, isHead);
      }
      if (!ageToken || ageToken.includes("/")) {
        return textResponse("Not found", 404, undefined, isHead);
      }
      const limited = await enforceSubscriptionRateLimit(request, env, ageToken, now);
      if (limited) return limited;
      const pipelineDeps = buildPipelineDeps(env, deps);
      return await handleAgeSubscription(request, {
        age: resolveAgeConfig(env),
        format: parseAgeSubscriptionFormat(url.searchParams.get("format")),
        env,
        resolve: () =>
          guardSubscriptionLookup({
            load: () => getOrGenerateSubscriptionByAgeToken(pipelineDeps, ageToken),
            key: negativeCacheKey("age-token", ageToken),
            cache: negativeCache,
          }),
      });
    }

    if (path.startsWith("/api/")) {
      return withApiCors(await handleApi(request, env, deps));
    }

    return await env.ASSETS.fetch(request);
  } catch (err) {
    if (err instanceof ApiError) {
      const response = error(err);
      return path.startsWith("/api/") ? withApiCors(response) : response;
    }
    console.error("unhandled route error", err instanceof Error ? err.name : "Error");
    const response = error(new ApiError(500, "INTERNAL_ERROR", "Internal error"));
    return path.startsWith("/api/") ? withApiCors(response) : response;
  }
}

/**
 * 路由入口：只负责计时与「异常/慢请求」的结构化日志，真正分派在 routeOnce 里。
 *
 * 日志字段固定且路径已脱敏（`/sub/<token>` 与 `/s/<code>` 的凭据不会进日志），
 * 详见 worker/src/log.ts。
 */
export async function route(
  request: Request,
  env: Env,
  deps: RouterDeps = {}
): Promise<Response> {
  const startedAt = Date.now();
  const method = request.method.toUpperCase();
  let path = "";
  try {
    path = new URL(request.url).pathname;
  } catch {
    // URL 不可解析时留空：日志里没有路径总比抛错好
  }

  const response = await routeOnce(request, env, deps);
  const durationMs = Date.now() - startedAt;
  if (response.status >= 500) {
    logRequest({ event: "request-failed", method, path, status: response.status, durationMs });
  } else if (durationMs >= SLOW_REQUEST_MS) {
    logRequest({ event: "request-slow", method, path, status: response.status, durationMs });
  }
  return response;
}



