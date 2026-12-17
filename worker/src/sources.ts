import { parseSubscription } from "@subboost/core/parser";
import { parseSubscriptionUserInfo } from "@subboost/core/subscription/subscription-userinfo";
import { normalizeSubscriptionResponseInfo } from "@subboost/core/subscription/subscription-response-info";
import type { SubscriptionResponseInfo } from "@subboost/core/subscription/subscription-response-info";
import { SUBSCRIPTION_IMPORT_USER_AGENTS } from "@subboost/server-core/subscription/user-agents";
import { FetchBlockedError, TooManyRedirectsError, ResponseTooLargeError, type fetchText } from "./safe-fetch";
import {
  buildMonitorTrafficNodes,
  type MonitorServerTraffic,
} from "@subboost/core/subscription/monitor-traffic-nodes";
import { MAX_PARSE_ERRORS, type SnapshotRecord, type SourceDto } from "./types";

export type RefreshSourceResult =
  | { ok: true; snapshot: SnapshotRecord }
  | { ok: false; error: string };

export type RefreshSourceDeps = {
  fetchText: typeof fetchText;
  defaultUserAgent: string;
  now: () => Date;
  beforeRemoteFetch?: (
    source: SourceDto,
    options: RefreshSourceOptions
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
};

/**
 * 单次抓取的预算覆盖项。不传时保持 `safe-fetch` 的默认值（15s 总预算 × 最多 3 次尝试），
 * 由调用方按剩余预算收紧；`timeoutMs` 是整次抓取的总预算，两条分支均透传给 `fetchText`。
 */
export type RefreshSourceOptions = {
  timeoutMs?: number;
  /** 仅用于激活预检步骤的独立预算（例如定期刷新需支持较慢的无头浏览器激活） */
  activationTimeoutMs?: number;
  maxRetries?: number;
};

const MAX_ERROR_LENGTH = 200;

// 去掉 URL 的 query 与 userinfo，并截断长度，避免把敏感信息写入状态记录
export function sanitizeErrorMessage(message: string, fallback = "刷新失败"): string {
  const trimmed = message.trim() || fallback;
  const sanitized = trimmed.replace(/https?:\/\/[^\s"'<>]+/g, (raw) => {
    try {
      const url = new URL(raw);
      url.search = "";
      url.hash = "";
      url.username = "";
      url.password = "";
      return url.toString();
    } catch {
      return raw.split("?")[0];
    }
  });
  return sanitized.slice(0, MAX_ERROR_LENGTH);
}

export function resolveDefaultUserAgent(env: Pick<Env, "DEFAULT_USER_AGENT">): string {
  const override = env.DEFAULT_USER_AGENT?.trim();
  if (override) return override;
  return SUBSCRIPTION_IMPORT_USER_AGENTS.find((ua) => ua.startsWith("mihomo/")) ?? "mihomo/1.19.24";
}

function summarizeParseErrors(errors: string[]): string {
  const summary = errors.slice(0, 3).join("；");
  return sanitizeErrorMessage(summary || "未解析到任何节点", "未解析到任何节点");
}

function extractUserInfo(headers: Record<string, string>): SubscriptionResponseInfo | null {
  const raw = headers["subscription-userinfo"];
  if (!raw) return null;
  const parsed = parseSubscriptionUserInfo(raw);
  return normalizeSubscriptionResponseInfo(parsed);
}

export async function refreshSource(
  source: SourceDto,
  deps: RefreshSourceDeps,
  options: RefreshSourceOptions = {}
): Promise<RefreshSourceResult> {
  if (source.kind === "monitor") {
    return refreshMonitorSource(source, deps, options);
  }

  if (source.kind === "remote") {
    if (deps.beforeRemoteFetch) {
      const preflight = await deps.beforeRemoteFetch(source, options);
      if (!preflight.ok) {
        return { ok: false, error: sanitizeErrorMessage(preflight.error, "激活失败") };
      }
    }
    let result: Awaited<ReturnType<typeof fetchText>>;
    try {
      result = await deps.fetchText(source.url ?? "", {
        userAgent: source.userAgent ?? deps.defaultUserAgent,
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
      });
    } catch (err) {
      return { ok: false, error: describeFetchError(err) };
    }

    if (result.status < 200 || result.status >= 300) {
      return { ok: false, error: `HTTP ${result.status}` };
    }

    const userInfo = extractUserInfo(result.headers);
    const snapshot = buildSnapshot(source, result.text, deps.now(), userInfo);
    if (!snapshot.ok) return snapshot;
    return snapshot;
  }

  const snapshot = buildSnapshot(source, source.manualText ?? "", deps.now(), null);
  return snapshot;
}

/** 抓取异常的稳定文案：安全类错误直接用自带信息，其余带上错误名 */
function describeFetchError(err: unknown): string {
  if (
    err instanceof FetchBlockedError ||
    err instanceof TooManyRedirectsError ||
    err instanceof ResponseTooLargeError
  ) {
    return sanitizeErrorMessage(err.message);
  }
  const name = err instanceof Error ? err.name : "Error";
  const message = err instanceof Error ? err.message : String(err);
  return sanitizeErrorMessage(`${name}: ${message}`);
}

/**
 * 拉取监控实例的服务器列表。
 *
 * 抽出来给两个调用方共用：刷新监控源（`refreshMonitorSource`）与
 * 「填地址后预览可选服务器」（`POST /api/monitor/servers`）。
 * 后者必须在保存源之前就能拿到 id，否则用户无从知道要填哪些 id。
 */
export async function fetchMonitorServers(
  config: { baseUrl: string; appPassword?: string },
  deps: Pick<RefreshSourceDeps, "fetchText" | "defaultUserAgent">,
  options: RefreshSourceOptions & { userAgent?: string } = {}
): Promise<
  { ok: true; servers: MonitorServerTraffic[] } | { ok: false; error: string }
> {
  if (!config.baseUrl) {
    return { ok: false, error: "监控地址未配置" };
  }

  const appPassword = typeof config.appPassword === "string" ? config.appPassword.trim() : "";
  const endpoint = `${config.baseUrl.replace(/\/+$/, "")}/api/servers`;

  let result: Awaited<ReturnType<typeof fetchText>>;
  try {
    result = await deps.fetchText(endpoint, {
      userAgent: options.userAgent ?? deps.defaultUserAgent,
      ...(appPassword ? { headers: { "X-App-Password": appPassword } } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    });
  } catch (err) {
    return { ok: false, error: describeFetchError(err) };
  }

  if (result.status < 200 || result.status >= 300) {
    return { ok: false, error: `HTTP ${result.status}` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.text);
  } catch {
    // 常见原因是地址填错，拿回来的是首页 HTML
    return { ok: false, error: "监控接口返回的不是 JSON，请检查监控地址" };
  }

  const servers = Array.isArray((parsed as { servers?: unknown } | null)?.servers)
    ? ((parsed as { servers: unknown[] }).servers as MonitorServerTraffic[])
    : null;
  if (!servers) {
    return { ok: false, error: "监控接口响应缺少 servers 字段" };
  }
  return { ok: true, servers };
}

/**
 * 监控源刷新：拉 `/api/servers`，把每台服务器的剩余流量变成信息节点。
 *
 * 不设 `userInfo`：`aggregateUserInfo` 只聚合 `kind === "remote"` 的快照，
 * 这里给空值是为了让「监控源不参与 subscription-userinfo」成为显式约定，
 * 而不是依赖调用方的过滤顺序。
 */
async function refreshMonitorSource(
  source: SourceDto,
  deps: RefreshSourceDeps,
  options: RefreshSourceOptions
): Promise<RefreshSourceResult> {
  const config = source.monitorConfig;
  if (!config || !config.baseUrl) {
    return { ok: false, error: "监控地址未配置" };
  }

  const fetched = await fetchMonitorServers(config, deps, {
    ...(source.userAgent ? { userAgent: source.userAgent } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
  });
  if (!fetched.ok) {
    return { ok: false, error: fetched.error };
  }

  const nodes = buildMonitorTrafficNodes(fetched.servers, {
    fallbackName: source.name,
    ...(config.serverIds && config.serverIds.length > 0 ? { serverIds: config.serverIds } : {}),
  });
  if (nodes.length === 0) {
    return { ok: false, error: "没有可展示的流量数据（请检查流量上限与服务器筛选）" };
  }

  return {
    ok: true,
    snapshot: {
      sourceId: source.id,
      nodes,
      nodeCount: nodes.length,
      fetchedAt: deps.now().toISOString(),
      parseErrors: [],
    },
  };
}

function buildSnapshot(
  source: SourceDto,
  content: string,
  fetchedAt: Date,
  userInfo: SubscriptionResponseInfo | null
): RefreshSourceResult {
  let parsed;
  try {
    parsed = parseSubscription(content);
  } catch (err) {
    const name = err instanceof Error ? err.name : "Error";
    return { ok: false, error: sanitizeErrorMessage(`解析失败: ${name}`) };
  }

  if (parsed.nodes.length === 0) {
    return { ok: false, error: summarizeParseErrors(parsed.errors) };
  }

  return {
    ok: true,
    snapshot: {
      sourceId: source.id,
      nodes: parsed.nodes,
      nodeCount: parsed.nodes.length,
      fetchedAt: fetchedAt.toISOString(),
      ...(userInfo ? { userInfo } : {}),
      parseErrors: parsed.errors.slice(0, MAX_PARSE_ERRORS),
    },
  };
}
