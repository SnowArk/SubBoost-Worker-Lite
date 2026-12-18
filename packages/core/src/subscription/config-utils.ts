import { normalizeManualDomainList, normalizeManualProcessList } from "@subboost/core/rules/manual-domains";
import type { GenerateOptions } from "@subboost/core/generator";
import { normalizePersistedRuleOrder } from "@subboost/core/generator/rules";
import { resolveRuleMode } from "@subboost/core/generator/dns";
import type { DialerProxyGroup } from "@subboost/core/types/template-config";
import type { ParsedNode } from "@subboost/core/types/node";
import {
  DEFAULT_LOAD_BALANCE_STRATEGY,
  MAX_CHAIN_NODES,
  isLoadBalanceStrategy,
  isProxyGroupGroupType,
  type ChainNodeRef,
  type CustomProxyGroup,
  type CustomRule,
  type GroupListenerBinding,
  type ProxyChain,
  type ProxyGroupRuleTarget,
  type TemplateType,
  type UserConfig,
} from "@subboost/core/types/config";
import { stripImportedNodeControlFieldsFromList } from "@subboost/core/subscription/imported-node-controls";
import { buildProxyProvidersFromConfig } from "@subboost/core/subscription/proxy-providers";
import { resolveNodeNameFilter } from "@subboost/core/subscription/node-name-filter";
import { filterDisabledNodes, normalizeNodeOrder } from "@subboost/core/subscription/node-order";
import { ensureCustomRuleId, isCustomRuleType } from "@subboost/core/rules/custom-rule-utils";
import { DEFAULT_SUBBOOST_CONFIG, buildDefaultUserConfig } from "@subboost/core/config/defaults";
import { normalizeRuleModelFromConfig } from "@subboost/core/rules/rule-model";
import { normalizeProxyGroupAdvancedConfig } from "@subboost/core/proxy-group-advanced";
import { normalizeProxyGroupTargetRef } from "@subboost/core/proxy-group-targets";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const str = toTrimmedString(item);
    if (str) out.push(str);
  }
  return out;
}

function normalizeRuleTarget(value: unknown): ProxyGroupRuleTarget | null {
  const ref = normalizeProxyGroupTargetRef(value);
  if (ref) return ref;
  return toTrimmedString(value);
}

function normalizeTemplate(value: unknown, fallback: TemplateType = "standard"): TemplateType {
  if (value === "minimal" || value === "standard" || value === "full") return value;
  return fallback;
}

function normalizeNonNegativeInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) return null;
  return value;
}

function normalizePort(value: unknown): number | undefined {
  const n = normalizeNonNegativeInt(value);
  if (n === null) return undefined;
  if (n < 1 || n > 65535) return undefined;
  return n;
}

function normalizeCustomRules(value: unknown): CustomRule[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const out: CustomRule[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (!isRecord(item)) continue;
    const type = item.type;
    if (typeof type !== "string" || !isCustomRuleType(type)) continue;

    const ruleValue = toTrimmedString(item.value);
    const target = normalizeRuleTarget(item.target);
    if (!ruleValue || !target) continue;

    const noResolve = typeof item.noResolve === "boolean" ? item.noResolve : undefined;
    out.push(ensureCustomRuleId({
      id: toTrimmedString(item.id) || undefined,
      type,
      value: ruleValue,
      target,
      ...(noResolve !== undefined ? { noResolve } : {}),
    }, index));
  }

  return out.length > 0 ? out : undefined;
}

function normalizeProxyGroupNameOverrides(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    const key = typeof k === "string" ? k.trim() : "";
    const val = toTrimmedString(v);
    if (!key || !val) continue;
    out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeListenerPorts(value: unknown): Record<string, number> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(value)) {
    const name = typeof k === "string" ? k.trim() : "";
    const port = normalizePort(v);
    if (!name || port === undefined) continue;
    out[name] = port;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeGroupListeners(value: unknown): GroupListenerBinding[] {
  if (!Array.isArray(value)) return [];
  const out: GroupListenerBinding[] = [];
  const usedIds = new Set<string>();
  const usedTargets = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (!isRecord(item)) continue;

    const rawTarget = item.target;
    if (!isRecord(rawTarget)) continue;
    const kind = rawTarget.kind;
    if (kind !== "module" && kind !== "custom" && kind !== "dialer") continue;
    const targetId = toTrimmedString(rawTarget.id);
    if (!targetId) continue;

    const port = normalizePort(item.port);
    if (port === undefined) continue;

    // 一组一端口：同一目标重复绑定只保留首条
    const targetKey = `${kind}:${targetId}`;
    if (usedTargets.has(targetKey)) continue;
    usedTargets.add(targetKey);

    let id = toTrimmedString(item.id) || `group_listener_${index + 1}`;
    while (usedIds.has(id)) id = `${id}_${index + 1}`;
    usedIds.add(id);

    out.push({
      id,
      target: { kind, id: targetId },
      port,
      ...(item.enabled === false ? { enabled: false } : {}),
      ...(item.allowLan === true ? { allowLan: true } : {}),
    });
  }
  return out;
}

function normalizeEnabledList(value: unknown): string[] | undefined {
  const list = normalizeStringArray(value);
  return list.length > 0 ? list : undefined;
}

function normalizeDialerProxyGroups(value: unknown): DialerProxyGroup[] {
  if (!Array.isArray(value)) return [];

  const out: DialerProxyGroup[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const id = toTrimmedString(item.id);
    const name = toTrimmedString(item.name);
    const type = isProxyGroupGroupType(item.type) ? item.type : null;
    if (!id || !name || !type) continue;
    const strategy = isLoadBalanceStrategy(item.strategy) ? item.strategy : undefined;

    const enabled = typeof item.enabled === "boolean" ? item.enabled : undefined;
    const relayNodes = normalizeStringArray(item.relayNodes);
    const targetNodes = normalizeStringArray(item.targetNodes);

    out.push({
      id,
      name,
      type,
      ...(type === "load-balance" ? { strategy: strategy ?? DEFAULT_LOAD_BALANCE_STRATEGY } : {}),
      relayNodes,
      targetNodes,
      ...(enabled !== undefined ? { enabled } : {}),
    });
  }
  return out;
}

function normalizeCustomProxyGroups(value: unknown): CustomProxyGroup[] {
  if (!Array.isArray(value)) return [];

  const out: CustomProxyGroup[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const id = toTrimmedString(item.id);
    const name = toTrimmedString(item.name);
    const emoji = toTrimmedString(item.emoji) ?? "";
    const groupType =
      item.groupType === "select" ||
      item.groupType === "url-test" ||
      item.groupType === "fallback" ||
      item.groupType === "load-balance" ||
      item.groupType === "direct-first" ||
      item.groupType === "reject-first"
        ? item.groupType
        : null;

    if (!id || !name || !groupType) continue;

    const strategy =
      groupType === "load-balance"
        ? isLoadBalanceStrategy(item.strategy)
          ? item.strategy
          : DEFAULT_LOAD_BALANCE_STRATEGY
        : undefined;

    const enabled = item.enabled === false ? false : undefined;
    const description = toTrimmedString(item.description);
    const memberSource = item.memberSource === "filtered-nodes" ? "filtered-nodes" : undefined;
    const includeInGroupMembers =
      typeof item.includeInGroupMembers === "boolean" ? item.includeInGroupMembers : undefined;
    const advanced = normalizeProxyGroupAdvancedConfig(item.advanced);
    out.push({
      id,
      name,
      emoji,
      ...(enabled === false ? { enabled: false } : {}),
      ...(description ? { description } : {}),
      ...(memberSource ? { memberSource } : {}),
      ...(includeInGroupMembers !== undefined ? { includeInGroupMembers } : {}),
      groupType,
      ...(strategy ? { strategy } : {}),
      ...(Object.keys(advanced).length > 0 ? { advanced } : {}),
    });
  }
  return out;
}

function normalizeProxyGroupOrder(value: unknown): string[] | undefined {
  const list = normalizeStringArray(value);
  return list.length > 0 ? list : undefined;
}

export function getEffectiveTestOptions(config: Record<string, unknown>): { testUrl: string; testInterval: number } {
  const testUrl =
    typeof config.testUrl === "string" && config.testUrl.trim().startsWith("http")
      ? config.testUrl.trim()
      : DEFAULT_SUBBOOST_CONFIG.testUrl;

  const rawInterval = normalizeNonNegativeInt(config.testInterval);
  const testInterval = rawInterval === null ? DEFAULT_SUBBOOST_CONFIG.testInterval : rawInterval;

  return { testUrl, testInterval };
}
/** 节点引用：`sourceId` + 内容指纹，两者都必须是字符串，重复项按顺序去重，每侧封顶 */
function normalizeChainNodeRefs(value: unknown): ChainNodeRef[] {
  if (!Array.isArray(value)) return [];
  const out: ChainNodeRef[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (out.length >= MAX_CHAIN_NODES) break;
    if (!isRecord(item)) continue;
    const sourceId = toTrimmedString(item.sourceId);
    const nodeKey = toTrimmedString(item.nodeKey);
    if (!sourceId || !nodeKey) continue;
    const key = `${sourceId}\u0000${nodeKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const nodeName = toTrimmedString(item.nodeName);
    out.push(nodeName ? { sourceId, nodeKey, nodeName } : { sourceId, nodeKey });
  }
  return out;
}

/**
 * 链式代理配置的宽松规范化：只修剪字段、不校验语义。
 *
 * 「组名冲突 / 落地为空 / 引用失效」都要在生成期带着原因暴露给界面，
 * 所以这里不能提前把条目丢掉，否则用户看不到为什么这条链没生效。
 *
 * 唯独重复 id 必须在这里消掉：`chain:<id>` 既是规则目标的引用键，也是
 * `proxyGroupOrder` 的排序键，撞键会让后一条链的出口组被整组丢掉。
 * 后缀规则与可视化编辑器一致（`-2`、`-3`…），保证两边认的是同一个 id。
 */
export function normalizeProxyChains(value: unknown): ProxyChain[] {
  if (!Array.isArray(value)) return [];
  const out: ProxyChain[] = [];
  const usedIds = new Set<string>();
  for (const [index, item] of value.entries()) {
    if (!isRecord(item)) continue;
    const base = (typeof item.id === "string" ? item.id.trim() : "") || `chain-${index + 1}`;
    let id = base;
    for (let suffix = 2; usedIds.has(id); suffix += 1) id = `${base}-${suffix}`;
    usedIds.add(id);
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const testUrl = toTrimmedString(item.testUrl);
    out.push({
      id,
      name,
      ...(item.enabled === false ? { enabled: false } : {}),
      relayNodes: normalizeChainNodeRefs(item.relayNodes),
      landingNodes: normalizeChainNodeRefs(item.landingNodes),
      ...(isProxyGroupGroupType(item.exitGroupType) ? { exitGroupType: item.exitGroupType } : {}),
      ...(isProxyGroupGroupType(item.relayGroupType) ? { relayGroupType: item.relayGroupType } : {}),
      ...(testUrl ? { testUrl } : {}),
    });
  }
  return out;
}


export function buildGenerateOptionsFromConfig(
  rawConfig: Record<string, unknown>,
  opts: {
    nodes: ParsedNode[];
    proxyProviders?: Record<string, unknown>;
    /**
     * 覆盖配置里的 `proxyChains`。
     * 订阅生成要按订阅勾选的链裁剪，不能把全局链全塞进每一条订阅。
     */
    proxyChains?: ProxyChain[];
  }
): GenerateOptions {
  const config = rawConfig;
  const { testUrl, testInterval } = getEffectiveTestOptions(config);
  const proxyProviders =
    opts.proxyProviders ?? buildProxyProvidersFromConfig(config, { testUrl, testInterval });

  const template = normalizeTemplate(config.template, "standard");

  const enabledGroups = normalizeEnabledList(config.enabledGroups);
  const enabledRules = normalizeEnabledList(config.enabledRules);
  const customRules = normalizeCustomRules(config.customRules);
  const ruleModel = normalizeRuleModelFromConfig(config);
  const customProxyGroups = ruleModel.customProxyGroups.length > 0
    ? ruleModel.customProxyGroups
    : normalizeCustomProxyGroups(config.customProxyGroups);
  const customRuleSets = ruleModel.customRuleSets;
  const builtinRuleEdits = ruleModel.builtinRuleEdits;
  const dnsYaml = typeof config.dnsYaml === "string" ? config.dnsYaml : undefined;
  // ruleMode 是唯一事实来源；只写了旧 dnsMode 的配置按它迁移
  const ruleMode = resolveRuleMode(config);
  const ruleProviderBaseUrl =
    typeof config.ruleProviderBaseUrl === "string" && config.ruleProviderBaseUrl.trim().startsWith("http")
      ? config.ruleProviderBaseUrl.trim()
      : undefined;
  const autoSelectStrategy =
    config.autoSelectStrategy === "url-test" ||
    config.autoSelectStrategy === "fallback" ||
    config.autoSelectStrategy === "load-balance"
      ? (config.autoSelectStrategy as UserConfig["autoSelectStrategy"])
      : undefined;
  const cnIpNoResolve = typeof config.cnIpNoResolve === "boolean" ? config.cnIpNoResolve : undefined;
  const rawRuleProviderProxy = config.ruleProviderProxy;
  const ruleProviderProxy =
    normalizeProxyGroupTargetRef(rawRuleProviderProxy) ??
    (typeof rawRuleProviderProxy === "string" && rawRuleProviderProxy.trim()
      ? rawRuleProviderProxy.trim()
      : null);
  const experimentalCnUseCnRuleSet =
    typeof config.experimentalCnUseCnRuleSet === "boolean" ? config.experimentalCnUseCnRuleSet : undefined;
  const proxyGroupNameOverrides = normalizeProxyGroupNameOverrides(config.proxyGroupNameOverrides);
  const listenerPorts = normalizeListenerPorts(config.listenerPorts);
  const ruleOrder = normalizePersistedRuleOrder({
    enabledModules: enabledGroups ?? buildDefaultUserConfig(template).enabledGroups,
    customProxyGroups,
    customRules: customRules || [],
    customRuleSets,
    builtinRuleEdits,
    proxyGroupNameOverrides,
    experimentalCnUseCnRuleSet,
    cnIpNoResolve,
    ruleOrder: normalizeProxyGroupOrder(config.ruleOrder),
  });

  const userConfig: Partial<UserConfig> = {
    ...(enabledGroups ? { enabledGroups } : {}),
    ...(enabledRules ? { enabledRules } : {}),
    ...(customRules ? { customRules } : {}),
    ...(isRecord(config.manualDomains)
      ? {
          manualDomains: {
            direct: normalizeManualDomainList(config.manualDomains.direct),
            proxy: normalizeManualDomainList(config.manualDomains.proxy),
            reject: normalizeManualDomainList(config.manualDomains.reject),
          },
        }
      : {}),
    ...(Array.isArray(config.manualProcessRules)
      ? { manualProcessRules: normalizeManualProcessList(config.manualProcessRules) }
      : {}),
    ...(typeof config.steamViaProxy === "boolean" ? { steamViaProxy: config.steamViaProxy } : {}),
    ...(typeof config.steamDownloadViaProxy === "boolean"
      ? { steamDownloadViaProxy: config.steamDownloadViaProxy }
      : {}),
    ruleMode,
    ...(ruleOrder.length > 0 ? { ruleOrder } : {}),
    ...(dnsYaml !== undefined ? { dnsYaml } : {}),
    ...(ruleProviderBaseUrl ? { ruleProviderBaseUrl } : {}),
    ...(ruleProviderProxy ? { ruleProviderProxy } : {}),
    ...(typeof config.urlTestLazy === "boolean" ? { urlTestLazy: config.urlTestLazy } : {}),
    ...(typeof config.urlTestTolerance === "number" && Number.isFinite(config.urlTestTolerance)
      ? { urlTestTolerance: config.urlTestTolerance }
      : {}),
    ...(listenerPorts ? { listenerPorts } : {}),
    ...(autoSelectStrategy ? { autoSelectStrategy } : {}),
    testUrl,
    testInterval,
    ...(cnIpNoResolve !== undefined ? { cnIpNoResolve } : {}),
    ...(experimentalCnUseCnRuleSet !== undefined ? { experimentalCnUseCnRuleSet } : {}),
    ...(normalizePort(config.mixedPort) !== undefined ? { mixedPort: normalizePort(config.mixedPort) as number } : {}),
    ...(typeof config.allowLan === "boolean" ? { allowLan: config.allowLan } : {}),
  };

  const dialerProxyGroups = normalizeDialerProxyGroups(config.dialerProxyGroups);
  const proxyChains = opts.proxyChains ?? normalizeProxyChains(config.proxyChains);
  const proxyGroupOrder = normalizeProxyGroupOrder(config.proxyGroupOrder);
  const regexFiltered = resolveNodeNameFilter(opts.nodes, config.nodeNameFilter).effectiveNodes;
  const effectiveNodes = filterDisabledNodes(regexFiltered, normalizeNodeOrder(config.disabledNodes));
  const groupListeners = normalizeGroupListeners(config.groupListeners);
  const sanitizedNodes = stripImportedNodeControlFieldsFromList(effectiveNodes);
  const proxyGroupAdvanced = isRecord(config.proxyGroupAdvanced)
    ? Object.fromEntries(
        Object.entries(config.proxyGroupAdvanced)
          .map(([id, value]) => [id.trim(), normalizeProxyGroupAdvancedConfig(value)] as const)
          .filter(([id, advanced]) => id && Object.keys(advanced).length > 0),
      )
    : undefined;

  return {
    nodes: sanitizedNodes,
    ...(proxyProviders ? { proxyProviders } : {}),
    template,
    userConfig,
    ...(dialerProxyGroups.length > 0 ? { dialerProxyGroups } : {}),
    ...(proxyChains.length > 0 ? { proxyChains } : {}),
    ...(customProxyGroups.length > 0 ? { customProxyGroups } : {}),
    ...(customRuleSets.length > 0 ? { customRuleSets } : {}),
    ...(proxyGroupAdvanced && Object.keys(proxyGroupAdvanced).length > 0 ? { proxyGroupAdvanced } : {}),
    ...(Object.keys(builtinRuleEdits).length > 0 ? { builtinRuleEdits } : {}),
    ...(proxyGroupNameOverrides ? { proxyGroupNameOverrides } : {}),
    ...(proxyGroupOrder ? { proxyGroupOrder } : {}),
    ...(groupListeners.length > 0 ? { groupListeners } : {}),
  };
}