import { sha256Hex } from "./crypto";
import { validatePublicHttpUrl } from "./ssrf";
import type { FlowerCloudSessionRecord } from "./types";

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_ACTIVATION_TIMEOUT_MS = 15000;
// FlareSolverr 用无头浏览器过 Turnstile 挑战，单步就要等待页面加载与挑战求解，
// 整段流程耗时以十秒计，预算必须与直连模式的 15 秒分开。
const DEFAULT_FLARESOLVERR_ACTIVATION_TIMEOUT_MS = 120000;
const FLARESOLVERR_STEP_TIMEOUT_MS = 60000;
const FLARESOLVERR_HTTP_TIMEOUT_MS = 65000;
/** 单个 FlareSolverr 步骤的最长等待，预算低于该值时调用方应跳过激活而不是必然超时。 */
export const FLARESOLVERR_MIN_ACTIVATION_BUDGET_MS = 60000;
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
  /** 可选：填写后激活流程改经该 FlareSolverr 端点执行，不再直连花云。 */
  flaresolverrUrl?: string;
};

/** FlareSolverr 端点受 Cloudflare Access 保护时的 Service Token，随每个请求发送。 */
export type FlareSolverrAccessCredentials = {
  clientId: string;
  clientSecret: string;
};

export type FlowerCloudActivateDeps = {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  sessionStore?: FlowerCloudSessionStore;
  timeoutMs?: number;
  /** FlareSolverr 模式的整体预算，缺省 120 秒；直连模式继续使用 timeoutMs。 */
  flaresolverrTimeoutMs?: number;
  flaresolverrAccess?: FlareSolverrAccessCredentials;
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

type FlareSolverrSolution = {
  url?: string;
  status?: number;
  response?: string;
};

type FlareSolverrResponseBody = {
  status?: string;
  message?: string;
  solution?: FlareSolverrSolution;
};

/** 可预期的 FlareSolverr 调用失败，错误信息可以直接展示给用户。 */
class FlareSolverrCallError extends Error {}

async function callFlareSolverr(
  endpointUrl: string,
  payload: Record<string, unknown>,
  access: FlareSolverrAccessCredentials | undefined,
  timeoutMs: number,
  requireSolution: boolean,
  fetchImpl: typeof fetch
): Promise<FlareSolverrResponseBody> {
  const response = await fetchImpl(endpointUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      // 端点所在域名开启 Browser Integrity Check 时，非浏览器 User-Agent 会被按
      // 错误 1010 拒绝（表现为带 Access Token 仍 403），必须显式携带浏览器 UA。
      "user-agent": BROWSER_USER_AGENT,
      ...(access
        ? {
            "cf-access-client-id": access.clientId,
            "cf-access-client-secret": access.clientSecret,
          }
        : {}),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const bodyText = await response.text();
  if (response.status === 403) {
    throw new FlareSolverrCallError(
      "FlareSolverr 访问被拒绝（HTTP 403），请检查部署环境是否已配置 CF_ACCESS_CLIENT_ID 与 CF_ACCESS_CLIENT_SECRET"
    );
  }
  if (response.status !== 200) {
    throw new FlareSolverrCallError(`FlareSolverr 返回异常状态 HTTP ${response.status}`);
  }
  let parsed: FlareSolverrResponseBody;
  try {
    parsed = JSON.parse(bodyText) as FlareSolverrResponseBody;
  } catch {
    throw new FlareSolverrCallError("FlareSolverr 返回了无法解析的响应");
  }
  if (parsed.status !== "ok") {
    throw new FlareSolverrCallError(`FlareSolverr 执行失败：${parsed.message ?? "未知错误"}`);
  }
  // 只有 request.get / request.post 会携带页面结果；sessions.create 与
  // sessions.destroy 的成功响应没有 solution 字段，不能据此判定失败。
  if (requireSolution && !parsed.solution) {
    throw new FlareSolverrCallError("FlareSolverr 未返回页面结果（solution），无法继续激活流程");
  }
  return parsed;
}

/** FlareSolverr 以浏览器 DOM 序列化返回页面，纯文本响应会被包上 HTML 骨架，判定前先取可见文字。 */
function visibleText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 激活接口返回整页 HTML 而非 success 时，按页面特征分类给出可行动的报错。
 *
 * 登录页带 dologin.php 表单；已登录的套餐页带 logout 链接。提取页面标题与
 * 「订阅/激活」相关的可见文字，用于判断激活动作的实际结果。
 */
function classifyActivatePage(html: string, landedUrl: string): string {
  const lower = html.toLowerCase();
  const pageTitle = html.match(/<title[^>]*>([\s\S]{0,150}?)<\/title>/i)?.[1]?.trim().slice(0, 40) ?? "";
  if (lower.includes("dologin.php") || (lower.includes('name="password"') && lower.includes('name="token"'))) {
    return "花云登录会话未生效：激活接口返回的是登录页。账号密码无误时，可能是站点登录有人机验证拦截";
  }
  if (lower.includes("logout")) {
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ");
    const hits = text.match(/.{0,50}(订阅链接|V2raySocks|激活).{0,50}/gi)
      ?.map((line) => line.replace(/[0-9a-f]{16,}/gi, "<hex>"))
      .slice(0, 3)
      .join(" | ");
    return `花云登录有效，激活动作返回整页而非 success（标题「${pageTitle || "无"}」，相关文字：${hits || "未找到"}），已按失败处理`;
  }
  const landedPath = (landedUrl || "").replace(/^https?:\/\/[^/]+/i, "").slice(0, 80);
  const fallback = html
    .replace(/\s+/g, " ")
    .replace(/[0-9a-f]{16,}/gi, "<hex>")
    .replace(/[\w.+-]+@[\w.-]+\.[\w.-]+/g, "<email>")
    .slice(0, 100);
  return `花云激活接口未返回 success（落点 ${landedPath || "未知"}，标题「${pageTitle || "无"}」，片段 ${fallback || "空"}）`;
}

/**
 * 经 FlareSolverr 无头浏览器执行激活流程。
 *
 * 每次执行新建一个 FlareSolverr 会话、用完销毁，跨执行不复用，因此
 * KV 中的 WHMCS Cookie 缓存在该模式下不参与。登录是否成功以最终地址
 * 是否带 incorrect=true 判断，302 本身不代表成功。
 */
async function activateViaFlareSolverr(
  endpointUrl: string,
  parsedUrl: { baseUrl: string; serviceId: string },
  credentials: { username: string; password: string },
  access: FlareSolverrAccessCredentials | undefined,
  deps: { fetchImpl: typeof fetch; now: () => Date; timeoutMs: number }
): Promise<FlowerCloudActivateResult> {
  const endpointCheck = validatePublicHttpUrl(endpointUrl);
  if (!endpointCheck.ok) {
    return { ok: false, error: `FlareSolverr 地址无效：${endpointCheck.reason}` };
  }

  const deadlineMs = deps.now().getTime() + deps.timeoutMs;
  const remainingMs = () => {
    const left = deadlineMs - deps.now().getTime();
    if (left <= 0) throw new FlareSolverrCallError("FlareSolverr 激活预算已耗尽，已停止本次刷新");
    return left;
  };
  const stepBudget = () => Math.min(FLARESOLVERR_STEP_TIMEOUT_MS, remainingMs());
  const httpBudget = () => Math.min(FLARESOLVERR_HTTP_TIMEOUT_MS, remainingMs());

  const session = `subboost-${deps.now().getTime()}`;
  let sessionCreated = false;
  try {
    await callFlareSolverr(
      endpointUrl,
      { cmd: "sessions.create", session },
      access,
      httpBudget(),
      false,
      deps.fetchImpl
    );
    sessionCreated = true;

    // 步骤 1：打开客户中心登录页并提取与会话绑定的 CSRF token，拿不到按接入说明重试一次。
    let token: string | null = null;
    for (let attempt = 0; attempt < 2 && !token; attempt += 1) {
      const page = await callFlareSolverr(
        endpointUrl,
        {
          cmd: "request.get",
          url: `${parsedUrl.baseUrl}/clientarea.php`,
          session,
          maxTimeout: stepBudget(),
        },
        access,
        httpBudget(),
        true,
        deps.fetchImpl
      );
      token = extractFlowerCloudCsrfToken(page.solution?.response ?? "");
    }
    if (!token) {
      return { ok: false, error: "花云激活失败：未从登录页提取到 CSRF token" };
    }

    // 步骤 2：提交登录表单，最终地址带 incorrect=true 说明账号或密码错误。
    const login = await callFlareSolverr(
      endpointUrl,
      {
        cmd: "request.post",
        url: `${parsedUrl.baseUrl}/dologin.php`,
        session,
        postData: new URLSearchParams({
          username: credentials.username,
          password: credentials.password,
          token,
        }).toString(),
        maxTimeout: stepBudget(),
      },
      access,
      httpBudget(),
      true,
      deps.fetchImpl
    );
    const loginLanded = login.solution?.url ?? "";
    const loginHtml = login.solution?.response ?? "";
    if (loginLanded.toLowerCase().includes("incorrect=true")) {
      return { ok: false, error: "花云登录失败：账号或密码错误" };
    }
    // 登录成功必然发生 302 跳转离开 dologin.php；落点仍在原地说明请求被
    // 限流或拦截（如 HTTP 429 页面），此时绝不能当作已登录继续激活
    if (/dologin\.php/i.test(loginLanded)) {
      const loginLower = loginHtml.toLowerCase();
      const rateLimited = loginLower.includes("429") || loginLower.includes("too many requests");
      return {
        ok: false,
        error: rateLimited
          ? "花云登录请求被限流（HTTP 429），已停止本次刷新；请降低手动刷新频率，等限流窗口过后自动恢复"
          : "花云登录未生效：登录请求没有发生跳转，已停止本次刷新",
      };
    }

    // 步骤 3：调用订阅激活接口，页面正文去空白后必须恰好是 success。
    const activate = await callFlareSolverr(
      endpointUrl,
      {
        cmd: "request.get",
        url: buildActivateLinkUrl(parsedUrl.baseUrl, parsedUrl.serviceId),
        session,
        maxTimeout: stepBudget(),
      },
      access,
      httpBudget(),
      true,
      deps.fetchImpl
    );
    const activateHtml = activate.solution?.response ?? "";
    if (visibleText(activateHtml) !== "success") {
      return { ok: false, error: classifyActivatePage(activateHtml, activate.solution?.url ?? "") };
    }
    return { ok: true, cachedSession: false };
  } catch (err) {
    if (isAbortOrTimeout(err)) {
      return { ok: false, error: "FlareSolverr 请求超时，已停止本次刷新" };
    }
    if (err instanceof FlareSolverrCallError) {
      return { ok: false, error: err.message };
    }
    return { ok: false, error: "FlareSolverr 请求失败，已停止本次刷新" };
  } finally {
    // 无论成败都销毁会话，失败时不留脏会话给下一次执行。
    if (sessionCreated) {
      await callFlareSolverr(
        endpointUrl,
        { cmd: "sessions.destroy", session },
        access,
        FLARESOLVERR_HTTP_TIMEOUT_MS,
        false,
        deps.fetchImpl
      ).catch(() => undefined);
    }
  }
}

/**
 * 在拉取花云订阅前自动开启更新开关。
 *
 * 任一步骤命中 Cloudflare 人机认证或拦截时立即中止，不重试也不继续发送登录凭据；
 * 配置了 flaresolverrUrl 时改经无头浏览器执行，可越过这类认证。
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

  if (input.flaresolverrUrl) {
    const timeoutMs =
      typeof deps.flaresolverrTimeoutMs === "number" &&
      Number.isFinite(deps.flaresolverrTimeoutMs) &&
      deps.flaresolverrTimeoutMs > 0
        ? deps.flaresolverrTimeoutMs
        : DEFAULT_FLARESOLVERR_ACTIVATION_TIMEOUT_MS;
    return activateViaFlareSolverr(
      input.flaresolverrUrl.trim(),
      parsedUrl,
      { username, password },
      deps.flaresolverrAccess,
      { fetchImpl: deps.fetchImpl ?? fetch, now: deps.now ?? (() => new Date()), timeoutMs }
    );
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
