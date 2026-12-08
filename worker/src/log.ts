/**
 * Worker 侧的轻量结构化日志。
 *
 * 排障只靠 `console.error(err.name)` 是不够的：不知道是哪条路径、耗时多少、返回了什么状态。
 * 但订阅链接的 token / 短码就在路径里，所以进日志之前必须先把它们抹掉——
 * 日志会进 Cloudflare 的观测面板与 Logpush，等同于半公开位置。
 */

/** 需要脱敏的路径前缀：`/sub/<token>`、`/s/<code>` 与 `/age/<ageToken>` 的凭据都在路径段里 */
const REDACTED_PREFIXES = ["/sub/", "/s/", "/age/"];

/** 把路径里的凭据替换成占位符；其余路径原样返回（admin 接口的 token 在 header 里，不在路径上） */
export function sanitizeLogPath(path: string): string {
  for (const prefix of REDACTED_PREFIXES) {
    if (path.startsWith(prefix)) return `${prefix}<redacted>`;
  }
  return path;
}

export type RequestLogFields = {
  /** 事件名：固定字符串集合，便于在控制台里过滤 */
  event: "request-failed" | "request-slow";
  method: string;
  path: string;
  status: number;
  /** 从进入 route() 到产出响应的耗时（毫秒） */
  durationMs: number;
};

/**
 * 记录一次异常/慢请求。
 *
 * 只序列化上面这几个字段，不接受任意上下文对象：避免有人顺手把 URL、请求头或节点信息塞进来。
 */
export function logRequest(fields: RequestLogFields): void {
  const line = JSON.stringify({
    event: fields.event,
    method: fields.method,
    path: sanitizeLogPath(fields.path),
    status: fields.status,
    durationMs: Math.max(0, Math.round(fields.durationMs)),
  });
  if (fields.event === "request-failed") console.error(line);
  else console.warn(line);
}

/** 慢请求阈值：超过它才记一条，避免正常请求把日志刷满 */
export const SLOW_REQUEST_MS = 5000;
