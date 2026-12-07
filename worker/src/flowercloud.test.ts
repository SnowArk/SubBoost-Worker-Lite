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
