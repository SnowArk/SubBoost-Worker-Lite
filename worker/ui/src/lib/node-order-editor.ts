import {
  NODE_ORDER_ENTRY_SEPARATOR,
  isNodeOrderEntry,
} from "@subboost/core/subscription/node-order";
import {
  DEFAULT_NODE_NAME_FILTER_CONFIG,
  normalizeNodeNameFilterConfig,
  type NodeNameFilterConfig,
} from "@subboost/core/subscription/node-name-filter";
import { infoNodeKeyCore, isSubscriptionInfoNodeName } from "@subboost/core/subscription/info-node-name";
import { REGION_PRESETS, detectNodeRegion } from "@subboost/core/proxy-group-advanced";
import type { CanvasNodeSummary } from "./types";

/**
 * 「节点排序」画布的纯逻辑。
 *
 * 三件事必须能脱离 DOM 断言，所以都放这里：
 * - 顺序表与配置的读写（`config.nodeOrder`）；
 * - 画布顺序与「未加载节点」的合并（保存时不能把没显示出来的条目丢掉）；
 * - 过滤态下的调序（隐藏项占位不动）。
 */

/**
 * 配置里的字段名：顺序条目数组，语义见 `@subboost/core/subscription/node-order`。
 * 普通节点存内容指纹，监控信息节点存「名称 + NUL + 指纹」——否则同指纹的多台服务器
 * 在顺序表里只有一个条目，逐卡排序保存后会整组回到源顺序。
 */
export const NODE_ORDER_CONFIG_KEY = "nodeOrder";
export const DISABLED_NODES_CONFIG_KEY = "disabledNodes";
export const NODE_NAME_FILTER_CONFIG_KEY = "nodeNameFilter";

/** 列数是纯显示偏好，跟浏览器走，不进配置 */
export const GRID_COLUMNS_STORAGE_KEY = "subboost-node-grid-columns";
export const SELECTED_SUBSCRIPTIONS_STORAGE_KEY = "subboost-node-grid-subscriptions";
/**
 * 「自动补位」也是交互偏好，跟浏览器走、不进配置：
 * 开启（默认）时拖到某个位置会让沿途节点依次后移；关闭时拖到另一张卡片上直接互换位置。
 */
export const AUTO_FILL_STORAGE_KEY = "subboost-node-auto-fill";

export const GRID_COLUMN_PRESETS = [3, 4, 5] as const;
export type GridColumns = (typeof GRID_COLUMN_PRESETS)[number];
export const DEFAULT_GRID_COLUMNS: GridColumns = 4;

/** 超过这个节点数就提示可能卡顿并关掉入场动画 */
export const CANVAS_HEAVY_THRESHOLD = 400;

function readEntryList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!isNodeOrderEntry(raw)) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

export function readNodeOrder(config: Record<string, unknown>): string[] {
  return readEntryList(config[NODE_ORDER_CONFIG_KEY]);
}

/** 写回顺序：空表就把字段删掉，别在配置里留一个空数组 */
export function writeNodeOrder(
  config: Record<string, unknown>,
  order: string[]
): Record<string, unknown> {
  const next = readEntryList(order);
  const rest = { ...config };
  if (next.length === 0) {
    delete rest[NODE_ORDER_CONFIG_KEY];
    return rest;
  }
  rest[NODE_ORDER_CONFIG_KEY] = next;
  return rest;
}

export function readDisabledNodes(config: Record<string, unknown>): string[] {
  return readEntryList(config[DISABLED_NODES_CONFIG_KEY]);
}

/** 写回订阅级手动停用节点表：空表删除字段，保持配置干净 */
export function writeDisabledNodes(
  config: Record<string, unknown>,
  disabled: string[]
): Record<string, unknown> {
  const next = readEntryList(disabled);
  const rest = { ...config };
  if (next.length === 0) {
    delete rest[DISABLED_NODES_CONFIG_KEY];
    return rest;
  }
  rest[DISABLED_NODES_CONFIG_KEY] = next;
  return rest;
}

export function readSubscriptionNodeFilter(config: Record<string, unknown>): NodeNameFilterConfig {
  const raw = config[NODE_NAME_FILTER_CONFIG_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_NODE_NAME_FILTER_CONFIG, excludeRegexes: [] };
  }
  const normalized = normalizeNodeNameFilterConfig(raw);
  const rec = raw as Record<string, unknown>;
  return {
    enabled: rec.enabled === true,
    ...(normalized.includeRegexes?.length ? { includeRegexes: normalized.includeRegexes } : {}),
    excludeRegexes: normalized.excludeRegexes,
  };
}

export function writeSubscriptionNodeFilter(
  config: Record<string, unknown>,
  next: NodeNameFilterConfig
): Record<string, unknown> {
  const rest = { ...config };
  const hasRules = next.excludeRegexes.length > 0 || (next.includeRegexes?.length ?? 0) > 0;
  if (!next.enabled && !hasRules) {
    delete rest[NODE_NAME_FILTER_CONFIG_KEY];
    return rest;
  }
  rest[NODE_NAME_FILTER_CONFIG_KEY] = {
    enabled: next.enabled,
    ...(next.includeRegexes?.length ? { includeRegexes: next.includeRegexes } : {}),
    excludeRegexes: next.excludeRegexes,
  };
  return rest;
}

/**
 * 把画布顺序合并进已保存的顺序表。
 *
 * 画布只铺勾选订阅的节点，所以保存时不能直接用画布顺序整体覆盖：
 * 已保存但这次没显示出来的条目（别的订阅的节点、超出上限被截断的节点）
 * 要按它们在旧顺序里的相对位置插回去——插在「旧顺序里它后面第一个仍在画布的节点」之前，
 * 后面已经没有画布节点的就追加到末尾。
 *
 * `loadedNodes` 用来认出「旧格式的指纹条目」：它本身不会出现在画布条目里，
 * 但它对应的卡片已经在画布上，不能再当成隐藏条目插一遍。
 */
export function mergeOrderWithCanvas(
  savedOrder: string[],
  canvasOrder: string[],
  loadedNodes: Array<{ id: string; key: string; legacyKey?: string }> = []
): string[] {
  const canvasEntries = readEntryList(canvasOrder);
  const canvasSet = new Set(canvasEntries);
  const idByKey = new Map<string, string>();
  const rememberKey = (key: string, id: string) => {
    if (!idByKey.has(key)) idByKey.set(key, id);
  };
  for (const node of loadedNodes) {
    rememberKey(node.key, node.id);
    if (node.legacyKey) rememberKey(node.legacyKey, node.id);
  }
  /** 条目在画布上对应的卡片 id；null 表示这次没显示 */
  const canvasAnchor = (entry: string): string | null => {
    if (canvasSet.has(entry)) return entry;
    const direct = idByKey.get(entry);
    if (direct) return direct;
    // 旧格式「名称 + NUL + 指纹」：取指纹再找一次，避免把旧条目的卡片当成隐藏条目
    const separator = entry.lastIndexOf(NODE_ORDER_ENTRY_SEPARATOR);
    return separator > 0 ? idByKey.get(entry.slice(separator + 1)) ?? null : null;
  };

  const seen = new Set<string>();
  const before = new Map<string, string[]>();
  const tail: string[] = [];
  let anchor: string | null = null;
  for (let index = savedOrder.length - 1; index >= 0; index -= 1) {
    const entry = savedOrder[index];
    if (!isNodeOrderEntry(entry) || seen.has(entry)) continue;
    seen.add(entry);
    const mapped = canvasAnchor(entry);
    if (mapped) {
      anchor = mapped;
      continue;
    }
    if (anchor) {
      const list = before.get(anchor) ?? [];
      list.unshift(entry);
      before.set(anchor, list);
    } else {
      tail.unshift(entry);
    }
  }

  const out: string[] = [];
  for (const entry of canvasEntries) {
    const pending = before.get(entry);
    if (pending) out.push(...pending);
    out.push(entry);
  }
  out.push(...tail);
  return out;
}

/**
 * 把「可见项的新顺序」写回完整顺序：隐藏项占位不动。
 *
 * 过滤态下拖拽只给出可见项的重排结果（dnd-kit 只看得到渲染出来的卡片），
 * 直接拿它覆盖完整顺序会把没显示出来的节点顺序打乱，所以按「可见槽位」回填。
 * 不过滤时可见槽位就是全部槽位，等价于直接替换。
 */
export function applyVisibleOrder(
  order: string[],
  visibleKeys: string[],
  nextVisibleOrder: string[]
): string[] {
  const visibleSet = new Set(visibleKeys);
  const slots: number[] = [];
  for (let index = 0; index < order.length; index += 1) {
    if (visibleSet.has(order[index])) slots.push(index);
  }
  if (slots.length === 0 || nextVisibleOrder.length !== slots.length) return order;

  const next = [...order];
  slots.forEach((slot, index) => {
    next[slot] = nextVisibleOrder[index];
  });
  return next;
}

/** 搜索框过滤：名称与协议都参与匹配，空查询原样返回 */
export function filterCanvasNodes<T extends { name: string; type: string }>(nodes: T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return nodes;
  return nodes.filter(
    (node) => node.name.toLowerCase().includes(needle) || node.type.toLowerCase().includes(needle)
  );
}

const REGION_RANK = new Map(REGION_PRESETS.map((preset, index) => [preset.id, index]));

/**
 * 按地区一键排序：地区顺序取自分组筛选用的 `REGION_PRESETS`（美国→香港→日本→…→其他），
 * 同地区按名称排序，未识别地区排在最后。
 */
export function autoOrderByRegion(nodes: CanvasNodeSummary[]): string[] {
  const fallbackRank = REGION_PRESETS.length;
  return [...nodes]
    .map((node) => ({ node, rank: REGION_RANK.get(detectNodeRegion(node.name)) ?? fallbackRank }))
    .sort((left, right) => {
      if (left.rank !== right.rank) return left.rank - right.rank;
      return left.node.name.localeCompare(right.node.name, "zh-Hans-CN");
    })
    .map((item) => canvasNodeId(item.node));
}

/**
 * 画布卡片身份，同时也是 `config.nodeOrder` 的条目（与 core 的 `nodeOrderEntry` 同口径）。
 *
 * 内容指纹不是唯一标识：监控信息节点（`🇸🇬 SG … ｜ 70G/250G`）的节点体都是
 * `{type:"direct"}`，一台服务器一条、指纹完全相同。画布若把 `key` 当 React key /
 * dnd 排序 id / Map 主键，同一监控源的多台服务器只会留下最后一张卡；保存时若再按指纹
 * 折叠，逐卡拖动的位置会全部丢失，重新加载就整组回到源顺序。
 */
export function canvasNodeId(node: {
  name: string;
  originName?: string;
  key: string;
  renameKey?: string;
}): string {
  // 后端算好的身份优先：监控节点用它携带的服务器 id，刷新流量或改名都不变
  if (node.renameKey) return node.renameKey;
  // 用源里原名的归一化主体而不是当前显示名：改名与流量数字变化都不改变卡片身份
  const name = (node.originName ?? node.name).trim();
  return isSubscriptionInfoNodeName(name)
    ? `${infoNodeKeyCore(name)}${NODE_ORDER_ENTRY_SEPARATOR}${node.key}`
    : node.key;
}

/**
 * 画布顺序折叠成 `config.nodeOrder`：两者本来就同口径。
 *
 * 普通节点的卡片身份就是内容指纹，信息节点是「名称 + NUL + 指纹」——保存时必须逐卡
 * 保留，再按指纹折叠的话同一监控源的多台服务器只剩一个条目，重新加载会整组回到源顺序，
 * 用户拖过的位置等于没保存。
 */
export function canvasOrderToEntries(displayOrder: string[]): string[] {
  return readEntryList(displayOrder);
}

/**
 * 重建画布顺序：已保存的顺序优先，其次保留用户这次拖出来的相对顺序，最后是刚拿到的新节点。
 *
 * 触发时机是「数据到了」或「已保存顺序变了」，所以不能无脑用 saved 覆盖：
 * 用户拖过但还没保存的那一段得留住，否则一刷新就跳回原位。
 */
export function rebuildCanvasOrder(
  current: string[],
  loadedNodes: Array<{ id: string; key: string; legacyKey?: string }>,
  savedOrder: string[]
): string[] {
  const byId = new Set<string>();
  const idsByKey = new Map<string, string[]>();
  const loadedIds: string[] = [];
  for (const node of loadedNodes) {
    byId.add(node.id);
    const rememberKey = (key: string) => {
      const group = idsByKey.get(key);
      if (group) group.push(node.id);
      else idsByKey.set(key, [node.id]);
    };
    rememberKey(node.key);
    if (node.legacyKey) rememberKey(node.legacyKey);
    loadedIds.push(node.id);
  }

  const out: string[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  // 新条目精确指向一张卡；旧格式（只有指纹 / 「名称 + 指纹」）命中时整组按加载顺序落在该位置
  for (const entry of savedOrder) {
    if (byId.has(entry)) {
      push(entry);
      continue;
    }
    for (const id of idsByKey.get(entry) ?? []) push(id);
    const separator = entry.lastIndexOf(NODE_ORDER_ENTRY_SEPARATOR);
    if (separator > 0) {
      for (const id of idsByKey.get(entry.slice(separator + 1)) ?? []) push(id);
    }
  }
  for (const id of current) {
    if (byId.has(id)) push(id);
  }
  for (const id of loadedIds) push(id);
  return out;
}

export type CanvasCoverage = {
  /** 画布上实际铺开的节点数 */
  loaded: number;
  /** 因为上限没进画布的节点数 */
  truncated: number;
};

/** 画布覆盖情况：只统计所选订阅「被上限截断」的部分，其它订阅的节点不在画布上 */
export function summarizeCanvasCoverage(
  response: { nodeCount: number; nodes: unknown[] } | null
): CanvasCoverage {
  if (!response) return { loaded: 0, truncated: 0 };
  return {
    loaded: response.nodes.length,
    truncated: Math.max(0, response.nodeCount - response.nodes.length),
  };
}

function safeStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readGridColumns(storage: Storage | null = safeStorage()): GridColumns {
  const raw = storage?.getItem(GRID_COLUMNS_STORAGE_KEY) ?? "";
  const parsed = Number.parseInt(raw, 10);
  return (GRID_COLUMN_PRESETS as readonly number[]).includes(parsed)
    ? (parsed as GridColumns)
    : DEFAULT_GRID_COLUMNS;
}

export function saveGridColumns(value: GridColumns, storage: Storage | null = safeStorage()): void {
  try {
    storage?.setItem(GRID_COLUMNS_STORAGE_KEY, String(value));
  } catch {
    // 隐私模式下写不进去：只是显示偏好，丢了不影响功能
  }
}

/** 读「自动补位」开关：没存过（首次使用）按开启处理，与升级前的拖拽行为一致 */
export function readAutoFill(storage: Storage | null = safeStorage()): boolean {
  const raw = (storage?.getItem(AUTO_FILL_STORAGE_KEY) ?? "").trim().toLowerCase();
  if (!raw) return true;
  return raw !== "0" && raw !== "false" && raw !== "off";
}

export function saveAutoFill(enabled: boolean, storage: Storage | null = safeStorage()): void {
  try {
    storage?.setItem(AUTO_FILL_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // 隐私模式下写不进去：只是交互偏好，丢了不影响功能
  }
}

/**
 * 记住的是「哪一条订阅」（单选）。
 *
 * 早期版本把勾选集存成 JSON 数组，这里兼容读取：数组取第一项，
 * 老用户升级后不会看到画布突然变成空状态。
 */
export function readSelectedSubscription(storage: Storage | null = safeStorage()): string | null {
  const raw = (storage?.getItem(SELECTED_SUBSCRIPTIONS_STORAGE_KEY) ?? "").trim();
  if (!raw) return null;
  if (!raw.startsWith("[")) return raw.startsWith("{") ? null : raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const id = item.trim();
      if (id) return id;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveSelectedSubscription(
  subscriptionId: string | null,
  storage: Storage | null = safeStorage()
): void {
  try {
    if (!subscriptionId) {
      storage?.removeItem(SELECTED_SUBSCRIPTIONS_STORAGE_KEY);
      return;
    }
    storage?.setItem(SELECTED_SUBSCRIPTIONS_STORAGE_KEY, subscriptionId);
  } catch {
    // 记忆失败只是下次要重新选
  }
}
