import { DEFAULT_SUBBOOST_CONFIG, buildDefaultUserConfig } from "@subboost/core/config/defaults";
import { resolveRuleMode } from "@subboost/core/generator/dns";
import { CATEGORY_INFO, PROXY_GROUP_MODULES } from "@subboost/core/generator/proxy-groups";
import {
  buildGeneratedRuleEntries,
  resolveFullRuleOrder,
  resolveModuleName,
  type GeneratedRuleEntry,
  type RulesGenerateOptions,
} from "@subboost/core/generator/rules";
import { stableJsonStringify } from "@subboost/core/node-identity";
import { normalizeProxyGroupTargetRef } from "@subboost/core/proxy-group-targets";
import { parseCustomRuleBatchImport } from "@subboost/core/rules/custom-rule-batch-import";
import {
  CUSTOM_RULE_TYPES,
  createCustomRuleId,
  ensureCustomRuleId,
  getCustomRuleOrderKey,
  isCustomRuleType,
} from "@subboost/core/rules/custom-rule-utils";
import { DEFAULT_RULE_PROVIDER_BASE_URL } from "@subboost/core/rules/metadata";
import { normalizeRuleModelFromConfig } from "@subboost/core/rules/rule-model";
import { normalizeProxyChains } from "@subboost/core/subscription/config-utils";
import {
  isProxyGroupGroupType,
  type CustomProxyGroup,
  type CustomRule,
  type ProxyGroupGroupType,
  type ProxyGroupRuleTarget,
  type RuleMode,
  type TemplateType,
} from "@subboost/core/types/config";

type ConfigRecord = Record<string, unknown>;

const MODULE_BY_ID = new Map(PROXY_GROUP_MODULES.map((module) => [module.id, module]));
const BUILTIN_POLICIES = ["DIRECT", "REJECT"] as const;
const IPV4_CIDR_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/u;
const PORT_SPEC_RE = /^\d{1,5}(?:-\d{1,5})?(?:\/\d{1,5}(?:-\d{1,5})?)*$/u;

export type CustomRuleMergeMode = "upsert" | "append";
export type CustomRuleInsertPosition = "top" | "bottom";
export type CustomRuleDedupeScope = "all" | "exact";

export type CustomRuleDuplicateEntry = {
  id: string;
  winnerId: string;
  line: number | null;
  winnerLine: number | null;
  kind: "exact" | "conflict";
};

export type CustomRuleDuplicateReport = {
  exactCount: number;
  conflictCount: number;
  redundantCount: number;
  entries: CustomRuleDuplicateEntry[];
};

export type CustomRuleDedupeResult =
  | {
      ok: true;
      config: ConfigRecord;
      changed: boolean;
      removedCount: number;
      removed: CustomRuleViewItem[];
      state: CustomRulesStateSnapshot;
    }
  | { ok: false; error: string };

export type RuleTargetDescriptor = {
  name: string;
  value: string;
  kind: "module" | "custom" | "dialer" | "chain" | "policy";
  target: ProxyGroupRuleTarget;
};

export type ProxyGroupListItem = RuleTargetDescriptor & {
  id: string;
  groupType?: ProxyGroupGroupType;
  category: string;
  categoryLabel: string;
  emoji?: string;
  description?: string;
  enabled: boolean;
};

export type ProxyGroupsSnapshot = {
  groups: ProxyGroupListItem[];
  policies: ProxyGroupListItem[];
  targets: ProxyGroupListItem[];
  template: TemplateType;
  ruleMode: RuleMode;
  fallbackTarget: string;
};

export type CustomRuleViewItem = {
  id: string;
  type: CustomRule["type"];
  value: string;
  target: ProxyGroupRuleTarget;
  targetName: string;
  noResolve: boolean;
  line: string;
  generatedLine: number | null;
};

export type CustomRulesStateSnapshot = {
  rules: CustomRuleViewItem[];
  lines: string[];
  targets: RuleTargetDescriptor[];
  ruleMode: RuleMode;
};

export type CustomRuleStructuredInput = {
  type?: unknown;
  value?: unknown;
  target?: unknown;
  noResolve?: unknown;
};

export type CustomRuleAddPayload = {
  lines?: unknown;
  rules?: unknown;
  rule?: unknown;
  defaultType?: unknown;
  defaultTarget?: unknown;
  defaultNoResolve?: unknown;
  mode?: unknown;
  position?: unknown;
};

export type CustomRuleDeletePayload = {
  id?: unknown;
  ids?: unknown;
  line?: unknown;
  lines?: unknown;
  type?: unknown;
  value?: unknown;
};

export type CustomRuleMutationResult =
  | {
      ok: true;
      config: ConfigRecord;
      changed: boolean;
      added: CustomRuleViewItem[];
      updated: CustomRuleViewItem[];
      unchanged: CustomRuleViewItem[];
      state: CustomRulesStateSnapshot;
    }
  | { ok: false; error: string };

export type CustomRuleDeleteResult =
  | {
      ok: true;
      config: ConfigRecord;
      deleted: CustomRuleViewItem[];
      state: CustomRulesStateSnapshot;
    }
  | { ok: false; status: 400 | 404; error: string };

export type RuleMatchTargetInput = {
  url?: unknown;
  host?: unknown;
  port?: unknown;
};

export type RuleMatchEntryView = {
  line: number;
  key: string;
  kind: GeneratedRuleEntry["kind"];
  text: string;
  target: string;
  rule?: CustomRuleViewItem;
};

export type PrecedingRuleSetView = {
  line: number;
  key: string;
  kind: GeneratedRuleEntry["kind"];
  text: string;
  summary: string;
  target: string;
};

export type RuleMatchResult =
  | {
      ok: true;
      input: {
        url: string | null;
        host: string;
        port: number | null;
        hostType: "domain" | "ipv4" | "ipv6";
      };
      exact: boolean;
      matched: RuleMatchEntryView;
      matches: RuleMatchEntryView[];
      precedingRuleSets: PrecedingRuleSetView[];
      fallback: RuleMatchEntryView;
      note: string | null;
    }
  | { ok: false; error: string };

function isRecord(value: unknown): value is ConfigRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const text = typeof item === "string" ? item.trim() : "";
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function readRawList(config: ConfigRecord, field: string): unknown[] {
  const value = config[field];
  return Array.isArray(value) ? value : [];
}

function readTemplate(config: ConfigRecord): TemplateType {
  const value = config.template;
  return value === "minimal" || value === "full" ? value : "standard";
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function readNameOverrides(config: ConfigRecord): Record<string, string> {
  if (!isRecord(config.proxyGroupNameOverrides)) return {};
  const out: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(config.proxyGroupNameOverrides)) {
    const key = rawKey.trim();
    const value = typeof rawValue === "string" ? rawValue.trim() : "";
    if (key && value) out[key] = value;
  }
  return out;
}

function getEnabledModuleIds(config: ConfigRecord): string[] {
  const list = readStringList(config.enabledGroups);
  return list.length > 0 ? list : [...buildDefaultUserConfig(readTemplate(config)).enabledGroups];
}

function readManualDomains(config: ConfigRecord): { direct: string[]; proxy: string[]; reject: string[] } {
  const value = config.manualDomains;
  const record = isRecord(value) ? value : {};
  return {
    direct: readStringList(record.direct),
    proxy: readStringList(record.proxy),
    reject: readStringList(record.reject),
  };
}

type DialerGroupDescriptor = {
  id: string;
  name: string;
  groupType?: ProxyGroupGroupType;
  enabled: boolean;
};

function readDialerGroups(config: ConfigRecord): DialerGroupDescriptor[] {
  const out: DialerGroupDescriptor[] = [];
  const seen = new Set<string>();
  for (const item of readRawList(config, "dialerProxyGroups")) {
    if (!isRecord(item)) continue;
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : name;
    out.push({
      id,
      name,
      ...(isProxyGroupGroupType(item.type) ? { groupType: item.type } : {}),
      enabled: item.enabled !== false,
    });
  }
  return out;
}

function readDialerGroupNames(config: ConfigRecord): string[] {
  return readDialerGroups(config)
    .filter((item) => item.enabled)
    .map((item) => item.name);
}

function readModuleGroupType(
  config: ConfigRecord,
  moduleId: string,
  fallback: ProxyGroupGroupType
): ProxyGroupGroupType {
  const advancedMap = isRecord(config.proxyGroupAdvanced) ? config.proxyGroupAdvanced : null;
  const moduleAdvanced = advancedMap && isRecord(advancedMap[moduleId]) ? advancedMap[moduleId] : null;
  if (moduleAdvanced && isProxyGroupGroupType(moduleAdvanced.groupType)) {
    return moduleAdvanced.groupType;
  }
  if (moduleId === "auto" && isProxyGroupGroupType(config.autoSelectStrategy)) {
    return config.autoSelectStrategy;
  }
  return fallback;
}

function readChainGroupRefs(config: ConfigRecord): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const chain of normalizeProxyChains(config.proxyChains)) {
    if (chain.enabled === false || !chain.name) continue;
    if (seen.has(chain.id)) continue;
    seen.add(chain.id);
    out.push({ id: chain.id, name: chain.name });
  }
  return out;
}

function supportsNoResolve(type: string): boolean {
  return type === "IP-CIDR" || type === "IP-CIDR6";
}

function parseCustomRuleEntry(item: unknown, index: number): CustomRule | null {
  if (!isRecord(item)) return null;
  const type = item.type;
  if (typeof type !== "string" || !isCustomRuleType(type)) return null;
  const value = typeof item.value === "string" ? item.value.trim() : "";
  const target =
    normalizeProxyGroupTargetRef(item.target) ?? (typeof item.target === "string" ? item.target.trim() : "");
  if (!value || !target) return null;
  return ensureCustomRuleId(
    {
      id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : undefined,
      type,
      value,
      target,
      ...(typeof item.noResolve === "boolean" ? { noResolve: item.noResolve } : {}),
    },
    index
  );
}

function readCustomRules(config: ConfigRecord): CustomRule[] {
  return readRawList(config, "customRules")
    .map(parseCustomRuleEntry)
    .filter((rule): rule is CustomRule => Boolean(rule));
}

function materializeCustomRuleIds(raw: unknown[]): unknown[] {
  const used = new Set<string>();
  return raw.map((item, index) => {
    const parsed = parseCustomRuleEntry(item, index);
    if (!parsed || !isRecord(item)) return item;
    let id = parsed.id;
    if (used.has(id)) {
      id = `${parsed.id}-${index + 1}`;
      while (used.has(id)) id = `${id}-1`;
    }
    used.add(id);
    return item.id === id ? item : { ...item, id };
  });
}

function uniqueCustomRuleId(raw: unknown[]): string {
  const used = new Set(raw.map((item, index) => parseCustomRuleEntry(item, index)?.id).filter(Boolean));
  let id = createCustomRuleId();
  while (used.has(id)) id = createCustomRuleId();
  return id;
}

function buildTargetContext(config: ConfigRecord, enabledModules: string[]): {
  overrides: Record<string, string>;
  moduleIdByName: Map<string, string>;
  customGroups: CustomProxyGroup[];
  chains: { id: string; name: string; enabled: boolean }[];
  fallback: string;
} {
  const overrides = readNameOverrides(config);
  const customGroups = normalizeRuleModelFromConfig(config).customProxyGroups;
  const chains = normalizeProxyChains(config.proxyChains)
    .filter((chain) => Boolean(chain.name))
    .map((chain) => ({ id: chain.id, name: chain.name, enabled: chain.enabled !== false }));
  const enabledSet = new Set(enabledModules);
  const leading = customGroups
    .find((group) => group.enabled !== false && group.memberSource === "filtered-nodes")
    ?.name.trim();
  const firstModule = ["final", "select", "auto", ...PROXY_GROUP_MODULES.map((module) => module.id)].find((id) =>
    enabledSet.has(id)
  );
  return {
    overrides,
    moduleIdByName: new Map(PROXY_GROUP_MODULES.map((module) => [resolveModuleName(module.id, overrides), module.id])),
    customGroups,
    chains,
    fallback: leading || (firstModule ? resolveModuleName(firstModule, overrides) : "DIRECT"),
  };
}

export function buildRuleOptionsFromConfig(config: ConfigRecord): RulesGenerateOptions {
  const model = normalizeRuleModelFromConfig(config);
  const enabledModules = getEnabledModuleIds(config);
  const customRules = readCustomRules(config);
  const ctx = buildTargetContext(config, enabledModules);
  const activeGroups = ctx.customGroups.filter((group) => group.enabled !== false);
  const groupNames = [
    ...activeGroups.filter((group) => group.memberSource === "filtered-nodes").map((group) => group.name.trim()),
    ...enabledModules.filter((id) => MODULE_BY_ID.has(id)).map((id) => resolveModuleName(id, ctx.overrides)),
    ...activeGroups.filter((group) => group.memberSource !== "filtered-nodes").map((group) => group.name.trim()),
    ...readDialerGroupNames(config),
    ...ctx.chains.filter((chain) => chain.enabled).map((chain) => chain.name),
  ];
  const known = new Set<string>([
    ...groupNames,
    ...BUILTIN_POLICIES,
    ...ctx.moduleIdByName.keys(),
    ...ctx.customGroups.map((group) => group.name.trim()),
    ...ctx.chains.map((chain) => chain.name),
  ]);
  const passthrough = [
    ...customRules.map((rule) => rule.target),
    ...model.customRuleSets.map((ruleSet) => ruleSet.target),
    ...Object.values(model.builtinRuleEdits).map((edit) => edit.target),
  ].filter((target): target is string => typeof target === "string" && !known.has(target.trim()));

  const disabledCustomIds = new Set(
    model.customProxyGroups.filter((group) => group.enabled === false).map((group) => group.id)
  );
  const validRuleSets = model.customRuleSets.filter((ruleSet) => {
    const ref = normalizeProxyGroupTargetRef(ruleSet.target);
    return !(ref?.kind === "custom" && disabledCustomIds.has(ref.id));
  });

  return {
    enabledModules,
    customRules,
    customRuleSets: validRuleSets,
    customProxyGroups: model.customProxyGroups,
    chainGroups: readChainGroupRefs(config).map((chain) => ({ ...chain, enabled: true })),
    builtinRuleEdits: model.builtinRuleEdits,
    proxyGroupNameOverrides: ctx.overrides,
    experimentalCnUseCnRuleSet: readBoolean(
      config.experimentalCnUseCnRuleSet,
      DEFAULT_SUBBOOST_CONFIG.experimentalCnUseCnRuleSet
    ),
    cnIpNoResolve: readBoolean(config.cnIpNoResolve, DEFAULT_SUBBOOST_CONFIG.cnIpNoResolve),
    manualDomains: readManualDomains(config),
    manualProcessRules: readStringList(config.manualProcessRules),
    ruleOrder: readStringList(config.ruleOrder),
    ruleMode: resolveRuleMode(config),
    ruleProviderBaseUrl:
      typeof config.ruleProviderBaseUrl === "string" && config.ruleProviderBaseUrl.trim().startsWith("http")
        ? config.ruleProviderBaseUrl.trim()
        : DEFAULT_RULE_PROVIDER_BASE_URL,
    availablePolicyTargets: [...new Set([...groupNames, ...BUILTIN_POLICIES, ...passthrough])],
    fallbackPolicyTarget: ctx.fallback,
  };
}

export function describeProxyGroups(
  config: ConfigRecord,
  options: { includeDisabled?: boolean } = {}
): ProxyGroupsSnapshot {
  const enabledList = getEnabledModuleIds(config);
  const enabled = new Set(enabledList);
  const overrides = readNameOverrides(config);
  const customGroups = normalizeRuleModelFromConfig(config).customProxyGroups;
  const dialerGroups = readDialerGroups(config);
  const seenChains = new Set<string>();
  const chains = normalizeProxyChains(config.proxyChains).filter((chain) => {
    if (!chain.name || seenChains.has(chain.id)) return false;
    seenChains.add(chain.id);
    return true;
  });

  const allGroups: ProxyGroupListItem[] = [
    ...PROXY_GROUP_MODULES.map((module) => ({
      id: module.id,
      name: resolveModuleName(module.id, overrides),
      value: `module:${module.id}`,
      kind: "module" as const,
      target: { kind: "module" as const, id: module.id },
      groupType: readModuleGroupType(config, module.id, module.groupType),
      category: module.category,
      categoryLabel: CATEGORY_INFO[module.category]?.name ?? "其他",
      ...(module.emoji ? { emoji: module.emoji } : {}),
      ...(module.description ? { description: module.description } : {}),
      enabled: enabled.has(module.id),
    })),
    ...customGroups.map((group) => ({
      id: group.id,
      name: group.name,
      value: `custom:${group.id}`,
      kind: "custom" as const,
      target: { kind: "custom" as const, id: group.id },
      groupType: group.advanced?.groupType ?? group.groupType,
      category: "custom",
      categoryLabel: CATEGORY_INFO.custom?.name ?? "自定义分组",
      ...(group.emoji ? { emoji: group.emoji } : {}),
      ...(group.description ? { description: group.description } : {}),
      enabled: group.enabled !== false,
    })),
    ...dialerGroups.map((group) => ({
      id: group.id,
      name: group.name,
      value: `raw:${group.name}`,
      kind: "dialer" as const,
      target: group.name,
      ...(group.groupType ? { groupType: group.groupType } : {}),
      category: "dialer",
      categoryLabel: "中转分组",
      enabled: group.enabled,
    })),
    ...chains.map((chain) => ({
      id: chain.id,
      name: chain.name,
      value: `chain:${chain.id}`,
      kind: "chain" as const,
      target: { kind: "chain" as const, id: chain.id },
      groupType: chain.exitGroupType ?? "select",
      category: "chain",
      categoryLabel: "链式代理",
      enabled: chain.enabled !== false,
    })),
  ];

  const policies: ProxyGroupListItem[] = [
    {
      id: "DIRECT",
      name: "DIRECT",
      value: "policy:DIRECT",
      kind: "policy",
      target: "DIRECT",
      category: "policy",
      categoryLabel: "内置策略",
      description: "直接连接，不经过代理",
      enabled: true,
    },
    {
      id: "REJECT",
      name: "REJECT",
      value: "policy:REJECT",
      kind: "policy",
      target: "REJECT",
      category: "policy",
      categoryLabel: "内置策略",
      description: "拒绝连接",
      enabled: true,
    },
  ];

  const enabledGroups = allGroups.filter((group) => group.enabled);
  const ctx = buildTargetContext(config, enabledList);

  return {
    groups: options.includeDisabled ? allGroups : enabledGroups,
    policies,
    targets: [...enabledGroups, ...policies],
    template: readTemplate(config),
    ruleMode: resolveRuleMode(config),
    fallbackTarget: ctx.fallback,
  };
}

export function listConfigRuleTargets(config: ConfigRecord): RuleTargetDescriptor[] {
  return describeProxyGroups(config).targets.map(({ name, value, kind, target }) => ({
    name,
    value,
    kind,
    target,
  }));
}

function resolveTargetDisplayName(target: ProxyGroupRuleTarget, config: ConfigRecord): string {
  if (typeof target === "string") return target;
  const overrides = readNameOverrides(config);
  if (target.kind === "module") {
    return MODULE_BY_ID.has(target.id) ? resolveModuleName(target.id, overrides) : target.id;
  }
  if (target.kind === "custom") {
    const group = normalizeRuleModelFromConfig(config).customProxyGroups.find((item) => item.id === target.id);
    return group?.name || target.id;
  }
  const chain = normalizeProxyChains(config.proxyChains).find((item) => item.id === target.id);
  return chain?.name || target.id;
}

function serializeRuleLine(rule: CustomRule, config: ConfigRecord): { targetName: string; line: string } {
  const targetName = resolveTargetDisplayName(rule.target, config);
  const noResolve = Boolean(rule.noResolve) && supportsNoResolve(rule.type);
  const line = noResolve
    ? `${rule.type},${rule.value},${targetName},no-resolve`
    : `${rule.type},${rule.value},${targetName}`;
  return { targetName, line };
}

function toViewItem(
  rule: CustomRule,
  config: ConfigRecord,
  lineByOrderKey: Map<string, number>
): CustomRuleViewItem {
  const { targetName, line } = serializeRuleLine(rule, config);
  return {
    id: rule.id,
    type: rule.type,
    value: rule.value,
    target: rule.target,
    targetName,
    noResolve: Boolean(rule.noResolve) && supportsNoResolve(rule.type),
    line,
    generatedLine: lineByOrderKey.get(getCustomRuleOrderKey(rule.id)) ?? null,
  };
}

function buildLineMap(config: ConfigRecord): {
  entries: GeneratedRuleEntry[];
  lineByOrderKey: Map<string, number>;
} {
  const entries = buildGeneratedRuleEntries(buildRuleOptionsFromConfig(config));
  const lineByOrderKey = new Map<string, number>();
  entries.forEach((entry, index) => {
    lineByOrderKey.set(entry.key, index + 1);
  });
  return { entries, lineByOrderKey };
}

export function describeCustomRules(config: ConfigRecord): CustomRulesStateSnapshot {
  const customRules = readCustomRules(config);
  const { lineByOrderKey } = buildLineMap(config);
  const rules = customRules.map((rule) => toViewItem(rule, config, lineByOrderKey));
  return {
    rules,
    lines: rules.map((item) => item.line),
    targets: listConfigRuleTargets(config),
    ruleMode: resolveRuleMode(config),
  };
}

function parseIpv4ToUint32(value: string): number | null {
  const parts = value.trim().split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    result = (result * 256 + octet) >>> 0;
  }
  return result >>> 0;
}

function parseIpv6ToBigInt(value: string): bigint | null {
  let raw = value.trim().toLowerCase();
  if (!raw || !raw.includes(":")) return null;
  const zoneIndex = raw.indexOf("%");
  if (zoneIndex >= 0) raw = raw.slice(0, zoneIndex);
  if (raw.startsWith("[") && raw.endsWith("]")) raw = raw.slice(1, -1);

  const doubleColonParts = raw.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string, allowIpv4Tail: boolean): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const hextets: number[] = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (!token) return null;
      if (token.includes(".")) {
        if (!allowIpv4Tail || index !== tokens.length - 1) return null;
        const ipv4 = parseIpv4ToUint32(token);
        if (ipv4 === null) return null;
        hextets.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/u.test(token)) return null;
        hextets.push(Number.parseInt(token, 16));
      }
    }
    return hextets;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(raw, true);
    if (!groups || groups.length !== 8) return null;
    return groups.reduce((acc, group) => (acc << 16n) | BigInt(group), 0n);
  }

  const left = parseSide(doubleColonParts[0], false);
  const right = parseSide(doubleColonParts[1], true);
  if (!left || !right) return null;
  const zeroCount = 8 - left.length - right.length;
  if (zeroCount < 1) return null;
  const groups = [...left, ...new Array<number>(zeroCount).fill(0), ...right];
  return groups.reduce((acc, group) => (acc << 16n) | BigInt(group), 0n);
}

function isValidPortSpec(value: string): boolean {
  if (!PORT_SPEC_RE.test(value)) return false;
  return value.split("/").every((segment) => {
    const parts = segment.split("-");
    const start = Number(parts[0]);
    if (!Number.isInteger(start) || start < 1 || start > 65535) return false;
    if (parts.length === 1) return true;
    const end = Number(parts[1]);
    return Number.isInteger(end) && end >= start && end <= 65535;
  });
}

function validateRuleValue(type: CustomRule["type"], rawValue: string): string | null {
  const value = rawValue.trim();
  if (!value) return "规则值不能为空";
  if (value.includes(",")) return "规则值不能包含逗号";
  if (/[\r\n]/u.test(value) || (type !== "PROCESS-NAME" && /\s/u.test(value))) {
    return "规则值不能包含空白或换行";
  }
  if (type === "IP-CIDR") {
    const match = IPV4_CIDR_RE.exec(value);
    const valid =
      match &&
      match.slice(1, 5).every((part) => Number(part) <= 255) &&
      Number(match[5]) >= 0 &&
      Number(match[5]) <= 32;
    if (!valid) return "IP-CIDR 需要合法的 IPv4 网段，例如 192.0.2.0/24";
  }
  if (type === "IP-CIDR6") {
    const slash = value.lastIndexOf("/");
    if (slash < 0) return "IP-CIDR6 需要合法的 IPv6 网段，例如 2001:db8::/32";
    const addr = value.slice(0, slash);
    const prefixText = value.slice(slash + 1);
    const prefix = /^\d{1,3}$/u.test(prefixText) ? Number(prefixText) : -1;
    if (prefix < 0 || prefix > 128 || parseIpv6ToBigInt(addr) === null) {
      return "IP-CIDR6 需要合法的 IPv6 网段，例如 2001:db8::/32";
    }
  }
  if ((type === "DST-PORT" || type === "SRC-PORT") && !isValidPortSpec(value)) {
    return "端口需为 1–65535 的数字或范围，例如 443、8000-9000";
  }
  return null;
}

function resolveRuleTargetInput(
  config: ConfigRecord,
  rawTarget: unknown
): { ok: true; descriptor: RuleTargetDescriptor } | { ok: false; error: string } {
  const targets = listConfigRuleTargets(config);
  const byValue = new Map(targets.map((item) => [item.value, item]));
  const byName = new Map(targets.map((item) => [item.name, item]));

  const ref = normalizeProxyGroupTargetRef(rawTarget);
  if (ref) {
    const found = byValue.get(`${ref.kind}:${ref.id}`);
    if (found) return { ok: true, descriptor: found };
    return { ok: false, error: `目标分组不存在或未启用：${ref.kind}:${ref.id}` };
  }

  if (typeof rawTarget !== "string") {
    return { ok: false, error: "规则目标不能为空" };
  }

  const trimmed = rawTarget.trim();
  if (!trimmed) {
    return { ok: false, error: "规则目标不能为空" };
  }

  const upper = trimmed.toUpperCase();
  if (upper === "DIRECT" || upper === "REJECT") {
    const found = byName.get(upper)!;
    return { ok: true, descriptor: found };
  }
  if (upper === "POLICY:DIRECT" || upper === "POLICY:REJECT") {
    const found = byName.get(upper.slice("POLICY:".length))!;
    return { ok: true, descriptor: found };
  }

  const directValueMatch = byValue.get(trimmed);
  if (directValueMatch) {
    return { ok: true, descriptor: directValueMatch };
  }

  if (trimmed.startsWith("raw:")) {
    const rawName = trimmed.slice("raw:".length).trim();
    const found = byName.get(rawName);
    if (found) return { ok: true, descriptor: found };
  }

  const directNameMatch = byName.get(trimmed);
  if (directNameMatch) {
    return { ok: true, descriptor: directNameMatch };
  }

  return { ok: false, error: `未知目标分组：${trimmed}` };
}

function normalizeTargetForCompare(target: ProxyGroupRuleTarget): string {
  const ref = normalizeProxyGroupTargetRef(target);
  if (ref) return stableJsonStringify(ref);
  return typeof target === "string" ? target.trim() : "";
}

type ParsedRuleCandidate = {
  type: CustomRule["type"];
  value: string;
  target: ProxyGroupRuleTarget;
  noResolve: boolean;
};

let editableSlotAnchor: string | null | undefined;

function getEditableSlotAnchor(): string | null {
  if (editableSlotAnchor === undefined) {
    const probe = "__editable-slot-probe__";
    const order = resolveFullRuleOrder({
      enabledModules: [],
      customRules: [{ id: probe, type: "DOMAIN", value: "example.com", target: "DIRECT" }],
    });
    const index = order.indexOf(getCustomRuleOrderKey(probe));
    editableSlotAnchor = index >= 0 ? order[index + 1] ?? null : null;
  }
  return editableSlotAnchor;
}

function insertEditableKeys(order: string[], keys: string[], position: CustomRuleInsertPosition): string[] {
  if (keys.length === 0) return order;
  const inserting = new Set(keys);
  const next = order.filter((key) => !inserting.has(key));
  if (position === "top") {
    return [...keys, ...next];
  }
  const anchor = getEditableSlotAnchor();
  const index = anchor ? next.indexOf(anchor) : -1;
  next.splice(index < 0 ? next.length : index, 0, ...keys);
  return next;
}

function parseLinesToCandidates(
  config: ConfigRecord,
  linesText: string,
  options: {
    defaultType: CustomRule["type"];
    defaultTargetName: string;
    defaultNoResolve: boolean;
  }
): { ok: true; candidates: ParsedRuleCandidate[] } | { ok: false; error: string } {
  const targets = listConfigRuleTargets(config);
  const targetOptions = [
    ...new Set([
      ...targets.map((item) => item.name),
      ...targets.map((item) => item.value),
      "direct",
      "reject",
    ]),
  ];
  const parsed = parseCustomRuleBatchImport({
    text: linesText,
    defaultType: options.defaultType,
    defaultTarget: options.defaultTargetName,
    defaultNoResolve: options.defaultNoResolve,
    targetOptions,
    existingRules: [],
    existingRuleSets: [],
  });

  const ruleSetLine = parsed.items.find((item) => item.rule?.type === "RULE-SET");
  if (ruleSetLine) {
    return {
      ok: false,
      error: `第 ${ruleSetLine.lineNumber} 行：RULE-SET 规则集请使用自定义规则集管理，不支持写入自定义规则`,
    };
  }

  const issue = parsed.items.find((item) => item.status === "error" || item.status === "duplicate");
  if (issue) {
    return { ok: false, error: `第 ${issue.lineNumber} 行：${issue.message}` };
  }

  const candidates: ParsedRuleCandidate[] = [];
  for (const rule of parsed.rules) {
    const valueError = validateRuleValue(rule.type, rule.value);
    if (valueError) {
      return { ok: false, error: `${rule.type},${rule.value}：${valueError}` };
    }
    const resolvedTarget = resolveRuleTargetInput(config, rule.target);
    if (!resolvedTarget.ok) {
      return { ok: false, error: resolvedTarget.error };
    }
    candidates.push({
      type: rule.type,
      value: rule.value.trim(),
      target: resolvedTarget.descriptor.target,
      noResolve: supportsNoResolve(rule.type) && Boolean(rule.noResolve),
    });
  }

  return { ok: true, candidates };
}

function parseStructuredCandidate(
  config: ConfigRecord,
  item: unknown,
  prefix: string,
  defaults: { defaultTarget: ProxyGroupRuleTarget | null; defaultNoResolve: boolean }
): { ok: true; candidate: ParsedRuleCandidate } | { ok: false; error: string } {
  if (!isRecord(item)) {
    return { ok: false, error: `${prefix}规则格式必须是 JSON 对象` };
  }
  const type = item.type;
  if (typeof type !== "string" || !isCustomRuleType(type)) {
    return {
      ok: false,
      error: `${prefix}不支持的规则类型（支持 ${CUSTOM_RULE_TYPES.join(" / ")}）`,
    };
  }
  if (typeof item.value !== "string") {
    return { ok: false, error: `${prefix}value 必须是字符串` };
  }
  const valueError = validateRuleValue(type, item.value);
  if (valueError) {
    return { ok: false, error: `${prefix}${valueError}` };
  }
  if (item.noResolve !== undefined && typeof item.noResolve !== "boolean") {
    return { ok: false, error: `${prefix}noResolve 必须是布尔值` };
  }
  const rawTarget = item.target !== undefined ? item.target : defaults.defaultTarget;
  const resolvedTarget = resolveRuleTargetInput(config, rawTarget);
  if (!resolvedTarget.ok) {
    return { ok: false, error: `${prefix}${resolvedTarget.error}` };
  }
  const noResolve =
    item.noResolve !== undefined ? Boolean(item.noResolve) : defaults.defaultNoResolve;
  return {
    ok: true,
    candidate: {
      type,
      value: item.value.trim(),
      target: resolvedTarget.descriptor.target,
      noResolve: supportsNoResolve(type) && noResolve,
    },
  };
}

export function upsertCustomRulesInConfig(
  config: ConfigRecord,
  payload: CustomRuleAddPayload
): CustomRuleMutationResult {
  const mode: CustomRuleMergeMode =
    payload.mode === undefined ? "upsert" : payload.mode === "upsert" || payload.mode === "append" ? payload.mode : (null as never);
  if (!mode) {
    return { ok: false, error: "mode 必须是 upsert 或 append" };
  }

  const positionExplicit = payload.position !== undefined;
  const position: CustomRuleInsertPosition =
    payload.position === undefined
      ? "top"
      : payload.position === "top" || payload.position === "bottom"
        ? payload.position
        : (null as never);
  if (!position) {
    return { ok: false, error: "position 必须是 top 或 bottom" };
  }

  let defaultType: CustomRule["type"] = "DOMAIN-SUFFIX";
  if (payload.defaultType !== undefined) {
    if (typeof payload.defaultType !== "string" || !isCustomRuleType(payload.defaultType)) {
      return { ok: false, error: `defaultType 必须是 ${CUSTOM_RULE_TYPES.join(" / ")} 之一` };
    }
    defaultType = payload.defaultType;
  }

  if (payload.defaultNoResolve !== undefined && typeof payload.defaultNoResolve !== "boolean") {
    return { ok: false, error: "defaultNoResolve 必须是布尔值" };
  }
  const defaultNoResolve = payload.defaultNoResolve === true;

  let defaultTarget: ProxyGroupRuleTarget | null = null;
  let defaultTargetName = "";
  if (payload.defaultTarget !== undefined) {
    const resolvedDefaultTarget = resolveRuleTargetInput(config, payload.defaultTarget);
    if (!resolvedDefaultTarget.ok) {
      return { ok: false, error: `defaultTarget 无效：${resolvedDefaultTarget.error}` };
    }
    defaultTarget = resolvedDefaultTarget.descriptor.target;
    defaultTargetName = resolvedDefaultTarget.descriptor.name;
  }

  const candidates: ParsedRuleCandidate[] = [];

  if (payload.rule !== undefined) {
    const parsed = parseStructuredCandidate(config, payload.rule, "", {
      defaultTarget,
      defaultNoResolve,
    });
    if (!parsed.ok) return parsed;
    candidates.push(parsed.candidate);
  }

  if (payload.rules !== undefined) {
    if (!Array.isArray(payload.rules)) {
      return { ok: false, error: "rules 必须是数组" };
    }
    for (let index = 0; index < payload.rules.length; index += 1) {
      const parsed = parseStructuredCandidate(config, payload.rules[index], `第 ${index + 1} 条规则：`, {
        defaultTarget,
        defaultNoResolve,
      });
      if (!parsed.ok) return parsed;
      candidates.push(parsed.candidate);
    }
  }

  if (payload.lines !== undefined) {
    let linesText: string;
    if (typeof payload.lines === "string") {
      linesText = payload.lines;
    } else if (Array.isArray(payload.lines) && payload.lines.every((item) => typeof item === "string")) {
      linesText = payload.lines.join("\n");
    } else {
      return { ok: false, error: "lines 必须是字符串或字符串数组" };
    }
    const parsedLines = parseLinesToCandidates(config, linesText, {
      defaultType,
      defaultTargetName,
      defaultNoResolve,
    });
    if (!parsedLines.ok) return parsedLines;
    candidates.push(...parsedLines.candidates);
  }

  if (candidates.length === 0) {
    return { ok: false, error: "请至少提供一条有效规则" };
  }

  const batchSeen = new Set<string>();
  for (const candidate of candidates) {
    const batchKey =
      mode === "upsert"
        ? `${candidate.type}\u0000${candidate.value.toLowerCase()}`
        : `${candidate.type}\u0000${candidate.value.toLowerCase()}\u0000${normalizeTargetForCompare(candidate.target)}\u0000${candidate.noResolve ? "1" : "0"}`;
    if (batchSeen.has(batchKey)) {
      return { ok: false, error: `请求中包含重复规则：${candidate.type},${candidate.value}` };
    }
    batchSeen.add(batchKey);
  }

  const materialized = materializeCustomRuleIds(readRawList(config, "customRules"));
  const prepared: ConfigRecord = { ...config, customRules: materialized };
  const previousOrder = resolveFullRuleOrder(buildRuleOptionsFromConfig(prepared));
  const nextRaw = [...materialized];

  const addedRules: CustomRule[] = [];
  const updatedRules: CustomRule[] = [];
  const unchangedRules: CustomRule[] = [];
  const repositionKeys: string[] = [];

  for (const candidate of candidates) {
    if (mode === "upsert") {
      const existingIndex = nextRaw.findIndex((item, index) => {
        const parsed = parseCustomRuleEntry(item, index);
        return parsed?.type === candidate.type && parsed.value.toLowerCase() === candidate.value.toLowerCase();
      });
      if (existingIndex >= 0) {
        const existing = parseCustomRuleEntry(nextRaw[existingIndex], existingIndex)!;
        const sameValue =
          existing.type === "PROCESS-NAME"
            ? existing.value === candidate.value
            : existing.value.toLowerCase() === candidate.value.toLowerCase();
        const sameTarget =
          normalizeTargetForCompare(existing.target) === normalizeTargetForCompare(candidate.target);
        const sameNoResolve = Boolean(existing.noResolve) === candidate.noResolve;
        const key = getCustomRuleOrderKey(existing.id);

        if (sameValue && sameTarget && sameNoResolve) {
          if (positionExplicit) {
            const currentIndex = previousOrder.indexOf(key);
            const anchorKey = getEditableSlotAnchor();
            const rawAnchorIndex = anchorKey ? previousOrder.indexOf(anchorKey) : -1;
            const anchorIndex = rawAnchorIndex >= 0 ? rawAnchorIndex : previousOrder.length;
            const alreadyAtTop = position === "top" && currentIndex === 0;
            const alreadyAtBottom = position === "bottom" && currentIndex === anchorIndex - 1;
            if (!alreadyAtTop && !alreadyAtBottom) {
              repositionKeys.push(key);
              updatedRules.push(existing);
              continue;
            }
          }
          unchangedRules.push(existing);
          continue;
        }

        const original = isRecord(nextRaw[existingIndex]) ? { ...nextRaw[existingIndex] } : {};
        delete original.noResolve;
        const updated: CustomRule = {
          ...existing,
          value: candidate.value,
          target: candidate.target,
          ...(candidate.noResolve ? { noResolve: true } : {}),
        };
        nextRaw[existingIndex] = {
          ...original,
          id: existing.id,
          type: updated.type,
          value: updated.value,
          target: updated.target,
          ...(candidate.noResolve ? { noResolve: true } : {}),
        };
        if (positionExplicit || !previousOrder.includes(key)) {
          repositionKeys.push(key);
        }
        updatedRules.push(updated);
        continue;
      }
    } else {
      const candidateTargetKey = normalizeTargetForCompare(candidate.target);
      const exactExisting = nextRaw
        .map((item, index) => parseCustomRuleEntry(item, index))
        .find(
          (parsed) =>
            parsed &&
            parsed.type === candidate.type &&
            parsed.value.toLowerCase() === candidate.value.toLowerCase() &&
            normalizeTargetForCompare(parsed.target) === candidateTargetKey &&
            Boolean(parsed.noResolve) === candidate.noResolve
        );
      if (exactExisting) {
        unchangedRules.push(exactExisting);
        continue;
      }
    }

    const newId = uniqueCustomRuleId([...nextRaw, ...addedRules]);
    const newRule: CustomRule = {
      id: newId,
      type: candidate.type,
      value: candidate.value,
      target: candidate.target,
      ...(candidate.noResolve ? { noResolve: true } : {}),
    };
    addedRules.push(newRule);
  }

  const finalCustomRules =
    addedRules.length === 0
      ? nextRaw
      : position === "top"
        ? [...addedRules, ...nextRaw]
        : [...nextRaw, ...addedRules];

  const addedKeys = addedRules.map((rule) => getCustomRuleOrderKey(rule.id));
  let nextOrder = insertEditableKeys(previousOrder, addedKeys, position);
  if (repositionKeys.length > 0) {
    nextOrder = insertEditableKeys(nextOrder, repositionKeys, position);
  }

  const changed = addedRules.length > 0 || updatedRules.length > 0;
  const nextConfig: ConfigRecord = changed
    ? {
        ...prepared,
        customRules: finalCustomRules,
        ruleOrder: nextOrder,
      }
    : config;

  const state = describeCustomRules(nextConfig);
  const { lineByOrderKey } = buildLineMap(nextConfig);

  return {
    ok: true,
    config: nextConfig,
    changed,
    added: addedRules.map((rule) => toViewItem(rule, nextConfig, lineByOrderKey)),
    updated: updatedRules.map((rule) => toViewItem(rule, nextConfig, lineByOrderKey)),
    unchanged: unchangedRules.map((rule) => toViewItem(rule, nextConfig, lineByOrderKey)),
    state,
  };
}

function parseDeleteLineSpec(
  config: ConfigRecord,
  line: string
): { ok: true; type: CustomRule["type"]; value: string; target?: ProxyGroupRuleTarget } | { ok: false; error: string } {
  const trimmed = line.trim();
  if (!trimmed) return { ok: false, error: "规则行不能为空" };
  const normalized = trimmed.startsWith("-") ? trimmed.replace(/^-\s*/, "").trim() : trimmed;
  const parts = normalized.split(",").map((part) => part.trim());
  if (parts.length < 2 || parts.length > 4) {
    return { ok: false, error: `无法解析规则行：${line}` };
  }
  const [type, value, rawTarget] = parts;
  if (!isCustomRuleType(type)) {
    return { ok: false, error: `不支持的规则类型：${type}` };
  }
  if (!value) {
    return { ok: false, error: `规则值为空：${line}` };
  }
  if (rawTarget) {
    const resolved = resolveRuleTargetInput(config, rawTarget);
    if (resolved.ok) {
      return { ok: true, type, value, target: resolved.descriptor.target };
    }
    return { ok: true, type, value, target: rawTarget };
  }
  return { ok: true, type, value };
}

function removeCustomRuleIds(
  prepared: ConfigRecord,
  materialized: unknown[],
  idsToRemove: ReadonlySet<string>,
  lineByOrderKey: Map<string, number>
): {
  nextConfig: ConfigRecord;
  removedViews: CustomRuleViewItem[];
} {
  const removedRules: CustomRule[] = [];
  const keptRaw: unknown[] = [];

  for (let index = 0; index < materialized.length; index += 1) {
    const item = materialized[index];
    const parsed = parseCustomRuleEntry(item, index);
    if (parsed && idsToRemove.has(parsed.id)) {
      removedRules.push(parsed);
    } else {
      keptRaw.push(item);
    }
  }

  const removedViews = removedRules.map((rule) => toViewItem(rule, prepared, lineByOrderKey));
  const removedOrderKeys = new Set(removedRules.map((rule) => getCustomRuleOrderKey(rule.id)));

  const nextConfig: ConfigRecord = { ...prepared, customRules: keptRaw };
  if (Array.isArray(prepared.ruleOrder)) {
    nextConfig.ruleOrder = prepared.ruleOrder.filter(
      (key): key is string => typeof key === "string" && !removedOrderKeys.has(key)
    );
  }

  return { nextConfig, removedViews };
}

export function inspectCustomRuleDuplicates(config: ConfigRecord): CustomRuleDuplicateReport {
  const materialized = materializeCustomRuleIds(readRawList(config, "customRules"));
  const prepared: ConfigRecord = { ...config, customRules: materialized };
  const rules = readCustomRules(prepared);
  if (rules.length < 2) {
    return { exactCount: 0, conflictCount: 0, redundantCount: 0, entries: [] };
  }

  const fullOrder = resolveFullRuleOrder(buildRuleOptionsFromConfig(prepared));
  const orderIndexByKey = new Map(fullOrder.map((key, index) => [key, index]));
  const { lineByOrderKey } = buildLineMap(prepared);

  const ordered = rules
    .map((rule, arrayIndex) => ({
      rule,
      arrayIndex,
      orderIndex: orderIndexByKey.get(getCustomRuleOrderKey(rule.id)) ?? Number.MAX_SAFE_INTEGER,
    }))
    .sort((left, right) => left.orderIndex - right.orderIndex || left.arrayIndex - right.arrayIndex);

  const firstByMatcher = new Map<string, CustomRule>();
  const firstByExact = new Map<string, CustomRule>();
  const entries: CustomRuleDuplicateEntry[] = [];
  let exactCount = 0;
  let conflictCount = 0;

  for (const { rule } of ordered) {
    const matcherKey = `${rule.type}\u0000${rule.value.trim().toLowerCase()}`;
    const fullKey = `${matcherKey}\u0000${normalizeTargetForCompare(rule.target)}\u0000${Boolean(rule.noResolve) && supportsNoResolve(rule.type) ? "1" : "0"}`;
    const winner = firstByMatcher.get(matcherKey);
    if (!winner) {
      firstByMatcher.set(matcherKey, rule);
      firstByExact.set(fullKey, rule);
      continue;
    }

    const exactOwner = firstByExact.get(fullKey);
    const kind = exactOwner ? "exact" : "conflict";
    if (exactOwner) exactCount += 1;
    else {
      conflictCount += 1;
      firstByExact.set(fullKey, rule);
    }
    const refRule = exactOwner ?? winner;

    entries.push({
      id: rule.id,
      winnerId: refRule.id,
      line: lineByOrderKey.get(getCustomRuleOrderKey(rule.id)) ?? null,
      winnerLine: lineByOrderKey.get(getCustomRuleOrderKey(refRule.id)) ?? null,
      kind,
    });
  }

  return {
    exactCount,
    conflictCount,
    redundantCount: entries.length,
    entries,
  };
}

export function dedupeCustomRulesInConfig(
  config: ConfigRecord,
  options: { scope?: unknown } = {}
): CustomRuleDedupeResult {
  const scope: CustomRuleDedupeScope =
    options.scope === undefined ? "all" : options.scope === "all" || options.scope === "exact" ? options.scope : (null as never);
  if (!scope) {
    return { ok: false, error: "scope 必须是 all 或 exact" };
  }

  const materialized = materializeCustomRuleIds(readRawList(config, "customRules"));
  const prepared: ConfigRecord = { ...config, customRules: materialized };
  const report = inspectCustomRuleDuplicates(prepared);
  const targets = scope === "exact" ? report.entries.filter((entry) => entry.kind === "exact") : report.entries;

  if (targets.length === 0) {
    return {
      ok: true,
      config,
      changed: false,
      removedCount: 0,
      removed: [],
      state: describeCustomRules(config),
    };
  }

  const { lineByOrderKey } = buildLineMap(prepared);
  const idsToRemove = new Set(targets.map((entry) => entry.id));
  const { nextConfig, removedViews } = removeCustomRuleIds(prepared, materialized, idsToRemove, lineByOrderKey);

  return {
    ok: true,
    config: nextConfig,
    changed: removedViews.length > 0,
    removedCount: removedViews.length,
    removed: removedViews,
    state: describeCustomRules(nextConfig),
  };
}

export function deleteCustomRulesFromConfig(
  config: ConfigRecord,
  payload: CustomRuleDeletePayload
): CustomRuleDeleteResult {
  const materialized = materializeCustomRuleIds(readRawList(config, "customRules"));
  const prepared: ConfigRecord = { ...config, customRules: materialized };
  const { lineByOrderKey } = buildLineMap(prepared);

  const idsToDelete = new Set<string>();
  const matchSpecs: Array<{ type: CustomRule["type"]; value: string; target?: ProxyGroupRuleTarget }> = [];
  let hasSelector = false;

  if (payload.id !== undefined) {
    if (typeof payload.id !== "string" || !payload.id.trim()) {
      return { ok: false, status: 400, error: "id 必须是非空字符串" };
    }
    hasSelector = true;
    idsToDelete.add(payload.id.trim());
  }

  if (payload.ids !== undefined) {
    if (!Array.isArray(payload.ids) || !payload.ids.every((item) => typeof item === "string" && item.trim())) {
      return { ok: false, status: 400, error: "ids 必须是非空字符串数组" };
    }
    hasSelector = true;
    for (const id of payload.ids) idsToDelete.add(id.trim());
  }

  if (payload.type !== undefined || payload.value !== undefined) {
    if (typeof payload.type !== "string" || !isCustomRuleType(payload.type)) {
      return { ok: false, status: 400, error: `type 必须是 ${CUSTOM_RULE_TYPES.join(" / ")} 之一` };
    }
    if (typeof payload.value !== "string" || !payload.value.trim()) {
      return { ok: false, status: 400, error: "value 必须是非空字符串" };
    }
    hasSelector = true;
    matchSpecs.push({ type: payload.type, value: payload.value.trim() });
  }

  if (payload.line !== undefined) {
    if (typeof payload.line !== "string") {
      return { ok: false, status: 400, error: "line 必须是字符串" };
    }
    hasSelector = true;
    const spec = parseDeleteLineSpec(prepared, payload.line);
    if (!spec.ok) return { ok: false, status: 400, error: spec.error };
    matchSpecs.push(spec);
  }

  if (payload.lines !== undefined) {
    const rawLines =
      typeof payload.lines === "string"
        ? payload.lines.replace(/\r\n/g, "\n").split("\n")
        : Array.isArray(payload.lines) && payload.lines.every((item) => typeof item === "string")
          ? payload.lines
          : null;
    if (!rawLines) {
      return { ok: false, status: 400, error: "lines 必须是字符串或字符串数组" };
    }
    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) continue;
      hasSelector = true;
      const spec = parseDeleteLineSpec(prepared, trimmed);
      if (!spec.ok) return { ok: false, status: 400, error: spec.error };
      matchSpecs.push(spec);
    }
  }

  if (!hasSelector) {
    return { ok: false, status: 400, error: "请提供要删除的规则 id、line 或 type/value" };
  }

  const idsToRemove = new Set<string>();
  for (let index = 0; index < materialized.length; index += 1) {
    const parsed = parseCustomRuleEntry(materialized[index], index);
    if (!parsed) continue;
    const matchById = idsToDelete.has(parsed.id);
    const matchBySpec = matchSpecs.some((spec) => {
      if (parsed.type !== spec.type) return false;
      if (parsed.value.toLowerCase() !== spec.value.toLowerCase()) return false;
      if (spec.target === undefined) return true;
      return normalizeTargetForCompare(parsed.target) === normalizeTargetForCompare(spec.target);
    });
    if (matchById || matchBySpec) {
      idsToRemove.add(parsed.id);
    }
  }

  if (idsToRemove.size === 0) {
    return { ok: false, status: 404, error: "未找到匹配的自定义规则" };
  }

  const { nextConfig, removedViews } = removeCustomRuleIds(prepared, materialized, idsToRemove, lineByOrderKey);

  return {
    ok: true,
    config: nextConfig,
    deleted: removedViews,
    state: describeCustomRules(nextConfig),
  };
}

function parseTargetHostAndPort(
  input: RuleMatchTargetInput
):
  | {
      ok: true;
      url: string | null;
      host: string;
      port: number | null;
      hostType: "domain" | "ipv4" | "ipv6";
    }
  | { ok: false; error: string } {
  let explicitPort: number | null = null;
  if (input.port !== undefined && input.port !== null && input.port !== "") {
    const portNum = typeof input.port === "number" ? input.port : Number(input.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return { ok: false, error: "port 必须是 1–65535 的整数" };
    }
    explicitPort = portNum;
  }

  const rawUrl = typeof input.url === "string" ? input.url.trim() : "";
  const rawHost = typeof input.host === "string" ? input.host.trim() : "";

  if (!rawUrl && !rawHost) {
    return { ok: false, error: "请提供 url 或 host" };
  }

  let host = "";
  let port = explicitPort;
  let normalizedUrl: string | null = null;

  if (rawUrl) {
    if (parseIpv6ToBigInt(rawUrl) !== null && !rawUrl.includes("/")) {
      host = rawUrl.replace(/^\[|\]$/g, "").toLowerCase();
      normalizedUrl = rawUrl;
    } else {
      const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(rawUrl);
      const parseCandidate = hasScheme ? rawUrl : `https://${rawUrl}`;
      let parsed: URL;
      try {
        parsed = new URL(parseCandidate);
      } catch {
        return { ok: false, error: "url 格式无效" };
      }
      host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/u, "").toLowerCase();
      normalizedUrl = rawUrl;
      if (port === null) {
        if (parsed.port) {
          const parsedPort = Number(parsed.port);
          if (Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535) {
            port = parsedPort;
          }
        } else if (hasScheme) {
          if (parsed.protocol === "https:" || parsed.protocol === "wss:") port = 443;
          else if (parsed.protocol === "http:" || parsed.protocol === "ws:") port = 80;
        }
      }
    }
  } else {
    if (parseIpv6ToBigInt(rawHost) !== null) {
      host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
    } else {
      host = rawHost.replace(/\.+$/u, "").toLowerCase();
    }
  }

  if (!host || /[\s,/]/u.test(host)) {
    return { ok: false, error: "host 格式无效" };
  }

  const hostType: "domain" | "ipv4" | "ipv6" =
    parseIpv4ToUint32(host) !== null
      ? "ipv4"
      : parseIpv6ToBigInt(host) !== null
        ? "ipv6"
        : "domain";

  return { ok: true, url: normalizedUrl, host, port, hostType };
}

function matchIpv4Cidr(ipValue: number, cidr: string): boolean {
  const match = IPV4_CIDR_RE.exec(cidr.trim());
  if (!match) return false;
  const network = parseIpv4ToUint32(match.slice(1, 5).join("."));
  const prefix = Number(match[5]);
  if (network === null || prefix < 0 || prefix > 32) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return ((ipValue & mask) >>> 0) === ((network & mask) >>> 0);
}

function matchIpv6Cidr(ipValue: bigint, cidr: string): boolean {
  const slash = cidr.lastIndexOf("/");
  if (slash < 0) return false;
  const addr = cidr.slice(0, slash);
  const prefixText = cidr.slice(slash + 1);
  if (!/^\d{1,3}$/u.test(prefixText)) return false;
  const prefix = Number(prefixText);
  if (prefix < 0 || prefix > 128) return false;
  const network = parseIpv6ToBigInt(addr);
  if (network === null) return false;
  const fullMask = (1n << 128n) - 1n;
  const mask = prefix === 0 ? 0n : fullMask ^ ((1n << BigInt(128 - prefix)) - 1n);
  return (ipValue & mask) === (network & mask);
}

function matchPortSpec(port: number, spec: string): boolean {
  if (!isValidPortSpec(spec.trim())) return false;
  return spec
    .trim()
    .split("/")
    .some((segment) => {
      const [startText, endText] = segment.split("-");
      const start = Number(startText);
      const end = endText ? Number(endText) : start;
      return port >= start && port <= end;
    });
}

function matchRuleFields(
  type: CustomRule["type"],
  value: string,
  target: {
    host: string;
    port: number | null;
    hostType: "domain" | "ipv4" | "ipv6";
    ipv4: number | null;
    ipv6: bigint | null;
  }
): "matched" | "not-matched" | "unevaluated" {
  const normalizedValue = value.trim();
  switch (type) {
    case "DOMAIN":
      return target.hostType === "domain" && target.host === normalizedValue.toLowerCase()
        ? "matched"
        : "not-matched";
    case "DOMAIN-SUFFIX": {
      if (target.hostType !== "domain") return "not-matched";
      const suffix = normalizedValue.toLowerCase();
      return target.host === suffix || target.host.endsWith(`.${suffix}`)
        ? "matched"
        : "not-matched";
    }
    case "DOMAIN-KEYWORD":
      return target.hostType === "domain" && target.host.includes(normalizedValue.toLowerCase())
        ? "matched"
        : "not-matched";
    case "IP-CIDR":
      return target.ipv4 !== null && matchIpv4Cidr(target.ipv4, normalizedValue)
        ? "matched"
        : "not-matched";
    case "IP-CIDR6":
      return target.ipv6 !== null && matchIpv6Cidr(target.ipv6, normalizedValue)
        ? "matched"
        : "not-matched";
    case "DST-PORT":
      return target.port !== null && matchPortSpec(target.port, normalizedValue)
        ? "matched"
        : "not-matched";
    case "GEOSITE":
    case "GEOIP":
    case "PROCESS-NAME":
    case "SRC-PORT":
      return "unevaluated";
  }
}

export function matchConfigRules(config: ConfigRecord, input: RuleMatchTargetInput): RuleMatchResult {
  const parsedInput = parseTargetHostAndPort(input);
  if (!parsedInput.ok) return parsedInput;

  const targetInfo = {
    host: parsedInput.host,
    port: parsedInput.port,
    hostType: parsedInput.hostType,
    ipv4: parsedInput.hostType === "ipv4" ? parseIpv4ToUint32(parsedInput.host) : null,
    ipv6: parsedInput.hostType === "ipv6" ? parseIpv6ToBigInt(parsedInput.host) : null,
  };

  const options = buildRuleOptionsFromConfig(config);
  const { entries, lineByOrderKey } = buildLineMap(config);
  const customRuleByOrderKey = new Map(
    options.customRules.map((rule) => [getCustomRuleOrderKey(rule.id), rule])
  );

  const lastEntry = entries[entries.length - 1];
  const fallback: RuleMatchEntryView = lastEntry
    ? {
        line: entries.length,
        key: lastEntry.key,
        kind: lastEntry.kind,
        text: lastEntry.text,
        target: lastEntry.target,
      }
    : {
        line: 1,
        key: "special:match",
        kind: "special",
        text: "MATCH,DIRECT",
        target: "DIRECT",
      };

  const matches: RuleMatchEntryView[] = [];
  const unevaluatedSoFar: PrecedingRuleSetView[] = [];
  let precedingRuleSetsBeforeWinner: PrecedingRuleSetView[] | null = null;

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const lineNumber = index + 1;
    if (entry.key === "special:match") continue;

    if (entry.kind === "module" || entry.kind === "custom-rule-set" || entry.key === "special:experimental-cn") {
      unevaluatedSoFar.push({
        line: lineNumber,
        key: entry.key,
        kind: entry.kind,
        text: entry.text,
        summary: entry.summary,
        target: entry.target,
      });
      continue;
    }

    if (entry.kind === "special" && entry.key.startsWith("manual-domain:")) {
      const [rawType = "", rawValue = ""] = entry.text.split(",");
      if (isCustomRuleType(rawType) && matchRuleFields(rawType, rawValue, targetInfo) === "matched") {
        if (precedingRuleSetsBeforeWinner === null) {
          precedingRuleSetsBeforeWinner = [...unevaluatedSoFar];
        }
        matches.push({
          line: lineNumber,
          key: entry.key,
          kind: entry.kind,
          text: entry.text,
          target: entry.target,
        });
      }
      continue;
    }

    if (entry.kind === "special" && entry.key.startsWith("manual-process:")) {
      unevaluatedSoFar.push({
        line: lineNumber,
        key: entry.key,
        kind: entry.kind,
        text: entry.text,
        summary: entry.summary,
        target: entry.target,
      });
      continue;
    }

    if (entry.kind === "custom-rule") {
      const rule = customRuleByOrderKey.get(entry.key);
      if (!rule) continue;
      const outcome = matchRuleFields(rule.type, rule.value, targetInfo);
      if (outcome === "unevaluated") {
        unevaluatedSoFar.push({
          line: lineNumber,
          key: entry.key,
          kind: entry.kind,
          text: entry.text,
          summary: entry.summary,
          target: entry.target,
        });
      } else if (outcome === "matched") {
        if (precedingRuleSetsBeforeWinner === null) {
          precedingRuleSetsBeforeWinner = [...unevaluatedSoFar];
        }
        matches.push({
          line: lineNumber,
          key: entry.key,
          kind: entry.kind,
          text: entry.text,
          target: entry.target,
          rule: toViewItem(
            {
              id: rule.id,
              type: rule.type,
              value: rule.value,
              target: rule.target,
              noResolve: rule.noResolve,
            },
            config,
            lineByOrderKey
          ),
        });
      }
    }
  }

  const matched = matches[0] ?? fallback;
  const precedingRuleSets = precedingRuleSetsBeforeWinner ?? unevaluatedSoFar;
  const exact = precedingRuleSets.length === 0;
  const note = exact
    ? null
    : matches.length > 0
      ? `命中前存在 ${precedingRuleSets.length} 条规则集或 Geo/进程规则，需由 Clash 客户端本地规则库判定；若均未命中则匹配第 ${matched.line} 行规则。`
      : `当前未命中显式自定义规则，且前方存在 ${precedingRuleSets.length} 条规则集或 Geo/进程规则，需由 Clash 客户端本地规则库判定；若均未命中则回退到 ${fallback.text}。`;

  return {
    ok: true,
    input: {
      url: parsedInput.url,
      host: parsedInput.host,
      port: parsedInput.port,
      hostType: parsedInput.hostType,
    },
    exact,
    matched,
    matches,
    precedingRuleSets,
    fallback,
    note,
  };
}
