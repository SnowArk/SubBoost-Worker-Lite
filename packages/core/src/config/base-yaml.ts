import yaml from "js-yaml";
import { buildDefaultBaseConfigPatch, DEFAULT_SUBBOOST_CONFIG } from "@subboost/core/config/defaults";
import { collectDnsPolicyEntries } from "@subboost/core/generator/yaml";
import type { RuleMode } from "@subboost/core/types/config";

export type BaseConfigRecord = Record<string, unknown>;

export const GENERATED_CONFIG_SECTION_KEYS = new Set(["proxies", "proxy-groups", "rule-providers", "rules"]);

export class BaseConfigYamlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BaseConfigYamlError";
  }
}

function isPlainObject(value: unknown): value is BaseConfigRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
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
 * 解析用户自定义的基础和 DNS 配置 YAML。
 */
export function parseBaseConfigYaml(configYaml: string): BaseConfigRecord {
  try {
    const parsed = yaml.load(configYaml) as unknown;
    if (!isPlainObject(parsed)) {
      throw new BaseConfigYamlError("基础和 DNS 配置必须是 YAML 对象（顶层 key/value 映射），不能是字符串、数组、数字、布尔值或 null。");
    }
    return parsed;
  } catch (error) {
    if (error instanceof BaseConfigYamlError) throw error;
    throw new BaseConfigYamlError(`基础和 DNS 配置 YAML 解析失败：${formatYamlParseError(error)}`);
  }
}

/**
 * 拒绝在基础和 DNS 配置中写入由生成器产出的段落。
 */
export function assertNoGeneratedSectionsInBaseConfig(baseConfig: BaseConfigRecord): void {
  const conflicts = [...GENERATED_CONFIG_SECTION_KEYS].filter((key) => baseConfig[key] !== undefined);
  if (conflicts.length === 0) return;
  throw new BaseConfigYamlError(
    `基础和 DNS 配置不能包含 ${conflicts.join(", ")}；这些段由 SubBoost 根据节点、代理组和规则生成。`
  );
}

function omitGeneratedSections(baseConfig: BaseConfigRecord): BaseConfigRecord {
  return Object.fromEntries(
    Object.entries(baseConfig).filter(
      ([key, value]) => value !== undefined && !GENERATED_CONFIG_SECTION_KEYS.has(key)
    )
  );
}

/**
 * 清理生成器负责的段落，并将顶层 nameserver-policy 合并到 dns.nameserver-policy。
 */
export function normalizeBaseConfigPatch(baseConfig: BaseConfigRecord): BaseConfigRecord {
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
 * 在管理端实时校验自定义基础和 DNS YAML，空白文本视为使用默认生成配置。
 */
export function validateBaseConfigYaml(configYaml: string): string | null {
  if (!configYaml.trim()) return null;
  try {
    const parsed = parseBaseConfigYaml(configYaml);
    assertNoGeneratedSectionsInBaseConfig(parsed);
    if (parsed.dns !== undefined && !isPlainObject(parsed.dns)) {
      return "基础和 DNS 配置中的 dns 必须是对象。";
    }
    if (parsed.listeners !== undefined && !Array.isArray(parsed.listeners)) {
      return "基础和 DNS 配置中的 listeners 必须是数组，才能与节点监听端口合并。";
    }
    if (parsed["proxy-providers"] !== undefined && !isPlainObject(parsed["proxy-providers"])) {
      return "基础和 DNS 配置中的 proxy-providers 必须是对象，才能与 URL 源 proxy-providers 合并。";
    }
    normalizeBaseConfigPatch(parsed);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * 将当前端口、局域网开关与规则模式对应的默认基础和 DNS 配置导出为可编辑 YAML。
 */
export function buildDefaultBaseConfigYaml(options: {
  mixedPort?: number;
  allowLan?: boolean;
  ruleMode?: RuleMode;
} = {}): string {
  const patch = buildDefaultBaseConfigPatch({
    mixedPort: options.mixedPort ?? DEFAULT_SUBBOOST_CONFIG.mixedPort,
    allowLan: options.allowLan ?? DEFAULT_SUBBOOST_CONFIG.allowLan,
    dnsMode: options.ruleMode,
  });
  return yaml
    .dump(patch, {
      lineWidth: 120,
      noRefs: true,
      sortKeys: false,
    })
    .trimEnd();
}
