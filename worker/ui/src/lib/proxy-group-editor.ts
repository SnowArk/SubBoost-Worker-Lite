/**
 * 分流代理组、自定义代理组与预设模板的纯编辑逻辑。
 */
import { DEFAULT_SUBBOOST_CONFIG } from "@subboost/core/config/defaults";
import { getModulesForTemplate, PROXY_GROUP_MODULES } from "@subboost/core/generator/proxy-groups";
import { resolveFullRuleOrder } from "@subboost/core/generator/rules";
import { normalizeProxyGroupAdvancedConfig } from "@subboost/core/proxy-group-advanced";
import { normalizeGroupNameWithDefaultEmoji } from "@subboost/core/proxy-group-name";
import { normalizeRuleModelFromConfig } from "@subboost/core/rules/rule-model";
import {
  DEFAULT_LOAD_BALANCE_STRATEGY,
  type CustomProxyGroup,
  type LoadBalanceStrategy,
  type ProxyGroupAdvancedConfig,
  type ProxyGroupGroupType,
  type TemplateType,
} from "@subboost/core/types/config";

export const RULE_BEHAVIOR_LABELS: Record<string, string> = {
  domain: "域名规则",
  ipcidr: "IP 段规则",
  classical: "混合规则",
};
import {
  buildRuleOptions,
  fromTargetValue,
  getEnabledModuleIds,
  readNameOverrides,
  type ConfigRecord,
  type RuleTargetValue,
} from "./rule-editor";

function isRecord(value: unknown): value is ConfigRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function withFullOrder(config: ConfigRecord): ConfigRecord {
  return { ...config, ruleOrder: resolveFullRuleOrder(buildRuleOptions(config)) };
}

export function readTemplateType(config: ConfigRecord): TemplateType {
  return config.template === "minimal" || config.template === "full" ? config.template : "standard";
}

export function applyTemplatePreset(config: ConfigRecord, template: TemplateType): ConfigRecord {
  const modules = getModulesForTemplate(template);
  const next: ConfigRecord = {
    ...config,
    template,
    enabledGroups: modules,
  };
  if (Array.isArray(config.enabledRules)) {
    next.enabledRules = [...modules];
  }
  return withFullOrder(next);
}

export function readRuleProviderBaseUrl(config: ConfigRecord): string {
  const value = typeof config.ruleProviderBaseUrl === "string" ? config.ruleProviderBaseUrl.trim() : "";
  return value || DEFAULT_SUBBOOST_CONFIG.ruleProviderBaseUrl;
}

export function setRuleProviderBaseUrl(config: ConfigRecord, nextUrl: string): ConfigRecord {
  const trimmed = nextUrl.trim();
  if (!trimmed || trimmed === DEFAULT_SUBBOOST_CONFIG.ruleProviderBaseUrl) {
    const { ruleProviderBaseUrl: _removed, ...rest } = config;
    return rest;
  }
  return { ...config, ruleProviderBaseUrl: trimmed };
}

export function setModuleNameOverride(config: ConfigRecord, moduleId: string, rawName: string): ConfigRecord {
  const mod = PROXY_GROUP_MODULES.find((item) => item.id === moduleId);
  if (!mod) return config;
  const overrides = { ...readNameOverrides(config) };
  const trimmed = rawName.trim();
  if (!trimmed || trimmed === mod.name) {
    delete overrides[moduleId];
  } else {
    overrides[moduleId] = trimmed;
  }
  const next = { ...config };
  if (Object.keys(overrides).length === 0) {
    delete next.proxyGroupNameOverrides;
  } else {
    next.proxyGroupNameOverrides = overrides;
  }
  return next;
}

export function readModuleAdvanced(config: ConfigRecord, moduleId: string): ProxyGroupAdvancedConfig {
  const map = isRecord(config.proxyGroupAdvanced) ? config.proxyGroupAdvanced : {};
  return normalizeProxyGroupAdvancedConfig(map[moduleId]);
}

export function setModuleAdvancedConfig(
  config: ConfigRecord,
  moduleId: string,
  advanced: ProxyGroupAdvancedConfig
): ConfigRecord {
  const map = isRecord(config.proxyGroupAdvanced) ? { ...config.proxyGroupAdvanced } : {};
  const normalized = normalizeProxyGroupAdvancedConfig(advanced);
  if (Object.keys(normalized).length === 0) {
    delete map[moduleId];
  } else {
    map[moduleId] = normalized;
  }
  const next = { ...config };
  if (Object.keys(map).length === 0) {
    delete next.proxyGroupAdvanced;
  } else {
    next.proxyGroupAdvanced = map;
  }
  return next;
}

export function readCustomProxyGroups(config: ConfigRecord): CustomProxyGroup[] {
  return normalizeRuleModelFromConfig(config).customProxyGroups;
}

export type CustomProxyGroupInput = {
  name: string;
  description?: string;
  groupType: ProxyGroupGroupType;
  strategy?: LoadBalanceStrategy;
  memberSource?: "filtered-nodes";
  includeInGroupMembers?: boolean;
  advanced?: ProxyGroupAdvancedConfig;
  enabled?: boolean;
};

function allocateCustomGroupId(name: string, usedIds: Set<string>): string {
  const slug = name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const base = slug || "custom-group";
  let candidate = base;
  for (let suffix = 2; usedIds.has(candidate); suffix += 1) {
    candidate = `${base}-${suffix}`;
  }
  return candidate;
}

export function saveCustomProxyGroup(
  config: ConfigRecord,
  input: CustomProxyGroupInput,
  editingId?: string
): ConfigRecord {
  const list = readCustomProxyGroups(config);
  const existing = editingId ? list.find((item) => item.id === editingId) : undefined;
  const { full, emoji } = normalizeGroupNameWithDefaultEmoji(input.name, existing?.emoji || "🧩");
  if (!full) return config;

  const advanced = normalizeProxyGroupAdvancedConfig(input.advanced);
  const id =
    existing?.id ??
    allocateCustomGroupId(full, new Set(list.map((item) => item.id)));

  const nextGroup: CustomProxyGroup = {
    id,
    name: full,
    emoji,
    ...(input.enabled === false ? { enabled: false } : {}),
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    ...(input.memberSource === "filtered-nodes" ? { memberSource: "filtered-nodes" as const } : {}),
    ...(input.includeInGroupMembers ? { includeInGroupMembers: true } : {}),
    groupType: input.groupType,
    ...(input.groupType === "load-balance"
      ? { strategy: input.strategy ?? DEFAULT_LOAD_BALANCE_STRATEGY }
      : {}),
    ...(Object.keys(advanced).length > 0 ? { advanced } : {}),
  };

  const nextList = existing
    ? list.map((item) => (item.id === editingId ? nextGroup : item))
    : [...list, nextGroup];

  return withFullOrder({ ...config, customProxyGroups: nextList });
}

export function setCustomProxyGroupEnabled(
  config: ConfigRecord,
  id: string,
  enabled: boolean
): ConfigRecord {
  const list = readCustomProxyGroups(config);
  const nextList = list.map((group) => {
    if (group.id !== id) return group;
    if (enabled) {
      const { enabled: _removed, ...rest } = group;
      return rest;
    }
    return { ...group, enabled: false };
  });
  return withFullOrder({ ...config, customProxyGroups: nextList });
}

export function deleteCustomProxyGroup(config: ConfigRecord, id: string): ConfigRecord {
  const list = readCustomProxyGroups(config);
  const nextList = list.filter((group) => group.id !== id);
  const next = { ...config };
  if (nextList.length === 0) {
    delete next.customProxyGroups;
  } else {
    next.customProxyGroups = nextList;
  }
  return withFullOrder(next);
}

export function setCustomRuleSetTarget(
  config: ConfigRecord,
  id: string,
  targetValue: RuleTargetValue
): ConfigRecord {
  const raw = Array.isArray(config.customRuleSets) ? config.customRuleSets : [];
  const nextRaw = raw.map((item) => {
    if (!isRecord(item) || String(item.id ?? "").trim() !== id) return item;
    return { ...item, target: fromTargetValue(targetValue) };
  });
  return withFullOrder({ ...config, customRuleSets: nextRaw });
}

export function summarizeEnabledTemplateMatch(config: ConfigRecord): TemplateType | "custom" {
  const enabled = new Set(getEnabledModuleIds(config));
  for (const preset of ["minimal", "standard", "full"] as const) {
    const target = getModulesForTemplate(preset);
    if (target.length === enabled.size && target.every((id) => enabled.has(id))) {
      return preset;
    }
  }
  return "custom";
}
