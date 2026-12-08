import { describe, expect, it, vi } from "vitest";
import { logRequest, sanitizeLogPath, SLOW_REQUEST_MS } from "./log";

describe("sanitizeLogPath", () => {
  it("抹掉订阅 token、短码与 age 凭据", () => {
    expect(sanitizeLogPath("/sub/abcdefghijklmnopqrstuvwxyz012345")).toBe("/sub/<redacted>");
    expect(sanitizeLogPath("/s/abcdefgh12345678")).toBe("/s/<redacted>");
    expect(sanitizeLogPath("/age/abcdefghijklmnopqrstuvwxyz012345")).toBe("/age/<redacted>");
  });

  it("管理端与静态路径原样保留", () => {
    expect(sanitizeLogPath("/api/state")).toBe("/api/state");
    expect(sanitizeLogPath("/")).toBe("/");
  });

  it("只匹配前缀，不做子串替换", () => {
    expect(sanitizeLogPath("/apix/sub/abc")).toBe("/apix/sub/abc");
  });
});

describe("logRequest", () => {
  it("5xx 走 console.error，字段固定为 JSON", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    logRequest({
      event: "request-failed",
      method: "GET",
      path: "/sub/secret-token-value",
      status: 500,
      durationMs: 12.6,
    });

    expect(spy).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(spy.mock.calls[0][0]));
    expect(payload).toEqual({
      event: "request-failed",
      method: "GET",
      path: "/sub/<redacted>",
      status: 500,
      durationMs: 13,
    });
    // 日志里绝不能出现真实凭据
    expect(String(spy.mock.calls[0][0])).not.toContain("secret-token-value");
  });

  it("慢请求走 console.warn", () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    logRequest({
      event: "request-slow",
      method: "GET",
      path: "/api/state",
      status: 200,
      durationMs: SLOW_REQUEST_MS,
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(spy.mock.calls[0][0])).event).toBe("request-slow");
  });
});
