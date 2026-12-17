/**
 * 带 SSRF 防护与体积上限的文本抓取。
 *
 * `timeoutMs` 是整次调用的总预算，重试与退避都从同一个预算里扣除，避免总耗时放大穿透软截止。
 */
import { validatePublicHttpUrl } from "./ssrf";

export class FetchBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FetchBlockedError";
  }
}

export class TooManyRedirectsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TooManyRedirectsError";
  }
}

export class ResponseTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResponseTooLargeError";
  }
}

export type SafeFetchDeps = {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

export type SafeFetchOptions = {
  userAgent: string;
  /** 整次调用的总预算（含重试与退避），不是单次尝试的超时 */
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
  maxRetries?: number;
  /**
   * 额外请求头。用于需要凭据的上游（例如监控实例的 `X-App-Password`）。
   * 不允许覆盖 `User-Agent` / `Accept`：那两个由本模块统一决定，避免调用方改坏导入语义。
   */
  headers?: Record<string, string>;
};

export type SafeFetchResult = {
  status: number;
  headers: Record<string, string>;
  text: string;
  finalUrl: string;
};

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_REDIRECTS = 3;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_RETRIES = 2;
const RETRYABLE_STATUS = new Set([500, 502, 503, 504, 429]);

const ACCEPT_HEADER = "text/plain, application/yaml, application/x-yaml, */*;q=0.8";

function isAbortError(err: unknown): boolean {
  return Boolean(err) && typeof err === "object" && (err as { name?: string }).name === "AbortError";
}

/**
 * 把总预算截止时间换算成本次尝试可用的超时。
 * 返回 null 表示预算已耗尽，调用方不应再发起新的尝试。
 */
export function resolveAttemptTimeoutMs(deadlineMs: number, nowMs: number): number | null {
  const remaining = deadlineMs - nowMs;
  return remaining > 0 ? remaining : null;
}

function headersToRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {};
  headers.forEach((value, key) => {
    record[key.toLowerCase()] = value;
  });
  return record;
}

type ByteBudget = {
  remainingBytes: number;
};

async function readBodyWithLimit(response: Response, budget: ByteBudget): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > budget.remainingBytes) {
      await reader.cancel("response too large").catch(() => undefined);
      throw new ResponseTooLargeError("响应超过大小上限");
    }
    chunks.push(value);
  }
  // 预算按整条重定向链共享；重定向响应的 body 是直接 cancel 的（不读），不占预算
  budget.remainingBytes -= totalBytes;
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

const RESERVED_REQUEST_HEADERS = new Set(["user-agent", "accept"]);

/** 保留头由本模块统一设置，调用方传入的大小写变体必须过滤以免拼成重复头。 */
function buildRequestHeaders(
  customHeaders: Record<string, string> | undefined,
  userAgent: string
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(customHeaders ?? {})) {
    if (RESERVED_REQUEST_HEADERS.has(name.toLowerCase())) continue;
    headers[name] = value;
  }
  headers["User-Agent"] = userAgent;
  headers.Accept = ACCEPT_HEADER;
  return headers;
}

async function performRequest(
  url: string,
  options: Required<Pick<SafeFetchOptions, "userAgent" | "maxRedirects" | "maxBytes">> & {
    headers?: Record<string, string>;
  },
  deps: SafeFetchDeps,
  attemptTimeoutMs: number
): Promise<SafeFetchResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  let currentUrl = url;
  let redirects = 0;
  // 自定义头只允许发往调用方指定的首跳主机，防止跨域重定向泄露凭据
  let credentialHost: string | null = null;
  // 整条重定向链共用一个超时信号
  const signal = AbortSignal.timeout(attemptTimeoutMs);
  // 字节预算同样整链共享，避免每跳各自占用一份上限
  const budget: ByteBudget = { remainingBytes: options.maxBytes };

  while (true) {
    const validation = validatePublicHttpUrl(currentUrl);
    if (!validation.ok) throw new FetchBlockedError(validation.reason);
    credentialHost ??= new URL(currentUrl).host;

    const response = await fetchImpl(currentUrl, {
      method: "GET",
      headers: buildRequestHeaders(
        new URL(currentUrl).host === credentialHost ? options.headers : undefined,
        options.userAgent
      ),
      redirect: "manual",
      signal,
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location) {
        return {
          status: response.status,
          headers: headersToRecord(response.headers),
          text: "",
          finalUrl: currentUrl,
        };
      }
      if (redirects >= options.maxRedirects) {
        throw new TooManyRedirectsError("重定向次数超过上限");
      }
      redirects += 1;
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new FetchBlockedError("重定向地址无法解析");
      }
      const nextValidation = validatePublicHttpUrl(nextUrl.toString());
      if (!nextValidation.ok) throw new FetchBlockedError(nextValidation.reason);
      currentUrl = nextUrl.toString();
      continue;
    }

    const text = await readBodyWithLimit(response, budget);
    return {
      status: response.status,
      headers: headersToRecord(response.headers),
      text,
      finalUrl: currentUrl,
    };
  }
}

export async function fetchText(
  url: string,
  options: SafeFetchOptions,
  deps: SafeFetchDeps = {}
): Promise<SafeFetchResult> {
  const resolved: Required<Pick<SafeFetchOptions, "userAgent" | "timeoutMs" | "maxRedirects" | "maxBytes" | "maxRetries">> & {
    headers?: Record<string, string>;
  } = {
    userAgent: options.userAgent,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxRedirects: options.maxRedirects ?? DEFAULT_MAX_REDIRECTS,
    maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
    maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
    ...(options.headers ? { headers: options.headers } : {}),
  };
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadlineMs = Date.now() + resolved.timeoutMs;

  async function waitBackoff(currentAttempt: number): Promise<boolean> {
    const backoffMs = 1000 * 2 ** (currentAttempt - 1);
    if (resolveAttemptTimeoutMs(deadlineMs, Date.now() + backoffMs) === null) return false;
    await sleep(backoffMs);
    return true;
  }

  let attempt = 0;
  let lastError: unknown;
  while (true) {
    const attemptTimeoutMs = resolveAttemptTimeoutMs(deadlineMs, Date.now());
    if (attemptTimeoutMs === null) {
      throw lastError ?? new Error("请求超时（总预算已耗尽）");
    }
    try {
      const result = await performRequest(url, resolved, deps, attemptTimeoutMs);
      if (RETRYABLE_STATUS.has(result.status) && attempt < resolved.maxRetries) {
        attempt += 1;
        if (!(await waitBackoff(attempt))) return result;
        continue;
      }
      return result;
    } catch (err) {
      if (
        err instanceof FetchBlockedError ||
        err instanceof TooManyRedirectsError ||
        err instanceof ResponseTooLargeError ||
        isAbortError(err)
      ) {
        throw err;
      }
      lastError = err;
      if (attempt >= resolved.maxRetries) throw err;
      attempt += 1;
      if (!(await waitBackoff(attempt))) throw err;
    }
  }
}

