import { describe, expect, it, vi } from "vitest";
import {
  createApiClient,
  getApiErrorCode,
  getApiErrorStatus,
  isRefreshInProgressError,
  isTimeoutError,
} from "./api-client";

describe("createApiClient", () => {
  it("attaches the Bearer token and parses JSON", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>)["Authorization"]).toBe("Bearer abc");
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const client = createApiClient({
      getToken: () => "abc",
      onUnauthorized: () => {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.get<{ ok: boolean }>("/api/state")).resolves.toEqual({ ok: true });
  });

  it("omits the Authorization header when there is no token", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>)["Authorization"]).toBeUndefined();
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const client = createApiClient({
      getToken: () => null,
      onUnauthorized: () => {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.get("/api/health");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("calls onUnauthorized and throws on 401", async () => {
    const onUnauthorized = vi.fn();
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "Unauthorized", code: "UNAUTHORIZED" }), { status: 401 })
    );
    const client = createApiClient({
      getToken: () => "bad",
      onUnauthorized,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.get("/api/state")).rejects.toThrow("Unauthorized");
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("surfaces the server error message for other failures", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: "第 1 个源：目标地址不允许", code: "VALIDATION_ERROR" }), {
          status: 400,
        })
    );
    const client = createApiClient({
      getToken: () => "t",
      onUnauthorized: () => {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(
      client.send("PUT", "/api/sources", { sources: [] })
    ).rejects.toThrow("第 1 个源：目标地址不允许");
  });

  it("sends a JSON body with content-type for write requests", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe("PUT");
      expect((init?.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
      expect(init?.body).toBe(JSON.stringify({ sources: [] }));
      return new Response(JSON.stringify({ sources: [] }), { status: 200 });
    });
    const client = createApiClient({
      getToken: () => "t",
      onUnauthorized: () => {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.send("PUT", "/api/sources", { sources: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("returns undefined for 204 responses", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    const client = createApiClient({
      getToken: () => "t",
      onUnauthorized: () => {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(client.send("DELETE", "/api/subscriptions/1")).resolves.toBeUndefined();
  });
  it("throws a readable Chinese error when the request times out", async () => {
    const fetchImpl = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        })
    );
    const client = createApiClient({
      getToken: () => "t",
      onUnauthorized: () => {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 10,
    });

    await expect(client.get("/api/state")).rejects.toThrow("请求超时");
  });

  it("rejects with AbortError when the per-request signal aborts", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        })
    );
    const client = createApiClient({
      getToken: () => "t",
      onUnauthorized: () => {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 5_000,
    });

    const pending = client.get("/api/state", { signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("aborts every request when the client-level signal fires", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        })
    );
    const client = createApiClient({
      getToken: () => "t",
      onUnauthorized: () => {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 5_000,
      signal: controller.signal,
    });

    const pending = client.get("/api/state");
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("wraps malformed success JSON in a readable error", async () => {
    const fetchImpl = vi.fn(async () => new Response("not-json", { status: 200 }));
    const client = createApiClient({
      getToken: () => "t",
      onUnauthorized: () => {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await expect(client.get("/api/state")).rejects.toThrow("服务器返回了无法解析的数据");
  });
  it("times out even when the fetch implementation ignores the abort signal", async () => {
    // 有些自定义 fetch（演示后端、测试桩）不响应 signal：Promise.race 仍要按时给出可读错误
    const fetchImpl = vi.fn(() => new Promise<Response>(() => {}));
    const client = createApiClient({
      getToken: () => "t",
      onUnauthorized: () => {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 10,
    });

    await expect(client.get("/api/state")).rejects.toThrow("请求超时");
  });

  it("supports per-request timeoutMs override and exposes TimeoutError helper", async () => {
    const fetchImpl = vi.fn(() => new Promise<Response>(() => {}));
    const client = createApiClient({
      getToken: () => "t",
      onUnauthorized: () => {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 5_000,
    });

    await expect(client.send("POST", "/api/refresh", undefined, { timeoutMs: 15 })).rejects.toSatisfy(
      (err) => isTimeoutError(err) && err instanceof Error && err.message.includes("1 秒")
    );
  });

  it("attaches HTTP status and error code on non-2xx responses", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: "刷新进行中", code: "REFRESH_IN_PROGRESS" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      })
    );
    const client = createApiClient({
      getToken: () => "t",
      onUnauthorized: () => {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await expect(client.send("POST", "/api/refresh")).rejects.toSatisfy(
      (err) =>
        getApiErrorStatus(err) === 409 &&
        getApiErrorCode(err) === "REFRESH_IN_PROGRESS" &&
        isRefreshInProgressError(err)
    );
  });
});
