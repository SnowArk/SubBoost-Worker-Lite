import { describe, expect, it, vi } from "vitest";
import { SUBSCRIPTION_IMPORT_USER_AGENTS } from "@subboost/server-core/subscription/user-agents";
import { refreshSource, sanitizeErrorMessage } from "./sources";
import { ResponseTooLargeError, type fetchText } from "./safe-fetch";
import type { SourceDto } from "./types";

const SS = "ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@example.com:8388#NodeA";
const SS2 = "ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@example.com:8389#NodeB";
const TROJAN = "trojan://pass@example.com:443?sni=example.com#TJ";
const VMESS = "vmess://eyJ2IjoiMiIsInBzIjoiVk0iLCJhZGQiOiJleGFtcGxlLmNvbSIsInBvcnQiOiI0NDMiLCJpZCI6IjExMTExMTExLTExMTEtMTExMS0xMTExLTExMTExMTExMTExMSIsImFpZCI6IjAiLCJuZXQiOiJ3cyIsInR5cGUiOiJub25lIiwiaG9zdCI6IiIsInBhdGgiOiIvd3MiLCJ0bHMiOiJ0bHMifQ==";
const CLASH_YAML = `proxies:\n  - name: YAMLNode\n    type: ss\n    server: example.com\n    port: 8388\n    cipher: aes-256-gcm\n    password: secret\n`;

function source(overrides: Partial<SourceDto>): SourceDto {
  return {
    id: "s1",
    name: "src",
    kind: "remote",
    enabled: true,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    ...overrides,
  } as SourceDto;
}

function deps(fetchTextImpl: unknown) {
  return {
    fetchText: fetchTextImpl as unknown as typeof fetchText,
    defaultUserAgent: "mihomo/default",
    now: () => new Date("2026-10-12T00:00:00.000Z"),
  };
}

describe("refreshSource remote", () => {
  it("parses a base64 ss list and reads subscription-userinfo", async () => {
    const fetchTextImpl = vi.fn(async () => ({
      status: 200,
      headers: { "subscription-userinfo": "upload=1; download=2; total=3; expire=1900000000" },
      text: Buffer.from(`${SS}\n${SS2}`).toString("base64"),
      finalUrl: "https://example.com/sub",
    }));
    const result = await refreshSource(
      source({ url: "https://example.com/sub" }),
      deps(fetchTextImpl)
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.nodeCount).toBe(2);
    expect(result.snapshot.userInfo).toEqual({
      upload: 1,
      download: 2,
      total: 3,
      expire: 1900000000,
    });
    expect(result.snapshot.fetchedAt).toBe("2026-10-12T00:00:00.000Z");
  });

  it("parses Clash YAML proxies", async () => {
    const fetchTextImpl = vi.fn(async () => ({
      status: 200,
      headers: {},
      text: CLASH_YAML,
      finalUrl: "https://example.com/clash",
    }));
    const result = await refreshSource(
      source({ url: "https://example.com/clash" }),
      deps(fetchTextImpl)
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.nodeCount).toBe(1);
    expect(result.snapshot.nodes[0].type).toBe("ss");
  });

  it("fails when the upstream returns an empty body", async () => {
    const fetchTextImpl = vi.fn(async () => ({
      status: 200,
      headers: {},
      text: "",
      finalUrl: "https://example.com/empty",
    }));
    const result = await refreshSource(
      source({ url: "https://example.com/empty" }),
      deps(fetchTextImpl)
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.length).toBeGreaterThan(0);
    expect(result.error.length).toBeLessThanOrEqual(200);
  });

  it("fails on non-2xx status", async () => {
    const fetchTextImpl = vi.fn(async () => ({
      status: 404,
      headers: {},
      text: "not found",
      finalUrl: "https://example.com/x",
    }));
    const result = await refreshSource(
      source({ url: "https://example.com/x" }),
      deps(fetchTextImpl)
    );
    expect(result).toEqual({ ok: false, error: "HTTP 404" });
  });

  it("uses the default mihomo UA when none is set", async () => {
    const fetchTextImpl = vi.fn(async (_url: string, options: { userAgent: string }) => {
      expect(options.userAgent).toBe("mihomo/default");
      return { status: 200, headers: {}, text: CLASH_YAML, finalUrl: "https://example.com/x" };
    });
    await refreshSource(source({ url: "https://example.com/x" }), deps(fetchTextImpl));
    expect(fetchTextImpl).toHaveBeenCalledTimes(1);
  });

  it("uses the per-source UA when provided", async () => {
    const fetchTextImpl = vi.fn(async (_url: string, options: { userAgent: string }) => {
      expect(options.userAgent).toBe("custom-agent/9.9");
      return { status: 200, headers: {}, text: CLASH_YAML, finalUrl: "https://example.com/x" };
    });
    await refreshSource(
      source({ url: "https://example.com/x", userAgent: "custom-agent/9.9" }),
      deps(fetchTextImpl)
    );
  });

  it("forwards the caller's time budget to fetchText", async () => {
    const fetchTextImpl = vi.fn(
      async (_url: string, options: { timeoutMs?: number; maxRetries?: number }) => {
        expect(options.timeoutMs).toBe(5000);
        expect(options.maxRetries).toBe(0);
        return { status: 200, headers: {}, text: CLASH_YAML, finalUrl: "https://example.com/x" };
      }
    );
    await refreshSource(source({ url: "https://example.com/x" }), deps(fetchTextImpl), {
      timeoutMs: 5000,
      maxRetries: 0,
    });
    expect(fetchTextImpl).toHaveBeenCalledTimes(1);
  });

  it("leaves timeout and retries at the safe-fetch defaults when no budget is given", async () => {
    const fetchTextImpl = vi.fn(async (_url: string, options: Record<string, unknown>) => {
      // 不传时不写这两个键，由 safe-fetch 自己兜默认值
      expect(options).not.toHaveProperty("timeoutMs");
      expect(options).not.toHaveProperty("maxRetries");
      return { status: 200, headers: {}, text: CLASH_YAML, finalUrl: "https://example.com/x" };
    });
    await refreshSource(source({ url: "https://example.com/x" }), deps(fetchTextImpl));
  });

  it("sanitizes upstream errors so query and userinfo never leak", async () => {
    const fetchTextImpl = vi.fn(async () => {
      throw new ResponseTooLargeError("响应超过大小上限 https://example.com/sub?token=secret");
    });
    const result = await refreshSource(
      source({ url: "https://example.com/sub?token=secret" }),
      deps(fetchTextImpl)
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).not.toContain("secret");
    expect(result.error).not.toContain("?");
    expect(result.error).not.toContain("@");
    expect(result.error.length).toBeLessThanOrEqual(200);
  });

  it("wraps parser exceptions as sanitized failures", async () => {
    const fetchTextImpl = vi.fn(async () => ({
      status: 200,
      headers: {},
      text: "ss://broken",
      finalUrl: "https://example.com/x",
    }));
    const result = await refreshSource(
      source({ url: "https://example.com/x" }),
      deps(fetchTextImpl)
    );
    expect(result.ok).toBe(false);
  });
});

describe("refreshSource manual", () => {
  it("parses two manual node links", async () => {
    const result = await refreshSource(
      source({ kind: "manual", url: undefined, manualText: `${VMESS}\n${TROJAN}` }),
      deps(vi.fn())
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.nodeCount).toBe(2);
    expect(result.snapshot.userInfo).toBeUndefined();
  });

  it("does not call fetch for manual sources", async () => {
    const fetchTextImpl = vi.fn();
    await refreshSource(
      source({ kind: "manual", manualText: TROJAN }),
      deps(fetchTextImpl)
    );
    expect(fetchTextImpl).not.toHaveBeenCalled();
  });
});

describe("refreshSource monitor", () => {
  const monitorSource = (config?: Partial<{ baseUrl: string; appPassword: string; serverIds: string[] }>) =>
    source({
      kind: "monitor",
      monitorConfig: {
        baseUrl: "https://monitor.example.com",
        ...config,
      },
    });

  const serversPayload = JSON.stringify({
    servers: [
      { id: "a", name: "香港 01", traffic_limit: "1000", net_rx_monthly: 100 * 1024 ** 3 },
      { id: "b", name: "东京 01", traffic_limit: "500", net_rx_monthly: 50 * 1024 ** 3 },
    ],
  });

  it("turns /api/servers into info nodes and never sets userInfo", async () => {
    const fetchTextImpl = vi.fn(async () => ({
      status: 200,
      headers: {},
      text: serversPayload,
      finalUrl: "https://monitor.example.com/api/servers",
    }));
    const result = await refreshSource(monitorSource(), deps(fetchTextImpl));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(fetchTextImpl).toHaveBeenCalledWith(
      "https://monitor.example.com/api/servers",
      expect.objectContaining({ userAgent: "mihomo/default" })
    );
    expect(result.snapshot.nodes).toHaveLength(2);
    expect(result.snapshot.nodes.every((node) => node.type === "direct")).toBe(true);
    expect(result.snapshot.nodes[0].name).toContain("｜");
    // 监控源不参与 subscription-userinfo 聚合
    expect(result.snapshot.userInfo).toBeUndefined();
  });

  it("sends the app password as X-App-Password", async () => {
    const fetchTextImpl = vi.fn(async () => ({
      status: 200,
      headers: {},
      text: serversPayload,
      finalUrl: "https://monitor.example.com/api/servers",
    }));
    await refreshSource(monitorSource({ appPassword: "demo-app-password" }), deps(fetchTextImpl));
    expect(fetchTextImpl).toHaveBeenCalledWith(
      "https://monitor.example.com/api/servers",
      expect.objectContaining({ headers: { "X-App-Password": "demo-app-password" } })
    );
  });

  it("filters by serverIds", async () => {
    const fetchTextImpl = vi.fn(async () => ({
      status: 200,
      headers: {},
      text: serversPayload,
      finalUrl: "https://monitor.example.com/api/servers",
    }));
    const result = await refreshSource(monitorSource({ serverIds: ["b"] }), deps(fetchTextImpl));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.nodes).toHaveLength(1);
    expect(result.snapshot.nodes[0].name).toContain("东京 01");
  });

  it("reports non-2xx as a refresh failure", async () => {
    const fetchTextImpl = vi.fn(async () => ({
      status: 401,
      headers: {},
      text: "",
      finalUrl: "https://monitor.example.com/api/servers",
    }));
    expect(await refreshSource(monitorSource(), deps(fetchTextImpl))).toEqual({
      ok: false,
      error: "HTTP 401",
    });
  });

  it("reports non-JSON bodies (wrong base URL) clearly", async () => {
    const fetchTextImpl = vi.fn(async () => ({
      status: 200,
      headers: {},
      text: "<!doctype html><html></html>",
      finalUrl: "https://monitor.example.com/api/servers",
    }));
    const result = await refreshSource(monitorSource(), deps(fetchTextImpl));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("不是 JSON");
  });

  it("fails when the payload has no servers array", async () => {
    const fetchTextImpl = vi.fn(async () => ({
      status: 200,
      headers: {},
      text: JSON.stringify({ ok: true }),
      finalUrl: "https://monitor.example.com/api/servers",
    }));
    const result = await refreshSource(monitorSource(), deps(fetchTextImpl));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("servers");
  });

  it("fails when no server yields a traffic node", async () => {
    const fetchTextImpl = vi.fn(async () => ({
      status: 200,
      headers: {},
      text: JSON.stringify({ servers: [{ id: "x", name: "空服务器" }] }),
      finalUrl: "https://monitor.example.com/api/servers",
    }));
    const result = await refreshSource(monitorSource(), deps(fetchTextImpl));
    expect(result.ok).toBe(false);
  });

  it("fails without calling fetch when baseUrl is missing", async () => {
    const fetchTextImpl = vi.fn();
    const result = await refreshSource(
      source({ kind: "monitor", monitorConfig: { baseUrl: "" } }),
      deps(fetchTextImpl)
    );
    expect(result.ok).toBe(false);
    expect(fetchTextImpl).not.toHaveBeenCalled();
  });
});

describe("sanitizeErrorMessage", () => {
  it("strips query and userinfo from URLs", () => {
    const message = sanitizeErrorMessage("failed https://user:pass@example.com/sub?token=abc#frag");
    expect(message).not.toContain("user:pass");
    expect(message).not.toContain("token=abc");
    expect(message).not.toContain("#frag");
  });

  it("truncates to 200 characters", () => {
    expect(sanitizeErrorMessage("x".repeat(500)).length).toBe(200);
  });
});

describe("default user agent constant", () => {
  it("contains a mihomo entry", () => {
    expect(SUBSCRIPTION_IMPORT_USER_AGENTS.some((ua) => ua.startsWith("mihomo/"))).toBe(true);
  });
});
