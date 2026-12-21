import { buildScopedNodeIdentityKey } from "@subboost/core/node-identity";
import { infoNodeKeyCore, isSubscriptionInfoNodeName } from "@subboost/core/subscription/info-node-name";
import { getNodeOriginName, getNodeSourceIds, ORIGIN_NAME_KEY } from "@subboost/core/subscription/node-source-state";
import { applyNodeNameTemplate } from "@subboost/core/node-name-template";
import {
  MONITOR_LEFT_KEY,
  MONITOR_PERCENT_KEY,
  MONITOR_SERVER_NAME_KEY,
  MONITOR_TOTAL_KEY,
  MONITOR_TRAFFIC_TAIL_KEY,
  MONITOR_USED_KEY,
} from "@subboost/core/subscription/monitor-traffic-nodes";
import { lookupIpCountry, type IpCountryLookup } from "@subboost/core/geo/ip-country";
import type { ParsedNode } from "@subboost/core/types/node";
import {
  MAX_NODE_NAME_LENGTH,
  MAX_NODE_RENAMES,
  MAX_PREVIEW_NODES,
  type CanvasNodeSummary,
  type NodeRenames,
  type NodeSummary,
} from "./types";

/*
 * 键的计算与链式代理共用：改名表的 key 就是链的节点引用键（`ChainNodeRef.nodeKey`），
 * 两边必须同一套实现，否则「改名后链引用失效」。实现放在 core 的 node-rename-key。
 */
export { hashNodeKey, isRenameKey, legacyNodeRenameKey, nodeRenameKey } from "@subboost/core/node-rename-key";
import { legacyNodeRenameKey, nodeRenameKey } from "@subboost/core/node-rename-key";
import {
  NODE_ORDER_ENTRY_SEPARATOR,
  isNodeOrderEntry,
  monitorServerIdOf,
  nodeOrderEntry,
} from "@subboost/core/subscription/node-order";

/**
 * 读取改名时使用的兼容历史键。
 * 兼容两类旧键：带动态流量或天数的完整信息节点名键，以及升级前的 Reality 旧指纹键。
 */
function legacyRenameKeys(node: ParsedNode, renames: NodeRenames): string[] {
  const name = getNodeOriginName(node).trim();
  const canonical = nodeOrderEntry(node);
  const stableKey = nodeRenameKey(node);
  const legacyKey = legacyNodeRenameKey(node);
  const out: string[] = [];
  const push = (key: string) => {
    if (key === canonical || out.includes(key)) return;
    out.push(key);
  };

  if (isSubscriptionInfoNodeName(name)) {
    const core = infoNodeKeyCore(name);
    for (const savedKey of Object.keys(renames)) {
      const separator = savedKey.lastIndexOf(NODE_ORDER_ENTRY_SEPARATOR);
      if (separator <= 0) continue;
      const savedKeyCore = savedKey.slice(separator + 1);
      if (savedKeyCore !== stableKey && savedKeyCore !== legacyKey) continue;
      if (infoNodeKeyCore(savedKey.slice(0, separator)) !== core) continue;
      push(savedKey);
    }
  }

  if (legacyKey && renames[legacyKey] !== undefined) push(legacyKey);
  return out;
}

function renameLookupKey(node: ParsedNode, renames?: NodeRenames): string {
  const entry = nodeOrderEntry(node);
  if (!renames || entry === "") return entry;
  if (renames[entry] !== undefined) return entry;
  const legacy = legacyRenameKeys(node, renames);
  return legacy.length > 0 ? legacy[0] : entry;
}

/**
 * 将命中当前快照节点的历史改名键迁移为当前稳定键，未命中的孤儿条目原样保留。
 */
export function canonicalizeNodeRenames(
  nodes: readonly ParsedNode[],
  renames?: NodeRenames
): NodeRenames | undefined {
  if (!renames) return undefined;
  const out: NodeRenames = { ...renames };
  for (const node of nodes) {
    const canonical = nodeOrderEntry(node);
    for (const legacyKey of legacyRenameKeys(node, renames)) {
      if (legacyKey === canonical) continue;
      if (out[legacyKey] === undefined) continue;
      if (out[canonical] === undefined) out[canonical] = out[legacyKey];
      delete out[legacyKey];
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function applyNodeRenames(node: ParsedNode, renames?: NodeRenames): ParsedNode {
  if (!renames) return node;
  const next = renames[renameLookupKey(node, renames)];
  if (!next || next === node.name) return node;
  const record = node as unknown as Record<string, unknown>;
  // 记下原名：改名键与排序条目都用 `_originName`，不写这一笔改了名键就漂了
  return {
    ...record,
    [ORIGIN_NAME_KEY]: getNodeOriginName(node),
    name: next,
  } as unknown as ParsedNode;
}

/**
 * 批量改名规则的源级求值结果。
 *
 * 规则与手动改名在这里合成一份「指纹 → 最终名」：
/**
 * 源级命名求值结果。
 *
 * 命名模板与手动改名在这里合成一份「指纹 → 最终名」：
 * - 先按模板算出每个节点的名字（源内去重，避开手动改名的名字）；
 * - 再让手动改名覆盖——手动是用户逐字写的，优先级最高。
 *
 * 生成订阅与节点列表都走这一份结果，避免两条链路各算一遍算出不同名字。
 */
export type ResolvedNodeNameEntry = { name: string; source: "manual" | "template" };
export type ResolvedNodeNames = Map<string, ResolvedNodeNameEntry>;

const scopedResolvedMap = new WeakMap<ResolvedNodeNames, Map<string, ResolvedNodeNameEntry>>();

function resolvedIdentityKey(node: ParsedNode): string {
  return monitorServerIdOf(node) ? nodeOrderEntry(node) : buildScopedNodeIdentityKey(nodeOriginName(node), node);
}

export function getResolvedNodeName(
  resolved: ResolvedNodeNames,
  node: ParsedNode
): ResolvedNodeNameEntry | undefined {
  return scopedResolvedMap.get(resolved)?.get(resolvedIdentityKey(node)) ?? resolved.get(nodeOrderEntry(node));
}

/**
 * `{index}` 的编号表：按**源内完整顺序**从 1 编起，键同 `resolvedIdentityKey`。
 *
 * 不直接用 `applyNodeNameTemplate` 的批内下标：那里拿到的是剔除手动改名后的候选列表，
 * 用户给某个节点改名就会让后面所有节点的编号整体前移，名字跟着全变。
 */
function sourceIndices(nodes: readonly ParsedNode[]): Map<string, number> {
  const indices = new Map<string, number>();
  nodes.forEach((node, position) => {
    const key = resolvedIdentityKey(node);
    if (!indices.has(key)) indices.set(key, position + 1);
  });
  return indices;
}

/**
 * `ipCountry` 默认用仓库内置的离线 IP 库；单测传伪造实现，避免把真实公网 IP 写进用例。
 */
export function resolveNodeNames(
  nodes: readonly ParsedNode[],
  renames?: NodeRenames,
  template?: string,
  sourceName?: string,
  ipCountry: IpCountryLookup = lookupIpCountry
): ResolvedNodeNames {
  const resolved: ResolvedNodeNames = new Map();
  const scoped = new Map<string, ResolvedNodeNameEntry>();
  scopedResolvedMap.set(resolved, scoped);
  const hasRenames = Boolean(renames && Object.keys(renames).length > 0);
  const hasTemplate = typeof template === "string" && template.trim().length > 0;
  if (!hasRenames && !hasTemplate) return resolved;

  // 手动改名先落位：既是最终结果，也是模板去重时要避开的已占用名字。
  // 键用节点身份（`nodeOrderEntry`）而不是纯指纹：监控信息节点指纹相同，
  // 用指纹只能整源共用一个名字，没法给某一台服务器单独命名。
  const manualKeys = new Set<string>();
  const manualNames = new Set<string>();
  for (const node of nodes) {
    const key = nodeOrderEntry(node);
    const origin = nodeOriginName(node);
    const next = renames?.[renameLookupKey(node, renames)];
    if (!next || next === origin) continue;
    manualKeys.add(key);
    manualNames.add(next);
    const entry: ResolvedNodeNameEntry = { name: next, source: "manual" };
    resolved.set(key, entry);
    scoped.set(resolvedIdentityKey(node), entry);
  }

  // 手动改名过的节点不参与模板求值：否则它们会先占掉一个去重后缀，
  // 让真正用模板命名的节点凭空跳到 (3)。模板只处理「还没被手动指定」的节点。
  const candidates =
    manualKeys.size > 0 ? nodes.filter((node) => !manualKeys.has(nodeOrderEntry(node))) : nodes;
  const keyByScoped = new Map<string, string>();
  for (const node of candidates) {
    keyByScoped.set(resolvedIdentityKey(node), nodeOrderEntry(node));
  }
  const result = applyNodeNameTemplate(
    candidates,
    template,
    resolvedIdentityKey,
    manualNames,
    sourceName,
    ipCountry,
    hasTemplate ? sourceIndices(nodes) : undefined
  );
  for (const [scopedKey, hit] of result.hits) {
    if (!hit.applied) continue;
    const entry: ResolvedNodeNameEntry = { name: hit.after, source: "template" };
    scoped.set(scopedKey, entry);
    const key = keyByScoped.get(scopedKey);
    if (key) resolved.set(key, entry);
  }

  return resolved;
}
function nodeType(node: ParsedNode): string {
  return typeof node.type === "string" ? node.type : "unknown";
}

function nodeServer(node: ParsedNode): string | undefined {
  return typeof node.server === "string" && node.server.trim() ? node.server : undefined;
}

function nodePort(node: ParsedNode): number | undefined {
  return typeof node.port === "number" && Number.isFinite(node.port) ? node.port : undefined;
}

function nodeOriginName(node: ParsedNode): string {
  return typeof node.name === "string" ? node.name : "";
}

/**
 * 监控源的流量明细，供管理端的模板预览使用。
 *
 * 预览必须和生成链路算出同一个名字，所以把节点上的 `_monitor*` 原样带出去，
 * 前端再还原成同名内部键，喂给同一个模板函数求值。
 */
function monitorSummaryOf(node: ParsedNode): NodeSummary["monitor"] | undefined {
  const record = node as unknown as Record<string, unknown>;
  const read = (key: string): string => {
    const value = record[key];
    return typeof value === "string" ? value.trim() : "";
  };
  const name = read(MONITOR_SERVER_NAME_KEY);
  const used = read(MONITOR_USED_KEY);
  const tail = read(MONITOR_TRAFFIC_TAIL_KEY);
  if (!name || !used || !tail) return undefined;
  const total = read(MONITOR_TOTAL_KEY);
  const left = read(MONITOR_LEFT_KEY);
  const percent = read(MONITOR_PERCENT_KEY);
  return {
    name,
    used,
    tail,
    ...(total ? { total } : {}),
    ...(left ? { left } : {}),
    ...(percent ? { percent } : {}),
  };
}

/**
 * 按「已解析的显示名表」构造节点摘要；改名来源一并带出，供界面区分手动与模板。
 *
 * `country` 是 IP 库给出的两位国家/地区码：管理端的模板预览要用它算 `{flag}`，
 * 才能和生成链路算出同一个名字（否则预览会退回名字推断，出现前后不一致）。
 */
export function toNodeSummary(
  node: ParsedNode,
  renames?: NodeRenames,
  template?: string,
  sourceName?: string,
  resolved?: ResolvedNodeNames,
  ipCountry: IpCountryLookup = lookupIpCountry
): NodeSummary {
  const key = nodeRenameKey(node);
  const legacyKey = legacyNodeRenameKey(node);
  // 改名表的键：普通节点等于指纹，监控信息节点是「原名 + 指纹」，逐台独立命名
  const renameKey = nodeOrderEntry(node);
  const originName = nodeOriginName(node);
  const hit = getResolvedNodeName(
    resolved ?? resolveNodeNames([node], renames, template, sourceName, ipCountry),
    node
  );
  const name = hit?.name ?? originName;
  const server = nodeServer(node);
  const country = server ? ipCountry(server) : "";
  const monitor = monitorSummaryOf(node);
  const monitorServerId = monitorServerIdOf(node);
  return {
    key,
    renameKey,
    ...(legacyKey ? { legacyKey } : {}),
    name,
    originName,
    type: nodeType(node),
    ...(server ? { server } : {}),
    ...(nodePort(node) !== undefined ? { port: nodePort(node) } : {}),
    ...(country ? { country } : {}),
    ...(monitorServerId ? { monitorServerId } : {}),
    ...(monitor ? { monitor } : {}),
    renamed: Boolean(hit && name !== originName),
    ...(hit && name !== originName ? { renameSource: hit.source } : {}),
  };
}

export function collectNodeSummaries(
  nodes: ParsedNode[],
  renames?: NodeRenames,
  template?: string,
  sourceName?: string,
  limit = MAX_PREVIEW_NODES,
  ipCountry: IpCountryLookup = lookupIpCountry
): NodeSummary[] {
  // 只对要展示的这批节点求值：模板去重是按整源的，所以用整份 nodes 算解析表，
  // 再截断输出，保证「第 N 个节点的重名后缀」与生成链路一致。
  const resolved = resolveNodeNames(nodes, renames, template, sourceName, ipCountry);
  return nodes
    .slice(0, limit)
    .map((node) => toNodeSummary(node, renames, template, sourceName, resolved, ipCountry));
}

export function countRenamedNodes(
  nodes: ParsedNode[],
  renames?: NodeRenames,
  template?: string,
  sourceName?: string,
  ipCountry: IpCountryLookup = lookupIpCountry
): number {
  const resolved = resolveNodeNames(nodes, renames, template, sourceName, ipCountry);
  return (scopedResolvedMap.get(resolved) ?? resolved).size;
}

/**
 * 返回 undefined 表示没有任何有效条目。
 */
export function sanitizeNodeRenames(input: unknown): NodeRenames | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const out: NodeRenames = {};
  let count = 0;
  for (const [rawKey, rawName] of Object.entries(input as Record<string, unknown>)) {
    if (count >= MAX_NODE_RENAMES) break;
    const key = rawKey.trim();
    if (!isNodeOrderEntry(key)) continue;
    if (typeof rawName !== "string") continue;
    const name = rawName.trim();
    if (!name || name.length > MAX_NODE_NAME_LENGTH) continue;
    out[key] = name;
    count += 1;
  }
  return count > 0 ? out : undefined;
}

/**
 * 画布卡片的摘要：比 `toNodeSummary` 多带来源与标记。
 *
 * 入参是「已经合并去重、已套用改名」的节点（`mergeSnapshotNodes` 的产物），
 * 所以展示名取 `node.name`、原名取 `_originName`——不能再用改名表反查，
 * 那一层的 name 已经是显示名，反查会把 originName 也变成显示名。
 *
 * `sourceNames` / `chainLandingKeys` 由调用方按订阅上下文准备好：
 * 同一节点出现在多个源时取首个源，链落地节点用内容指纹匹配。
 */
export function toCanvasNodeSummary(
  node: ParsedNode,
  context: { sourceNames: Map<string, string>; chainLandingKeys: Set<string> }
): CanvasNodeSummary {
  const key = nodeRenameKey(node);
  const legacyKey = legacyNodeRenameKey(node);
  const originName = getNodeOriginName(node);
  const name = typeof node.name === "string" && node.name ? node.name : originName;
  const sourceId = getNodeSourceIds(node)[0];
  const sourceName = sourceId ? context.sourceNames.get(sourceId) : undefined;

  return {
    key,
    renameKey: nodeOrderEntry(node),
    ...(legacyKey ? { legacyKey } : {}),
    name,
    originName,
    type: nodeType(node),
    ...(nodeServer(node) ? { server: nodeServer(node) } : {}),
    ...(nodePort(node) !== undefined ? { port: nodePort(node) } : {}),
    renamed: name !== originName,
    ...(sourceId ? { sourceId } : {}),
    ...(sourceName ? { sourceName } : {}),
    ...(isSubscriptionInfoNodeName(name) ? { infoNode: true } : {}),
    ...(context.chainLandingKeys.has(key) || (legacyKey !== null && context.chainLandingKeys.has(legacyKey))
      ? { chainLanding: true }
      : {}),
  };
}

/** 协议分布（按节点数降序，同数量按协议名字典序）。 */
export function protocolBreakdown(nodes: ParsedNode[]): Array<{ type: string; count: number }> {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    const type = nodeType(node);
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
}
