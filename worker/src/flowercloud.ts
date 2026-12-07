import { sha256Hex } from "./crypto";
import { validatePublicHttpUrl } from "./ssrf";
import type { FlowerCloudSessionRecord } from "./types";

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_ACTIVATION_TIMEOUT_MS = 15000;
const SERVICE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const TOKEN_PATTERNS = [
  /<input[^>]*\bname=["']token["'][^>]*\bvalue=["']([0-9a-f]{40})["']/i,
  /<input[^>]*\bvalue=["']([0-9a-f]{40})["'][^>]*\bname=["']token["']/i,
];

const CLOUDFLARE_CHALLENGE_MARKERS = [
  "cdn-cgi/challenge-platform",
  "cf-browser-verification",
  "challenges.cloudflare.com",
  "__cf_chl_",
  "_cf_chl_opt",
  "<title>just a moment...</title>",
  "attention required! | cloudflare",
  "enable javascript and cookies to continue",
];

export type ParsedFlowerCloudProductUrl =
  | { ok: true; baseUrl: string; serviceId: string; productUrl: string }
  | { ok: false; reason: string };

export type FlowerCloudSessionStore = {
  get: (sourceId: string) => Promise<FlowerCloudSessionRecord | null>;
  put: (sourceId: string, record: FlowerCloudSessionRecord) => Promise<void>;
  delete: (sourceId: string) => Promise<void>;
};

export type FlowerCloudActivateInput = {
  sourceId: string;
  productUrl: string;
  username: string;
  password: string;
};

export type FlowerCloudActivateDeps = {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  sessionStore?: FlowerCloudSessionStore;
  timeoutMs?: number;
};

export type FlowerCloudActivateResult =
  | { ok: true; cachedSession: boolean }
  | { ok: false; error: string; cloudflareBlocked?: boolean };

/** 解析花云套餐详情页 URL，提取面板源站地址与服务 ID，并执行公网地址校验。 */
export function parseFlowerCloudProductUrl(raw: string): ParsedFlowerCloudProductUrl {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, reason: "请填写花云套餐详情页 URL" };
  }
  const publicCheck = validatePublicHttpUrl(trimmed);
  if (!publicCheck.ok) {
    return { ok: false, reason: publicCheck.reason };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "套餐详情页 URL 格式无效" };
  }

  if (!parsed.pathname.toLowerCase().includes("clientarea")) {
    return { ok: false, reason: "请填写花云客户中心套餐详情页地址（包含 clientarea.php）" };
  }

  const serviceId = parsed.searchParams.get("id")?.trim() ?? "";
  if (!serviceId || !SERVICE_ID_PATTERN.test(serviceId)) {
    return { ok: false, reason: "套餐详情页 URL 缺少有效的 id 参数" };
  }

  return {
    ok: true,
    baseUrl: parsed.origin,
    serviceId,
    productUrl: trimmed,
  };
}

function readSetCookieHeaders(headers: Headers): string[] {
  const extended = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof extended.getSetCookie === "function") {
    return extended.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

/** 维护跨请求 WHMCS 会话 Cookie，统一解析全部 Set-Cookie 响应头。 */
export class FlowerCloudCookieJar {
  private readonly cookies = new Map<string, string>();

  constructor(initial?: Record<string, string>) {
    if (initial) {
      for (const [name, value] of Object.entries(initial)) {
        if (name && value && value !== "deleted") {
          this.cookies.set(name, value);
        }
      }
    }
  }

  absorb(response: Response): void {
    for (const line of readSetCookieHeaders(response.headers)) {
      const pair = line.split(";")[0] ?? "";
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!name) continue;
      if (!value || value === "deleted") {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  header(): string {
    return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  toRecord(): Record<string, string> {
    return Object.fromEntries(this.cookies.entries());
  }

  size(): number {
    return this.cookies.size;
  }
}

export function extractFlowerCloudCsrfToken(html: string): string | null {
  for (const pattern of TOKEN_PATTERNS) {
    const match = html.match(pattern);
    if (match?.[1]) return match[1].toLowerCase();
  }
  return null;
}

function detectCloudflareBlock(response: Response, bodyText?: string): string | null {
  const cfMitigated = response.headers.get("cf-mitigated")?.toLowerCase() ?? "";
  if (cfMitigated.includes("challenge")) {
    return `触发 Cloudflare 人机认证（HTTP ${response.status}），已主动停止本次刷新`;
  }

  const lowerBody = bodyText ? bodyText.toLowerCase() : "";
  const matchedBody = CLOUDFLARE_CHALLENGE_MARKERS.some((marker) => lowerBody.includes(marker));
  if (matchedBody) {
    return `触发 Cloudflare 人机认证或拦截页（HTTP ${response.status}），已主动停止本次刷新`;
  }

  if (response.status === 403 || response.status === 429 || response.status === 503) {
    const server = response.headers.get("server")?.toLowerCase() ?? "";
    const hasCfRay = Boolean(response.headers.get("cf-ray"));
    if (server.includes("cloudflare") || hasCfRay) {
      return `触发 Cloudflare 安全拦截（HTTP ${response.status}），已主动停止本次刷新`;
    }
    return `花云站点拒绝访问（HTTP ${response.status}），已停止本次刷新`;
  }

  return null;
}

async function cancelBodySafely(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

function buildStepHeaders(jar: FlowerCloudCookieJar, extra: Record<string, string> = {}): Record<string, string> {
  const cookieHeader = jar.header();
  return {
    "user-agent": BROWSER_USER_AGENT,
    ...(cookieHeader ? { cookie: cookieHeader } : {}),
    ...extra,
  };
}

function assertRemainingBudget(deadlineMs: number, now: () => Date): number {
  const remaining = deadlineMs - now().getTime();
  if (remaining <= 0) {
    throw new Error("花云激活请求超时");
  }
  return remaining;
}

function isAbortOrTimeout(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name;
  return name === "AbortError" || name === "TimeoutError";
}

function buildActivateLinkUrl(baseUrl: string, serviceId: string): string {
  const sid = encodeURIComponent(serviceId);
  return `${baseUrl}/clientarea.php?action=productdetails&id=${sid}&V2raySocksAction=ActivateSublink&Serviceid=${sid}`;
}

async function runActivateStep(
  baseUrl: string,
  serviceId: string,
  jar: FlowerCloudCookieJar,
  fetchImpl: typeof fetch,
  remainingMs: number
): Promise<
  | { state: "ok" }
  | { state: "session-expired" }
  | { state: "blocked"; error: string; cloudflareBlocked: boolean }
  | { state: "failed"; error: string }
> {
  const activateUrl = buildActivateLinkUrl(baseUrl, serviceId);
  const urlCheck = validatePublicHttpUrl(activateUrl);
  if (!urlCheck.ok) {
    return { state: "failed", error: urlCheck.reason };
  }

  const response = await fetchImpl(activateUrl, {
    method: "GET",
    headers: buildStepHeaders(jar),
    redirect: "manual",
    signal: AbortSignal.timeout(remainingMs),
  });

  if (response.status >= 300 && response.status < 400) {
    const blockedHeaderOnly = detectCloudflareBlock(response);
    await cancelBodySafely(response);
    if (blockedHeaderOnly) {
      return { state: "blocked", error: blockedHeaderOnly, cloudflareBlocked: true };
    }
    return { state: "session-expired" };
  }

  const body = await response.text();
  const blocked = detectCloudflareBlock(response, body);
  if (blocked) {
    return { state: "blocked", error: blocked, cloudflareBlocked: true };
  }

  jar.absorb(response);

  if (response.status !== 200) {
    return { state: "failed", error: `花云激活接口返回异常状态 HTTP ${response.status}` };
  }

  const trimmed = body.trim();
  if (trimmed === "success") {
    return { state: "ok" };
  }

  if (trimmed.includes("dologin.php") || extractFlowerCloudCsrfToken(trimmed) !== null) {
    return { state: "session-expired" };
  }

  return { state: "failed", error: "花云激活接口未返回 success，请检查套餐详情页 URL 是否正确" };
}

/**
 * 在拉取花云订阅前自动开启更新开关。
 *
 * 任一步骤命中 Cloudflare 人机认证或拦截时立即中止，不重试也不继续发送登录凭据。
 */
export async function activateFlowerCloudSubscription(
  input: FlowerCloudActivateInput,
  deps: FlowerCloudActivateDeps = {}
): Promise<FlowerCloudActivateResult> {
  const parsedUrl = parseFlowerCloudProductUrl(input.productUrl);
  if (!parsedUrl.ok) {
    return { ok: false, error: parsedUrl.reason };
  }

  const username = input.username.trim();
  const password = input.password;
  if (!username || !password) {
    return { ok: false, error: "花云自动激活缺少登录账号或密码" };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? (() => new Date());
  const totalBudgetMs =
    typeof deps.timeoutMs === "number" && Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0
      ? deps.timeoutMs
      : DEFAULT_ACTIVATION_TIMEOUT_MS;
  const deadlineMs = now().getTime() + totalBudgetMs;

  try {
    const { baseUrl, serviceId } = parsedUrl;
    const credHash = await sha256Hex(JSON.stringify([baseUrl, serviceId, username, password]));

    // 优先复用 KV 中未过期的会话 Cookie，避免每次刷新都重复走登录接口。
    if (deps.sessionStore) {
      const cached = await deps.sessionStore.get(input.sourceId);
      if (cached && cached.credHash === credHash && Object.keys(cached.cookies).length > 0) {
        const cachedJar = new FlowerCloudCookieJar(cached.cookies);
        const fastResult = await runActivateStep(
          baseUrl,
          serviceId,
          cachedJar,
          fetchImpl,
          assertRemainingBudget(deadlineMs, now)
        );
        if (fastResult.state === "ok") {
          await deps.sessionStore
            .put(input.sourceId, {
              credHash,
              cookies: cachedJar.toRecord(),
              updatedAt: now().toISOString(),
            })
            .catch(() => undefined);
          return { ok: true, cachedSession: true };
        }
        if (fastResult.state === "blocked") {
          return {
            ok: false,
            error: fastResult.error,
            cloudflareBlocked: fastResult.cloudflareBlocked,
          };
        }
        await deps.sessionStore.delete(input.sourceId).catch(() => undefined);
        if (fastResult.state === "failed") {
          return { ok: false, error: fastResult.error };
        }
      }
    }

    const jar = new FlowerCloudCookieJar();
    const clientareaUrl = `${baseUrl}/clientarea.php`;
    const loginUrl = `${baseUrl}/dologin.php`;

    // 步骤 1：获取登录页并提取与会话绑定的 40 位 CSRF token。
    const step1 = await fetchImpl(clientareaUrl, {
      method: "GET",
      headers: buildStepHeaders(jar),
      redirect: "manual",
      signal: AbortSignal.timeout(assertRemainingBudget(deadlineMs, now)),
    });
    const step1Body = await step1.text();
    const step1Blocked = detectCloudflareBlock(step1, step1Body);
    if (step1Blocked) {
      return { ok: false, error: step1Blocked, cloudflareBlocked: true };
    }
    if (step1.status !== 200) {
      return { ok: false, error: `花云登录页返回异常状态 HTTP ${step1.status}` };
    }
    jar.absorb(step1);

    const token = extractFlowerCloudCsrfToken(step1Body);
    if (!token) {
      return { ok: false, error: "花云激活失败：未提取到登录 CSRF token" };
    }

    // 步骤 2：提交表单登录并手动拦截 302，以读取轮换后的会话 Cookie。
    const step2 = await fetchImpl(loginUrl, {
      method: "POST",
      headers: buildStepHeaders(jar, {
        "content-type": "application/x-www-form-urlencoded",
      }),
      body: new URLSearchParams({
        username,
        password,
        token,
      }).toString(),
      redirect: "manual",
      signal: AbortSignal.timeout(assertRemainingBudget(deadlineMs, now)),
    });

    if (step2.status >= 300 && step2.status < 400) {
      const step2Blocked = detectCloudflareBlock(step2);
      const location = step2.headers.get("location") ?? "";
      await cancelBodySafely(step2);
      if (step2Blocked) {
        return { ok: false, error: step2Blocked, cloudflareBlocked: true };
      }
      if (location.toLowerCase().includes("incorrect=true")) {
        return { ok: false, error: "花云登录失败：账号或密码错误" };
      }
      jar.absorb(step2);
    } else {
      const step2Body = await step2.text();
      const step2Blocked = detectCloudflareBlock(step2, step2Body);
      if (step2Blocked) {
        return { ok: false, error: step2Blocked, cloudflareBlocked: true };
      }
      return { ok: false, error: `花云登录返回异常状态 HTTP ${step2.status}` };
    }

    // 步骤 3：带上新会话 Cookie 调用订阅激活接口并核验 success。
    const step3Result = await runActivateStep(
      baseUrl,
      serviceId,
      jar,
      fetchImpl,
      assertRemainingBudget(deadlineMs, now)
    );
    if (step3Result.state === "ok") {
      if (deps.sessionStore && jar.size() > 0) {
        await deps.sessionStore
          .put(input.sourceId, {
            credHash,
            cookies: jar.toRecord(),
            updatedAt: now().toISOString(),
          })
          .catch(() => undefined);
      }
      return { ok: true, cachedSession: false };
    }
    if (step3Result.state === "blocked") {
      return {
        ok: false,
        error: step3Result.error,
        cloudflareBlocked: step3Result.cloudflareBlocked,
      };
    }
    if (step3Result.state === "session-expired") {
      return { ok: false, error: "花云登录会话未生效，请检查账号或密码是否正确" };
    }
    return { ok: false, error: step3Result.error };
  } catch (err) {
    if (isAbortOrTimeout(err)) {
      return { ok: false, error: "花云自动激活超时，已停止本次刷新" };
    }
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, error: detail.startsWith("花云") ? detail : "花云自动激活请求失败" };
  }
}
