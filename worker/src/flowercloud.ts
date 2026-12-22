import { sha256Hex } from "./crypto";
import { validatePublicHttpUrl } from "./ssrf";
import type { ChallengeSolverKind, FlowerCloudSessionRecord } from "./types";

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_ACTIVATION_TIMEOUT_MS = 15000;
// 人机认证处理服务要用无头浏览器过 Turnstile 挑战，单步就要等待页面加载与挑战求解，
// 整段流程耗时以十秒计，预算必须与直连模式的 15 秒分开。
const DEFAULT_SOLVER_ACTIVATION_TIMEOUT_MS = 120000;
const SOLVER_STEP_TIMEOUT_MS = 60000;
const SOLVER_HTTP_TIMEOUT_MS = 65000;
/** 单个认证处理步骤的最长等待，预算低于该值时调用方应跳过激活而不是必然超时。 */
export const CHALLENGE_SOLVER_MIN_ACTIVATION_BUDGET_MS = 60000;
const SERVICE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const TOKEN_PATTERNS = [
  /<input[^>]*\bname=["']token["'][^>]*\bvalue=["']([0-9a-f]{40})["']/i,
  /<input[^>]*\bvalue=["']([0-9a-f]{40})["'][^>]*\bname=["']token["']/i,
];

// Cloudflare 认证页与拦截页自身的正文特征。
const CLOUDFLARE_CHALLENGE_PAGE_MARKERS = [
  "cdn-cgi/challenge-platform",
  "cf-browser-verification",
  "__cf_chl_",
  "_cf_chl_opt",
  "<title>just a moment...</title>",
  "attention required! | cloudflare",
  "enable javascript and cookies to continue",
];
// 登录表单内嵌的 Turnstile 组件也从 challenges.cloudflare.com 加载。只命中它说明页面自身
// 带人机验证，与还停在认证页不是一回事。
const CLOUDFLARE_TURNSTILE_MARKER = "challenges.cloudflare.com";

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
  /** 可选：填写后激活流程改经 FlareSolverr 无头浏览器端到端执行。 */
  flaresolverrUrl?: string;
  /** 可选：填写后先经 Byparr 取得 cf_clearance 与 User-Agent，再由 Worker 带着它们直连完成登录与激活。 */
  byparrUrl?: string;
  /** 可选：填写后登录与激活改经 flowercloud-fetcher 服务完成。 */
  fetcherUrl?: string;
};

/** 已选定的 Cloudflare 人机认证处理服务，label 是界面与报错里使用的服务名。 */
export type ChallengeSolver = {
  kind: ChallengeSolverKind;
  label: string;
  url: string;
};

/** 认证处理服务端点受 Cloudflare Access 保护时的 Service Token，随每个请求发送。 */
export type ChallengeSolverAccessCredentials = {
  clientId: string;
  clientSecret: string;
};

export type FlowerCloudActivateDeps = {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  sessionStore?: FlowerCloudSessionStore;
  timeoutMs?: number;
  /** 经认证处理服务激活时的整体预算，缺省 120 秒；直连模式继续使用 timeoutMs。 */
  solverTimeoutMs?: number;
  solverAccess?: ChallengeSolverAccessCredentials;
  /** flowercloud-fetcher 服务的共享 token，来自部署级 Secret。 */
  solverFetcherToken?: string;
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

function containsAnyMarker(bodyText: string, markers: string[]): boolean {
  const lowerBody = bodyText.toLowerCase();
  return markers.some((marker) => lowerBody.includes(marker));
}

/**
 * 去掉 Cloudflare 往正常页面注入的 JavaScript detections 探测脚本。
 *
 * 站点开启该功能后，每个正常页面都带有 cdn-cgi/challenge-platform 下的探测脚本，
 * 判定是否停在认证页之前先把它去掉，避免把已经过了认证的页面误判为仍在认证。
 */
function stripJsDetectionScript(html: string): string {
  return html.replace(
    /<script\b[^>]*cdn-cgi\/challenge-platform\/[^\s"'<>]*\/jsd\/[^\s"'<>]*[^>]*>\s*<\/script>/gi,
    ""
  );
}

type CloudflareBlock = {
  message: string;
  /** 页面自身带人机验证组件（如登录表单的 Turnstile），与停在认证页不是一回事。 */
  pageCheck: boolean;
};

function detectCloudflareBlock(response: Response, bodyText?: string): CloudflareBlock | null {
  const cfMitigated = response.headers.get("cf-mitigated")?.toLowerCase() ?? "";
  if (cfMitigated.includes("challenge")) {
    return {
      message: `触发 Cloudflare 人机认证（HTTP ${response.status}），已主动停止本次刷新`,
      pageCheck: false,
    };
  }

  if (bodyText) {
    const pageHtml = stripJsDetectionScript(bodyText);
    const onChallengePage = containsAnyMarker(pageHtml, CLOUDFLARE_CHALLENGE_PAGE_MARKERS);
    const hasTurnstile = pageHtml.toLowerCase().includes(CLOUDFLARE_TURNSTILE_MARKER);
    if (onChallengePage || hasTurnstile) {
      return {
        message: `触发 Cloudflare 人机认证或拦截页（HTTP ${response.status}），已主动停止本次刷新`,
        pageCheck: !onChallengePage,
      };
    }
  }

  if (response.status === 403 || response.status === 429 || response.status === 503) {
    const server = response.headers.get("server")?.toLowerCase() ?? "";
    const hasCfRay = Boolean(response.headers.get("cf-ray"));
    if (server.includes("cloudflare") || hasCfRay) {
      return {
        message: `触发 Cloudflare 安全拦截（HTTP ${response.status}），已主动停止本次刷新`,
        pageCheck: false,
      };
    }
    return { message: `花云站点拒绝访问（HTTP ${response.status}），已停止本次刷新`, pageCheck: false };
  }

  return null;
}

async function cancelBodySafely(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

function buildStepHeaders(
  jar: FlowerCloudCookieJar,
  extra: Record<string, string> = {},
  userAgent: string = BROWSER_USER_AGENT
): Record<string, string> {
  const cookieHeader = jar.header();
  return {
    "user-agent": userAgent,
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

type ActivateStepResult =
  | { state: "ok" }
  | { state: "session-expired" }
  | { state: "blocked"; error: string; cloudflareBlocked: boolean; pageCheck: boolean }
  | { state: "failed"; error: string };

async function runActivateStep(
  baseUrl: string,
  serviceId: string,
  jar: FlowerCloudCookieJar,
  fetchImpl: typeof fetch,
  remainingMs: number,
  userAgent: string = BROWSER_USER_AGENT
): Promise<ActivateStepResult> {
  const activateUrl = buildActivateLinkUrl(baseUrl, serviceId);
  const urlCheck = validatePublicHttpUrl(activateUrl);
  if (!urlCheck.ok) {
    return { state: "failed", error: urlCheck.reason };
  }

  const response = await fetchImpl(activateUrl, {
    method: "GET",
    headers: buildStepHeaders(jar, {}, userAgent),
    redirect: "manual",
    signal: AbortSignal.timeout(remainingMs),
  });

  if (response.status >= 300 && response.status < 400) {
    const blockedHeaderOnly = detectCloudflareBlock(response);
    await cancelBodySafely(response);
    if (blockedHeaderOnly) {
      return {
        state: "blocked",
        error: blockedHeaderOnly.message,
        cloudflareBlocked: true,
        pageCheck: blockedHeaderOnly.pageCheck,
      };
    }
    return { state: "session-expired" };
  }

  const body = await response.text();
  const blocked = detectCloudflareBlock(response, body);
  if (blocked) {
    return {
      state: "blocked",
      error: blocked.message,
      cloudflareBlocked: true,
      pageCheck: blocked.pageCheck,
    };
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

type ChallengeSolverSolution = {
  url?: string;
  status?: number;
  response?: string;
  userAgent?: string;
  cookies?: unknown;
};

type ChallengeSolverResponseBody = {
  status?: string;
  message?: string;
  solution?: ChallengeSolverSolution;
};

/** 可预期的认证处理服务调用失败，错误信息可以直接展示给用户。 */
class ChallengeSolverCallError extends Error {}

// Byparr 不用 body 里的 status 报错，而是直接返回 HTTP 状态码。
const BYPARR_STATUS_REASONS: Record<number, string> = {
  408: "在限定时间内未能通过 Cloudflare 人机认证",
  422: "拒绝了请求参数",
  502: "无法访问目标站点",
};

async function callChallengeSolver(
  solver: ChallengeSolver,
  payload: Record<string, unknown>,
  access: ChallengeSolverAccessCredentials | undefined,
  timeoutMs: number,
  requireSolution: boolean,
  fetchImpl: typeof fetch
): Promise<ChallengeSolverResponseBody> {
  const response = await fetchImpl(solver.url, {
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
    throw new ChallengeSolverCallError(
      `${solver.label} 访问被拒绝（HTTP 403），请检查部署环境是否已配置 CF_ACCESS_CLIENT_ID 与 CF_ACCESS_CLIENT_SECRET`
    );
  }
  if (response.status !== 200) {
    const reason = solver.kind === "byparr" ? BYPARR_STATUS_REASONS[response.status] : undefined;
    throw new ChallengeSolverCallError(
      reason
        ? `${solver.label} ${reason}（HTTP ${response.status}）`
        : `${solver.label} 返回异常状态 HTTP ${response.status}`
    );
  }
  let parsed: ChallengeSolverResponseBody;
  try {
    parsed = JSON.parse(bodyText) as ChallengeSolverResponseBody;
  } catch {
    throw new ChallengeSolverCallError(`${solver.label} 返回了无法解析的响应`);
  }
  if (parsed.status !== "ok") {
    throw new ChallengeSolverCallError(`${solver.label} 执行失败：${parsed.message ?? "未知错误"}`);
  }
  // FlareSolverr 只有 request.get 与 request.post 会携带页面结果；sessions.create 与
  // sessions.destroy 的成功响应没有 solution 字段，不能据此判定失败。
  if (requireSolution && !parsed.solution) {
    throw new ChallengeSolverCallError(`${solver.label} 未返回页面结果（solution），无法继续激活流程`);
  }
  return parsed;
}

type FetcherResponseBody = {
  ok?: boolean;
  code?: string;
  message?: string;
  cachedSession?: boolean;
};

const MAX_FETCHER_LOG_BODY_CHARS = 2000;

function logFetcherFailure(details: {
  event: "flowercloud-fetcher-failed" | "flowercloud-fetcher-error";
  url: string;
  status?: number;
  body?: string;
  error?: string;
}): void {
  console.error(
    JSON.stringify({
      event: details.event,
      url: details.url,
      ...(details.status !== undefined ? { status: details.status } : {}),
      ...(details.body !== undefined ? { body: details.body.slice(0, MAX_FETCHER_LOG_BODY_CHARS) } : {}),
      ...(details.error !== undefined ? { error: details.error } : {}),
    })
  );
}

/**
 * 经 flowercloud-fetcher 服务完成登录与激活。
 *
 * cf_clearance 与签发时的出口 IP 绑定，订阅接口又可能按网段封禁该服务的出口，所以登录与激活在服务内完成，
 * 订阅内容仍由 Worker 拉取。登录会话由该服务自己缓存，KV 中的会话缓存在该模式下不参与。
 * 服务在订阅刚激活后的冷却期内返回 429 cooldown，说明链接此刻是有效的，按成功处理。
 */
async function activateViaFetcher(
  solver: ChallengeSolver,
  parsedUrl: { baseUrl: string; serviceId: string },
  credentials: { username: string; password: string },
  token: string | undefined,
  deps: { fetchImpl: typeof fetch; timeoutMs: number }
): Promise<FlowerCloudActivateResult> {
  const endpointCheck = validatePublicHttpUrl(solver.url);
  if (!endpointCheck.ok) {
    return { ok: false, error: `${solver.label} 地址无效：${endpointCheck.reason}` };
  }
  if (!token) {
    return {
      ok: false,
      error: `未配置 FLOWERCLOUD_FETCHER_TOKEN，无法调用 ${solver.label}，已停止本次刷新`,
    };
  }

  const { fetchImpl, timeoutMs } = deps;
  const sid = encodeURIComponent(parsedUrl.serviceId);
  try {
    const response = await fetchImpl(solver.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-auth-token": token,
      },
      body: JSON.stringify({
        productUrl: `${parsedUrl.baseUrl}/clientarea.php?action=productdetails&id=${sid}`,
        username: credentials.username,
        password: credentials.password,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const bodyText = await response.text();
    let parsed: FetcherResponseBody | null = null;
    try {
      parsed = JSON.parse(bodyText) as FetcherResponseBody;
    } catch {
      parsed = null;
    }

    if (response.status === 401) {
      logFetcherFailure({
        event: "flowercloud-fetcher-failed",
        url: solver.url,
        status: response.status,
        body: bodyText,
      });
      return {
        ok: false,
        error: `${solver.label} 鉴权失败（HTTP 401），请检查部署环境是否已配置 FLOWERCLOUD_FETCHER_TOKEN`,
      };
    }
    if (response.status === 429 && parsed?.code === "cooldown") {
      return { ok: true, cachedSession: true };
    }
    if (response.status !== 200 || !parsed?.ok) {
      logFetcherFailure({
        event: "flowercloud-fetcher-failed",
        url: solver.url,
        status: response.status,
        body: bodyText,
      });
      const reason = parsed?.message?.trim() || `返回异常状态 HTTP ${response.status}`;
      return { ok: false, error: `${solver.label} 激活失败：${reason}` };
    }
    return { ok: true, cachedSession: Boolean(parsed.cachedSession) };
  } catch (err) {
    logFetcherFailure({
      event: "flowercloud-fetcher-error",
      url: solver.url,
      error: err instanceof Error ? err.message : String(err),
    });
    return solverFlowFailure(err, solver.label);
  }
}

function solverFlowFailure(err: unknown, label: string): FlowerCloudActivateResult {
  if (isAbortOrTimeout(err)) {
    return { ok: false, error: `${label} 请求超时，已停止本次刷新` };
  }
  if (err instanceof ChallengeSolverCallError) {
    return { ok: false, error: err.message };
  }
  return { ok: false, error: `${label} 请求失败，已停止本次刷新` };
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
  solver: ChallengeSolver,
  parsedUrl: { baseUrl: string; serviceId: string },
  credentials: { username: string; password: string },
  access: ChallengeSolverAccessCredentials | undefined,
  deps: { fetchImpl: typeof fetch; now: () => Date; timeoutMs: number }
): Promise<FlowerCloudActivateResult> {
  const endpointCheck = validatePublicHttpUrl(solver.url);
  if (!endpointCheck.ok) {
    return { ok: false, error: `${solver.label} 地址无效：${endpointCheck.reason}` };
  }

  const budget = createBudgetTracker(solver.label, deps.now, deps.timeoutMs);

  const session = `subboost-${deps.now().getTime()}`;
  let sessionCreated = false;
  try {
    await callChallengeSolver(
      solver,
      { cmd: "sessions.create", session },
      access,
      budget.httpBudget(),
      false,
      deps.fetchImpl
    );
    sessionCreated = true;

    // 步骤 1：打开客户中心登录页并提取与会话绑定的 CSRF token，拿不到按接入说明重试一次。
    let token: string | null = null;
    for (let attempt = 0; attempt < 2 && !token; attempt += 1) {
      const page = await callChallengeSolver(
        solver,
        {
          cmd: "request.get",
          url: `${parsedUrl.baseUrl}/clientarea.php`,
          session,
          maxTimeout: budget.stepBudget(),
        },
        access,
        budget.httpBudget(),
        true,
        deps.fetchImpl
      );
      token = extractFlowerCloudCsrfToken(page.solution?.response ?? "");
    }
    if (!token) {
      return { ok: false, error: "花云激活失败：未从登录页提取到 CSRF token" };
    }

    // 步骤 2：提交登录表单，最终地址带 incorrect=true 说明账号或密码错误。
    const login = await callChallengeSolver(
      solver,
      {
        cmd: "request.post",
        url: `${parsedUrl.baseUrl}/dologin.php`,
        session,
        postData: new URLSearchParams({
          username: credentials.username,
          password: credentials.password,
          token,
        }).toString(),
        maxTimeout: budget.stepBudget(),
      },
      access,
      budget.httpBudget(),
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
    const activate = await callChallengeSolver(
      solver,
      {
        cmd: "request.get",
        url: buildActivateLinkUrl(parsedUrl.baseUrl, parsedUrl.serviceId),
        session,
        maxTimeout: budget.stepBudget(),
      },
      access,
      budget.httpBudget(),
      true,
      deps.fetchImpl
    );
    const activateHtml = activate.solution?.response ?? "";
    if (visibleText(activateHtml) !== "success") {
      return { ok: false, error: classifyActivatePage(activateHtml, activate.solution?.url ?? "") };
    }
    return { ok: true, cachedSession: false };
  } catch (err) {
    return solverFlowFailure(err, solver.label);
  } finally {
    // 无论成败都销毁会话，失败时不留脏会话给下一次执行。
    if (sessionCreated) {
      await callChallengeSolver(
        solver,
        { cmd: "sessions.destroy", session },
        access,
        SOLVER_HTTP_TIMEOUT_MS,
        false,
        deps.fetchImpl
      ).catch(() => undefined);
    }
  }
}

/**
 * 以整体预算的截止时间为准计算剩余时长，预算耗尽时抛出可直接展示的错误。
 */
function createBudgetTracker(label: string, now: () => Date, timeoutMs: number) {
  const deadlineMs = now().getTime() + timeoutMs;
  const remainingMs = () => {
    const left = deadlineMs - now().getTime();
    if (left <= 0) throw new ChallengeSolverCallError(`${label} 激活预算已耗尽，已停止本次刷新`);
    return left;
  };
  return {
    deadlineMs,
    stepBudget: () => Math.min(SOLVER_STEP_TIMEOUT_MS, remainingMs()),
    httpBudget: () => Math.min(SOLVER_HTTP_TIMEOUT_MS, remainingMs()),
  };
}

/**
 * 带着给定 Cookie 与 User-Agent 直连完成「取 token、登录、激活」三步。
 *
 * 登录是否成功以 302 的落点判断；任一步命中 Cloudflare 人机认证或拦截时立即返回
 * blocked，不再发送后续请求。超时与网络异常由调用方统一处理。
 */
async function runDirectActivation(params: {
  baseUrl: string;
  serviceId: string;
  credentials: { username: string; password: string };
  jar: FlowerCloudCookieJar;
  userAgent: string;
  fetchImpl: typeof fetch;
  deadlineMs: number;
  now: () => Date;
}): Promise<ActivateStepResult> {
  const { baseUrl, serviceId, credentials, jar, userAgent, fetchImpl, deadlineMs, now } = params;
  const clientareaUrl = `${baseUrl}/clientarea.php`;
  const loginUrl = `${baseUrl}/dologin.php`;

  // 步骤 1：获取登录页并提取与会话绑定的 40 位 CSRF token。
  const step1 = await fetchImpl(clientareaUrl, {
    method: "GET",
    headers: buildStepHeaders(jar, {}, userAgent),
    redirect: "manual",
    signal: AbortSignal.timeout(assertRemainingBudget(deadlineMs, now)),
  });
  const step1Body = await step1.text();
  const step1Blocked = detectCloudflareBlock(step1, step1Body);
  if (step1Blocked) {
    return {
      state: "blocked",
      error: step1Blocked.message,
      cloudflareBlocked: true,
      pageCheck: step1Blocked.pageCheck,
    };
  }
  if (step1.status !== 200) {
    return { state: "failed", error: `花云登录页返回异常状态 HTTP ${step1.status}` };
  }
  jar.absorb(step1);

  const token = extractFlowerCloudCsrfToken(step1Body);
  if (!token) {
    return { state: "failed", error: "花云激活失败：未提取到登录 CSRF token" };
  }

  // 步骤 2：提交表单登录并手动拦截 302，以读取轮换后的会话 Cookie。
  const step2 = await fetchImpl(loginUrl, {
    method: "POST",
    headers: buildStepHeaders(jar, { "content-type": "application/x-www-form-urlencoded" }, userAgent),
    body: new URLSearchParams({
      username: credentials.username,
      password: credentials.password,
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
      return {
        state: "blocked",
        error: step2Blocked.message,
        cloudflareBlocked: true,
        pageCheck: step2Blocked.pageCheck,
      };
    }
    if (location.toLowerCase().includes("incorrect=true")) {
      return { state: "failed", error: "花云登录失败：账号或密码错误" };
    }
    jar.absorb(step2);
  } else {
    const step2Body = await step2.text();
    const step2Blocked = detectCloudflareBlock(step2, step2Body);
    if (step2Blocked) {
      return {
        state: "blocked",
        error: step2Blocked.message,
        cloudflareBlocked: true,
        pageCheck: step2Blocked.pageCheck,
      };
    }
    return { state: "failed", error: `花云登录返回异常状态 HTTP ${step2.status}` };
  }

  // 步骤 3：带上新会话 Cookie 调用订阅激活接口并核验 success。
  return runActivateStep(
    baseUrl,
    serviceId,
    jar,
    fetchImpl,
    assertRemainingBudget(deadlineMs, now),
    userAgent
  );
}

function toActivateResult(step: ActivateStepResult): FlowerCloudActivateResult {
  switch (step.state) {
    case "ok":
      return { ok: true, cachedSession: false };
    case "blocked":
      return { ok: false, error: step.error, cloudflareBlocked: step.cloudflareBlocked };
    case "session-expired":
      return { ok: false, error: "花云登录会话未生效，请检查账号或密码是否正确" };
    case "failed":
      return { ok: false, error: step.error };
  }
}

function directFlowFailure(err: unknown): FlowerCloudActivateResult {
  if (isAbortOrTimeout(err)) {
    return { ok: false, error: "花云自动激活超时，已停止本次刷新" };
  }
  const detail = err instanceof Error ? err.message : String(err);
  return { ok: false, error: detail.startsWith("花云") ? detail : "花云自动激活请求失败" };
}

/**
 * 按填写的地址决定使用哪种认证处理服务；都没填时返回 undefined，表示由 Worker 直连。
 * 多个都填时依次以 FlareSolverr、Byparr 为准，保存接口会拒绝这种组合，这里只保证行为确定。
 */
function resolveChallengeSolver(input: FlowerCloudActivateInput): ChallengeSolver | undefined {
  if (input.flaresolverrUrl?.trim()) {
    return { kind: "flaresolverr", label: "FlareSolverr", url: input.flaresolverrUrl.trim() };
  }
  if (input.byparrUrl?.trim()) {
    return { kind: "byparr", label: "Byparr", url: input.byparrUrl.trim() };
  }
  if (input.fetcherUrl?.trim()) {
    return { kind: "flowercloud-fetcher", label: "flowercloud-fetcher", url: input.fetcherUrl.trim() };
  }
  return undefined;
}

/** Byparr 把小于 1000 的 maxTimeout 当秒、大于等于 1000 的当毫秒，这里固定按整秒下发。 */
function toByparrMaxTimeoutSeconds(timeoutMs: number): number {
  return Math.max(1, Math.ceil(timeoutMs / 1000));
}

function cookieDomainMatches(panelHost: string, domain: unknown): boolean {
  if (typeof domain !== "string") return true;
  const cookieDomain = domain.trim().toLowerCase().replace(/^\./, "");
  if (!cookieDomain) return true;
  return panelHost === cookieDomain || panelHost.endsWith(`.${cookieDomain}`);
}

type ByparrClearance = {
  jar: FlowerCloudCookieJar;
  userAgent: string;
};

/**
 * 把 Byparr 返回的登录页结果整理成可供直连流程复用的 Cookie 与 User-Agent。
 *
 * cf_clearance 与求解时的 User-Agent 绑定，两者必须成对带走；不属于面板域名的 Cookie
 * 不转发。Byparr 成功时 solution.status 恒为 200，是否还停在认证页只能看正文特征。
 */
function readByparrClearance(
  solution: ChallengeSolverSolution,
  baseUrl: string
): ({ ok: true } & ByparrClearance) | { ok: false; error: string; cloudflareBlocked?: boolean } {
  const onPage = containsAnyMarker(
    stripJsDetectionScript(solution.response ?? ""),
    CLOUDFLARE_CHALLENGE_PAGE_MARKERS
  );
  if (onPage) {
    return {
      ok: false,
      error: "Byparr 返回的仍是 Cloudflare 认证页，未能通过人机认证，已停止本次刷新",
      cloudflareBlocked: true,
    };
  }

  const userAgent = (solution.userAgent ?? "").trim();
  if (!userAgent) {
    return {
      ok: false,
      error: "Byparr 未返回 User-Agent，cf_clearance 必须与它成对复用，已停止本次刷新",
    };
  }

  const panelHost = new URL(baseUrl).hostname.toLowerCase();
  const cookies: Record<string, string> = {};
  if (Array.isArray(solution.cookies)) {
    for (const item of solution.cookies) {
      if (!item || typeof item !== "object") continue;
      const { name, value, domain } = item as { name?: unknown; value?: unknown; domain?: unknown };
      if (typeof name !== "string" || !name) continue;
      if (typeof value !== "string" || !value || value === "deleted") continue;
      if (!cookieDomainMatches(panelHost, domain)) continue;
      cookies[name] = value;
    }
  }
  if (Object.keys(cookies).length === 0) {
    return {
      ok: false,
      error: "Byparr 未返回面板域名的 Cookie，没有可供直连复用的 cf_clearance，已停止本次刷新",
    };
  }

  return { ok: true, jar: new FlowerCloudCookieJar(cookies), userAgent };
}

/**
 * 经 Byparr 取得 cf_clearance 后，由 Worker 直连完成登录与激活。
 *
 * Byparr 的 cmd 只是兼容占位，只支持 GET 且每个请求新开浏览器、不保留会话，登录 POST
 * 不能交给它。这里只让它打开登录页过掉人机认证并带回 cf_clearance 与 User-Agent；随后的
 * 直连第一步会重新打开登录页，cf_clearance 不被当前出口 IP 接受时在这一步就停下。
 */
async function activateViaByparr(
  solver: ChallengeSolver,
  parsedUrl: { baseUrl: string; serviceId: string },
  credentials: { username: string; password: string },
  access: ChallengeSolverAccessCredentials | undefined,
  deps: { fetchImpl: typeof fetch; now: () => Date; timeoutMs: number }
): Promise<FlowerCloudActivateResult> {
  const endpointCheck = validatePublicHttpUrl(solver.url);
  if (!endpointCheck.ok) {
    return { ok: false, error: `${solver.label} 地址无效：${endpointCheck.reason}` };
  }

  const budget = createBudgetTracker(solver.label, deps.now, deps.timeoutMs);

  let clearance: ByparrClearance;
  try {
    const page = await callChallengeSolver(
      solver,
      {
        cmd: "request.get",
        url: `${parsedUrl.baseUrl}/clientarea.php`,
        maxTimeout: toByparrMaxTimeoutSeconds(budget.stepBudget()),
      },
      access,
      budget.httpBudget(),
      true,
      deps.fetchImpl
    );
    const read = readByparrClearance(page.solution ?? {}, parsedUrl.baseUrl);
    if (!read.ok) {
      return { ok: false, error: read.error, cloudflareBlocked: read.cloudflareBlocked };
    }
    clearance = read;
  } catch (err) {
    return solverFlowFailure(err, solver.label);
  }

  try {
    const step = await runDirectActivation({
      baseUrl: parsedUrl.baseUrl,
      serviceId: parsedUrl.serviceId,
      credentials,
      jar: clearance.jar,
      userAgent: clearance.userAgent,
      fetchImpl: deps.fetchImpl,
      deadlineMs: budget.deadlineMs,
      now: deps.now,
    });
    if (step.state === "blocked") {
      // 两种失败的下一步不同：又停在认证页要处理出口 IP，登录页自带人机验证只能换 FlareSolverr。
      const hint = step.pageCheck
        ? "cf_clearance 已被接受，但登录页自带人机验证组件，Byparr 模式无法代为提交登录，请改用 FlareSolverr"
        : "cf_clearance 与出口 IP、User-Agent 绑定，Worker 需与 Byparr 使用同一出口 IP";
      return { ok: false, cloudflareBlocked: true, error: `${step.error}。${hint}` };
    }
    return toActivateResult(step);
  } catch (err) {
    return directFlowFailure(err);
  }
}

/**
 * 在拉取花云订阅前自动开启更新开关。
 *
 * 任一步骤命中 Cloudflare 人机认证或拦截时立即中止，不重试也不继续发送登录凭据；
 * 配置了认证处理服务地址时先经该服务通过人机认证，两个地址都留空则由 Worker 直连。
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

  // Workers 运行时要求全局 fetch 以 globalThis 作为 this，绑死上下文避免经对象属性调用触发 Illegal invocation。
  const fetchImpl: typeof fetch = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const now = deps.now ?? (() => new Date());

  const solver = resolveChallengeSolver(input);
  if (solver) {
    const timeoutMs =
      typeof deps.solverTimeoutMs === "number" &&
      Number.isFinite(deps.solverTimeoutMs) &&
      deps.solverTimeoutMs > 0
        ? deps.solverTimeoutMs
        : DEFAULT_SOLVER_ACTIVATION_TIMEOUT_MS;
    if (solver.kind === "flowercloud-fetcher") {
      return activateViaFetcher(solver, parsedUrl, { username, password }, deps.solverFetcherToken, {
        fetchImpl,
        timeoutMs,
      });
    }
    const activate = solver.kind === "byparr" ? activateViaByparr : activateViaFlareSolverr;
    return activate(solver, parsedUrl, { username, password }, deps.solverAccess, {
      fetchImpl,
      now,
      timeoutMs,
    });
  }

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
    const step = await runDirectActivation({
      baseUrl,
      serviceId,
      credentials: { username, password },
      jar,
      userAgent: BROWSER_USER_AGENT,
      fetchImpl,
      deadlineMs,
      now,
    });
    if (step.state === "ok") {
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
    return toActivateResult(step);
  } catch (err) {
    return directFlowFailure(err);
  }
}
