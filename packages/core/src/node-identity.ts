import type { ParsedNode } from "@subboost/core/types/node";

export interface NodeContentKeyOptions {
  ignoreServer?: boolean;
  ignorePort?: boolean;
  ignoreSni?: boolean;
  ignoreServername?: boolean;
  /**
   * 把 Reality 会轮换的字段算进指纹（默认关闭）。
   * 关闭时排除 servername、sni、short-id、spider-x 等轮换握手参数，
   * 打开时按旧规则计算，用于对历史保存的键做兼容回退。
   */
  includeRealityRotation?: boolean;
}

/**
 * Reality 中会被上游轮换、但不代表节点身份的 reality-opts 字段。
 * public-key 仍保留在身份中。
 */
export const REALITY_VOLATILE_OPTS_KEYS = new Set(["short-id", "spider-x", "spiderX", "spider_x"]);

/**
 * 判断对象是否为 Reality 身份配置：reality-opts 为对象且包含非空 public-key 或 short-id。
 */
export function isRealityIdentity(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const isNonEmptyString = (input: unknown): boolean =>
    typeof input === "string" && input.trim().length > 0;
  return isNonEmptyString(record["public-key"]) || isNonEmptyString(record["short-id"]);
}

function serializeStableJson(
  value: unknown,
  options: { skipUnderscoreKeys: boolean; stripRealityRotation: boolean }
): string {
  const seen = new WeakSet<object>();

  const normalize = (input: unknown, skipKeys?: ReadonlySet<string>): unknown => {
    if (!input || typeof input !== "object") return input;
    if (seen.has(input as object)) return null;
    seen.add(input as object);

    if (Array.isArray(input)) return input.map((item) => normalize(item));

    const obj = input as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    // 任意嵌套层（含 xhttp-opts.download-settings）都可能携带 Reality 配置
    const stripReality = options.stripRealityRotation && isRealityIdentity(obj["reality-opts"]);
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      if (options.skipUnderscoreKeys && key.startsWith("_")) continue;
      if (skipKeys?.has(key)) continue;
      if (stripReality && (key === "servername" || key === "sni")) continue;
      out[key] =
        stripReality && key === "reality-opts"
          ? normalize(obj[key], REALITY_VOLATILE_OPTS_KEYS)
          : normalize(obj[key]);
    }
    return out;
  };

  return JSON.stringify(normalize(value));
}

export function stableJsonStringify(value: unknown): string {
  return serializeStableJson(value, { skipUnderscoreKeys: false, stripRealityRotation: false });
}

export function buildNodeContentKey(
  node: ParsedNode,
  opts?: NodeContentKeyOptions
): string {
  const record = node as unknown as Record<string, unknown>;
  const filtered = Object.fromEntries(
    Object.entries(record).filter(([key]) => {
      if (key === "name" || key === "_meta" || key.startsWith("_")) return false;
      if (opts?.ignoreServer && key === "server") return false;
      if (opts?.ignorePort && key === "port") return false;
      if (opts?.ignoreSni && key === "sni") return false;
      if (opts?.ignoreServername && key === "servername") return false;
      return true;
    })
  );

  // 节点内部字段以及 Reality 轮换握手参数不属于节点稳定身份。
  return serializeStableJson(filtered, {
    skipUnderscoreKeys: true,
    stripRealityRotation: opts?.includeRealityRotation !== true,
  });
}

export function buildScopedNodeIdentityKey(scope: string, node: ParsedNode): string {
  return `${scope.trim()}\u0000${buildNodeContentKey(node)}`;
}
