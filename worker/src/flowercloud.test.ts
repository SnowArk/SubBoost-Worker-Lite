import { describe, expect, it, vi } from "vitest";
import {
  activateFlowerCloudSubscription,
  extractFlowerCloudCsrfToken,
  parseFlowerCloudProductUrl,
} from "./flowercloud";
import type { FlowerCloudSessionRecord } from "./types";

const TOKEN_HEX = "0123456789abcdef0123456789abcdef01234567";
const PRODUCT_URL = "https://panel.example.com/clientarea.php?action=productdetails&id=123456";

function createMemorySessionStore(initial?: FlowerCloudSessionRecord) {
  let current: FlowerCloudSessionRecord | null = initial ?? null;
  return {
    get: vi.fn(async () => current),
    put: vi.fn(async (_id: string, record: FlowerCloudSessionRecord) => {
      current = record;
    }),
    delete: vi.fn(async () => {
      current = null;
    }),
    peek: () => current,
  };
}

describe("parseFlowerCloudProductUrl", () => {
  it("extracts base origin and service id from product details URL", () => {
    expect(parseFlowerCloudProductUrl(`  ${PRODUCT_URL}  `)).toEqual({
      ok: true,
      baseUrl: "https://panel.example.com",
      serviceId: "123456",
      productUrl: PRODUCT_URL,
    });
  });

  it("rejects non-clientarea URLs, missing id, and private SSRF addresses", () => {
    expect(parseFlowerCloudProductUrl("https://sub.example.com/api/v1/client/subscribe?token=abc").ok).toBe(false);
    expect(parseFlowerCloudProductUrl("https://panel.example.com/clientarea.php?action=productdetails").ok).toBe(false);
    expect(parseFlowerCloudProductUrl("http://127.0.0.1/clientarea.php?id=123456").ok).toBe(false);
  });
});

describe("extractFlowerCloudCsrfToken", () => {
  it("extracts 40-char hex token regardless of attribute order", () => {
    expect(extractFlowerCloudCsrfToken(`<input type="hidden" name="token" value="${TOKEN_HEX}">`)).toBe(TOKEN_HEX);
    expect(extractFlowerCloudCsrfToken(`<input value='${TOKEN_HEX.toUpperCase()}' name='token'>`)).toBe(TOKEN_HEX);
    expect(extractFlowerCloudCsrfToken(`<input type="hidden" name="token" value="short">`)).toBeNull();
  });
});

describe("activateFlowerCloudSubscription", () => {
  it("completes 3-step login with rotated Set-Cookie and caches session", async () => {
    const store = createMemorySessionStore();
    const seenCookies: string[] = [];

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seenCookies.push(headers.get("cookie") ?? "");

      if (url === "https://panel.example.com/clientarea.php") {
        return new Response(`<form><input type="hidden" name="token" value="${TOKEN_HEX}"></form>`, {
          status: 200,
          headers: [["set-cookie", "WHMCSabc123=init_sess; path=/; HttpOnly"]],
        });
      }

      if (url === "https://panel.example.com/dologin.php") {
        expect(init?.method).toBe("POST");
        expect(init?.redirect).toBe("manual");
        expect(String(init?.body)).toContain(`token=${TOKEN_HEX}`);
        return new Response(null, {
          status: 302,
          headers: [
            ["location", "/clientarea.php"],
            ["set-cookie", "WHMCSUser=deleted; expires=Thu, 01-Jan-1970 00:00:01 GMT"],
            ["set-cookie", "WHMCSabc123=rotated_sess; path=/; HttpOnly"],
          ],
        });
      }

      if (url.includes("V2raySocksAction=ActivateSublink") && url.includes("Serviceid=123456")) {
        return new Response("success\n", { status: 200 });
      }

      return new Response("unexpected", { status: 404 });
    });

    const result = await activateFlowerCloudSubscription(
      {
        sourceId: "s1",
        productUrl: PRODUCT_URL,
        username: "user@example.com",
        password: "localtest-password",
      },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sessionStore: store }
    );

    expect(result).toEqual({ ok: true, cachedSession: false });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(seenCookies[1]).toBe("WHMCSabc123=init_sess");
    expect(seenCookies[2]).toBe("WHMCSabc123=rotated_sess");
    expect(store.peek()?.cookies).toEqual({ WHMCSabc123: "rotated_sess" });
  });

  it("reuses cached session directly and falls back to 3 steps when session expires", async () => {
    const store = createMemorySessionStore();
    let step3Attempts = 0;

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("ActivateSublink")) {
        step3Attempts += 1;
        // 首次与第二次均命中并成功；第三次模拟缓存过期返回登录页后重新走三步成功
        if (step3Attempts === 3) {
          return new Response('<form action="dologin.php">Login</form>', { status: 200 });
        }
        return new Response("success", { status: 200 });
      }
      if (url.endsWith("/clientarea.php")) {
        return new Response(`<input name="token" value="${TOKEN_HEX}">`, {
          status: 200,
          headers: [["set-cookie", "WHMCSxyz=fresh; path=/"]],
        });
      }
      if (url.endsWith("/dologin.php")) {
        return new Response(null, {
          status: 302,
          headers: [
            ["location", "/clientarea.php"],
            ["set-cookie", "WHMCSxyz=logged_in; path=/"],
          ],
        });
      }
      return new Response("not found", { status: 404 });
    });

    const first = await activateFlowerCloudSubscription(
      { sourceId: "s1", productUrl: PRODUCT_URL, username: "user@example.com", password: "localtest-password" },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sessionStore: store }
    );
    expect(first).toEqual({ ok: true, cachedSession: false });

    // 第二次直接复用缓存：总共只多发 1 次请求
    fetchImpl.mockClear();
    const second = await activateFlowerCloudSubscription(
      { sourceId: "s1", productUrl: PRODUCT_URL, username: "user@example.com", password: "localtest-password" },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sessionStore: store }
    );
    expect(second).toEqual({ ok: true, cachedSession: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // 第三次缓存已过期，先试步骤 3 收到 dologin.php，清理缓存后自动补跑 1-2-3 成功
    fetchImpl.mockClear();
    const third = await activateFlowerCloudSubscription(
      { sourceId: "s1", productUrl: PRODUCT_URL, username: "user@example.com", password: "localtest-password" },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sessionStore: store }
    );
    expect(third).toEqual({ ok: true, cachedSession: false });
    expect(store.delete).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("stops immediately without login or retry when Cloudflare challenge appears", async () => {
    const store = createMemorySessionStore();
    const fetchImpl = vi.fn(async () => {
      return new Response("<html><title>Just a moment...</title><script src='/cdn-cgi/challenge-platform'></script></html>", {
        status: 403,
        headers: {
          server: "cloudflare",
          "cf-mitigated": "challenge",
        },
      });
    });

    const result = await activateFlowerCloudSubscription(
      { sourceId: "s1", productUrl: PRODUCT_URL, username: "user@example.com", password: "localtest-password" },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sessionStore: store }
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.cloudflareBlocked).toBe(true);
      expect(result.error).toContain("Cloudflare");
    }
    // 命中质询后立即停止，只发了第 1 个请求，绝不继续发送密码或重试
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("stops immediately when cached session hits Cloudflare 403 without falling back to password login", async () => {
    const initial = createMemorySessionStore();
    const warmupFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/clientarea.php")) {
        return new Response(`<input name="token" value="${TOKEN_HEX}">`, {
          status: 200,
          headers: [["set-cookie", "WHMCSck=abc; path=/"]],
        });
      }
      if (url.endsWith("/dologin.php")) {
        return new Response(null, {
          status: 302,
          headers: [["location", "/clientarea.php"], ["set-cookie", "WHMCSck=def; path=/"]],
        });
      }
      return new Response("success", { status: 200 });
    });

    await activateFlowerCloudSubscription(
      { sourceId: "s1", productUrl: PRODUCT_URL, username: "user@example.com", password: "localtest-password" },
      { fetchImpl: warmupFetch as unknown as typeof fetch, sessionStore: initial }
    );

    const blockedFetch = vi.fn(async () => {
      return new Response("<html><title>Just a moment...</title></html>", {
        status: 403,
        headers: { server: "cloudflare", "cf-mitigated": "challenge" },
      });
    });

    const blockedResult = await activateFlowerCloudSubscription(
      { sourceId: "s1", productUrl: PRODUCT_URL, username: "user@example.com", password: "localtest-password" },
      { fetchImpl: blockedFetch as unknown as typeof fetch, sessionStore: initial }
    );

    expect(blockedResult.ok).toBe(false);
    if (!blockedResult.ok) {
      expect(blockedResult.cloudflareBlocked).toBe(true);
    }
    expect(blockedFetch).toHaveBeenCalledTimes(1);
  });
});

const FLARESOLVERR_ENDPOINT = "https://flaresolverr.example.com/v1";

type RecordedFlareSolverrCall = {
  payload: { cmd: string; url?: string; postData?: string; session?: string; maxTimeout?: number };
  headers: Headers;
};

function flareSolverrOk(solution: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ status: "ok", message: "", solution }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** sessions.create / sessions.destroy 的真实成功响应不含 solution 字段。 */
function flareSolverrSessionOk(message: string): Response {
  return new Response(JSON.stringify({ status: "ok", message }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** 按 cmd 分发 FlareSolverr 响应，并记录每次调用的请求体与请求头。 */
function createFlareSolverrMock(
  handler: (payload: RecordedFlareSolverrCall["payload"]) => Response
): { fetchImpl: typeof fetch; calls: RecordedFlareSolverrCall[] } {
  const calls: RecordedFlareSolverrCall[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body)) as RecordedFlareSolverrCall["payload"];
    const record: RecordedFlareSolverrCall = { payload, headers: new Headers(init?.headers) };
    calls.push(record);
    return handler(payload);
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

describe("activateFlowerCloudSubscription with flaresolverrUrl", () => {
  const input = {
    sourceId: "s1",
    productUrl: PRODUCT_URL,
    username: "user@example.com",
    password: "localtest-password",
    flaresolverrUrl: FLARESOLVERR_ENDPOINT,
  };

  it("runs create → get → post → get → destroy with one session and sends browser UA plus Access headers", async () => {
    const store = createMemorySessionStore();
    const { fetchImpl, calls } = createFlareSolverrMock((payload) => {
      if (payload.cmd === "sessions.create") return flareSolverrSessionOk("Session created successfully.");
      if (payload.cmd === "request.get" && payload.url?.endsWith("/clientarea.php")) {
        return flareSolverrOk({
          url: "https://panel.example.com/clientarea.php",
          status: 200,
          response: `<input type="hidden" name="token" value="${TOKEN_HEX}">`,
        });
      }
      if (payload.cmd === "request.post") {
        return flareSolverrOk({
          url: "https://panel.example.com/clientarea.php",
          status: 200,
          response: "<html>logged in</html>",
        });
      }
      if (payload.cmd === "request.get" && payload.url?.includes("ActivateSublink")) {
        return flareSolverrOk({ url: payload.url, status: 200, response: "success" });
      }
      if (payload.cmd === "sessions.destroy") return flareSolverrSessionOk("Session destroyed successfully.");
      return new Response("unexpected", { status: 404 });
    });

    const result = await activateFlowerCloudSubscription(input, {
      fetchImpl,
      sessionStore: store,
      solverAccess: { clientId: "access-id", clientSecret: "access-secret" },
    });

    expect(result).toEqual({ ok: true, cachedSession: false });
    expect(calls.map((call) => call.payload.cmd)).toEqual([
      "sessions.create",
      "request.get",
      "request.post",
      "request.get",
      "sessions.destroy",
    ]);
    // 五次调用共用同一个会话名
    const sessions = calls.map((call) => call.payload.session);
    expect(new Set(sessions)).toHaveLength(1);
    // 登录表单按 urlencoded 提交用户名、密码与 CSRF token
    const login = calls[2].payload.postData ?? "";
    expect(login).toContain(encodeURIComponent("user@example.com"));
    expect(login).toContain(encodeURIComponent("localtest-password"));
    expect(login).toContain(`token=${TOKEN_HEX}`);
    // 域名 Browser Integrity Check 按非浏览器 UA 拒人（错误 1010），必须显式带浏览器 UA
    expect(calls[0].headers.get("user-agent")).toContain("Chrome");
    expect(calls[0].headers.get("cf-access-client-id")).toBe("access-id");
    expect(calls[0].headers.get("cf-access-client-secret")).toBe("access-secret");
    // FlareSolverr 模式每次新建会话用完销毁，不读也不写 KV 会话缓存
    expect(store.get).not.toHaveBeenCalled();
    expect(store.put).not.toHaveBeenCalled();
  });

  it("treats an HTML-wrapped success body as activated", async () => {
    // FlareSolverr 对纯文本响应按浏览器 DOM 序列化，实测返回 <body>success</body> 形态
    const { fetchImpl, calls } = createFlareSolverrMock((payload) => {
      if (payload.cmd === "sessions.create" || payload.cmd === "sessions.destroy") {
        return flareSolverrSessionOk("Session created successfully.");
      }
      if (payload.cmd === "request.get" && payload.url?.endsWith("/clientarea.php")) {
        return flareSolverrOk({ url: payload.url, status: 200, response: `<input name="token" value="${TOKEN_HEX}">` });
      }
      if (payload.cmd === "request.post") {
        return flareSolverrOk({ url: "https://panel.example.com/clientarea.php", status: 200, response: "" });
      }
      if (payload.cmd === "request.get" && payload.url?.includes("ActivateSublink")) {
        return flareSolverrOk({ url: payload.url, status: 200, response: "<html><head></head><body>success</body></html>" });
      }
      return new Response("unexpected", { status: 404 });
    });

    const result = await activateFlowerCloudSubscription(input, { fetchImpl });

    expect(result).toEqual({ ok: true, cachedSession: false });
    expect(calls.at(-1)?.payload.cmd).toBe("sessions.destroy");
  });

  it("retries the login page once when the first response has no CSRF token", async () => {
    let loginPageRequests = 0;
    const { fetchImpl, calls } = createFlareSolverrMock((payload) => {
      if (payload.cmd === "sessions.create" || payload.cmd === "sessions.destroy") {
        return flareSolverrSessionOk("Session created successfully.");
      }
      if (payload.cmd === "request.get" && payload.url?.endsWith("/clientarea.php")) {
        loginPageRequests += 1;
        return flareSolverrOk({
          url: payload.url,
          status: 200,
          response: loginPageRequests === 1 ? "<html>challenge page</html>" : `<input name="token" value="${TOKEN_HEX}">`,
        });
      }
      if (payload.cmd === "request.post") {
        return flareSolverrOk({ url: "https://panel.example.com/clientarea.php", status: 200, response: "" });
      }
      return flareSolverrOk({ url: payload.url, status: 200, response: "success" });
    });

    const result = await activateFlowerCloudSubscription(input, { fetchImpl });

    expect(result).toEqual({ ok: true, cachedSession: false });
    expect(loginPageRequests).toBe(2);
    expect(calls.at(-1)?.payload.cmd).toBe("sessions.destroy");
  });

  it("fails with wrong-credential error and still destroys the session when login redirects to incorrect=true", async () => {
    const { fetchImpl, calls } = createFlareSolverrMock((payload) => {
      if (payload.cmd === "request.post") {
        return flareSolverrOk({
          url: "https://panel.example.com/clientarea.php?incorrect=true",
          status: 302,
          response: "",
        });
      }
      if (payload.cmd === "request.get" && payload.url?.endsWith("/clientarea.php")) {
        return flareSolverrOk({ url: payload.url, status: 200, response: `<input name="token" value="${TOKEN_HEX}">` });
      }
      return flareSolverrSessionOk("Session created successfully.");
    });

    const result = await activateFlowerCloudSubscription(input, { fetchImpl });

    expect(result).toEqual({ ok: false, error: "花云登录失败：账号或密码错误" });
    expect(calls.at(-1)?.payload.cmd).toBe("sessions.destroy");
  });

  it("fails when the activate endpoint does not return success", async () => {
    const { fetchImpl } = createFlareSolverrMock((payload) => {
      if (payload.cmd === "request.get" && payload.url?.includes("ActivateSublink")) {
        return flareSolverrOk({
          url: "https://panel.example.com/clientarea.php",
          status: 200,
          response: "<html><head><title>Login - 客户中心</title></head><body>form</body></html>",
        });
      }
      if (payload.cmd === "request.get") {
        return flareSolverrOk({ url: payload.url, status: 200, response: `<input name="token" value="${TOKEN_HEX}">` });
      }
      if (payload.cmd === "request.post") {
        return flareSolverrOk({ url: "https://panel.example.com/clientarea.php", status: 200, response: "" });
      }
      return flareSolverrSessionOk("Session created successfully.");
    });

    const result = await activateFlowerCloudSubscription(input, { fetchImpl });

    expect(result).toEqual({
      ok: false,
      error:
        "花云激活接口未返回 success（落点 /clientarea.php，标题「Login - 客户中心」，片段 <html><head><title>Login - 客户中心</title></head><body>form</body></html>）",
    });
  });

  it("classifies an activate response with a login form as a broken session", async () => {
    const { fetchImpl } = createFlareSolverrMock((payload) => {
      if (payload.cmd === "request.get" && payload.url?.includes("ActivateSublink")) {
        return flareSolverrOk({
          url: payload.url,
          status: 200,
          response: `<html><head><title>客户中心</title></head><body><form action="dologin.php"><input name="token" value="${TOKEN_HEX}"><input name="password"></form></body></html>`,
        });
      }
      if (payload.cmd === "request.get") {
        return flareSolverrOk({ url: payload.url, status: 200, response: `<input name="token" value="${TOKEN_HEX}">` });
      }
      if (payload.cmd === "request.post") {
        return flareSolverrOk({ url: "https://panel.example.com/clientarea.php", status: 200, response: "" });
      }
      return flareSolverrSessionOk("Session created successfully.");
    });

    const result = await activateFlowerCloudSubscription(input, { fetchImpl });

    expect(result).toEqual({
      ok: false,
      error: "花云登录会话未生效：激活接口返回的是登录页。账号密码无误时，可能是站点登录有人机验证拦截",
    });
  });

  it("extracts subscription related text when a logged-in page is returned instead of success", async () => {
    const { fetchImpl } = createFlareSolverrMock((payload) => {
      if (payload.cmd === "request.get" && payload.url?.includes("ActivateSublink")) {
        return flareSolverrOk({
          url: payload.url,
          status: 200,
          response:
            `<html><head><title>套餐详情</title></head><body><a href="logout.php">退出</a>` +
            `<div>订阅链接已激活，有效期 10 分钟</div></body></html>`,
        });
      }
      if (payload.cmd === "request.get") {
        return flareSolverrOk({ url: payload.url, status: 200, response: `<input name="token" value="${TOKEN_HEX}">` });
      }
      if (payload.cmd === "request.post") {
        return flareSolverrOk({ url: "https://panel.example.com/clientarea.php", status: 200, response: "" });
      }
      return flareSolverrSessionOk("Session created successfully.");
    });

    const result = await activateFlowerCloudSubscription(input, { fetchImpl });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("花云登录有效");
      expect(result.error).toContain("订阅链接已激活，有效期 10 分钟");
    }
  });

  it("reports rate limiting and skips activation when login answers 429 without redirect", async () => {
    const { fetchImpl, calls } = createFlareSolverrMock((payload) => {
      if (payload.cmd === "request.post") {
        return flareSolverrOk({
          url: "https://panel.example.com/dologin.php",
          status: 200,
          response: "<html><head><title>429</title></head><body>error</body></html>",
        });
      }
      if (payload.cmd === "request.get" && payload.url?.endsWith("/clientarea.php")) {
        return flareSolverrOk({ url: payload.url, status: 200, response: `<input name="token" value="${TOKEN_HEX}">` });
      }
      return flareSolverrSessionOk("Session created successfully.");
    });

    const result = await activateFlowerCloudSubscription(input, { fetchImpl });

    expect(result).toEqual({
      ok: false,
      error: "花云登录请求被限流（HTTP 429），已停止本次刷新；请降低手动刷新频率，等限流窗口过后自动恢复",
    });
    // 被限流后不得再调用激活接口
    expect(calls.filter((call) => call.payload.url?.includes("ActivateSublink"))).toHaveLength(0);
  });

  it("surfaces a 403 hint when the endpoint keeps rejecting requests", async () => {
    const { fetchImpl } = createFlareSolverrMock(() => new Response("Access denied", { status: 403 }));

    const result = await activateFlowerCloudSubscription(input, { fetchImpl });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("CF_ACCESS_CLIENT_ID");
    }
  });

  it("rejects private FlareSolverr endpoints before sending any request", async () => {
    const { fetchImpl, calls } = createFlareSolverrMock(() => flareSolverrOk({}));

    const result = await activateFlowerCloudSubscription(
      { ...input, flaresolverrUrl: "http://127.0.0.1:8191/v1" },
      { fetchImpl }
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("FlareSolverr 地址无效");
    }
    expect(calls).toHaveLength(0);
  });
});

const BYPARR_ENDPOINT = "https://byparr.example.com/v1";
// Byparr 底层是 Firefox，返回的 User-Agent 与 Worker 自带的 Chrome UA 不同
const BYPARR_USER_AGENT = "Mozilla/5.0 (X11; Linux aarch64; rv:143.0) Gecko/20100101 Firefox/143.0";
const CLIENTAREA_URL = "https://panel.example.com/clientarea.php";
const LOGIN_URL = "https://panel.example.com/dologin.php";
const ACTIVATE_URL =
  "https://panel.example.com/clientarea.php?action=productdetails&id=123456&V2raySocksAction=ActivateSublink&Serviceid=123456";

type RecordedCall = { url: string; method: string; headers: Headers; body: string };

function byparrOk(solution: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({
      status: "ok",
      message: "Success",
      solution,
      startTimestamp: 0,
      endTimestamp: 1,
      version: "3.1.1",
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

const BYPARR_LOGIN_PAGE = {
  url: CLIENTAREA_URL,
  status: 200,
  userAgent: BYPARR_USER_AGENT,
  response: `<html><form><input type="hidden" name="token" value="${TOKEN_HEX}"></form></html>`,
  cookies: [
    { name: "cf_clearance", value: "localtest-clearance", domain: ".panel.example.com", path: "/", expires: -1 },
    { name: "__cf_bm", value: "localtest-bm", domain: ".panel.example.com", path: "/", expires: -1 },
    { name: "foreign", value: "localtest-foreign", domain: "sso.example.net", path: "/", expires: -1 },
  ],
};

/** 同时充当 Byparr 端点与花云面板的 fetch 替身，并记录每次请求的地址、方法、请求头与请求体。 */
function createRelayFetch(handler: (call: RecordedCall) => Response | undefined): {
  fetchImpl: typeof fetch;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: RecordedCall = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    };
    calls.push(call);
    return handler(call) ?? new Response("unexpected", { status: 404 });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

/** 花云面板的正常响应：登录页下发 token，登录 302 跳回客户中心，激活接口返回 success。 */
function panelHandler(call: RecordedCall): Response | undefined {
  if (call.url === CLIENTAREA_URL) {
    return new Response(`<form><input type="hidden" name="token" value="${TOKEN_HEX}"></form>`, {
      status: 200,
      headers: [["set-cookie", "WHMCSrelay=sess1; path=/"]],
    });
  }
  if (call.url === LOGIN_URL) {
    return new Response(null, {
      status: 302,
      headers: [["location", "/clientarea.php"], ["set-cookie", "WHMCSrelay=sess2; path=/"]],
    });
  }
  if (call.url === ACTIVATE_URL) {
    return new Response("success\n", { status: 200 });
  }
  return undefined;
}

function challengeResponse(): Response {
  return new Response("<html><title>Just a moment...</title></html>", {
    status: 403,
    headers: { server: "cloudflare", "cf-mitigated": "challenge" },
  });
}

describe("activateFlowerCloudSubscription with byparrUrl", () => {
  const input = {
    sourceId: "s1",
    productUrl: PRODUCT_URL,
    username: "user@example.com",
    password: "localtest-password",
    byparrUrl: BYPARR_ENDPOINT,
  };

  it("asks Byparr only for the login page, then relays its cookies and User-Agent into the direct flow", async () => {
    const store = createMemorySessionStore();
    const { fetchImpl, calls } = createRelayFetch((call) =>
      call.url === BYPARR_ENDPOINT ? byparrOk(BYPARR_LOGIN_PAGE) : panelHandler(call)
    );

    const result = await activateFlowerCloudSubscription(input, {
      fetchImpl,
      sessionStore: store,
      solverAccess: { clientId: "access-id", clientSecret: "access-secret" },
    });

    expect(result).toEqual({ ok: true, cachedSession: false });
    expect(calls.map((call) => call.url)).toEqual([BYPARR_ENDPOINT, CLIENTAREA_URL, LOGIN_URL, ACTIVATE_URL]);

    // Byparr 的 cmd 只是兼容占位且不支持会话：只发 GET 指令、登录页地址与按整秒换算的 maxTimeout
    const byparrCall = calls[0];
    expect(byparrCall.method).toBe("POST");
    expect(JSON.parse(byparrCall.body)).toEqual({ cmd: "request.get", url: CLIENTAREA_URL, maxTimeout: 60 });
    // 登录凭据只发给花云面板，绝不进入 Byparr 请求
    expect(byparrCall.body).not.toContain("localtest-password");
    expect(byparrCall.headers.get("user-agent")).toContain("Chrome");
    expect(byparrCall.headers.get("cf-access-client-id")).toBe("access-id");
    expect(byparrCall.headers.get("cf-access-client-secret")).toBe("access-secret");

    // 直连三步带的是 Byparr 的 User-Agent 与面板域名下的 Cookie，其他域名的 Cookie 不转发
    for (const call of calls.slice(1)) {
      expect(call.headers.get("user-agent")).toBe(BYPARR_USER_AGENT);
      expect(call.headers.get("cookie")).toContain("cf_clearance=localtest-clearance");
      expect(call.headers.get("cookie")).toContain("__cf_bm=localtest-bm");
      expect(call.headers.get("cookie")).not.toContain("localtest-foreign");
    }
    expect(calls[2].method).toBe("POST");
    expect(calls[2].body).toContain(`token=${TOKEN_HEX}`);
    expect(calls[2].body).toContain(encodeURIComponent("localtest-password"));

    // 与 FlareSolverr 模式一致：每次都重新求解，不读写 KV 会话缓存
    expect(store.get).not.toHaveBeenCalled();
    expect(store.put).not.toHaveBeenCalled();
  });

  it("stops before the password leaves when the direct login page is challenged again", async () => {
    const { fetchImpl, calls } = createRelayFetch((call) => {
      if (call.url === BYPARR_ENDPOINT) return byparrOk(BYPARR_LOGIN_PAGE);
      return challengeResponse();
    });

    const result = await activateFlowerCloudSubscription(input, { fetchImpl });

    expect(result).toEqual({
      ok: false,
      cloudflareBlocked: true,
      error:
        "触发 Cloudflare 人机认证（HTTP 403），已主动停止本次刷新。cf_clearance 与出口 IP、User-Agent 绑定，Worker 需与 Byparr 使用同一出口 IP",
    });
    expect(calls.map((call) => call.url)).toEqual([BYPARR_ENDPOINT, CLIENTAREA_URL]);
  });

  it("points to FlareSolverr when the cleared login page itself carries a Turnstile widget", async () => {
    const { fetchImpl, calls } = createRelayFetch((call) => {
      if (call.url === BYPARR_ENDPOINT) return byparrOk(BYPARR_LOGIN_PAGE);
      if (call.url === CLIENTAREA_URL) {
        return new Response(
          `<html><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>` +
            `<form><input type="hidden" name="token" value="${TOKEN_HEX}"></form></html>`,
          { status: 200 }
        );
      }
      return undefined;
    });

    const result = await activateFlowerCloudSubscription(input, { fetchImpl });

    expect(result).toEqual({
      ok: false,
      cloudflareBlocked: true,
      error:
        "触发 Cloudflare 人机认证或拦截页（HTTP 200），已主动停止本次刷新。cf_clearance 已被接受，但登录页自带人机验证组件，Byparr 模式无法代为提交登录，请改用 FlareSolverr",
    });
    expect(calls.map((call) => call.url)).toEqual([BYPARR_ENDPOINT, CLIENTAREA_URL]);
  });

  it("fails without contacting the panel when Byparr still returns the challenge page", async () => {
    const { fetchImpl, calls } = createRelayFetch(() =>
      byparrOk({
        ...BYPARR_LOGIN_PAGE,
        response: `<html><head><title>Just a moment...</title></head><script>window._cf_chl_opt = {};</script></html>`,
      })
    );

    const result = await activateFlowerCloudSubscription(input, { fetchImpl });

    expect(result).toEqual({
      ok: false,
      cloudflareBlocked: true,
      error: "Byparr 返回的仍是 Cloudflare 认证页，未能通过人机认证，已停止本次刷新",
    });
    expect(calls).toHaveLength(1);
  });

  it("accepts a solved login page that embeds a Turnstile script", async () => {
    const { fetchImpl, calls } = createRelayFetch((call) => {
      if (call.url === BYPARR_ENDPOINT) {
        return byparrOk({
          ...BYPARR_LOGIN_PAGE,
          response:
            `<html><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>` +
            `<form><input type="hidden" name="token" value="${TOKEN_HEX}"></form></html>`,
        });
      }
      return panelHandler(call);
    });

    const result = await activateFlowerCloudSubscription(input, { fetchImpl });

    expect(result).toEqual({ ok: true, cachedSession: false });
    expect(calls).toHaveLength(4);
  });

  it("requires User-Agent and panel cookies from Byparr before touching the panel", async () => {
    const noUserAgent = createRelayFetch(() => byparrOk({ ...BYPARR_LOGIN_PAGE, userAgent: "" }));
    await expect(activateFlowerCloudSubscription(input, { fetchImpl: noUserAgent.fetchImpl })).resolves.toEqual({
      ok: false,
      error: "Byparr 未返回 User-Agent，cf_clearance 必须与它成对复用，已停止本次刷新",
    });
    expect(noUserAgent.calls).toHaveLength(1);

    const foreignOnly = createRelayFetch(() =>
      byparrOk({ ...BYPARR_LOGIN_PAGE, cookies: [{ name: "foreign", value: "x", domain: "sso.example.net" }] })
    );
    await expect(activateFlowerCloudSubscription(input, { fetchImpl: foreignOnly.fetchImpl })).resolves.toEqual({
      ok: false,
      error: "Byparr 未返回面板域名的 Cookie，没有可供直连复用的 cf_clearance，已停止本次刷新",
    });
    expect(foreignOnly.calls).toHaveLength(1);
  });

  it("translates Byparr HTTP errors into actionable messages", async () => {
    const timedOut = createRelayFetch(() => new Response('{"detail":"Timed out"}', { status: 408 }));
    await expect(activateFlowerCloudSubscription(input, { fetchImpl: timedOut.fetchImpl })).resolves.toEqual({
      ok: false,
      error: "Byparr 在限定时间内未能通过 Cloudflare 人机认证（HTTP 408）",
    });

    const unreachable = createRelayFetch(() => new Response('{"detail":"Could not reach"}', { status: 502 }));
    await expect(activateFlowerCloudSubscription(input, { fetchImpl: unreachable.fetchImpl })).resolves.toEqual({
      ok: false,
      error: "Byparr 无法访问目标站点（HTTP 502）",
    });

    const rejected = createRelayFetch(() => new Response("Access denied", { status: 403 }));
    const rejectedResult = await activateFlowerCloudSubscription(input, { fetchImpl: rejected.fetchImpl });
    expect(rejectedResult.ok).toBe(false);
    if (!rejectedResult.ok) {
      expect(rejectedResult.error).toContain("CF_ACCESS_CLIENT_ID");
    }
  });

  it("reports wrong credentials from the relayed login and never retries Byparr", async () => {
    const { fetchImpl, calls } = createRelayFetch((call) => {
      if (call.url === BYPARR_ENDPOINT) return byparrOk(BYPARR_LOGIN_PAGE);
      if (call.url === LOGIN_URL) {
        return new Response(null, { status: 302, headers: [["location", "/clientarea.php?incorrect=true"]] });
      }
      return panelHandler(call);
    });

    const result = await activateFlowerCloudSubscription(input, { fetchImpl });

    expect(result).toEqual({ ok: false, error: "花云登录失败：账号或密码错误" });
    expect(calls.filter((call) => call.url === BYPARR_ENDPOINT)).toHaveLength(1);
  });

  it("rejects private Byparr endpoints before sending any request", async () => {
    const { fetchImpl, calls } = createRelayFetch(() => byparrOk(BYPARR_LOGIN_PAGE));

    const result = await activateFlowerCloudSubscription(
      { ...input, byparrUrl: "http://127.0.0.1:8191/v1" },
      { fetchImpl }
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("Byparr 地址无效");
    }
    expect(calls).toHaveLength(0);
  });

  it("prefers FlareSolverr when both solver addresses are given", async () => {
    const { fetchImpl, calls } = createRelayFetch((call) => {
      if (call.url === BYPARR_ENDPOINT) return byparrOk(BYPARR_LOGIN_PAGE);
      const payload = JSON.parse(call.body) as { cmd: string; url?: string };
      if (payload.cmd === "sessions.create" || payload.cmd === "sessions.destroy") {
        return flareSolverrSessionOk("ok");
      }
      if (payload.cmd === "request.post") {
        return flareSolverrOk({ url: CLIENTAREA_URL, status: 200, response: "" });
      }
      if (payload.url?.includes("ActivateSublink")) {
        return flareSolverrOk({ url: payload.url, status: 200, response: "success" });
      }
      return flareSolverrOk({ url: payload.url, status: 200, response: `<input name="token" value="${TOKEN_HEX}">` });
    });

    const result = await activateFlowerCloudSubscription(
      { ...input, flaresolverrUrl: FLARESOLVERR_ENDPOINT },
      { fetchImpl }
    );

    expect(result).toEqual({ ok: true, cachedSession: false });
    expect(calls.map((call) => call.url)).toEqual([
      FLARESOLVERR_ENDPOINT,
      FLARESOLVERR_ENDPOINT,
      FLARESOLVERR_ENDPOINT,
      FLARESOLVERR_ENDPOINT,
      FLARESOLVERR_ENDPOINT,
    ]);
    expect(calls[0].body).toContain("sessions.create");
  });
});

describe("activateFlowerCloudSubscription with fetcherUrl", () => {
  const FETCHER_ENDPOINT = "https://flowercloud-fetcher.example.com/flowercloud/activate";
  const input = {
    sourceId: "s1",
    productUrl: PRODUCT_URL,
    username: "user@example.com",
    password: "localtest-password",
    fetcherUrl: FETCHER_ENDPOINT,
  };

  function fetcherJson(body: Record<string, unknown>, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  it("sends the credentials once with the shared token and never contacts the panel", async () => {
    const store = createMemorySessionStore();
    const { fetchImpl, calls } = createRelayFetch(() => fetcherJson({ ok: true, cachedSession: false }));

    const result = await activateFlowerCloudSubscription(input, {
      fetchImpl,
      sessionStore: store,
      solverFetcherToken: "localtest-fetcher-token",
    });

    expect(result).toEqual({ ok: true, cachedSession: false });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(FETCHER_ENDPOINT);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].headers.get("x-auth-token")).toBe("localtest-fetcher-token");
    expect(JSON.parse(calls[0].body)).toEqual({
      productUrl: PRODUCT_URL,
      username: "user@example.com",
      password: "localtest-password",
    });

    // 登录会话由 fetcher 自己缓存，不读写 KV 会话缓存
    expect(store.get).not.toHaveBeenCalled();
    expect(store.put).not.toHaveBeenCalled();
  });

  it("reports the cached session flag returned by the fetcher", async () => {
    const { fetchImpl } = createRelayFetch(() => fetcherJson({ ok: true, cachedSession: true }));

    const result = await activateFlowerCloudSubscription(input, {
      fetchImpl,
      solverFetcherToken: "localtest-fetcher-token",
    });

    expect(result).toEqual({ ok: true, cachedSession: true });
  });

  it("treats the activation cooldown as success because the link was just activated", async () => {
    const { fetchImpl } = createRelayFetch(() =>
      fetcherJson({ ok: false, code: "cooldown", message: "该订阅 12 秒前刚激活过" }, 429)
    );

    const result = await activateFlowerCloudSubscription(input, {
      fetchImpl,
      solverFetcherToken: "localtest-fetcher-token",
    });

    expect(result).toEqual({ ok: true, cachedSession: true });
  });

  it("surfaces the fetcher failure reasons without retrying", async () => {
    const { fetchImpl, calls } = createRelayFetch(() =>
      fetcherJson({ ok: false, code: "login_failed", message: "花云登录失败：账号或密码错误" }, 502)
    );

    const result = await activateFlowerCloudSubscription(input, {
      fetchImpl,
      solverFetcherToken: "localtest-fetcher-token",
    });

    expect(result).toEqual({
      ok: false,
      error: "flowercloud-fetcher 激活失败：花云登录失败：账号或密码错误",
    });
    expect(calls).toHaveLength(1);
  });

  it("falls back to the HTTP status when the fetcher answer is not JSON", async () => {
    const { fetchImpl } = createRelayFetch(() => new Response("<html>bad gateway</html>", { status: 502 }));

    const result = await activateFlowerCloudSubscription(input, {
      fetchImpl,
      solverFetcherToken: "localtest-fetcher-token",
    });

    expect(result).toEqual({ ok: false, error: "flowercloud-fetcher 激活失败：返回异常状态 HTTP 502" });
  });

  it("explains a missing or rejected shared token", async () => {
    const missing = createRelayFetch(() => fetcherJson({ ok: true }));

    const missingResult = await activateFlowerCloudSubscription(input, { fetchImpl: missing.fetchImpl });

    expect(missingResult.ok).toBe(false);
    if (!missingResult.ok) {
      expect(missingResult.error).toContain("FLOWERCLOUD_FETCHER_TOKEN");
    }
    expect(missing.calls).toHaveLength(0);

    const rejected = createRelayFetch(() => fetcherJson({ ok: false, code: "unauthorized" }, 401));

    const rejectedResult = await activateFlowerCloudSubscription(input, {
      fetchImpl: rejected.fetchImpl,
      solverFetcherToken: "localtest-fetcher-token",
    });

    expect(rejectedResult.ok).toBe(false);
    if (!rejectedResult.ok) {
      expect(rejectedResult.error).toContain("鉴权失败");
    }
  });

  it("rejects private fetcher endpoints before sending any request", async () => {
    const { fetchImpl, calls } = createRelayFetch(() => fetcherJson({ ok: true }));

    const result = await activateFlowerCloudSubscription(
      { ...input, fetcherUrl: "http://127.0.0.1:8787/flowercloud/activate" },
      { fetchImpl, solverFetcherToken: "localtest-fetcher-token" }
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("flowercloud-fetcher 地址无效");
    }
    expect(calls).toHaveLength(0);
  });

  it("logs target URL, status, and body when the fetcher returns a failure response", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { fetchImpl: nonOkFetch } = createRelayFetch(() => new Response("<html>bad gateway</html>", { status: 502 }));
      await activateFlowerCloudSubscription(input, {
        fetchImpl: nonOkFetch,
        solverFetcherToken: "localtest-fetcher-token",
      });
      expect(errorSpy).toHaveBeenCalledWith(
        JSON.stringify({
          event: "flowercloud-fetcher-failed",
          url: FETCHER_ENDPOINT,
          status: 502,
          body: "<html>bad gateway</html>",
        })
      );

      errorSpy.mockClear();
      const { fetchImpl: unauthFetch } = createRelayFetch(() =>
        fetcherJson({ ok: false, code: "unauthorized" }, 401)
      );
      await activateFlowerCloudSubscription(input, {
        fetchImpl: unauthFetch,
        solverFetcherToken: "localtest-fetcher-token",
      });
      expect(errorSpy).toHaveBeenCalledWith(
        JSON.stringify({
          event: "flowercloud-fetcher-failed",
          url: FETCHER_ENDPOINT,
          status: 401,
          body: JSON.stringify({ ok: false, code: "unauthorized" }),
        })
      );

      errorSpy.mockClear();
      const { fetchImpl: thrownFetch } = createRelayFetch(() => {
        throw new Error("network reset");
      });
      await activateFlowerCloudSubscription(input, {
        fetchImpl: thrownFetch,
        solverFetcherToken: "localtest-fetcher-token",
      });
      expect(errorSpy).toHaveBeenCalledWith(
        JSON.stringify({
          event: "flowercloud-fetcher-error",
          url: FETCHER_ENDPOINT,
          error: "network reset",
        })
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("calls fetch without binding it to the internal deps object", async () => {
    const strictFetch = function (this: unknown) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Illegal invocation: function called with incorrect this reference");
      }
      return Promise.resolve(fetcherJson({ ok: true, cachedSession: false }));
    } as unknown as typeof fetch;

    await expect(
      activateFlowerCloudSubscription(input, {
        fetchImpl: strictFetch,
        solverFetcherToken: "localtest-fetcher-token",
      })
    ).resolves.toEqual({ ok: true, cachedSession: false });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = function (this: unknown) {
      if (this !== globalThis) {
        throw new TypeError("Illegal invocation: function called with incorrect this reference");
      }
      return Promise.resolve(fetcherJson({ ok: true, cachedSession: true }));
    } as unknown as typeof fetch;
    try {
      await expect(
        activateFlowerCloudSubscription(input, {
          solverFetcherToken: "localtest-fetcher-token",
        })
      ).resolves.toEqual({ ok: true, cachedSession: true });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("Cloudflare page detection", () => {
  it("still stops the direct flow on a challenge page and on a login form with Turnstile", async () => {
    const challenged = await activateFlowerCloudSubscription(
      { sourceId: "s1", productUrl: PRODUCT_URL, username: "user@example.com", password: "localtest-password" },
      { fetchImpl: vi.fn(async () => challengeResponse()) as unknown as typeof fetch }
    );
    expect(challenged).toEqual({
      ok: false,
      cloudflareBlocked: true,
      error: "触发 Cloudflare 人机认证（HTTP 403），已主动停止本次刷新",
    });

    const fetchImpl = vi.fn(async () =>
      new Response('<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>', { status: 200 })
    ) as unknown as typeof fetch;
    const withTurnstile = await activateFlowerCloudSubscription(
      { sourceId: "s1", productUrl: PRODUCT_URL, username: "user@example.com", password: "localtest-password" },
      { fetchImpl }
    );
    expect(withTurnstile).toEqual({
      ok: false,
      cloudflareBlocked: true,
      error: "触发 Cloudflare 人机认证或拦截页（HTTP 200），已主动停止本次刷新",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("Cloudflare JavaScript detections script", () => {
  // 站点开启 JavaScript detections 后，Cloudflare 会把这段探测脚本注入每个正常页面
  const JSD_SCRIPT =
    '<script defer src="https://panel.example.com/cdn-cgi/challenge-platform/scripts/jsd/main.js" data-cf-beacon=\'{"rayId":"localtest-ray"}\'></script>';
  const credentials = {
    sourceId: "s1",
    productUrl: PRODUCT_URL,
    username: "user@example.com",
    password: "localtest-password",
  };

  it("no longer counts as a challenge page in the Byparr result and the direct login page", async () => {
    const relay = createRelayFetch((call) => {
      if (call.url === BYPARR_ENDPOINT) {
        return byparrOk({ ...BYPARR_LOGIN_PAGE, response: JSD_SCRIPT + BYPARR_LOGIN_PAGE.response });
      }
      if (call.url === CLIENTAREA_URL) {
        return new Response(JSD_SCRIPT + `<input name="token" value="${TOKEN_HEX}">`, {
          status: 200,
          headers: [["set-cookie", "WHMCSrelay=sess1; path=/"]],
        });
      }
      return panelHandler(call);
    });
    await expect(
      activateFlowerCloudSubscription({ ...credentials, byparrUrl: BYPARR_ENDPOINT }, { fetchImpl: relay.fetchImpl })
    ).resolves.toEqual({ ok: true, cachedSession: false });
    expect(relay.calls).toHaveLength(4);

    const direct = createRelayFetch((call) =>
      call.url === CLIENTAREA_URL
        ? new Response(JSD_SCRIPT + `<input name="token" value="${TOKEN_HEX}">`, { status: 200 })
        : panelHandler(call)
    );
    await expect(activateFlowerCloudSubscription(credentials, { fetchImpl: direct.fetchImpl })).resolves.toEqual({
      ok: true,
      cachedSession: false,
    });
    expect(direct.calls).toHaveLength(3);
  });

  it("still stops when the page really is a challenge page", async () => {
    const { fetchImpl, calls } = createRelayFetch(() =>
      byparrOk({
        ...BYPARR_LOGIN_PAGE,
        response: `${JSD_SCRIPT}<html><head><title>Just a moment...</title></head><script>window._cf_chl_opt = {};</script></html>`,
      })
    );

    const result = await activateFlowerCloudSubscription(
      { ...credentials, byparrUrl: BYPARR_ENDPOINT },
      { fetchImpl }
    );

    expect(result).toEqual({
      ok: false,
      cloudflareBlocked: true,
      error: "Byparr 返回的仍是 Cloudflare 认证页，未能通过人机认证，已停止本次刷新",
    });
    expect(calls).toHaveLength(1);
  });
});
