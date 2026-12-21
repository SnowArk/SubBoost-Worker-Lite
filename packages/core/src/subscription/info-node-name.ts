/**
 * Airport subscriptions often encode account metadata as proxy nodes. They
 * should remain visible in the main selection list, but must not be treated as
 * usable proxies for url-test, fallback, or routing policy groups.
 *
 * 三种来源都覆盖：
 * - 机场惯例：`剩余流量：…`、`套餐到期：…`、`余额 | …` 这类前缀；
 * - 本项目监控源的旧格式：`流量：67.6G/250G 🇸🇬名称`；
 * - 本项目监控源的新格式：`🇸🇬 SG 名称 ｜ 67.7G/250G`。
 *
 * 新格式的名称在前，没法靠前缀判断，改用「全角竖线 + 后面必须是流量数字」来识别：
 * 要求 `｜` 后紧跟 `数字+单位` 或 `数字+单位/数字+单位`，且整串到结尾，
 * 这样名字里带 `｜` 的真实节点（如 `HK 01 ｜ 专线`）不会被误判。
 */
const SUBSCRIPTION_INFO_NODE_NAME_RE =
  /^(?:\[[^\]]+\]\s*)?(?:剩余流量|剩余订阅流量|距离下次重置剩余|套餐到期|订阅到期|到期时间|过期时间|流量|traffic|expired?|remaining|reset(?:\s+day)?)\s*[:：]/i;
const PIPE_STYLE_ACCOUNT_INFO_NODE_NAME_RE = /^(?:\[[^\]]+\]\s*)?(?:余额|会员)\s*\|/;
const SUBSCRIPTION_NOTICE_NODE_NAME_RE =
  /^(?:\[[^\]]+\]\s*)?(?:建议|提示|温馨提示|公告|通知|说明|客服|群组|电报群|TG群|频道|官网|网址|备用域名|最新地址|发布页|(?:防|放)丢失?官网)\d*\s*[:：]/i;
const SUBSCRIPTION_URL_NODE_NAME_RE = /https?:\/\/\S+/i;
const SUBSCRIPTION_UPDATE_HINT_NODE_NAME_RE = /(版本太旧|请更新|更新软件|去官网更新)/;

/** `67.7G` / `250G` / `1.5T` / `800M` / `0` —— 与 formatTrafficBytesCompact 的输出一致 */
const TRAFFIC_AMOUNT_RE = /^\d+(?:\.\d+)?[BKMGT]?$/;
/** 名称 ｜ 已用/总量（或只有已用） */
const MONITOR_TRAFFIC_TAIL_RE = /｜\s*([^\s/]+)(?:\/([^\s/]+))?$/;

export function hasMonitorTrafficTail(name: string): boolean {
  const match = MONITOR_TRAFFIC_TAIL_RE.exec(name);
  if (!match) return false;
  const [, used, total] = match;
  if (!TRAFFIC_AMOUNT_RE.test(used)) return false;
  return total === undefined || TRAFFIC_AMOUNT_RE.test(total);
}

/**
 * 把监控节点名拆成「主体 + 流量尾巴」。
 *
 * 名字里的主体是可装饰的显示名，尾巴是数据本身。允许模板改名之后，源内去重的
 * ` (2)` 后缀只能插在主体后面：拼到尾巴后面会变成 `｜ 67.7G/250G (2)`，
 * 正则不再命中，节点会从「只进节点选择」变成可连接代理。
 * 没有合法尾巴时 `tail` 为空串，由调用方决定补什么。
 */
export function splitMonitorTrafficTail(name: string): { body: string; tail: string } {
  const trimmed = name.trim();
  const match = MONITOR_TRAFFIC_TAIL_RE.exec(trimmed);
  if (!match) return { body: trimmed, tail: "" };
  const [, used, total] = match;
  if (!TRAFFIC_AMOUNT_RE.test(used)) return { body: trimmed, tail: "" };
  if (total !== undefined && !TRAFFIC_AMOUNT_RE.test(total)) return { body: trimmed, tail: "" };
  return {
    body: trimmed.slice(0, match.index).trim(),
    tail: total === undefined ? used : `${used}/${total}`,
  };
}

export function isSubscriptionInfoNodeName(name: string): boolean {
  const trimmed = name.trim();
  return (
    SUBSCRIPTION_INFO_NODE_NAME_RE.test(trimmed) ||
    PIPE_STYLE_ACCOUNT_INFO_NODE_NAME_RE.test(trimmed) ||
    SUBSCRIPTION_NOTICE_NODE_NAME_RE.test(trimmed) ||
    SUBSCRIPTION_URL_NODE_NAME_RE.test(trimmed) ||
    SUBSCRIPTION_UPDATE_HINT_NODE_NAME_RE.test(trimmed) ||
    hasMonitorTrafficTail(trimmed)
  );
}

/**
 * 名称主体：去掉 `｜ 已用/总量` 尾巴。
 *
 * 监控节点名里的流量数字每次刷新都会变，旧数据（订阅白名单、旧改名键）按完整名
 * 存下来后就会失配。比较时取主体，`69.9G` 与 `70.1G` 视为同一台服务器。
 */
export function monitorNameCore(name: string): string {
  const trimmed = name.trim();
  const index = trimmed.indexOf("｜");
  return (index >= 0 ? trimmed.slice(0, index) : trimmed).trim();
}

/** 流量比值（`67.7G/250G` / `111.52GB/300GB`）：先整体去掉，避免留下孤立的 `/` */
const TRAFFIC_RATIO_RE =
  /\d+(?:\.\d+)?\s*(?:[KMGTP]i?B|[BKMGTPE])\s*\/\s*\d+(?:\.\d+)?\s*(?:[KMGTP]i?B|[BKMGTPE])(?![A-Za-z])/gi;
/** 单独的流量数字（`111.52GB` / `300G` / `800M`）：不匹配 `01` 这类序号 */
const TRAFFIC_AMOUNT_TOKEN_RE = /\d+(?:\.\d+)?\s*(?:[KMGTP]i?B|[BKMGTPE])(?![A-Za-z])/gi;
/** 使用率（`45%`） */
const TRAFFIC_PERCENT_RE = /\d+(?:\.\d+)?\s*%/g;
/** 剩余天数（`343D` / `12天` / `3日`） */
const REMAINING_DAYS_RE = /\d+\s*(?:天|日|[Dd])(?![A-Za-z])/g;

/**
 * 信息节点名称的稳定主体，用作改名键与排序条目里的名称部分。
 *
 * 第三方订阅的信息节点或带流量的节点，名称里会包含每次刷新都会变化的流量数值与剩余天数。
 * 这里去掉动态数值后保留稳定主体；如果全部内容都被去掉，则退回名称主体或原字符串。
 */
export function infoNodeKeyCore(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "";
  const body = monitorNameCore(trimmed);
  const cleaned = body
    .replace(TRAFFIC_RATIO_RE, " ")
    .replace(TRAFFIC_AMOUNT_TOKEN_RE, " ")
    .replace(TRAFFIC_PERCENT_RE, " ")
    .replace(REMAINING_DAYS_RE, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s|｜/:：,，·.\-_]+|[\s|｜/:：,，·.\-_]+$/g, "")
    .trim();
  return cleaned || body || trimmed;
}
