import { describe, expect, it } from "vitest";
import { parseSubscription } from "@subboost/core/parser";
import type { AppState, ConfigPreview, DashboardStats } from "../lib/types";
import { createDemoBackend, DEMO_MONITOR_SERVERS } from "./demo-backend";
import { DEMO_RENAMED_NODE, DEMO_SOURCE_TEXTS } from "./demo-seed";

/** 监控源会为每台演示服务器生成一条信息节点 */
const DEMO_MONITOR_NODE_COUNT = DEMO_MONITOR_SERVERS.servers.length;

/**
 * 演示订阅里启用的节点数：两个手动源合计 + 监控源生成的信息节点数。
 *
 * 从种子算而不是写死，改种子时不用回来改断言。监控源的节点由
 * `demo-backend.ts` 里固定的 `DEMO_MONITOR_SERVERS` 生成，这里按同样的数据推算。
 */
const ENABLED_NODE_COUNT =
  parseSubscription(DEMO_SOURCE_TEXTS[0]).nodes.length +
  parseSubscription(DEMO_SOURCE_TEXTS[1]).nodes.length +
  DEMO_MONITOR_NODE_COUNT;

/**
 * 预览站的演示后端回归测试。
 *
 * 这里的断言对应预览站能不能用：种子数据能不能起来、真实路由有没有被复用、
 * 生成的订阅内容是不是合法 Clash 配置，以及「不联网、不持久化」这两条底线。
 */

const ORIGIN = "http://preview.example.com";
const VALID_MANUAL_TEXT = `ss://YWVzLTI1Ni1nY206cGFzc3dvcmQ@temp.example.com:8388#${encodeURIComponent("临时节点")}`;

async function readJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function createBackend() {
  return createDemoBackend({ origin: ORIGIN });
}

function putSources(
  backend: ReturnType<typeof createBackend>,
  sources: Array<Record<string, unknown>>
): Promise<Response> {
  return backend.dispatch("/api/sources", {
    method: "PUT",
    body: JSON.stringify({ sources }),
  });
}

describe("演示模式后端", () => {
  it("首次请求就准备好演示源、订阅与刷新状态", async () => {
    const backend = createBackend();
    const response = await backend.dispatch("/api/state");
    expect(response.status).toBe(200);

    const state = await readJson<AppState>(response);
    // 三个启用的源（主线路 / 备用线路 / 服务器监控）+ 一个停用的手动源
    expect(state.sources.map((source) => source.enabled)).toEqual([true, true, false, true]);
    expect(state.sources.map((source) => source.kind)).toEqual([
      "manual",
      "manual",
      "manual",
      "monitor",
    ]);
    expect(state.sources[0].manualText).toContain("ss://");
    // 演示源全部使用 example.com 保留域名，公开预览站不含可识别信息
    expect(state.sources[0].manualText).toContain("example.com");
    expect(state.subscriptions).toHaveLength(2);
    expect(state.subscriptions[0].link.startsWith(`${ORIGIN}/sub/`)).toBe(true);
    expect(state.subscriptions[0].ageLink.startsWith(`${ORIGIN}/age/`)).toBe(true);
    expect(state.status?.lastTrigger).toBe("manual");
    expect(state.status?.sources.filter((item) => item.ok && !item.skipped)).toHaveLength(3);
    expect(state.status?.sources.filter((item) => item.skipped)).toHaveLength(1);
  });

  it("第二条演示订阅使用自己的生成配置，输出里的混合端口与跟随默认配置的订阅不同", async () => {
    const backend = createBackend();
    const state = await readJson<AppState>(await backend.dispatch("/api/state"));
    expect(state.subscriptions.map((item) => item.customConfigEnabled)).toEqual([false, true]);
    expect(state.subscriptions[1].customConfig?.mixedPort).toBe(7899);

    const own = await (await backend.dispatch(state.subscriptions[1].link)).text();
    const plain = await (await backend.dispatch(state.subscriptions[0].link)).text();
    expect(own).toContain("mixed-port: 7899");
    expect(plain).not.toContain("mixed-port: 7899");
  });

  it("仪表板统计与订阅出站内容都来自真实路由", async () => {
    const backend = createBackend();
    const stats = await readJson<DashboardStats>(await backend.dispatch("/api/dashboard"));
    // 四个源：主线路 + 备用线路 + 服务器监控（均启用）+ 一个停用的手动源
    expect(stats.sources.total).toBe(4);
    expect(stats.sources.enabled).toBe(3);
    expect(stats.nodes.total).toBe(ENABLED_NODE_COUNT);

    const state = await readJson<AppState>(await backend.dispatch("/api/state"));
    const subscription = await backend.dispatch(state.subscriptions[0].link);
    expect(subscription.status).toBe(200);

    const yaml = await subscription.text();
    expect(yaml).toContain("proxies:");
    // 源上配置的节点改名要在最终配置里生效
    expect(yaml).toContain(DEMO_RENAMED_NODE);
    // 停用的源不参与生成
    expect(yaml).not.toContain("paused-01.example.com");
  });

  it("写操作只落在内存里，重建后端即回到初始种子", async () => {
    const backend = createBackend();
    await backend.dispatch("/api/state");

    const saved = await putSources(backend, [
      { name: "临时源", kind: "manual", manualText: VALID_MANUAL_TEXT, enabled: true },
    ]);
    expect(saved.status).toBe(200);

    const afterSave = await readJson<AppState>(await backend.dispatch("/api/state"));
    expect(afterSave.sources).toHaveLength(1);

    const restarted = await readJson<AppState>(await createBackend().dispatch("/api/state"));
    expect(restarted.sources).toHaveLength(4);
  });

  it("生成配置页的试生成走真实路由，只读不落盘", async () => {
    const backend = createBackend();
    const state = await readJson<AppState>(await backend.dispatch("/api/state"));
    const draft = {
      ...state.config,
      customRules: [{ id: "demo", type: "DOMAIN-SUFFIX", value: "example.org", target: "DIRECT" }],
    };

    const response = await backend.dispatch("/api/config/preview", {
      method: "POST",
      body: JSON.stringify({ config: draft }),
    });
    expect(response.status).toBe(200);
    const preview = await readJson<ConfigPreview>(response);
    // 节点来自种子刷新后的快照：两个启用源的节点合计
    expect(preview.nodeCount).toBe(ENABLED_NODE_COUNT);
    expect(preview.rules).toContain("DOMAIN-SUFFIX,example.org,DIRECT");
    // 三条演示链：同源两跳与跨源都能生成，第三条故意匹配不到落地
    expect(preview.chains.map((chain) => chain.status)).toEqual(["ok", "ok", "empty-landing"]);
    expect(preview.chains.map((chain) => chain.name)).toEqual([
      "⛓ 演示本地两跳链",
      "🇺🇸 演示跨源链",
      "🇩🇪 演示失效链",
    ]);

    const after = await readJson<AppState>(await backend.dispatch("/api/state"));
    // 演示种子写入过链式代理配置，所以不再是「默认配置」
    expect(after.configIsDefault).toBe(false);
  });

  it("节点排序画布能从演示订阅读到全部种子节点", async () => {
    const backend = createBackend();
    const state = await readJson<AppState>(await backend.dispatch("/api/state"));
    const response = await backend.dispatch(`/api/subscriptions/${state.subscriptions[0].id}/nodes`);
    expect(response.status).toBe(200);

    const body = await readJson<{ nodeCount: number; truncated: boolean; nodes: Array<{ name: string; sourceName?: string }> }>(
      response
    );
    expect(body.nodeCount).toBe(ENABLED_NODE_COUNT);
    expect(body.truncated).toBe(false);
    // 卡片要显示源名，节点名带演示标记
    expect(body.nodes.every((node) => node.name.includes("演示"))).toBe(true);
    expect(body.nodes.every((node) => Boolean(node.sourceName))).toBe(true);
  });

  it("不向外部发起请求：远程源刷新直接失败而不是真的去抓", async () => {
    const backend = createBackend();
    await backend.dispatch("/api/state");

    const saved = await putSources(backend, [
      {
        name: "远程示例源",
        kind: "remote",
        url: "https://example.com/sub?token=placeholder",
        enabled: true,
      },
    ]);
    expect(saved.status).toBe(200);

    const refreshed = await readJson<{ status: AppState["status"] }>(
      await backend.dispatch("/api/refresh", { method: "POST" })
    );
    expect(refreshed.status?.sources[0]).toMatchObject({ ok: false, error: "HTTP 403" });
  });
});
