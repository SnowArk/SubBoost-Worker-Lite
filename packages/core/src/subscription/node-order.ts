import { isRenameKey, legacyNodeRenameKey, nodeRenameKey } from "../node-rename-key";
import { MONITOR_SERVER_ID_KEY } from "./monitor-traffic-nodes";
import { getNodeOriginName } from "./node-source-state";
import { infoNodeKeyCore, isSubscriptionInfoNodeName } from "./info-node-name";
import type { ParsedNode } from "../types/node";

/**
 * 节点自定义顺序（`config.nodeOrder`）。
 *
 * 语义：
 * - 普通节点：条目就是内容指纹（`nodeRenameKey`），与改名表、链引用同一套实现：改名不影响命中，
 *   上游改凭据/端口等身份字段后键改变，等价于「旧节点消失 + 新节点出现」。
 * - 信息节点（监控源产出的流量节点）：节点体都是同一个占位节点（固定 ss / 旧快照 direct），指纹完全相同，光靠指纹
 *   只能表达「整组排在哪」，画布上逐卡拖动保存后会被折叠成一条、重新加载又整组回到源顺序。
 *   这类节点写成「名称 + NUL + 指纹」，顺序表因此能精确到一台服务器。
 * - 纯指纹条目仍然有效：命中时整组按原相对顺序输出（旧配置与普通节点都走这条）。
 * - 顺序表里出现且当前存在的节点按表的先后排在前面，其余节点保持原相对顺序追加在末尾。
 *   这条规则保证「新增节点不会插进用户排好的位置」，也保证条目指向暂时消失的节点时不丢顺序。
 */

/** 顺序表条目上限：5000 个节点足够覆盖 10 个源 × 500 节点的画布上限还有余量 */
export const MAX_NODE_ORDER_ENTRIES = 5000;

/** 条目里名称与指纹的分隔符：NUL 既不会出现在节点名里，也不在十六进制指纹里 */
export const NODE_ORDER_ENTRY_SEPARATOR = "\u0000";

/** 监控节点的条目前缀：后面接上游服务器 id，与展示名/流量数字无关 */
export const MONITOR_ENTRY_PREFIX = "monitor:";

/** 条目校验：纯指纹、「名称 + NUL + 指纹」，或 `monitor:<服务器 id>` */
export function isNodeOrderEntry(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.startsWith(MONITOR_ENTRY_PREFIX)) {
    const id = value.slice(MONITOR_ENTRY_PREFIX.length).trim();
    return id.length > 0 && id.length <= 128;
  }
  const separator = value.indexOf(NODE_ORDER_ENTRY_SEPARATOR);
  if (separator < 0) return isRenameKey(value);
  const name = value.slice(0, separator).trim();
  return name.length > 0 && isRenameKey(value.slice(separator + 1));
}

/** 监控源节点携带的上游服务器 id；普通节点返回空串 */
export function monitorServerIdOf(node: ParsedNode): string {
  const raw = (node as unknown as Record<string, unknown>)[MONITOR_SERVER_ID_KEY];
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * 节点在顺序表里的条目（也是改名表的键）。
 *
 * 监控节点优先用上游服务器 id：节点名里带流量数字，源每次刷新都会变
 * （`69.9G` → `70.1G`），拿名字当身份会让改名与排序在刷新后全部失配。
 * 没有服务器 id 时退回「名称主体 + 指纹」，名称主体去掉会变的流量数字与剩余天数，稳定部分仍能逐台区分。
 *
 * 名称取「源里的原名」（`_originName`）而不是当前显示名：改名不改变身份，
 * 否则改完名排序条目与改名表键立刻失配，排序丢失、第二次改名变成新增一条。
 */
export function nodeOrderEntry(node: ParsedNode): string {
  const serverId = monitorServerIdOf(node);
  if (serverId) return `${MONITOR_ENTRY_PREFIX}${serverId}`;
  const key = nodeRenameKey(node);
  const name = getNodeOriginName(node).trim();
  return isSubscriptionInfoNodeName(name)
    ? `${infoNodeKeyCore(name)}${NODE_ORDER_ENTRY_SEPARATOR}${key}`
    : key;
}

/** 校验并清理顺序表：非条目字符串、重复项一律丢弃，超长截断。 */
export function normalizeNodeOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!isNodeOrderEntry(raw)) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
    if (out.length >= MAX_NODE_ORDER_ENTRIES) break;
  }
  return out;
}

/**
 * 按顺序表稳定重排节点。
 *
 * 返回新数组；顺序表为空或没有任何命中时原样返回入参，避免调用方白拷贝一次大数组。
 *
 * 条目可能精确指向一张卡（信息节点），也可能只给指纹（普通节点、旧配置）：
 * 后者命中时整组按原相对顺序放在该位置，前者只放对应那一张。
 */
export function applyNodeOrder<T extends ParsedNode>(nodes: T[], order: string[]): T[] {
  if (order.length === 0 || nodes.length === 0) return nodes;

  const byEntry = new Map<string, number[]>();
  const byKey = new Map<string, number[]>();
  const indexInto = (map: Map<string, number[]>, key: string, index: number) => {
    const group = map.get(key);
    if (group) group.push(index);
    else map.set(key, [index]);
  };
  nodes.forEach((node, index) => {
    indexInto(byEntry, nodeOrderEntry(node), index);
    const key = nodeRenameKey(node);
    indexInto(byKey, key, index);
    const legacyKey = legacyNodeRenameKey(node);
    if (legacyKey) indexInto(byKey, legacyKey, index);
  });

  const emitted = new Set<number>();
  const head: T[] = [];
  const pushGroup = (group: number[] | undefined) => {
    if (!group) return;
    for (const index of group) {
      if (emitted.has(index)) continue;
      emitted.add(index);
      head.push(nodes[index]);
    }
  };

  for (const entry of order) {
    // 先按精确条目命中单卡，再回退成「这个指纹下的整组」
    pushGroup(byEntry.get(entry));
    pushGroup(byKey.get(entry));
    // 旧格式「名称 + NUL + 指纹」：取指纹再回退一次，升级后已保存的顺序不会整段丢失
    const separator = entry.lastIndexOf(NODE_ORDER_ENTRY_SEPARATOR);
    if (separator > 0) pushGroup(byKey.get(entry.slice(separator + 1)));
  }
  if (head.length === 0) return nodes;

  const out = [...head];
  nodes.forEach((node, index) => {
    if (emitted.has(index)) return;
    out.push(node);
  });
  return out;
}

/**
 * 过滤掉订阅级手动停用的节点（`config.disabledNodes`）。
 *
 * 条目格式与 `nodeOrder` 一致，同时兼容升级前保存的 Reality 旧指纹与带动态流量数字的信息节点条目。
 */
export function filterDisabledNodes<T extends ParsedNode>(nodes: T[], disabled: readonly string[]): T[] {
  if (disabled.length === 0 || nodes.length === 0) return nodes;
  const disabledSet = new Set(disabled);
  const normalizedInfoSet = new Set<string>();
  for (const item of disabled) {
    const separator = item.lastIndexOf(NODE_ORDER_ENTRY_SEPARATOR);
    if (separator <= 0) continue;
    const core = infoNodeKeyCore(item.slice(0, separator));
    const keyPart = item.slice(separator + 1);
    if (core && keyPart) normalizedInfoSet.add(`${core}${NODE_ORDER_ENTRY_SEPARATOR}${keyPart}`);
  }
  return nodes.filter((node) => {
    const entry = nodeOrderEntry(node);
    if (disabledSet.has(entry) || normalizedInfoSet.has(entry)) return false;
    const key = nodeRenameKey(node);
    if (disabledSet.has(key)) return false;
    const legacyKey = legacyNodeRenameKey(node);
    if (legacyKey) {
      if (disabledSet.has(legacyKey)) return false;
      const originName = getNodeOriginName(node).trim();
      if (isSubscriptionInfoNodeName(originName)) {
        const legacyInfoEntry = `${infoNodeKeyCore(originName)}${NODE_ORDER_ENTRY_SEPARATOR}${legacyKey}`;
        if (disabledSet.has(legacyInfoEntry) || normalizedInfoSet.has(legacyInfoEntry)) return false;
      }
    }
    return true;
  });
}
