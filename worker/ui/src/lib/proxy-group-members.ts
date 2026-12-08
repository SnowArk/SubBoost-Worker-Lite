/**
 * 分流代理组成员预览与选择编辑纯逻辑：
 * 对接 core 的 generateProxyGroups / resolveProxyGroupMembers，
 * 供分组编辑弹窗展示「已启用成员 / 未启用成员」并执行增删与排序。
 */
import { DEFAULT_SUBBOOST_CONFIG } from "@subboost/core/config/defaults";
import { collectReservedGroupNames } from "@subboost/core/generator/index";
import { generateProxyGroups, PROXY_GROUP_MODULES } from "@subboost/core/generator/proxy-groups";
import { nodeRenameKey } from "@subboost/core/node-rename-key";
import { resolveProxyGroupModuleName } from "@subboost/core/proxy-group-name";
import { getProxyGroupMemberKey, type ChainGroupRef } from "@subboost/core/proxy-group-targets";
import { normalizeRuleModelFromConfig } from "@subboost/core/rules/rule-model";
import { activeProxyChains, resolveProxyChains } from "@subboost/core/subscription/chain-nodes";
import { normalizeProxyChains } from "@subboost/core/subscription/config-utils";
import { isSubscriptionInfoNodeName } from "@subboost/core/subscription/info-node-name";
import { SOURCE_IDS_KEY } from "@subboost/core/subscription/node-source-state";
import type {
  CustomProxyGroup,
  ProxyGroupAdvancedConfig,
  ProxyGroupMemberRef,
} from "@subboost/core/types/config";
import type { ParsedNode } from "@subboost/core/types/node";
import type { DialerProxyGroup } from "@subboost/core/types/template-config";
import { getEnabledModuleIds, readNameOverrides, type ConfigRecord } from "./rule-editor";
import { readCustomProxyGroups, readModuleAdvanced } from "./proxy-group-editor";
import type { SourceDto, SourceNodesResponse } from "./types";

export type ResolvedGroupMember = {
  key: string;
  ref: ProxyGroupMemberRef;
  name: string;
  kind: ProxyGroupMemberRef["kind"];
};

export type GroupMemberPreviewTarget = {
  kind: "module" | "custom";
  id: string;
  name: string;
};

export type GroupMemberPreviewResult = {
  included: ResolvedGroupMember[];
  excluded: ResolvedGroupMember[];
  includedNodes: ResolvedGroupMember[];
  excludedNodes: ResolvedGroupMember[];
  includedGroups: ResolvedGroupMember[];
  excludedGroups: ResolvedGroupMember[];
  addableGroups: ResolvedGroupMember[];
  cycleGroupKeys: Set<string>;
};

const PROTECTED_INSERT_KEYS = new Set([
  "direct:DIRECT",
  "reject:REJECT",
  "module:auto",
  "module:select",
]);

export function normalizeRefList(value: readonly ProxyGroupMemberRef[] | undefined): ProxyGroupMemberRef[] {
  return Array.isArray(value) ? [...value] : [];
}

export function normalizeStringList(value: readonly string[] | undefined): string[] {
  return Array.isArray(value) ? [...value] : [];
}

export function toggleStringValue<T extends string>(list: readonly T[] | undefined, value: T): T[] {
  const next = new Set<T>(Array.isArray(list) ? list : []);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return Array.from(next);
}

export function withoutMemberRef(
  list: readonly ProxyGroupMemberRef[] | undefined,
  key: string
): ProxyGroupMemberRef[] {
  return normalizeRefList(list).filter((member) => getProxyGroupMemberKey(member) !== key);
}

export function withMemberRef(
  list: readonly ProxyGroupMemberRef[] | undefined,
  member: ProxyGroupMemberRef
): ProxyGroupMemberRef[] {
  const key = getProxyGroupMemberKey(member);
  return [...withoutMemberRef(list, key), member];
}

function uniqueMemberRefs(members: readonly ProxyGroupMemberRef[]): ProxyGroupMemberRef[] {
  const seen = new Set<string>();
  return members.filter((member) => {
    const key = getProxyGroupMemberKey(member);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function insertMembersAfterProtected(
  currentMembers: readonly ResolvedGroupMember[],
  members: readonly ProxyGroupMemberRef[]
): ProxyGroupMemberRef[] {
  const additions = uniqueMemberRefs(members);
  const additionKeys = new Set(additions.map(getProxyGroupMemberKey));
  const current = currentMembers
    .map((item) => item.ref)
    .filter((item) => !additionKeys.has(getProxyGroupMemberKey(item)));

  let insertAt = 0;
  current.forEach((item, index) => {
    if (PROTECTED_INSERT_KEYS.has(getProxyGroupMemberKey(item))) {
      insertAt = index + 1;
    }
  });

  const protectedAdditions = additions.filter((item) =>
    PROTECTED_INSERT_KEYS.has(getProxyGroupMemberKey(item))
  );
  const regularAdditions = additions.filter(
    (item) => !PROTECTED_INSERT_KEYS.has(getProxyGroupMemberKey(item))
  );

  return [
    ...current.slice(0, insertAt),
    ...protectedAdditions,
    ...regularAdditions,
    ...current.slice(insertAt),
  ];
}

export function memberLabel(member: ResolvedGroupMember): string {
  if (member.kind === "direct") return "DIRECT";
  if (member.kind === "reject") return "REJECT";
  return member.name;
}

export function memberKindLabel(member: ResolvedGroupMember): string {
  switch (member.kind) {
    case "node":
      return "节点";
    case "module":
      return "内置组";
    case "custom":
      return "自定义组";
    case "chain":
      return "链式组";
    case "direct":
      return "直连";
    case "reject":
      return "拒绝";
  }
}

export function isNodeMember(member: ResolvedGroupMember): boolean {
  return member.kind === "node";
}

export function isProxyGroupMember(member: ResolvedGroupMember): boolean {
  return member.kind === "module" || member.kind === "custom" || member.kind === "chain";
}

export function buildMemberFromName(
  name: string,
  options: {
    nodes: ParsedNode[];
    moduleNames: Record<string, string>;
    customProxyGroups: CustomProxyGroup[];
    chainGroups: ChainGroupRef[];
  }
): ResolvedGroupMember | null {
  const trimmed = name.trim();
  if (!trimmed) return null;

  let ref: ProxyGroupMemberRef | null = null;
  if (trimmed === "DIRECT") ref = { kind: "direct" };
  else if (trimmed === "REJECT") ref = { kind: "reject" };
  else if (options.nodes.some((node) => node.name === trimmed)) ref = { kind: "node", name: trimmed };
  else {
    const moduleEntry = Object.entries(options.moduleNames).find(([, moduleName]) => moduleName === trimmed);
    const customEntry = options.customProxyGroups.find((group) => group.name === trimmed);
    const chainEntry = options.chainGroups.find((group) => group.name === trimmed);
    if (moduleEntry) ref = { kind: "module", id: moduleEntry[0] };
    else if (customEntry) ref = { kind: "custom", id: customEntry.id };
    else if (chainEntry) ref = { kind: "chain", id: chainEntry.id };
  }

  if (!ref) return null;
  return {
    key: getProxyGroupMemberKey(ref),
    ref,
    name: trimmed,
    kind: ref.kind,
  };
}

/** 节点摘要列表不含完整协议字段，用 WeakMap 记录服务端下发的原始指纹供链式匹配 */
const previewNodeKeys = new WeakMap<ParsedNode, string>();

/** 按启用源的顺序合并已加载节点，并保留每个节点的所属源列表用于导入源筛选 */
export function mergeSourceNodesForGroupPreview(
  sources: SourceDto[],
  loadedBySourceId: Record<string, SourceNodesResponse>
): ParsedNode[] {
  const byKey = new Map<string, ParsedNode>();
  const byName = new Set<string>();
  const result: ParsedNode[] = [];

  for (const source of sources) {
    if (!source.enabled) continue;
    const loaded = loadedBySourceId[source.id];
    if (!loaded) continue;
    for (const item of loaded.nodes) {
      const existing = byKey.get(item.key);
      if (existing) {
        const sourceIds = Array.isArray(existing[SOURCE_IDS_KEY]) ? existing[SOURCE_IDS_KEY] : [];
        if (!sourceIds.includes(source.id)) {
          existing[SOURCE_IDS_KEY] = [...sourceIds, source.id];
        }
        continue;
      }
      if (!item.name.trim() || byName.has(item.name)) continue;
      byName.add(item.name);
      const node = {
        name: item.name,
        type: item.type || "ss",
        server: item.server || "192.0.2.1",
        port: item.port || 443,
        [SOURCE_IDS_KEY]: [source.id],
      } as unknown as ParsedNode;
      if (typeof item.key === "string" && item.key.trim()) {
        previewNodeKeys.set(node, item.key.trim());
      }
      byKey.set(item.key, node);
      result.push(node);
    }
  }

  return result;
}

export function findCycleCreatingProxyGroupKeys(options: {
  candidates: readonly ResolvedGroupMember[];
  generatedGroups: readonly { name: string; proxies?: string[] }[];
  targetName: string;
}): Set<string> {
  const groupNames = new Set(options.generatedGroups.map((group) => group.name));
  const dependencies = new Map(
    options.generatedGroups.map((group) => [
      group.name,
      (group.proxies ?? []).filter((name) => groupNames.has(name)),
    ])
  );

  const reachesTarget = (start: string): boolean => {
    const pending = [start];
    const visited = new Set<string>();
    while (pending.length > 0) {
      const current = pending.pop();
      if (!current || visited.has(current)) continue;
      if (current === options.targetName) return true;
      visited.add(current);
      pending.push(...(dependencies.get(current) ?? []));
    }
    return false;
  };

  return new Set(
    options.candidates.filter((member) => reachesTarget(member.name)).map((member) => member.key)
  );
}

/** 实时计算分流组在当前草稿条件下的「已启用成员」与「未启用成员」 */
export function resolveGroupMemberPreview(options: {
  config: ConfigRecord;
  target: GroupMemberPreviewTarget;
  advancedDraft: ProxyGroupAdvancedConfig;
  customGroupDraft?: CustomProxyGroup;
  nodes: ParsedNode[];
}): GroupMemberPreviewResult {
  const { config, target, advancedDraft, customGroupDraft, nodes } = options;
  const enabledModules = getEnabledModuleIds(config);
  const overrides = readNameOverrides(config);
  const model = normalizeRuleModelFromConfig(config);
  const existingCustomGroups = readCustomProxyGroups(config);

  const moduleNames = Object.fromEntries(
    PROXY_GROUP_MODULES.map((mod) => [
      mod.id,
      target.kind === "module" && mod.id === target.id && target.name.trim()
        ? resolveProxyGroupModuleName(mod, target.name)
        : resolveProxyGroupModuleName(mod, overrides[mod.id]),
    ])
  );

  const effectiveTargetName =
    target.kind === "module" ? moduleNames[target.id] || target.name : target.name.trim() || "自定义组";

  const previewEnabledModules =
    target.kind === "module" && !enabledModules.includes(target.id)
      ? [...enabledModules, target.id]
      : enabledModules;

  const previewCustomGroups = (() => {
    if (target.kind !== "custom") return existingCustomGroups;
    const hasExisting = existingCustomGroups.some((item) => item.id === target.id);
    const mergedDraft: CustomProxyGroup = customGroupDraft
      ? { ...customGroupDraft, enabled: true, advanced: advancedDraft }
      : {
          id: target.id,
          name: effectiveTargetName,
          emoji: "",
          groupType: "select",
          enabled: true,
          advanced: advancedDraft,
        };
    return hasExisting
      ? existingCustomGroups.map((item) => (item.id === target.id ? mergedDraft : item))
      : [...existingCustomGroups, mergedDraft];
  })();

  const effectiveOverrides =
    target.kind === "module" && target.name.trim()
      ? { ...overrides, [target.id]: target.name.trim() }
      : overrides;
  const reservedGroupNames = collectReservedGroupNames({
    customProxyGroups: previewCustomGroups,
    dialerProxyGroups: Array.isArray(config.dialerProxyGroups)
      ? (config.dialerProxyGroups as DialerProxyGroup[])
      : undefined,
    proxyGroupNameOverrides: effectiveOverrides,
  });
  const activeChains = activeProxyChains(
    resolveProxyChains({
      chains: normalizeProxyChains(config.proxyChains),
      nodes,
      reservedGroupNames,
      getNodeKey: (node) => previewNodeKeys.get(node) ?? nodeRenameKey(node),
    })
  );
  const chainGroups: ChainGroupRef[] = activeChains.map((chain) => ({
    id: chain.id,
    name: chain.exitGroupName,
  }));
  const chainMemberPlan = {
    exitGroups: activeChains.map((chain) => ({
      id: chain.id,
      name: chain.exitGroupName,
      landingNodes: chain.landingNodes,
    })),
  };
  const chainLandingNames = new Set(activeChains.flatMap((chain) => chain.landingNodes));

  const activeCustomGroups = previewCustomGroups.filter((group) => group.enabled !== false);
  const nextProxyGroupAdvanced: Record<string, ProxyGroupAdvancedConfig> = {};
  for (const mod of PROXY_GROUP_MODULES) {
    const raw = mod.id === target.id && target.kind === "module" ? advancedDraft : readModuleAdvanced(config, mod.id);
    if (Object.keys(raw).length > 0) nextProxyGroupAdvanced[mod.id] = raw;
  }

  const generatedProxyGroups = generateProxyGroups({
    nodes,
    enabledModules: previewEnabledModules,
    ruleProviderBaseUrl:
      typeof config.ruleProviderBaseUrl === "string" && config.ruleProviderBaseUrl.trim()
        ? config.ruleProviderBaseUrl.trim()
        : DEFAULT_SUBBOOST_CONFIG.ruleProviderBaseUrl,
    testUrl:
      typeof config.testUrl === "string" && config.testUrl.trim()
        ? config.testUrl.trim()
        : DEFAULT_SUBBOOST_CONFIG.testUrl,
    testInterval:
      typeof config.testInterval === "number" && Number.isFinite(config.testInterval) && config.testInterval > 0
        ? config.testInterval
        : DEFAULT_SUBBOOST_CONFIG.testInterval,
    customProxyGroups: previewCustomGroups,
    customRuleSets: model.customRuleSets,
    proxyGroupAdvanced: nextProxyGroupAdvanced,
    builtinRuleEdits: model.builtinRuleEdits,
    proxyGroupNameOverrides: effectiveOverrides,
    chainGroups,
    chainMemberPlan,
  });

  const activeNodes = nodes.filter(
    (node) => !isSubscriptionInfoNodeName(node.name) || (target.kind === "module" && target.id === "select")
  );
  const candidateNames = [
    "DIRECT",
    "REJECT",
    ...activeNodes.map((node) => node.name).filter((name) => !chainLandingNames.has(name)),
    ...PROXY_GROUP_MODULES.filter((mod) => enabledModules.includes(mod.id)).map((mod) => moduleNames[mod.id]),
    ...activeCustomGroups.map((group) => group.name),
    ...chainGroups.map((group) => group.name),
  ];

  const memberOptions = {
    nodes: activeNodes,
    moduleNames,
    customProxyGroups: activeCustomGroups,
    chainGroups,
  };

  const candidates: ResolvedGroupMember[] = [];
  const candidateSeen = new Set<string>();
  for (const rawName of candidateNames) {
    if (typeof rawName !== "string" || !rawName.trim()) continue;
    const member = buildMemberFromName(rawName, memberOptions);
    if (!member || candidateSeen.has(member.key)) continue;
    if (member.key === `${target.kind}:${target.id}`) continue;
    candidateSeen.add(member.key);
    candidates.push(member);
  }

  const generatedNames = generatedProxyGroups.find((group) => group.name === effectiveTargetName)?.proxies ?? [];
  const included: ResolvedGroupMember[] = [];
  const includedSeen = new Set<string>();
  for (const name of generatedNames) {
    const member = buildMemberFromName(name, memberOptions);
    if (!member || includedSeen.has(member.key)) continue;
    includedSeen.add(member.key);
    included.push(member);
  }

  const excluded = candidates.filter((member) => !includedSeen.has(member.key));
  const excludedGroups = excluded.filter(isProxyGroupMember);
  const cycleGroupKeys = findCycleCreatingProxyGroupKeys({
    candidates: excludedGroups,
    generatedGroups: generatedProxyGroups,
    targetName: effectiveTargetName,
  });
  const addableGroups = excludedGroups.filter((member) => !cycleGroupKeys.has(member.key));

  return {
    included,
    excluded,
    includedNodes: included.filter(isNodeMember),
    excludedNodes: excluded.filter(isNodeMember),
    includedGroups: included.filter(isProxyGroupMember),
    excludedGroups,
    addableGroups,
    cycleGroupKeys,
  };
}

export function buildDisableMemberPatch(
  advanced: ProxyGroupAdvancedConfig,
  member: ResolvedGroupMember
): Partial<ProxyGroupAdvancedConfig> {
  return {
    extraMembers: withoutMemberRef(advanced.extraMembers, member.key),
    excludedMembers: withMemberRef(advanced.excludedMembers, member.ref),
    memberOrder: withoutMemberRef(advanced.memberOrder, member.key),
  };
}

export function buildEnableMemberPatch(
  advanced: ProxyGroupAdvancedConfig,
  includedMembers: readonly ResolvedGroupMember[],
  member: ResolvedGroupMember
): Partial<ProxyGroupAdvancedConfig> {
  return {
    extraMembers: withMemberRef(advanced.extraMembers, member.ref),
    excludedMembers: withoutMemberRef(advanced.excludedMembers, member.key),
    memberOrder: insertMembersAfterProtected(includedMembers, [member.ref]),
  };
}

export function buildReorderMembersPatch(
  includedMembers: readonly ResolvedGroupMember[],
  fromIndex: number,
  toIndex: number
): Partial<ProxyGroupAdvancedConfig> | null {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= includedMembers.length ||
    toIndex >= includedMembers.length
  ) {
    return null;
  }
  const next = includedMembers.map((member) => member.ref);
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return { memberOrder: next };
}

export function buildAddAllMembersPatch(options: {
  advanced: ProxyGroupAdvancedConfig;
  currentMembers: readonly ResolvedGroupMember[];
  membersToAdd: readonly ResolvedGroupMember[];
}): Partial<ProxyGroupAdvancedConfig> {
  let extraMembers = normalizeRefList(options.advanced.extraMembers);
  let excludedMembers = normalizeRefList(options.advanced.excludedMembers);
  for (const member of options.membersToAdd) {
    extraMembers = withMemberRef(extraMembers, member.ref);
    excludedMembers = withoutMemberRef(excludedMembers, member.key);
  }
  return {
    extraMembers,
    excludedMembers,
    memberOrder: insertMembersAfterProtected(
      options.currentMembers,
      options.membersToAdd.map((member) => member.ref)
    ),
  };
}

export function buildRemoveAllMembersPatch(options: {
  advanced: ProxyGroupAdvancedConfig;
  membersToRemove: readonly ResolvedGroupMember[];
}): Partial<ProxyGroupAdvancedConfig> {
  const keys = new Set(options.membersToRemove.map((member) => member.key));
  let excludedMembers = normalizeRefList(options.advanced.excludedMembers);
  for (const member of options.membersToRemove) {
    excludedMembers = withMemberRef(excludedMembers, member.ref);
  }
  return {
    extraMembers: normalizeRefList(options.advanced.extraMembers).filter(
      (member) => !keys.has(getProxyGroupMemberKey(member))
    ),
    excludedMembers,
    memberOrder: normalizeRefList(options.advanced.memberOrder).filter(
      (member) => !keys.has(getProxyGroupMemberKey(member))
    ),
  };
}

export function buildRestoreDefaultMembersPatch(): Partial<ProxyGroupAdvancedConfig> {
  return { extraMembers: [], excludedMembers: [], memberOrder: [] };
}
