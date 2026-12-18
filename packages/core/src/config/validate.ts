import type { UserConfig } from "@subboost/core/types/config";

/**
 * `PUT /api/config` 的写入校验。
 *
 * 生成侧的 `buildGenerateOptionsFromConfig` 对任何脏值都是「回退到默认值」，
 * 于是把 `mixedPort` 写成字符串、把布尔开关写成 `"false"` 也会被原样存进 KV，
 * 之后每次生成都靠兜底，用户只在预览状态行里看到一句模糊的提示。这里在写入前拦下来。
 *
 * 三条边界：
 * - 只校验**已知字段的形状**，未知键原样保留（前向兼容：老版本写下的配置里可能有已废弃字段）。
 * - 不做「必填」校验：只写了部分字段的配置一直是被接受的，收紧会造成升级即不可保存。
 * - 不复刻生成侧的归一化逻辑，那是运行时的事；这里只管「类型明显不对」。
 *
 * 覆盖度由编译期护栏保证：`ConfigFieldCoverage` 会在 `UserConfig` 出现未登记字段时编译失败。
 */

export type ConfigFieldSpec =
  | { kind: "string"; maxLength?: number }
  | { kind: "number"; integer?: boolean; min?: number; max?: number }
  | { kind: "boolean" }
  | { kind: "string[]" }
  | { kind: "numberRecord" }
  | { kind: "stringRecord" }
  | { kind: "array" }
  | { kind: "object" }
  | { kind: "enum"; values: readonly string[] };

const RULE_MODES = ["generic", "clash-meta"] as const;
const TEMPLATES = ["minimal", "standard", "full"] as const;
const AUTO_SELECT_STRATEGIES = ["url-test", "fallback", "load-balance"] as const;

/** DNS 基础段是整段 YAML 文本，给一个比 body 上限小的独立预算 */
export const MAX_DNS_YAML_LENGTH = 256 * 1024;
/** URL 类字段的长度上限，够容纳带查询串的长订阅地址 */
export const MAX_CONFIG_URL_LENGTH = 2048;

export const CONFIG_FIELD_SPECS = {
  // 分组
  enabledGroups: { kind: "string[]" },
  proxyGroupOrder: { kind: "string[]" },
  proxyGroupNameOverrides: { kind: "stringRecord" },
  proxyGroupAdvanced: { kind: "object" },
  proxyGroupAdvancedModeEnabled: { kind: "boolean" },
  customProxyGroups: { kind: "array" },
  groupListeners: { kind: "array" },
  dialerProxyGroups: { kind: "array" },
  // 规则
  enabledRules: { kind: "string[]" },
  customRules: { kind: "array" },
  customRuleSets: { kind: "array" },
  builtinRuleEdits: { kind: "object" },
  ruleOrder: { kind: "string[]" },
  manualDomains: { kind: "object" },
  manualProcessRules: { kind: "string[]" },
  steamViaProxy: { kind: "boolean" },
  steamDownloadViaProxy: { kind: "boolean" },
  ruleProviderBaseUrl: { kind: "string", maxLength: MAX_CONFIG_URL_LENGTH },
  ruleProviderProxy: { kind: "object" },
  urlTestLazy: { kind: "boolean" },
  urlTestTolerance: { kind: "number", integer: true, min: 0, max: 5000 },
  ruleMode: { kind: "enum", values: RULE_MODES },
  dnsMode: { kind: "enum", values: RULE_MODES },
  dnsYaml: { kind: "string", maxLength: MAX_DNS_YAML_LENGTH },
  cnIpNoResolve: { kind: "boolean" },
  experimentalCnUseCnRuleSet: { kind: "boolean" },
  // 基础配置
  mixedPort: { kind: "number", integer: true, min: 1, max: 65535 },
  allowLan: { kind: "boolean" },
  listenerPorts: { kind: "numberRecord" },
  // 探测与模板
  testUrl: { kind: "string", maxLength: MAX_CONFIG_URL_LENGTH },
  testInterval: { kind: "number", integer: true, min: 1, max: 86400 },
  autoSelectStrategy: { kind: "enum", values: AUTO_SELECT_STRATEGIES },
  template: { kind: "enum", values: TEMPLATES },
  // 聚合与节点管理
  proxyChains: { kind: "array" },
  nodeOrder: { kind: "string[]" },
  disabledNodes: { kind: "string[]" },
  nodeNameFilter: { kind: "object" },
} as const satisfies Record<string, ConfigFieldSpec>;

type AssertNever<T extends never> = T;

/** 编译期护栏：`UserConfig` 新增字段而上面没登记时这一行编译失败 */
export type ConfigFieldCoverage = AssertNever<
  Exclude<keyof UserConfig, keyof typeof CONFIG_FIELD_SPECS>
>;

export type ConfigValidationIssue = {
  /** 顶层字段名；空串表示整个 body 的问题 */
  path: string;
  message: string;
};

export type ConfigValidationResult =
  | { ok: true; config: Record<string, unknown> }
  | { ok: false; issues: ConfigValidationIssue[] };

/** 一次最多报这么多条，避免把整个 body 的每个键都回给调用方 */
const MAX_ISSUES = 6;

export function validateConfigInput(input: unknown): ConfigValidationResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, issues: [{ path: "", message: "配置必须是 JSON 对象" }] };
  }

  const config = input as Record<string, unknown>;
  const issues: ConfigValidationIssue[] = [];
  for (const key of Object.keys(CONFIG_FIELD_SPECS)) {
    if (!(key in config)) continue;
    const issue = checkField(key, config[key], CONFIG_FIELD_SPECS[key as keyof typeof CONFIG_FIELD_SPECS]);
    if (issue) issues.push(issue);
    if (issues.length >= MAX_ISSUES) break;
  }

  return issues.length > 0 ? { ok: false, issues } : { ok: true, config };
}

function issue(path: string, message: string): ConfigValidationIssue {
  return { path, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function checkField(path: string, value: unknown, spec: ConfigFieldSpec): ConfigValidationIssue | null {
  switch (spec.kind) {
    case "string": {
      if (typeof value !== "string") return issue(path, "必须是字符串");
      if (spec.maxLength !== undefined && value.length > spec.maxLength) {
        return issue(path, `长度不能超过 ${spec.maxLength} 个字符`);
      }
      return null;
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return issue(path, "必须是数字");
      if (spec.integer && !Number.isInteger(value)) return issue(path, "必须是整数");
      if (spec.min !== undefined && value < spec.min) return issue(path, `不能小于 ${spec.min}`);
      if (spec.max !== undefined && value > spec.max) return issue(path, `不能大于 ${spec.max}`);
      return null;
    }
    case "boolean":
      return typeof value === "boolean" ? null : issue(path, "必须是布尔值");
    case "string[]":
      return Array.isArray(value) && value.every((item) => typeof item === "string")
        ? null
        : issue(path, "必须是字符串数组");
    case "numberRecord":
      return isRecord(value) && Object.values(value).every((item) => typeof item === "number")
        ? null
        : issue(path, "必须是「字符串 → 数字」的对象");
    case "stringRecord":
      return isRecord(value) && Object.values(value).every((item) => typeof item === "string")
        ? null
        : issue(path, "必须是「字符串 → 字符串」的对象");
    case "array":
      return Array.isArray(value) ? null : issue(path, "必须是数组");
    case "object":
      return isRecord(value) ? null : issue(path, "必须是对象");
    case "enum":
      return typeof value === "string" && spec.values.includes(value)
        ? null
        : issue(path, `必须是 ${spec.values.join(" / ")} 之一`);
  }
}
