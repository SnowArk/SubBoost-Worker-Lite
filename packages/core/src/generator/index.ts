/**
 * Clash 配置生成器 - 浏览器端运行
 */

import yaml from "js-yaml";
import {
  buildDefaultBaseConfigPatch,
  buildDefaultUserConfig,
} from "@subboost/core/config/defaults";
import {
  generateProxyGroups,
  generateRules,
  generateRuleProviders,
  PROXY_GROUP_MODULES,
  isSubscriptionInfoNodeName,
} from "./proxy-groups";
import {
  applyDialerProxy,
  buildChainDialerGroups,
  generateChainExitGroups,
  generateDialerProxyGroups,
  stripDanglingDialerProxy,
  type ChainProxyGroupSpec,
} from "./chain";
import { DEFAULT_DNS_CONFIG, resolveRuleMode } from "./dns";
import { resolveProxyGroupModuleName } from "@subboost/core/proxy-group-name";
import type { ParsedNode } from "@subboost/core/types/node";
import type {
  BuiltinRuleEdits,
  ClashConfig,
  CustomProxyGroup,
  CustomRuleSet,
  GroupListenerBinding,
  ProxyChain,
  ProxyGroup,
  ProxyGroupAdvancedConfig,
  TemplateType,
  UserConfig,
} from "@subboost/core/types/config";
import type { DialerProxyGroup } from "@subboost/core/types/template-config";
import { collectDnsPolicyEntries, configToYaml } from "./yaml";
import { isMihomoSupportedProxyNode, normalizeMihomoVlessForGeneration } from "../mihomo/proxy-sanitizer";
import { getValidDialerRelayGroupNames } from "../subscription/dialer-relay-group-names";
import { activeProxyChains, resolveProxyChains, type ResolvedProxyChain } from "../subscription/chain-nodes";
import { chooseFallbackPolicyTarget, withBuiltinPolicyTargets } from "./policy-targets";
import { resolveGroupListenerEntries, type GroupListenerTargetResolution } from "./group-listeners";

export interface GenerateOptions {
  nodes: ParsedNode[];
  proxyProviders?: Record<string, unknown>;
  template?: TemplateType;
  userConfig?: Partial<UserConfig>;
  dialerProxyGroups?: DialerProxyGroup[];
  proxyChains?: ProxyChain[];
  customProxyGroups?: CustomProxyGroup[];
  customRuleSets?: CustomRuleSet[];
  proxyGroupAdvanced?: Record<string, ProxyGroupAdvancedConfig>;
  builtinRuleEdits?: BuiltinRuleEdits;
  proxyGroupNameOverrides?: Record<string, string>;
  proxyGroupOrder?: string[];
  groupListeners?: GroupListenerBinding[];
}

type BaseConfig = Record<string, unknown>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export class BaseConfigYamlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaseConfigYamlError";
  }
}

function formatYamlParseError(error: unknown): string {
  if (error && typeof error === "object") {
    const record = error as {
      reason?: unknown;
      message?: unknown;
      mark?: { line?: unknown; column?: unknown };
    };
    const reason = typeof record.reason === "string"
      ? record.reason
      : typeof record.message === "string"
        ? record.message
        : String(error);
    const line = typeof record.mark?.line === "number" ? record.mark.line + 1 : null;
    const column = typeof record.mark?.column === "number" ? record.mark.column + 1 : null;
    return line && column ? `${reason}（第 ${line} 行，第 ${column} 列）` : reason;
  }
  return String(error);
}

/**
 * 解析用户自定义的基础和DNS配置 YAML
 */
function parseBaseConfigYaml(configYaml: string): BaseConfig {
  try {
    const parsed = yaml.load(configYaml) as unknown;
    if (!isPlainObject(parsed)) {
      throw new BaseConfigYamlError("基础和 DNS 配置必须是 YAML 对象（顶层 key/value 映射），不能是字符串、数组、数字、布尔值或 null。");
    }
    return parsed as BaseConfig;
  } catch (error) {
    if (error instanceof BaseConfigYamlError) throw error;
    throw new BaseConfigYamlError(`基础和 DNS 配置 YAML 解析失败：${formatYamlParseError(error)}`);
  }
}

const GENERATED_CONFIG_SECTION_KEYS = new Set(["proxies", "proxy-groups", "rule-providers", "rules"]);

function assertNoGeneratedSectionsInBaseConfig(baseConfig: Record<string, unknown>) {
  const conflicts = [...GENERATED_CONFIG_SECTION_KEYS].filter((key) => baseConfig[key] !== undefined);
  if (conflicts.length === 0) return;
  throw new BaseConfigYamlError(
    `基础和 DNS 配置不能包含 ${conflicts.join(", ")}；这些段由 SubBoost 根据节点、代理组和规则生成。`
  );
}

function omitGeneratedSections(baseConfig: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(baseConfig).filter(
      ([key, value]) => value !== undefined && !GENERATED_CONFIG_SECTION_KEYS.has(key)
    )
  );
}

function normalizeBaseConfigPatch(baseConfig: Record<string, unknown>): Record<string, unknown> {
  const patch = omitGeneratedSections(baseConfig);
  const dnsPolicyEntries = collectDnsPolicyEntries(patch["nameserver-policy"]);
  if (dnsPolicyEntries.length === 0) return patch;

  const { ["nameserver-policy"]: _topLevelPolicy, ...withoutTopLevelPolicy } = patch;
  const dns = withoutTopLevelPolicy.dns;
  if (dns !== undefined && !isPlainObject(dns)) {
    throw new BaseConfigYamlError("基础和 DNS 配置中的 dns 必须是对象，才能合并顶层 nameserver-policy。");
  }
  if (isPlainObject(dns) && dns["nameserver-policy"] !== undefined) {
    return withoutTopLevelPolicy;
  }

  return {
    ...withoutTopLevelPolicy,
    dns: {
      ...(isPlainObject(dns) ? dns : {}),
      "nameserver-policy": Object.fromEntries(dnsPolicyEntries),
    },
  };
}

/**
 * Clash 要求 proxies.name 全局唯一，否则会报 duplicate name。
 * 多机场/多订阅源合并时经常出现同名节点，因此在生成前做一次“稳定重命名”。
 *
 * 规则：保留第一次出现的原名；从第二次起追加 " (2)/(3)..." 后缀。
 */
function ensureUniqueProxyNames(nodes: ParsedNode[]): ParsedNode[] {
  const used = new Set<string>();
  const counter = new Map<string, number>();

  return nodes.map((node) => {
    const baseRaw = typeof node?.name === "string" ? node.name : String((node as unknown as { name?: unknown })?.name ?? "");
    const base = baseRaw.trim() || "未命名节点";

    if (!used.has(base)) {
      used.add(base);
      counter.set(base, 1);
      return base === node.name ? node : ({ ...(node as unknown as Record<string, unknown>), name: base } as unknown as ParsedNode);
    }

    let i = counter.get(base) || 1;
    let candidate = `${base} (${i + 1})`;
    while (used.has(candidate)) {
      i += 1;
      candidate = `${base} (${i + 1})`;
    }

    counter.set(base, i + 1);
    used.add(candidate);
    return { ...(node as unknown as Record<string, unknown>), name: candidate } as unknown as ParsedNode;
  });
}

/**
 * 生成期已被占用的分组名：内置模块组、自定义组、旧中转组。
 *
 * 链的出口组/前置组撞上这些名字时整条链跳过（不静默改覆盖），
 * 预览与订阅生成必须用同一份集合，否则界面会显示"能生成"但实际被跳过。
 */
export function collectReservedGroupNames(options: {
  customProxyGroups?: CustomProxyGroup[];
  dialerProxyGroups?: DialerProxyGroup[];
  proxyGroupNameOverrides?: Record<string, string>;
}): Set<string> {
  const names = new Set<string>();
  for (const module of PROXY_GROUP_MODULES) {
    names.add(resolveProxyGroupModuleName(module, options.proxyGroupNameOverrides?.[module.id]));
  }
  for (const group of options.customProxyGroups ?? []) {
    const name = typeof group?.name === "string" ? group.name.trim() : "";
    if (name) names.add(name);
  }
  for (const group of options.dialerProxyGroups ?? []) {
    const name = typeof group?.name === "string" ? group.name.trim() : "";
    if (name) names.add(name);
  }
  return names;
}

/**
 * 生成完整的 Clash 配置
 *
 * `collect` 用来把生成期才确定的中间结果带出去（当前只有已解析的链）。预览页需要它，
 * 因为它必须与生成看同一批节点——自己用原始快照另解析一遍会在节点被过滤/改名时对不上。
 */
export function generateClashConfig(
  options: GenerateOptions,
  collect?: { chains?: ResolvedProxyChain[] }
): ClashConfig {
  const {
    nodes,
    proxyProviders,
    template = "standard",
    userConfig = {},
    dialerProxyGroups = [],
    proxyChains = [],
    customProxyGroups = [],
    customRuleSets = [],
    proxyGroupAdvanced = {},
    builtinRuleEdits,
    proxyGroupNameOverrides,
  } = options;
  
  // 合并用户配置
  const config: UserConfig = {
    ...buildDefaultUserConfig(template),
    ...userConfig,
  };
  // 模式必须在合并默认值之后单独解析：默认值会先补上 ruleMode，
  // 直接读 config.ruleMode 会让「只写了旧 dnsMode」的配置永远落在 generic 上。
  const ruleMode = resolveRuleMode(userConfig);
  const hasExplicitBaseConfigYaml = typeof userConfig.dnsYaml === "string";

  const resolvedProxyProviders =
    proxyProviders && typeof proxyProviders === "object" && Object.keys(proxyProviders).length > 0
      ? proxyProviders
      : undefined;
  const proxyProviderNames = resolvedProxyProviders
    ? Object.keys(resolvedProxyProviders).map((k) => k.trim()).filter(Boolean).sort((a, b) => a.localeCompare(b))
    : [];

  // 解析用户自定义的基础配置（提前解析：用于规范化补齐）
  const baseConfigYaml = (hasExplicitBaseConfigYaml ? userConfig.dnsYaml : config.dnsYaml) ?? "";
  const baseConfig = baseConfigYaml.trim() ? parseBaseConfigYaml(baseConfigYaml) : {};
  assertNoGeneratedSectionsInBaseConfig(baseConfig);
  const baseConfigRecord = baseConfig as unknown as Record<string, unknown>;
  const shouldUseDefaultBaseSections = !hasExplicitBaseConfigYaml;
  const baseConfigClientFingerprint =
    typeof baseConfigRecord["global-client-fingerprint"] === "string" && baseConfigRecord["global-client-fingerprint"].trim()
      ? String(baseConfigRecord["global-client-fingerprint"]).trim()
      : undefined;

  // 输出前做一次轻量标准化：避免 YAML 数字样式字段被下游（Clash）当成 number 解析
  // 特别是 Reality short-id（有些机场会给纯数字，如 7053 / 7250）
  const normalizedNodes = nodes.map((node) => {
    if (!node || typeof node !== "object") return node;
    const typed = node as unknown as Record<string, unknown>;
    const type = typeof typed.type === "string" ? typed.type : "";
    const hasClientFingerprint =
      typeof typed["client-fingerprint"] === "string" && Boolean(String(typed["client-fingerprint"]).trim());
    const supportsClientFingerprint = type === "vmess" || type === "vless" || type === "trojan" || type === "anytls";
    const shouldApplyBaseFingerprint =
      Boolean(baseConfigClientFingerprint) &&
      supportsClientFingerprint &&
      !hasClientFingerprint &&
      (type === "trojan" ||
        type === "anytls" ||
        (typeof typed.tls === "boolean" && typed.tls) ||
        (type === "vless" && Boolean(typed["reality-opts"])));
    const nextBase = shouldApplyBaseFingerprint
      ? { ...typed, "client-fingerprint": baseConfigClientFingerprint }
      : typed;

    if (type !== "vless") return nextBase as unknown as ParsedNode;
    return normalizeMihomoVlessForGeneration(nextBase) as unknown as ParsedNode;
  });

  // Mihomo 不支持的协议不能进入最终 YAML，否则一个无效节点会拖垮整份订阅。
  const supportedNodes = normalizedNodes.filter(isMihomoSupportedProxyNode);

  // 确保 proxies.name 全局唯一（否则 Clash 校验会失败）
  const uniqueNodes = ensureUniqueProxyNames(supportedNodes);

  // 中转代理组依赖节点名称；订阅更新/重命名后可能出现“引用了不存在的节点”。
  // 在生成阶段做一次清理，避免输出到 Clash 后出现无效 proxies 引用。
  const sanitizeDialerProxyGroups = (
    groups: DialerProxyGroup[],
    availableNodeNames: Set<string>,
    availableGroupNames: Set<string>
  ): DialerProxyGroup[] => {
    const builtinRelays = new Set<string>(["DIRECT"]);
    const normalizeList = (list: string[]) => {
      const out: string[] = [];
      const seen = new Set<string>();
      for (const raw of list) {
        const name = typeof raw === "string" ? raw.trim() : "";
        if (!name) continue;
        if (seen.has(name)) continue;
        seen.add(name);
        out.push(name);
      }
      return out;
    };

    return groups.map((g) => {
      const relayNodes = normalizeList(g.relayNodes).filter(
        (n) => builtinRelays.has(n) || availableNodeNames.has(n) || availableGroupNames.has(n)
      );
      const targetNodes = normalizeList(g.targetNodes).filter((n) => availableNodeNames.has(n));

      // 若中转节点为空，则该组无法工作：同时清空目标节点，避免 dialer-proxy 指向一个不存在的组。
      if (relayNodes.length === 0) {
        return { ...g, relayNodes: [], targetNodes: [] };
      }

      return { ...g, relayNodes, targetNodes };
    });
  };

  const nodeNameSet = new Set(uniqueNodes.map((n) => n.name));
  const activeCustomProxyGroups = customProxyGroups.filter((g) => g && g.enabled !== false);
  const validRelayGroupNames = getValidDialerRelayGroupNames({
    customProxyGroups,
    enabledGroups: config.enabledGroups,
    proxyGroupNameOverrides,
  });
  const enabledDialerProxyGroups = dialerProxyGroups.filter((g) => g && g.enabled !== false);
  const sanitizedDialerProxyGroups = enabledDialerProxyGroups.length > 0
    ? sanitizeDialerProxyGroups(
        enabledDialerProxyGroups,
        nodeNameSet,
        validRelayGroupNames
      )
    : [];

  // === 链式代理（严格两跳）===
  // 组名先占位：出口组/前置组撞上既有分组时这条链跳过，不静默覆盖
  const reservedGroupNames = collectReservedGroupNames({
    customProxyGroups,
    dialerProxyGroups,
    proxyGroupNameOverrides,
  });
  const resolvedChains = resolveProxyChains({ chains: proxyChains, nodes: uniqueNodes, reservedGroupNames });
  const chainSpecs: ChainProxyGroupSpec[] = activeProxyChains(resolvedChains).map((chain) => ({
    id: chain.id,
    exitGroupName: chain.exitGroupName,
    relayGroupName: chain.relayGroupName,
    landingNodes: chain.landingNodes,
    relayNodes: chain.relayNodes,
    exitGroupType: chain.exitGroupType,
    relayGroupType: chain.relayGroupType,
    ...(chain.testUrl ? { testUrl: chain.testUrl } : {}),
  }));
  if (collect) collect.chains = resolvedChains;
  const chainDialerGroups = buildChainDialerGroups(chainSpecs);
  // 链优先：同一节点既被旧中转组引用、又被链当作落地时，以链为准
  const dialerGroupsForNodes = [...chainDialerGroups, ...sanitizedDialerProxyGroups];

  // 应用 dialer-proxy 到目标节点（基于最终输出的唯一节点名）
  const allNodes = dialerGroupsForNodes.length > 0
    ? applyDialerProxy(uniqueNodes, dialerGroupsForNodes)
    : uniqueNodes;
  // 第一道闸：先按「本可以生成」的名字集合摘掉明显无效的引用（节点已被过滤/改名）
  const intendedDialerProxyNames = new Set<string>([
    "DIRECT",
    ...nodeNameSet,
    ...proxyProviderNames,
    ...validRelayGroupNames,
    ...sanitizedDialerProxyGroups.map((g) => g.name.trim()).filter(Boolean),
    ...chainDialerGroups.map((g) => g.name.trim()).filter(Boolean),
    ...chainSpecs.map((spec) => spec.exitGroupName),
  ]);
  const outputNodes = stripDanglingDialerProxy(allNodes, intendedDialerProxyNames);

  // 为部分节点生成 listeners（mixed inbound → 固定走指定 proxy）
  const listeners = (() => {
    const ports = config.listenerPorts;
    if (!ports || typeof ports !== "object") return undefined;

    const usedPorts = new Set<number>();
    const out: Array<{ name: string; type: string; port: number; proxy: string }> = [];
    let i = 0;
    for (const node of outputNodes) {
      const port = (ports as Record<string, unknown>)[node.name];
      if (typeof port !== "number" || !Number.isInteger(port)) continue;
      if (port < 1 || port > 65535) continue;
      if (usedPorts.has(port)) continue;
      usedPorts.add(port);
      out.push({ name: `mixed${i++}`, type: "mixed", port, proxy: node.name });
    }
    return out.length > 0 ? out : undefined;
  })();

  // 生成中转代理组
  const dialerGroups = generateDialerProxyGroups(
    sanitizedDialerProxyGroups,
    config.testUrl,
    config.testInterval,
    proxyProviderNames
  ) as unknown as ProxyGroup[];

  // 出口组与它自己的前置组成对出现，顺序跟着链的数组顺序
  const chainExitGroups = generateChainExitGroups(chainSpecs, config.testUrl, config.testInterval);
  const chainRelayGroups = generateDialerProxyGroups(
    chainDialerGroups,
    config.testUrl,
    config.testInterval,
    proxyProviderNames
  ) as unknown as ProxyGroup[];
  const chainRelayGroupByName = new Map(chainRelayGroups.map((group) => [group.name, group]));
  const chainOutputGroups = chainSpecs
    .flatMap((spec) => [
      chainExitGroups.find((group) => group.name === spec.exitGroupName),
      chainRelayGroupByName.get(spec.relayGroupName),
    ])
    .filter((group): group is ProxyGroup => Boolean(group));

    // 生成选项
  const generateOpts = {
    nodes: outputNodes,
    proxyProviderNames,
    enabledModules: config.enabledGroups,
    ruleProviderBaseUrl: config.ruleProviderBaseUrl,
    testUrl: config.testUrl,
    testInterval: config.testInterval,
    customProxyGroups,
    customRuleSets,
    customRules: config.customRules,
    proxyGroupAdvanced,
    cnIpNoResolve: config.cnIpNoResolve,
    experimentalCnUseCnRuleSet: config.experimentalCnUseCnRuleSet,
    chainGroups: chainSpecs.map((spec) => ({ id: spec.id, name: spec.exitGroupName })),
    chainMemberPlan: {
      exitGroups: chainSpecs.map((spec) => ({
        id: spec.id,
        name: spec.exitGroupName,
        landingNodes: spec.landingNodes,
      })),
    },
    builtinRuleEdits,
    proxyGroupNameOverrides,
  };

  const defaultBaseConfigPatch = buildDefaultBaseConfigPatch({
    mixedPort: config.mixedPort,
    allowLan: config.allowLan,
    dnsMode: ruleMode,
  }) as Record<string, unknown>;

  const baseTopLevelPatch = shouldUseDefaultBaseSections
    ? defaultBaseConfigPatch
    : normalizeBaseConfigPatch(baseConfigRecord);

  const proxyGroups = (() => {
    const allGroups = generateProxyGroups(generateOpts);

    const mergedGroups = (() => {
      const insertGroups = [...chainOutputGroups, ...dialerGroups];
      if (insertGroups.length === 0) return allGroups;

      // 插在「节点选择 / 默认分流」之后：出口组按链的顺序排在旧中转组之前
      const moduleNameOf = (id: string) => {
        const mod = PROXY_GROUP_MODULES.find((m) => m.id === id);
        return mod ? resolveProxyGroupModuleName(mod, proxyGroupNameOverrides?.[id]) : "";
      };
      const selectIndex = allGroups.findIndex((g) => g.name === moduleNameOf("select"));
      const autoIndex = allGroups.findIndex((g) => g.name === moduleNameOf("auto"));
      const insertAfter = Math.max(selectIndex, autoIndex);

      if (insertAfter >= 0) {
        const before = allGroups.slice(0, insertAfter + 1);
        const after = allGroups.slice(insertAfter + 1);
        return [...before, ...insertGroups, ...after];
      }

      // 如果找不到，就放在最前面
      return [...insertGroups, ...allGroups];
    })();

    const orderKeys = Array.isArray(options.proxyGroupOrder)
      ? options.proxyGroupOrder
          .filter((k) => typeof k === "string")
          .map((k) => k.trim())
          .filter(Boolean)
      : [];

    if (orderKeys.length === 0) {
      return mergedGroups;
    }

    const moduleNameToKey = new Map<string, string>();
    for (const mod of PROXY_GROUP_MODULES) {
      const resolvedName = resolveProxyGroupModuleName(mod, proxyGroupNameOverrides?.[mod.id]);
      moduleNameToKey.set(resolvedName, `module:${mod.id}`);
    }

    const customNameToKey = new Map<string, string>();
    for (const g of activeCustomProxyGroups) {
      const name = typeof g.name === "string" ? g.name.trim() : "";
      if (!name) continue;
      customNameToKey.set(name, `custom:${g.id}`);
    }

    const dialerNameToKey = new Map<string, string>();
    for (const g of sanitizedDialerProxyGroups) {
      const name = typeof g.name === "string" ? g.name.trim() : "";
      if (!name) continue;
      dialerNameToKey.set(name, `dialer:${g.id}`);
    }

    const chainNameToKey = new Map<string, string>();
    for (const spec of chainSpecs) {
      chainNameToKey.set(spec.exitGroupName, `chain:${spec.id}`);
      chainNameToKey.set(spec.relayGroupName, `chain:${spec.id}:relay`);
    }

    const getKeyByName = (name: string) => {
      return (
        dialerNameToKey.get(name) ||
        chainNameToKey.get(name) ||
        customNameToKey.get(name) ||
        moduleNameToKey.get(name) ||
        `name:${name}`
      );
    };

    const byKey = new Map<string, ProxyGroup>();
    const defaultKeys: string[] = [];
    for (const g of mergedGroups) {
      const key = getKeyByName(g.name);
      defaultKeys.push(key);
      byKey.set(key, g);
    }

    const nextKeys: string[] = [];
    const used = new Set<string>();
    for (const key of orderKeys) {
      if (used.has(key)) continue;
      const group = byKey.get(key);
      if (!group) continue;
      used.add(key);
      nextKeys.push(key);
    }
    for (const key of defaultKeys) {
      if (used.has(key)) continue;
      used.add(key);
      nextKeys.push(key);
    }

    return nextKeys.map((key) => byKey.get(key)).filter(Boolean) as ProxyGroup[];
  })();

  // 第二道闸：分组到这里才定型（可能被过滤、重名覆盖、按 proxyGroupOrder 重排），
  // 以最终真正写进配置的 proxies / proxy-groups 名字为准再校一次，确保不会把
  // mihomo 会拒绝的悬空 dialer-proxy 写进 YAML。
  const finalOutputNodes = stripDanglingDialerProxy(
    outputNodes,
    withBuiltinPolicyTargets([
      ...outputNodes.map((node) => node.name),
      ...proxyGroups.map((group) => group.name),
      ...proxyProviderNames,
    ])
  );

  const availablePolicyTargets = withBuiltinPolicyTargets([
    ...proxyGroups.map((group) => group.name),
    ...finalOutputNodes.filter((node) => !isSubscriptionInfoNodeName(node.name)).map((node) => node.name),
  ]);
  // 兜底出口与 MATCH 保持一致：「漏网之鱼」，其次才是「节点选择」/ 第一个分组 / 第一个节点 / DIRECT
  const finalModule = PROXY_GROUP_MODULES.find((module) => module.id === "final");
  const finalGroupName = finalModule
    ? resolveProxyGroupModuleName(finalModule, proxyGroupNameOverrides?.final)
    : "";
  const selectModule = PROXY_GROUP_MODULES.find((module) => module.id === "select");
  const selectGroupName = selectModule
    ? resolveProxyGroupModuleName(selectModule, proxyGroupNameOverrides?.select)
    : "";
  const fallbackPolicyTarget = chooseFallbackPolicyTarget(
    [
      finalGroupName,
      selectGroupName,
      proxyGroups[0]?.name,
      finalOutputNodes.find((node) => !isSubscriptionInfoNodeName(node.name))?.name,
      "DIRECT",
    ],
    availablePolicyTargets
  );
  const resolvedListeners = (() => {
    const baseListeners = baseTopLevelPatch.listeners;
    if (baseListeners !== undefined && !Array.isArray(baseListeners)) {
      throw new BaseConfigYamlError("基础和 DNS 配置中的 listeners 必须是数组，才能与节点监听端口合并。");
    }
    const baseListenerArray = Array.isArray(baseListeners) ? (baseListeners as Array<Record<string, unknown>>) : [];

    // 分组监听：按稳定 ID 解析目标策略组（module/custom/dialer），改名后依然有效
    const groupListenerEntries = (() => {
      const bindings = Array.isArray(options.groupListeners) ? options.groupListeners : [];
      if (bindings.length === 0) return [];

      const finalGroupNames = new Set(proxyGroups.map((g) => g.name));
      const resolveTarget = (binding: GroupListenerBinding): GroupListenerTargetResolution => {
        const target = binding?.target;
        if (!target || typeof target !== "object" || typeof target.id !== "string") {
          return { exists: false, active: false };
        }
        if (target.kind === "module") {
          const mod = PROXY_GROUP_MODULES.find((m) => m.id === target.id);
          if (!mod) return { exists: false, active: false };
          const name = resolveProxyGroupModuleName(mod, proxyGroupNameOverrides?.[mod.id]);
          return { exists: true, active: finalGroupNames.has(name), name };
        }
        if (target.kind === "custom") {
          const group = customProxyGroups.find((g) => g && g.id === target.id);
          if (!group) return { exists: false, active: false };
          const name = typeof group.name === "string" ? group.name.trim() : "";
          return { exists: true, active: group.enabled !== false && finalGroupNames.has(name), name };
        }
        if (target.kind === "dialer") {
          const group = dialerProxyGroups.find((g) => g && g.id === target.id);
          if (!group) return { exists: false, active: false };
          const name = typeof group.name === "string" ? group.name.trim() : "";
          return { exists: true, active: group.enabled !== false && finalGroupNames.has(name), name };
        }
        return { exists: false, active: false };
      };

      // 最终生效的 mixed-port：基础 YAML patch 里的值即最终写入配置的值
      const patchMixedPort = baseTopLevelPatch["mixed-port"];
      const effectiveMixedPort = typeof patchMixedPort === "number" ? patchMixedPort : undefined;

      const collectPorts = (list: Array<Record<string, unknown>> | undefined) =>
        (list ?? [])
          .map((l) => (l && typeof l === "object" ? l.port : undefined))
          .filter((p): p is number => typeof p === "number");
      const collectNames = (list: Array<Record<string, unknown>> | undefined) =>
        (list ?? [])
          .map((l) => (l && typeof l === "object" && typeof l.name === "string" ? l.name : ""))
          .filter(Boolean);

      return resolveGroupListenerEntries({
        bindings,
        resolveTarget,
        effectiveMixedPort,
        nodeListenerPorts: listeners ? listeners.map((l) => l.port) : [],
        baseListenerPorts: collectPorts(baseListenerArray),
        usedNames: new Set([
          ...(listeners ? listeners.map((l) => l.name) : []),
          ...collectNames(baseListenerArray),
        ]),
      });
    })();

    const generatedListeners = [
      ...(listeners ?? []),
      ...groupListenerEntries,
    ];

    if (generatedListeners.length === 0) return baseListeners;
    if (baseListeners === undefined) return generatedListeners;
    return [...baseListenerArray, ...generatedListeners];
  })();

  const mergedProxyProviders = (() => {
    const baseProxyProviders = baseTopLevelPatch["proxy-providers"];
    if (!resolvedProxyProviders) return baseProxyProviders;
    if (baseProxyProviders === undefined) return resolvedProxyProviders;
    if (isPlainObject(baseProxyProviders)) return { ...baseProxyProviders, ...resolvedProxyProviders };
    throw new BaseConfigYamlError("基础和 DNS 配置中的 proxy-providers 必须是对象，才能与 URL 源 proxy-providers 合并。");
  })();

  // 生成配置
  const clashConfig: Record<string, unknown> = {
    // 基础配置 patch：显式 YAML 按用户输入透传；未传入 YAML 时补默认基础段。
    ...baseTopLevelPatch,

    ...(resolvedListeners !== undefined ? { listeners: resolvedListeners } : {}),
    
    // 代理节点
    proxies: finalOutputNodes,

    ...(mergedProxyProviders !== undefined ? { "proxy-providers": mergedProxyProviders } : {}),
    
    // 代理组（按顺序：节点选择→默认分流→中转组→广告→服务→直连→非中国→漏网之鱼）
    "proxy-groups": proxyGroups,
    
    // 规则提供者（包含自定义分流组的规则）：只在 Clash 专用模式输出
    "rule-providers": {
      ...generateRuleProviders({
        ...generateOpts,
        availablePolicyTargets,
        ruleMode,
      }),
    },
    
    // 规则（包含自定义分流组的规则）
    rules: generateRules({
      ...generateOpts,
      customRules: config.customRules,
      manualDomains: config.manualDomains,
      manualProcessRules: config.manualProcessRules,
      ruleOrder: config.ruleOrder,
      ruleMode,
      availablePolicyTargets,
      fallbackPolicyTarget,
    }),
  };

  return clashConfig as unknown as ClashConfig;
}

/**
 * 生成配置并返回 YAML 字符串
 */
export function generateClashYaml(options: GenerateOptions): string {
  const config = generateClashConfig(options);
  return configToYaml(config);
}

export {
  PROXY_GROUP_MODULES,
  DEFAULT_DNS_CONFIG,
  generateProxyGroups,
  generateRules,
  generateRuleProviders,
  generateDialerProxyGroups,
  applyDialerProxy,
  stripDanglingDialerProxy,
  configToYaml,
};
