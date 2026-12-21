import type { ParsedNode } from "../types/node";
import { createInfoNodePlaceholder } from "./info-node-placeholder";

/**
 * 「服务器监控」源（`kind: "monitor"`）的流量节点生成。
 *
 * 绑定一个 CF-Server-Monitor 实例后，把每台服务器的剩余流量变成一条信息节点。
 * 节点名必须命中 `isSubscriptionInfoNodeName` 的 `剩余流量：` 前缀，生成器才会
 * 把它当成信息节点（只留在 🚀 节点选择，不进测速组与业务组），所以这里的格式
 * 是跨模块契约，改前缀等于改语义。
 */

export const GB = 1024 * 1024 * 1024;

/** 一个监控源最多输出多少条流量节点：避免误配大实例时把订阅节点列表刷爆 */
export const MAX_MONITOR_NODES = 50;

/** 与 worker 的 `MAX_NODE_NAME_LENGTH` 对齐；core 不依赖 worker 的类型定义 */
const MAX_MONITOR_NODE_NAME_LENGTH = 120;

/**
 * 服务器 id 的内部字段。
 *
 * 节点名里带流量数字，源每次刷新都会变（`69.9G` → `70.1G`），拿名字当身份会让
 * 改名表、排序条目、订阅白名单全部失配。服务器 id 在上游稳定，用它做身份；
 * `_` 前缀会被 YAML 序列化与 mihomo 清洗过滤掉，不会写进订阅。
 */
export const MONITOR_SERVER_ID_KEY = "_monitorServerId";

/** 以下内部键只给命名模板取值；`_` 前缀保证不进 YAML 与内容指纹 */
export const MONITOR_SERVER_NAME_KEY = "_monitorName";
export const MONITOR_USED_KEY = "_monitorUsed";
export const MONITOR_TOTAL_KEY = "_monitorTotal";
export const MONITOR_LEFT_KEY = "_monitorLeft";
export const MONITOR_PERCENT_KEY = "_monitorPercent";
export const MONITOR_TRAFFIC_TAIL_KEY = "_monitorTrafficTail";

/**
 * 名称与流量之间的分隔符。
 *
 * 用全角竖线：比半角 `|` 醒目，也不会和服务器名里常见的 `|`、`-` 混淆。
 * 它同时是信息节点的识别锚点（见 `info-node-name.ts`）。
 */
export const MONITOR_TRAFFIC_SEPARATOR = " ｜ ";

/**
 * CF-Server-Monitor `/api/servers` 返回的服务器条目中本模块用到的字段。
 *
 * 上游文档把 `traffic_limit` 写成「流量上限文本」且示例给 `"1TB"`，
 * 但它的实现是 `parseFloat(traffic_limit)`，即**只认纯 GB 数字**：
 * `"1TB"` 会被解析成 1 GB。这里跟随实现语义，非纯数字一律视为未设置。
 */
export type MonitorServerTraffic = {
  id?: string;
  name?: string;
  /** 地区码（`SG` / `HK` / `US` …），用来给节点名加旗帜 */
  region?: string | null;
  /** 流量上限，单位 GB 的纯数字（字符串或数值） */
  traffic_limit?: string | number | null;
  /** `total` | `dl` | `ul` | `max`，缺省按 `total` */
  traffic_calc_type?: string | null;
  /** 当月累计下行字节 */
  net_rx_monthly?: string | number | null;
  /** 当月累计上行字节 */
  net_tx_monthly?: string | number | null;
};

export type MonitorSourceConfig = {
  /** 监控实例根地址，例如 `https://monitor.example.com` */
  baseUrl: string;
  /** 私有站点需要 `X-App-Password`；空表示公开站点 */
  appPassword?: string;
  /** 只输出这些服务器；空 = 实例内全部服务器 */
  serverIds?: string[];
};

export type MonitorTrafficNodeOptions = {
  /** 名称为空时的兜底前缀，通常是源名 */
  fallbackName?: string;
  /** 只输出这些服务器 id；空/缺省 = 全部 */
  serverIds?: readonly string[];
  /** 输出条数上限，默认 `MAX_MONITOR_NODES` */
  maxNodes?: number;
};

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const numeric = Number(trimmed);
    return Number.isFinite(numeric) ? numeric : undefined;
  }
  return undefined;
}

/**
 * 当月已用字节。逐条对齐 CF-Server-Monitor `src/utils/traffic.js` 的
 * `getTrafficUsageBytes`：`dl` 取下行、`ul` 取上行、`max` 取两者较大值、
 * 其余（含 `total`）取两者之和。
 */
export function computeTrafficUsageBytes(
  rxMonthly: unknown,
  txMonthly: unknown,
  calcType: unknown
): number {
  const rx = toFiniteNumber(rxMonthly) ?? 0;
  const tx = toFiniteNumber(txMonthly) ?? 0;
  const type = typeof calcType === "string" ? calcType.trim() : "";

  switch (type) {
    case "dl":
      return Math.max(rx, 0);
    case "ul":
      return Math.max(tx, 0);
    case "max":
      return Math.max(Math.max(rx, 0), Math.max(tx, 0));
    default:
      return Math.max(rx, 0) + Math.max(tx, 0);
  }
}

/**
 * 解析 `traffic_limit`（单位 GB）。
 *
 * 只接受纯数字：上游实现是 `parseFloat`，带单位的 `"1TB"` 会被它算成 1 GB，
 * 与其跟着出错，不如判为无效并跳过这台服务器——宁可少一条节点，也不给出错误的剩余量。
 */
export function parseTrafficLimitGb(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  // 只认纯十进制数字（可带小数），带单位、带正负号、科学计数法一律拒绝
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return undefined;
  const numeric = Number(trimmed);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : undefined;
}

/** 1024 进制的可读字节，输出 `B` / `KB` / `MB` / `GB` / `TB` / `PB` */
export function formatTrafficBytes(bytes: unknown): string {
  const value = toFiniteNumber(bytes);
  if (value === undefined || value <= 0) return "0 B";

  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let scaled = value;
  let index = 0;
  while (scaled >= 1024 && index < units.length - 1) {
    scaled /= 1024;
    index += 1;
  }
  // B 不带小数；其余保留 1 位小数
  const text = index === 0 ? String(Math.round(scaled)) : scaled.toFixed(1);
  return `${text} ${units[index]}`;
}

/**
 * 紧凑字节：`67.6G` / `250G` / `1T` / `800M`。
 *
 * 代理软件的节点列表一行只放得下十几个字，`250.0 GB` 这种带空格与多余小数的写法
 * 会把后面的服务器名挤到看不见。这里去掉空格、单位缩成单字母，
 * 并把整数小数位砍掉（`250.0` → `250`，`9.34` → `9.3`）。
 *
 * **进位阈值放宽到 1000**：`1000G` 与 `1024G` 都显示成 `1T`。
 * 1024 进制下 1000 GB 其实还不到 1 TiB，但面板里填的 `1000` 本来就是「1T 套餐」的
 * 口语写法，显示成 `1000G` 反而更啰嗦。粗粒度对得上用户对套餐的认知即可。
 */
export function formatTrafficBytesCompact(bytes: unknown): string {
  const value = toFiniteNumber(bytes);
  if (value === undefined || value <= 0) return "0";

  const units = ["B", "K", "M", "G", "T", "P"];
  let scaled = value;
  let index = 0;
  // 阈值取 1000 而非 1024：让 1000G 也进到 1T
  while (scaled >= 1000 && index < units.length - 1) {
    scaled /= 1024;
    index += 1;
  }

  // 100 以上不再留小数：`250.0` → `250`；其余最多 1 位并去掉尾随 `.0`
  const rounded = scaled >= 100 ? Math.round(scaled) : Math.round(scaled * 10) / 10;
  return `${rounded}${units[index]}`;
}

/** 地区码归一化：只认两字母，统一大写；认不出返回空串 */
export function normalizeRegionCode(region: unknown): string {
  if (typeof region !== "string") return "";
  const code = region.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : "";
}

/**
 * 地区码 → 国旗 emoji。
 *
 * 上游 `region` 是两字母国家码（`SG` / `HK` / `US`）；两个字母各映射到
 * Regional Indicator Symbol（U+1F1E6 + 字母序号）就能拼出旗帜。
 * 认不出的一律不加，避免出现「未知地区」这种占位文字。
 */
export function regionFlag(region: unknown): string {
  const code = normalizeRegionCode(region);
  if (!code) return "";
  return String.fromCodePoint(
    0x1f1e6 + (code.charCodeAt(0) - 65),
    0x1f1e6 + (code.charCodeAt(1) - 65)
  );
}

function sanitizeServerName(value: unknown): string {
  const raw = typeof value === "string" ? value : "";
  return raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function clampName(name: string): string {
  if (name.length <= MAX_MONITOR_NODE_NAME_LENGTH) return name;
  return name.slice(0, MAX_MONITOR_NODE_NAME_LENGTH);
}

/** 一条监控节点的流量展示值：字符串项给命名模板拼名字，字节数项给计算与比较用 */
export type MonitorTrafficBreakdown = {
  /** 已用字节 */
  usedBytes: number;
  /** 上限字节；未配置上限时为 undefined */
  limitBytes?: number;
  /** 已用（紧凑：`67.7G`） */
  used: string;
  /** 总量（`250G`）；无上限为空串 */
  total: string;
  /** 剩余（`182.3G`）；无上限为空串 */
  left: string;
  /** 使用率（`27%`）；无上限为空串 */
  percent: string;
  /** 名字里的流量尾巴：`67.7G/250G`；无上限时只有已用 */
  tail: string;
};

/**
 * 监控节点的流量展示值。
 *
 * 节点名、模板变量、订阅白名单都从这里取，避免「名字里写 67.7G、变量算出来 68G」
 * 这类两处各算一遍的漂移。上限无效时只给已用：剩余与百分比没有分母，不编造。
 */
export function monitorTrafficBreakdown(server: MonitorServerTraffic): MonitorTrafficBreakdown {
  const limitGb = parseTrafficLimitGb(server.traffic_limit);
  const usedBytes = computeTrafficUsageBytes(
    server.net_rx_monthly,
    server.net_tx_monthly,
    server.traffic_calc_type
  );
  const used = formatTrafficBytesCompact(usedBytes);
  if (limitGb === undefined) {
    return { usedBytes, used, total: "", left: "", percent: "", tail: used };
  }

  const limitBytes = limitGb * GB;
  const total = formatTrafficBytesCompact(limitBytes);
  const left = formatTrafficBytesCompact(Math.max(limitBytes - usedBytes, 0));
  // 超用是常态，百分比封顶到三位数，免得名字被 `12345%` 撑爆
  const percent = `${Math.min(Math.round((usedBytes / limitBytes) * 100), 999)}%`;
  return { usedBytes, limitBytes, used, total, left, percent, tail: `${used}/${total}` };
}

/** 服务器名：上游空值时用「源名 + 序号」兜底，节点名与模板取同一份值 */
function monitorServerLabel(
  server: MonitorServerTraffic,
  index: number,
  fallbackName = "服务器"
): string {
  return sanitizeServerName(server.name) || `${fallbackName} ${index + 1}`;
}

/**
 * 单台服务器的节点名。
 *
 * - 有上限：`<旗帜> <地区码> <名称> ｜ <已用>/<总量>`
 *   例如 `🇸🇬 SG 新加坡 01 ｜ 67.7G/250G`
 * - 无上限：`<旗帜> <地区码> <名称> ｜ <已用>`
 *
 * 名称在前、流量在后：节点列表左侧是识别用的名字（用户靠它挑节点），
 * 流量是补充信息；名字被截断比数字被截断更影响使用。
 * 分隔符用全角竖线，比 `-` / `|` 更醒目，也不会和名字里的半角字符打架。
 */
function composeMonitorNodeName(
  server: MonitorServerTraffic,
  index: number,
  fallbackName: string | undefined,
  traffic: MonitorTrafficBreakdown
): string | null {
  // 上限无效但也没用量：这条节点没有任何信息量，不出
  if (traffic.limitBytes === undefined && traffic.usedBytes <= 0) return null;

  const name = monitorServerLabel(server, index, fallbackName);
  const flag = regionFlag(server.region);
  const regionCode = normalizeRegionCode(server.region);
  // 旗帜与地区码可能都缺失，避免留下两个连续空格
  const lead = [flag, regionCode].filter(Boolean).join(" ");
  const prefix = lead ? `${lead} ${name}` : name;
  return clampName(`${prefix}${MONITOR_TRAFFIC_SEPARATOR}${traffic.tail}`);
}

/** 单台服务器的节点名；这台服务器没有任何可展示的信息时返回 null */
export function formatMonitorTrafficNodeName(
  server: MonitorServerTraffic,
  index: number,
  fallbackName = "服务器"
): string | null {
  return composeMonitorNodeName(server, index, fallbackName, monitorTrafficBreakdown(server));
}

/**
 * 把监控实例的服务器列表变成信息节点。
 *
 * 输出顺序与上游 `servers[]` 一致（上游按 `sort_order` 排好），这样用户在节点列表里
 * 看到的顺序就是监控面板里的顺序。`serverIds` 非空时只保留点名的服务器。
 */
export function buildMonitorTrafficNodes(
  servers: readonly MonitorServerTraffic[],
  options: MonitorTrafficNodeOptions = {}
): ParsedNode[] {
  const maxNodes =
    typeof options.maxNodes === "number" && Number.isFinite(options.maxNodes) && options.maxNodes > 0
      ? Math.floor(options.maxNodes)
      : MAX_MONITOR_NODES;
  const wanted = new Set(
    (options.serverIds ?? []).filter((id): id is string => typeof id === "string" && id.length > 0)
  );

  const nodes: ParsedNode[] = [];
  const seenNames = new Set<string>();

  for (let index = 0; index < servers.length; index += 1) {
    if (nodes.length >= maxNodes) break;

    const server = servers[index];
    if (!server || typeof server !== "object") continue;

    if (wanted.size > 0) {
      const id = typeof server.id === "string" ? server.id : "";
      if (!id || !wanted.has(id)) continue;
    }

    const traffic = monitorTrafficBreakdown(server);
    const name = composeMonitorNodeName(server, index, options.fallbackName, traffic);
    if (!name) continue;
    // 同名（例如两台服务器重名且流量相同）只留一条：Clash 里 proxies.name 必须唯一
    if (seenNames.has(name)) continue;
    seenNames.add(name);

    const serverId = typeof server.id === "string" ? server.id.trim() : "";
    const node = {
      ...createInfoNodePlaceholder(name),
      ...(serverId ? { [MONITOR_SERVER_ID_KEY]: serverId } : {}),
      // 以下字段只给命名模板取值，`_` 前缀保证不进订阅与指纹
      [MONITOR_SERVER_NAME_KEY]: monitorServerLabel(server, index, options.fallbackName),
      [MONITOR_USED_KEY]: traffic.used,
      ...(traffic.total ? { [MONITOR_TOTAL_KEY]: traffic.total } : {}),
      ...(traffic.left ? { [MONITOR_LEFT_KEY]: traffic.left } : {}),
      ...(traffic.percent ? { [MONITOR_PERCENT_KEY]: traffic.percent } : {}),
      [MONITOR_TRAFFIC_TAIL_KEY]: traffic.tail,
    } as unknown as ParsedNode;
    nodes.push(node);
  }

  return nodes;
}
