/**
 * 分流代理组生成器
 * 合并代理组和分流规则为统一的"分流代理组"概念
 */

import type { ParsedNode } from "@subboost/core/types/node";
import { DEFAULT_LOAD_BALANCE_STRATEGY } from "@subboost/core/types/config";
import type {
  BuiltinRuleEdits,
  CustomProxyGroup,
  CustomRule,
  CustomRuleSet,
  LoadBalanceStrategy,
  ProxyGroup,
  ProxyGroupAdvancedConfig,
  ProxyGroupGroupType,
  ProxyGroupRuleTarget,
  RuleMode,
  RuleProvider,
} from "@subboost/core/types/config";
import { resolveProxyGroupMembers } from "@subboost/core/proxy-group-advanced";
import { isSubscriptionInfoNodeName } from "@subboost/core/subscription/info-node-name";
import type { ChainGroupRef } from "@subboost/core/proxy-group-targets";
import { resolveProxyGroupTargetName } from "@subboost/core/proxy-group-targets";

import { BUILTIN_RULE_KEYS, PROXY_GROUP_MODULES, type ProxyGroupModule, type ProxyGroupRule } from "./proxy-group-modules";
import {
  EXPERIMENTAL_CN_RULE,
  buildModuleNameMap,
  generateRules,
  resolveModuleName,
  resolveModuleNameFromModule,
} from "./rules";
import { createRuleTargetActivation } from "./rule-target-activation";
import { buildRuleSetUrlFromPath } from "@subboost/core/rules/rule-model";
import { buildTypedProxyGroup } from "./proxy-group-type";

export { BUILTIN_RULE_KEYS, PROXY_GROUP_MODULES };
export type { ProxyGroupModule, ProxyGroupRule };
export { generateRules };

/**
 * 分类信息
 */
export const CATEGORY_INFO: Record<string, { name: string; order: number }> = {
  core: { name: "核心组", order: 0 },
  service: { name: "常用服务", order: 1 },
  social: { name: "社交通讯", order: 2 },
  media: { name: "流媒体", order: 3 },
  game: { name: "游戏平台", order: 4 },
  tech: { name: "技术服务", order: 5 },
  finance: { name: "金融服务", order: 6 },
  other: { name: "其他", order: 7 },
  custom: { name: "自定义分组", order: 8 },
};

export interface ProxyGroupGenerateOptions {
  nodes: ParsedNode[];
  proxyProviderNames?: string[];
  enabledModules: string[];
  ruleProviderBaseUrl: string;
  /** 规则集下载经过的策略组，缺省直连 */
  ruleProviderProxy?: ProxyGroupRuleTarget;
  /** url-test 分组只在被使用时才测速，默认关闭 */
  urlTestLazy?: boolean;
  urlTestTolerance?: number;
  testUrl: string;
  testInterval: number;
  customProxyGroups?: CustomProxyGroup[];
  customRuleSets?: CustomRuleSet[];
  customRules?: CustomRule[];
  proxyGroupAdvanced?: Record<string, ProxyGroupAdvancedConfig>;
  builtinRuleEdits?: BuiltinRuleEdits;
  cnIpNoResolve?: boolean;
  experimentalCnUseCnRuleSet?: boolean;
  proxyGroupNameOverrides?: Record<string, string>;
  ruleOrder?: string[];
  availablePolicyTargets?: string[];
  /** 链式代理：出口组名与其落地节点（成员收敛用） */
  chainMemberPlan?: ChainMemberPlan;
  /** 启用的链：成员引用时把 chain:<id> 认成出口组名 */
  chainGroups?: ChainGroupRef[];
  /** 生成模式：通用模式不输出 rule-providers */
  ruleMode?: RuleMode;
}

/** @deprecated Use `ProxyGroupGenerateOptions`; retained for 2.x source compatibility. */
export type GenerateOptions = ProxyGroupGenerateOptions;

/** 链式代理的成员收敛计划：落地节点退出各组的成员列表，出口组顶替它的坑位 */
export type ChainMemberPlan = {
  exitGroups: Array<{ id: string; name: string; landingNodes: string[] }>;
};

export { isSubscriptionInfoNodeName };

function getEnabledCustomProxyGroups(customProxyGroups: CustomProxyGroup[]): CustomProxyGroup[] {
  return customProxyGroups.filter((group) => group && group.enabled !== false);
}

function usesFilteredNodeMembers(group: CustomProxyGroup): boolean {
  return group.memberSource === "filtered-nodes";
}

function isIncludedInGroupMembers(group: CustomProxyGroup): boolean {
  return group.includeInGroupMembers === true;
}

/**
 * 代理组显示顺序（在 Clash 客户端中的排列顺序）
 */
const PROXY_GROUP_ORDER: string[] = [
  "select", "auto",
  "ad",
  "ai", "gemini", "youtube", "google", "microsoft", "apple",
  "telegram", "twitter", "meta", "discord", "social-other",
  "netflix", "disney", "streaming-west", "streaming-asia",
  "steam", "gaming-pc", "gaming-console",
  "github", "cloud", "dev-tools", "storage",
  "payment", "crypto",
  "google-scholar", "education", "news", "shopping", "adult",
  "private", "cn",
  "global", "final",
];

/**
 * 生成代理组配置
 */
export function generateProxyGroups(options: ProxyGroupGenerateOptions): ProxyGroup[] {
  const {
    nodes,
    proxyProviderNames = [],
    enabledModules,
    testUrl,
    testInterval,
    customProxyGroups = [],
    proxyGroupAdvanced = {},
    proxyGroupNameOverrides,
  } = options;
  const activeCustomProxyGroups = getEnabledCustomProxyGroups(customProxyGroups);
  const providerUse = proxyProviderNames.length > 0 ? { use: proxyProviderNames } : {};
  const nodeNames = nodes.map((n) => n.name);
  // 业务组/测速组过滤掉信息节点，仅在 🚀 节点选择中保留显示
  const filteredNodeNames = nodeNames.filter((n) => !isSubscriptionInfoNodeName(n));

  const chainMemberPlan = options.chainMemberPlan ?? { exitGroups: [] };
  const chainLandingToExit = new Map<string, string>();
  for (const group of chainMemberPlan.exitGroups) {
    for (const nodeName of group.landingNodes) {
      if (!chainLandingToExit.has(nodeName)) chainLandingToExit.set(nodeName, group.name);
    }
  }
  const chainAwareNames = (names: string[]): string[] => {
    if (chainLandingToExit.size === 0) return names;
    const out: string[] = [];
    const seen = new Set<string>();
    for (const name of names) {
      const next = chainLandingToExit.get(name) ?? name;
      if (seen.has(next)) continue;
      seen.add(next);
      out.push(next);
    }
    return out;
  };
  const memberNames = chainAwareNames(filteredNodeNames);
  const allMemberNames = chainAwareNames(nodeNames);

  const groups: ProxyGroup[] = [];
  const processedModules = new Set<string>();
  const leadingCustomProxyGroups = activeCustomProxyGroups.filter(usesFilteredNodeMembers);
  const inlineCustomProxyGroups = activeCustomProxyGroups.filter((group) => !usesFilteredNodeMembers(group));

  const enabledSet = new Set(enabledModules);
  const enabledModuleTarget = (moduleId: string) =>
    enabledSet.has(moduleId) ? resolveModuleName(moduleId, proxyGroupNameOverrides) : null;

  const moduleNames = Object.fromEntries(
    PROXY_GROUP_MODULES.map((module) => [
      module.id,
      resolveModuleNameFromModule(module, proxyGroupNameOverrides),
    ])
  );
  const customGroupNames = activeCustomProxyGroups
    .filter(isIncludedInGroupMembers)
    .map((group) => (typeof group.name === "string" ? group.name.trim() : ""))
    .filter(Boolean);
  const policyTargets = (...targets: unknown[]) => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const target of targets) {
      if (typeof target !== "string" || !target || seen.has(target)) continue;
      seen.add(target);
      out.push(target);
    }
    return out;
  };
  const fallbackTargets = (...targets: unknown[]) => policyTargets(...targets, "DIRECT", "REJECT");
  const selectTarget = enabledModuleTarget("select");
  const autoTarget = enabledModuleTarget("auto");
  const moduleBaseProxies = selectTarget
    ? fallbackTargets(
        selectTarget,
        autoTarget,
        "DIRECT",
        "REJECT",
        ...customGroupNames,
        ...memberNames
      )
    : fallbackTargets(
        autoTarget,
        ...customGroupNames,
        ...memberNames,
        "DIRECT",
        "REJECT"
      );
  const customBaseProxies = fallbackTargets("DIRECT", "REJECT", ...memberNames);
  const availableMemberProxyNames = fallbackTargets(
    "DIRECT",
    "REJECT",
    autoTarget,
    selectTarget,
    ...memberNames,
    ...PROXY_GROUP_MODULES.filter((module) => enabledSet.has(module.id)).map((module) => moduleNames[module.id]),
    ...customGroupNames,
  );

  const resolveGroupProxyNames = (
    defaultProxyNames: string[],
    advanced: ProxyGroupAdvancedConfig | undefined,
    self: { kind: "module" | "custom"; id: string; name: string }
  ) =>
    resolveProxyGroupMembers({
      defaultProxyNames,
      availableProxyNames: availableMemberProxyNames,
      nodes,
      moduleNames,
      customProxyGroups: activeCustomProxyGroups,
      chainGroups: options.chainGroups ?? [],
      advanced,
      self,
    }).proxyNames;

  const createGeneratedProxyGroup = (
    name: string,
    groupType: ProxyGroupGroupType,
    proxies: string[],
    groupOptions: {
      strategy?: LoadBalanceStrategy;
      extraFields?: Record<string, unknown>;
      groupTestUrl?: string;
    } = {}
  ): ProxyGroup =>
    buildTypedProxyGroup({
      name,
      groupType,
      proxies,
      testUrl: groupOptions.groupTestUrl || testUrl,
      testInterval,
      strategy: groupOptions.strategy,
      extraFields: groupOptions.extraFields ?? providerUse,
      urlTestLazy: options.urlTestLazy === true,
      urlTestTolerance: options.urlTestTolerance,
    });

  const generateGroup = (module: ProxyGroupModule) => {
    const moduleName = resolveModuleNameFromModule(module, proxyGroupNameOverrides);
    const advanced = proxyGroupAdvanced[module.id];
    const groupType: ProxyGroupGroupType = advanced?.groupType ?? module.groupType;
    switch (groupType) {
      case "select":
        if (module.id === "select") {
          const defaultProxies = fallbackTargets(
            autoTarget,
            "DIRECT",
            "REJECT",
            ...allMemberNames
          );
          groups.push({
            name: moduleName,
            type: "select",
            proxies: resolveGroupProxyNames(defaultProxies, advanced, {
              kind: "module",
              id: module.id,
              name: moduleName,
            }),
            ...providerUse,
          });
        } else {
          const defaultProxies = moduleBaseProxies.filter((target) => target !== moduleName);
          groups.push({
            name: moduleName,
            type: "select",
            proxies: resolveGroupProxyNames(defaultProxies, advanced, {
              kind: "module",
              id: module.id,
              name: moduleName,
            }),
            ...providerUse,
          });
        }
        break;

      case "url-test":
        groups.push(
          createGeneratedProxyGroup(
            moduleName,
            groupType,
            resolveGroupProxyNames(memberNames, advanced, {
              kind: "module",
              id: module.id,
              name: moduleName,
            }),
            { groupTestUrl: advanced?.testUrl }
          )
        );
        break;

      case "fallback":
        groups.push(
          createGeneratedProxyGroup(
            moduleName,
            groupType,
            resolveGroupProxyNames(memberNames, advanced, {
              kind: "module",
              id: module.id,
              name: moduleName,
            }),
            { groupTestUrl: advanced?.testUrl }
          )
        );
        break;

      case "load-balance":
        groups.push(
          createGeneratedProxyGroup(
            moduleName,
            groupType,
            resolveGroupProxyNames(memberNames, advanced, {
              kind: "module",
              id: module.id,
              name: moduleName,
            }),
            {
              strategy: advanced?.strategy ?? DEFAULT_LOAD_BALANCE_STRATEGY,
              groupTestUrl: advanced?.testUrl,
            }
          )
        );
        break;

      case "reject-first": {
        const defaultProxies = fallbackTargets("REJECT", "DIRECT", selectTarget).filter((target) => target !== moduleName);
        groups.push({
          name: moduleName,
          type: "select",
          proxies: resolveGroupProxyNames(defaultProxies, advanced, {
            kind: "module",
            id: module.id,
            name: moduleName,
          }),
          ...providerUse,
        });
        break;
      }

      case "direct-first": {
        const defaultProxies = fallbackTargets(
          "DIRECT",
          "REJECT",
          ...customGroupNames,
          selectTarget,
          autoTarget,
          ...memberNames
        ).filter((target) => target !== moduleName);
        groups.push({
          name: moduleName,
          type: "select",
          proxies: resolveGroupProxyNames(defaultProxies, advanced, {
            kind: "module",
            id: module.id,
            name: moduleName,
          }),
          ...providerUse,
        });
        break;
      }
    }
  };

  const createCustomProxyGroup = (customGroup: CustomProxyGroup): ProxyGroup => {
    const resolveCustom = (defaultProxyNames: string[]) =>
      resolveGroupProxyNames(defaultProxyNames, customGroup.advanced, {
        kind: "custom",
        id: customGroup.id,
        name: customGroup.name,
      });

    if (usesFilteredNodeMembers(customGroup)) {
      if (customGroup.groupType === "url-test" || customGroup.groupType === "fallback") {
        return createGeneratedProxyGroup(
          customGroup.name,
          customGroup.groupType,
          resolveCustom(memberNames),
          { extraFields: {}, groupTestUrl: customGroup.advanced?.testUrl }
        );
      }
      if (customGroup.groupType === "load-balance") {
        return createGeneratedProxyGroup(
          customGroup.name,
          customGroup.groupType,
          resolveCustom(memberNames),
          {
            strategy: customGroup.strategy ?? DEFAULT_LOAD_BALANCE_STRATEGY,
            extraFields: {},
            groupTestUrl: customGroup.advanced?.testUrl,
          }
        );
      }
      return {
        name: customGroup.name,
        type: "select",
        proxies:
          customGroup.groupType === "reject-first"
            ? resolveCustom(["REJECT", "DIRECT", ...memberNames])
            : resolveCustom(["DIRECT", "REJECT", ...memberNames]),
      };
    }
    if (customGroup.groupType === "url-test") {
      return createGeneratedProxyGroup(
        customGroup.name,
        customGroup.groupType,
        resolveCustom(memberNames),
        { groupTestUrl: customGroup.advanced?.testUrl }
      );
    }
    if (customGroup.groupType === "fallback") {
      return createGeneratedProxyGroup(
        customGroup.name,
        customGroup.groupType,
        resolveCustom(memberNames),
        { groupTestUrl: customGroup.advanced?.testUrl }
      );
    }
    if (customGroup.groupType === "load-balance") {
      return createGeneratedProxyGroup(
        customGroup.name,
        customGroup.groupType,
        resolveCustom(memberNames),
        {
          strategy: customGroup.strategy ?? DEFAULT_LOAD_BALANCE_STRATEGY,
          groupTestUrl: customGroup.advanced?.testUrl,
        }
      );
    }
    if (customGroup.groupType === "direct-first") {
      return {
        name: customGroup.name,
        type: "select",
        proxies: resolveCustom(
          fallbackTargets("DIRECT", "REJECT", ...memberNames).filter((target) => target !== customGroup.name)
        ),
        ...providerUse,
      };
    }
    if (customGroup.groupType === "reject-first") {
      return {
        name: customGroup.name,
        type: "select",
        proxies: resolveCustom(
          fallbackTargets("REJECT", "DIRECT", ...memberNames).filter((target) => target !== customGroup.name)
        ),
        ...providerUse,
      };
    }
    return {
      name: customGroup.name,
      type: "select",
      proxies: resolveCustom(customBaseProxies.filter((target) => target !== customGroup.name)),
      ...providerUse,
    };
  };

  for (const customGroup of leadingCustomProxyGroups) {
    groups.push(createCustomProxyGroup(customGroup));
  }

  let insertedCustom = false;
  for (const moduleId of PROXY_GROUP_ORDER) {
    if (!insertedCustom && moduleId === "ai" && inlineCustomProxyGroups.length > 0) {
      insertedCustom = true;
      for (const customGroup of inlineCustomProxyGroups) {
        groups.push(createCustomProxyGroup(customGroup));
      }
    }

    if (!enabledSet.has(moduleId)) continue;

    const proxyModule = PROXY_GROUP_MODULES.find((m) => m.id === moduleId);
    if (!proxyModule) continue;

    processedModules.add(moduleId);
    generateGroup(proxyModule);
  }

  for (const proxyModule of PROXY_GROUP_MODULES) {
    if (!enabledSet.has(proxyModule.id)) continue;
    if (processedModules.has(proxyModule.id)) continue;

    generateGroup(proxyModule);
  }

  if (!insertedCustom && inlineCustomProxyGroups.length > 0) {
    for (const customGroup of inlineCustomProxyGroups) {
      groups.push(createCustomProxyGroup(customGroup));
    }
  }

  return groups;
}

/**
 * 生成规则提供者配置（仅 Clash 专用模式输出）
 */
export function generateRuleProviders(options: ProxyGroupGenerateOptions): Record<string, RuleProvider> {
  const {
    enabledModules,
    ruleProviderBaseUrl,
    customRuleSets = [],
    ruleMode = "clash-meta",
  } = options;
  const providers: Record<string, RuleProvider> = {};
  if (ruleMode !== "clash-meta") return providers;
  const enabledSet = new Set(enabledModules);
  const activation = createRuleTargetActivation({
    ...options,
    availablePolicyTargets: options.availablePolicyTargets ?? options.nodes.map((node) => node.name),
  });

  // 下载代理只能指向本次生成里真实存在的策略组：指向已停用或已删除的组时退回直连，
  // 否则 mihomo 会因为 proxy 引用不存在而拒绝整份配置。
  const downloadProxy = (() => {
    const target = options.ruleProviderProxy;
    if (!target) return undefined;
    const name = resolveProxyGroupTargetName(target, {
      moduleNames: buildModuleNameMap(options.proxyGroupNameOverrides),
      customProxyGroups: options.customProxyGroups ?? [],
      chainGroups: options.chainGroups ?? [],
    });
    return options.availablePolicyTargets?.includes(name) ? name : undefined;
  })();
  const downloadProxyField = downloadProxy ? { proxy: downloadProxy } : {};

  for (const proxyModule of PROXY_GROUP_MODULES) {
    for (const rule of proxyModule.rules) {
      if (!activation.builtinRuleActive(proxyModule.id, rule.id)) continue;
      if (providers[rule.id]) continue;
      providers[rule.id] = {
        type: "http",
        behavior: rule.behavior,
        url: `${ruleProviderBaseUrl}/${rule.path}`,
        path: `./ruleset/${rule.id}.mrs`,
        interval: 86400,
        format: "mrs",
        ...downloadProxyField,
      };
    }
  }

  if (options.experimentalCnUseCnRuleSet && enabledSet.has("cn") && !providers[EXPERIMENTAL_CN_RULE.id]) {
    providers[EXPERIMENTAL_CN_RULE.id] = {
      type: "http",
      behavior: EXPERIMENTAL_CN_RULE.behavior,
      url: `${ruleProviderBaseUrl}/${EXPERIMENTAL_CN_RULE.path}`,
      path: `./ruleset/${EXPERIMENTAL_CN_RULE.id}.mrs`,
      interval: 86400,
      format: "mrs",
      ...downloadProxyField,
    };
  }

  for (const ruleSet of customRuleSets) {
    if (!activation.customTargetActive(ruleSet.target)) continue;
    if (!ruleSet?.id || !ruleSet.path || providers[ruleSet.id]) continue;
    const format = (ruleSet as CustomRuleSet & { format?: "mrs" | "text" }).format;
    providers[ruleSet.id] = {
      type: "http",
      behavior: ruleSet.behavior,
      url: buildRuleSetUrlFromPath(ruleSet.path, ruleProviderBaseUrl),
      path: `./ruleset/${ruleSet.id}.${format === "text" ? "txt" : format ?? "mrs"}`,
      interval: 86400,
      format: format ?? "mrs",
      ...downloadProxyField,
    };
  }

  return providers;
}

/**
 * 根据模板获取启用的模块列表
 */
export function getModulesForTemplate(template: "minimal" | "standard" | "full"): string[] {
  switch (template) {
    case "minimal":
      return ["select", "auto", "ad", "private", "cn", "global", "final"];
    case "standard":
      return [
        "select",
        "auto",
        "ad",
        "private",
        "cn",
        "global",
        "ai",
        "youtube",
        "google",
        "microsoft",
        "apple",
        "github",
        "telegram",
        "final",
      ];
    case "full":
    default:
      return PROXY_GROUP_MODULES.filter(
        (m) => m.id !== "adult" && m.id !== "gemini" && m.id !== "google-scholar"
      ).map((m) => m.id);
  }
}

export function getGroupTarget(groupId: string): string {
  const proxyModule = PROXY_GROUP_MODULES.find((m) => m.id === groupId);
  return proxyModule?.name || "🚀 节点选择";
}

/**
 * 获取所有可用的代理组名称（用于规则目标选择）
 */
export function getAllGroupNames(enabledModules: string[], customProxyGroups: CustomProxyGroup[] = []): string[] {
  const names = PROXY_GROUP_MODULES
    .filter((m) => enabledModules.includes(m.id))
    .map((m) => m.name);

  for (const group of getEnabledCustomProxyGroups(customProxyGroups)) {
    names.push(group.name);
  }

  return names;
}
