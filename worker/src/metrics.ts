/**
 * 可选的 Analytics Engine 低基数指标写入模块。
 *
 * 仅记录固定枚举与分档耗时，绝不写入 URL、凭据或节点信息；未绑定 `env.ANALYTICS` 时静默跳过。
 */

export type DurationBucket = "<1s" | "1-10s" | "10-60s" | ">=60s";

export type MetricEvent =
  | { name: "refresh"; trigger: "cron" | "manual"; ok: boolean; durationMs: number }
  | { name: "subscription"; result: "ok" | "not-found" | "no-nodes" }
  | { name: "auth"; result: "unauthenticated" | "invalid" | "locked" }
  | { name: "generation-error"; stage: "generate" };

export type MetricsEnv = { ANALYTICS?: AnalyticsEngineDataset };

const DATA_POINT_COUNT = 1;

export function durationBucket(durationMs: number): DurationBucket {
  if (!Number.isFinite(durationMs)) {
    return durationMs > 0 ? ">=60s" : "<1s";
  }
  if (durationMs < 1_000) return "<1s";
  if (durationMs < 10_000) return "1-10s";
  if (durationMs < 60_000) return "10-60s";
  return ">=60s";
}

function layoutOf(event: MetricEvent): string[] {
  switch (event.name) {
    case "refresh":
      return ["refresh", event.trigger, event.ok ? "ok" : "fail", durationBucket(event.durationMs)];
    case "subscription":
      return ["subscription", event.result];
    case "auth":
      return ["auth", event.result];
    case "generation-error":
      return ["generation-error", event.stage];
  }
}

export function recordMetric(env: MetricsEnv | null | undefined, event: MetricEvent): void {
  const dataset = env?.ANALYTICS;
  if (!dataset) return;
  try {
    const blobs = layoutOf(event);
    dataset.writeDataPoint({ blobs, doubles: [DATA_POINT_COUNT], indexes: [blobs[0]] });
  } catch {
    // 旁路指标写入失败不应影响主流程
  }
}
