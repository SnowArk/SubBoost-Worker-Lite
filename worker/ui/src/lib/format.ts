/** 管理端统一的时间/数字格式化，纯函数，方便单测。 */

export function formatDateTime(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", { hour12: false });
}

export function formatRelativeTime(value?: string | null, now: number = Date.now()): string {
  if (!value) return "从未";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const diffSeconds = Math.floor((now - date.getTime()) / 1000);
  if (diffSeconds < 10) return "刚刚";
  if (diffSeconds < 60) return `${diffSeconds} 秒前`;
  const minutes = Math.floor(diffSeconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

export function formatDuration(ms?: number | null): string {
  if (ms === undefined || ms === null || Number.isNaN(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes} 分 ${seconds} 秒`;
}

export function formatPercent(part: number, total: number): string {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return "0%";
  return `${Math.round((part / total) * 100)}%`;
}

/** 千分位，用于较大的节点数 */
export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return value.toLocaleString("zh-CN");
}

/** 对包含敏感 token 的订阅/上游链接做默认脱敏展示 */
export function maskSensitiveUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}/…/***`;
  } catch {
    return "https://…/***";
  }
}

/** 根据抓取报错给出常见原因与下一步排查建议 */
export function describeSourceErrorHint(error?: string | null): string {
  const text = (error ?? "").trim();
  if (/\b400\b|\b401\b|\b403\b/i.test(text)) {
    return "常见原因：订阅链接失效、Token 过期或被上游拦截，建议先核对订阅 URL 或自动激活凭据。";
  }
  if (/\b404\b/i.test(text)) {
    return "常见原因：上游订阅地址不存在或路径已变更，请先核对订阅 URL。";
  }
  if (/\b429\b/i.test(text)) {
    return "常见原因：上游触发频率限制，建议稍后再试或降低刷新频率。";
  }
  if (/cloudflare|turnstile|flaresolverr|byparr|flowercloud-fetcher|人机/i.test(text)) {
    return "常见原因：命中上游反爬或人机校验，请检查自动激活账号与认证处理服务（FlareSolverr、Byparr 或 flowercloud-fetcher）配置。";
  }
  if (/\b5\d\d\b|timeout|超时|network|fetch/i.test(text)) {
    return "常见原因：上游服务暂时不可达或响应超时，可稍后重试。";
  }
  return "建议先检查上游链接与请求头配置，修正后再重试刷新。";
}
