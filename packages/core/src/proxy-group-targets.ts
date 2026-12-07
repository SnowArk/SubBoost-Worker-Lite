import type {
  CustomProxyGroup,
  ProxyGroupMemberRef,
  ProxyGroupRuleTarget,
  ProxyGroupTargetRef,
} from "@subboost/core/types/config";

/** 链式代理出口组：引用形式与模块/自定义组一致，`id` 是链的 id，不是组名 */
export type ChainGroupRef = { id: string; name: string };

export function isProxyGroupTargetRef(value: unknown): value is ProxyGroupTargetRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    (item.kind === "module" || item.kind === "custom" || item.kind === "chain") &&
    typeof item.id === "string" &&
    Boolean(item.id.trim())
  );
}

export function normalizeProxyGroupTargetRef(value: unknown): ProxyGroupTargetRef | null {
  if (!isProxyGroupTargetRef(value)) return null;
  return { kind: value.kind, id: value.id.trim() };
}

export function parseProxyGroupTargetValue(value: string): ProxyGroupTargetRef | null {
  const trimmed = value.trim();
  for (const kind of ["module", "custom", "chain"] as const) {
    const prefix = `${kind}:`;
    if (!trimmed.startsWith(prefix)) continue;
    const id = trimmed.slice(prefix.length).trim();
    return id ? { kind, id } : null;
  }
  return null;
}

type ProxyGroupTargetOptions = {
  moduleNames: Record<string, string>;
  customProxyGroups?: CustomProxyGroup[];
  chainGroups?: ChainGroupRef[];
  literalTargetNames?: readonly string[];
};

export function normalizeProxyGroupRuleTarget(
  target: unknown,
  options: ProxyGroupTargetOptions
): ProxyGroupRuleTarget | null {
  if (typeof target !== "string") return normalizeProxyGroupTargetRef(target);
  const name = target.trim();
  if (!name) return null;
  const ref = parseProxyGroupTargetValue(name);
  if (!ref) return name;
  // 同名字面量组名优先于简写引用
  if (
    Object.values(options.moduleNames).some((value) => value.trim() === name) ||
    options.customProxyGroups?.some((group) => group.name.trim() === name) ||
    options.chainGroups?.some((group) => group.name.trim() === name) ||
    options.literalTargetNames?.some((value) => value.trim() === name)
  ) {
    return name;
  }
  return ref;
}

/** 解析规则所属的代理组容器，避免同名字面量与结构化引用混淆 */
export function resolveProxyGroupTargetContainer(
  target: ProxyGroupRuleTarget,
  options: ProxyGroupTargetOptions & { enabledModules?: readonly string[]; availablePolicyTargets?: readonly string[] }
): ProxyGroupTargetRef | null {
  const normalized = normalizeProxyGroupRuleTarget(target, options);
  const groups = options.customProxyGroups || [];
  const chains = options.chainGroups || [];
  if (!normalized) return null;
  if (typeof normalized !== "string") {
    const exists =
      normalized.kind === "module"
        ? Object.prototype.hasOwnProperty.call(options.moduleNames, normalized.id)
        : normalized.kind === "chain"
          ? chains.some((chain) => chain.id === normalized.id)
          : groups.some((group) => group.id === normalized.id);
    return exists ? normalized : null;
  }
  const custom = groups.filter((group) => group.name.trim() === normalized);
  const modules = Object.entries(options.moduleNames).filter(([, name]) => name.trim() === normalized);
  const activeCustom = custom.find((group) => group.enabled !== false);
  if (activeCustom) return { kind: "custom", id: activeCustom.id };
  const activeModule = modules.find(([id]) => !options.enabledModules || options.enabledModules.includes(id));
  if (activeModule) return { kind: "module", id: activeModule[0] };
  const chainMatch = chains.find((chain) => chain.name.trim() === normalized);
  if (chainMatch) return { kind: "chain", id: chainMatch.id };
  if (options.availablePolicyTargets?.includes(normalized)) return null;
  if (custom[0]) return { kind: "custom", id: custom[0].id };
  return modules[0] ? { kind: "module", id: modules[0][0] } : null;
}

export function isDisabledCustomProxyGroupTarget(
  target: ProxyGroupRuleTarget,
  options: ProxyGroupTargetOptions
): boolean {
  const disabled = (options.customProxyGroups || []).filter((group) => group.enabled === false);
  if (disabled.length === 0) return false;
  const normalized = normalizeProxyGroupRuleTarget(target, options);
  if (typeof normalized === "string") return disabled.some((group) => group.name.trim() === normalized);
  return normalized?.kind === "custom" && disabled.some((group) => group.id === normalized.id);
}

export function getProxyGroupTargetKey(target: ProxyGroupTargetRef): string {
  return `${target.kind}:${target.id}`;
}

export function getProxyGroupMemberKey(member: ProxyGroupMemberRef): string {
  switch (member.kind) {
    case "node":
      return `node:${member.name}`;
    case "module":
      return `module:${member.id}`;
    case "custom":
      return `custom:${member.id}`;
    case "chain":
      return `chain:${member.id}`;
    case "direct":
      return "direct:DIRECT";
    case "reject":
      return "reject:REJECT";
  }
}

export function resolveProxyGroupTargetName(
  target: ProxyGroupRuleTarget,
  options: ProxyGroupTargetOptions & { fallbackTarget?: string }
): string {
  const normalized = normalizeProxyGroupRuleTarget(target, options);
  if (!normalized) return options.fallbackTarget || "";
  if (typeof normalized === "string") return normalized;

  if (normalized.kind === "module") {
    const moduleName = Object.prototype.hasOwnProperty.call(options.moduleNames, normalized.id)
      ? options.moduleNames[normalized.id]
      : undefined;
    return (typeof moduleName === "string" ? moduleName.trim() : "") || options.fallbackTarget || "";
  }

  if (normalized.kind === "chain") {
    const chainName = (options.chainGroups || [])
      .find((group) => group.id === normalized.id)
      ?.name?.trim();
    return chainName || options.fallbackTarget || "";
  }

  const customName = (options.customProxyGroups || []).find((group) => group.id === normalized.id)?.name?.trim();
  return customName || options.fallbackTarget || "";
}

export function ruleTargetMatchesName(target: ProxyGroupRuleTarget, name: string): boolean {
  return typeof target === "string" && target.trim() === name.trim();
}
