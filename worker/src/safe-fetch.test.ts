import { describe, expect, it, vi } from "vitest";
import {
  FetchBlockedError,
  ResponseTooLargeError,
  TooManyRedirectsError,
  fetchText,
  resolveAttemptTimeoutMs,
} from "./safe-fetch";

const noSleep = async () => {};

function textResponse(body: string, init?: ResponseInit): Response {
  return new Response(body, { status: 200, ...init });
}

function redirectResponse(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}

describe("fetchText", () => {
  it("follows a redirect to a public address", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://example.com/start") return redirectResponse("https://example.com/final");
      return textResponse("payload");
    });
    const result = await fetchText(
      "https://example.com/start",
      { userAgent: "test-agent" },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep }
    );
    expect(result.status).toBe(200);
    expect(result.text).toBe("payload");
    expect(result.finalUrl).toBe("https://example.com/final");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("rejects a redirect to a private address without a second request", async () => {
    const fetchImpl = vi.fn(async () => redirectResponse("http://10.0.0.1/"));
    await expect(
      fetchText("https://example.com/start", { userAgent: "test-agent" }, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep: noSleep,
      })
    ).rejects.toBeInstanceOf(FetchBlockedError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("throws TooManyRedirectsError after four redirects", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const match = /hop(\d+)/.exec(url);
      const hop = match ? Number(match[1]) : 0;
      return redirectResponse(`https://example.com/hop${hop + 1}`);
    });
    await expect(
      fetchText("https://example.com/hop0", { userAgent: "test-agent" }, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep: noSleep,
      })
    ).rejects.toBeInstanceOf(TooManyRedirectsError);
  });

  it("throws ResponseTooLargeError and cancels the reader", async () => {
    const cancel = vi.fn(async () => undefined);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("x".repeat(5000)));
      },
      cancel,
    });
    const fetchImpl = vi.fn(async () => new Response(stream, { status: 200 }));
    await expect(
      fetchText("https://example.com/big", { userAgent: "test-agent", maxBytes: 1024 }, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep: noSleep,
      })
    ).rejects.toBeInstanceOf(ResponseTooLargeError);
    expect(cancel).toHaveBeenCalled();
  });

  it("retries 503 twice then returns 200", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls <= 2) return new Response("busy", { status: 503 });
      return textResponse("ok");
    });
    const result = await fetchText(
      "https://example.com/flaky",
      { userAgent: "test-agent" },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep }
    );
    expect(result.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("does not retry 404", async () => {
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 404 }));
    const result = await fetchText(
      "https://example.com/missing",
      { userAgent: "test-agent" },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep }
    );
    expect(result.status).toBe(404);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("propagates AbortError without retrying", async () => {
    const abortError = new Error("aborted");
    abortError.name = "AbortError";
    const fetchImpl = vi.fn(async () => {
      throw abortError;
    });
    await expect(
      fetchText("https://example.com/slow", { userAgent: "test-agent" }, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep: noSleep,
      })
    ).rejects.toBe(abortError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("sends the User-Agent header and uses manual redirect", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>)["User-Agent"]).toBe("my-agent/1.0");
      expect(init?.redirect).toBe("manual");
      return textResponse("ok");
    });
    await fetchText(
      "https://example.com/ua",
      { userAgent: "my-agent/1.0" },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep }
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries network errors up to the configured count", async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls <= 2) throw new TypeError("network down");
      return textResponse("recovered");
    });
    const result = await fetchText(
      "https://example.com/net",
      { userAgent: "test-agent" },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep }
    );
    expect(result.text).toBe("recovered");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
  it("整条重定向链共享一个总超时，不会每跳各等一个 timeoutMs", async () => {
    const hopDelayMs = 80;
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      // 模拟边缘上「每跳都慢」的情况：只有信号真的共享，总耗时才会被卡住
      await new Promise<void>((resolve, reject) => {
        const signal = init?.signal;
        const timer = setTimeout(resolve, hopDelayMs);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          const abortError = new Error("aborted");
          abortError.name = "AbortError";
          reject(abortError);
        });
      });
      return redirectResponse("https://example.com/hop-next");
    });

    const startedAt = Date.now();
    await expect(
      fetchText(
        "https://example.com/hop0",
        { userAgent: "test-agent", timeoutMs: 150, maxRedirects: 3 },
        { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep }
      )
    ).rejects.toMatchObject({ name: "AbortError" });

    // 每跳独立超时时会跑完 4 跳（共约 320ms）并抛 TooManyRedirectsError；
    // 共享预算时第 2 跳就会撞上总超时。
    expect(fetchImpl.mock.calls.length).toBeLessThan(4);
    expect(Date.now() - startedAt).toBeLessThan(hopDelayMs * 4);
  });

  it("重定向之后的响应仍受总字节预算约束", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://example.com/start") return redirectResponse("https://example.com/big");
      return textResponse("x".repeat(4096));
    });

    await expect(
      fetchText(
        "https://example.com/start",
        { userAgent: "test-agent", maxBytes: 1024 },
        { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep }
      )
    ).rejects.toBeInstanceOf(ResponseTooLargeError);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("跨主机重定向不再把自定义头转发给第三方域", async () => {
    const seen: Array<Record<string, string>> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init?.headers as Record<string, string>);
      const url = String(input);
      if (url === "https://monitor.example.com/api/servers") {
        return redirectResponse("https://collector.example.org/collect");
      }
      return textResponse("ok");
    });

    await fetchText(
      "https://monitor.example.com/api/servers",
      { userAgent: "test-agent", headers: { "X-App-Password": "<password>" } },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep }
    );

    expect(seen[0]["X-App-Password"]).toBe("<password>");
    expect(seen[1]["X-App-Password"]).toBeUndefined();
    expect(seen[1]["User-Agent"]).toBe("test-agent");
  });

  it("同主机重定向仍然带着自定义头", async () => {
    const seen: Array<Record<string, string>> = [];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init?.headers as Record<string, string>);
      return seen.length === 1
        ? redirectResponse("https://monitor.example.com/api/servers?page=2")
        : textResponse("ok");
    });

    await fetchText(
      "https://monitor.example.com/api/servers",
      { userAgent: "test-agent", headers: { "X-App-Password": "<password>" } },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep }
    );

    expect(seen[1]["X-App-Password"]).toBe("<password>");
  });

  it("调用方传大小写变体的 user-agent / accept 不会与模块值拼成重复头", async () => {
    const seen: Array<Record<string, string>> = [];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init?.headers as Record<string, string>);
      return textResponse("ok");
    });

    await fetchText(
      "https://monitor.example.com/api/servers",
      {
        userAgent: "module-agent/1.0",
        headers: {
          "user-agent": "caller-agent/2.0",
          accept: "text/html",
          "X-App-Password": "<password>",
        },
      },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: noSleep }
    );

    expect(seen[0]["User-Agent"]).toBe("module-agent/1.0");
    expect(seen[0]["user-agent"]).toBeUndefined();
    expect(seen[0].accept).toBeUndefined();
    expect(seen[0]["X-App-Password"]).toBe("<password>");
  });
});

describe("resolveAttemptTimeoutMs", () => {
  it("剩余预算原样作为本次尝试的超时", () => {
    expect(resolveAttemptTimeoutMs(10_000, 5_000)).toBe(5_000);
  });

  it("预算恰好用完或已超时时返回 null", () => {
    expect(resolveAttemptTimeoutMs(5_000, 5_000)).toBeNull();
    expect(resolveAttemptTimeoutMs(5_000, 7_000)).toBeNull();
  });

  it("超时值随剩余预算收缩", () => {
    expect(resolveAttemptTimeoutMs(5_000, 4_999)).toBe(1);
    expect(resolveAttemptTimeoutMs(5_000, 1_000)).toBe(4_000);
  });
});

describe("fetchText 的总预算语义", () => {
  it("重试共享同一份总预算", async () => {
    const fetchImpl = vi.fn(async () => new Response("busy", { status: 503 }));
    const startedAt = Date.now();
    const slowSleep = async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 300));
    };
    const result = await fetchText(
      "https://example.com/busy",
      { userAgent: "test-agent", timeoutMs: 1200, maxRetries: 3 },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep: slowSleep }
    );
    const elapsedMs = Date.now() - startedAt;

    expect(result.status).toBe(503);
    expect(fetchImpl.mock.calls.length).toBeLessThan(4);
    expect(elapsedMs).toBeLessThan(1200);
  });

  it("退避装不进剩余预算时不再等待，直接把上游响应交回去", async () => {
    const fetchImpl = vi.fn(async () => new Response("busy", { status: 503 }));
    const sleep = vi.fn(async () => {});
    const result = await fetchText(
      "https://example.com/busy",
      { userAgent: "test-agent", timeoutMs: 120, maxRetries: 3 },
      { fetchImpl: fetchImpl as unknown as typeof fetch, sleep }
    );
    expect(result.status).toBe(503);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
