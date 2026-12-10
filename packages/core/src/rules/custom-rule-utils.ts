import type { CustomRule, CustomRuleSet } from "@subboost/core/types/config";

export const CUSTOM_RULE_TYPES = [
  "DOMAIN",
  "DOMAIN-SUFFIX",
  "DOMAIN-KEYWORD",
  "IP-CIDR",
  "IP-CIDR6",
  "GEOIP",
  "GEOSITE",
  "PROCESS-NAME",
  "DST-PORT",
  "SRC-PORT",
  "NETWORK",
  "AND",
  "OR",
  "NOT",
] as const satisfies readonly CustomRule["type"][];

const customRuleTypeSet = new Set<string>(CUSTOM_RULE_TYPES);
const LOGICAL_RULE_TYPES = new Set<string>(["AND", "OR", "NOT"]);
const IPV4_CIDR_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/u;
const PORT_SPEC_RE = /^\d{1,5}(?:-\d{1,5})?(?:\/\d{1,5}(?:-\d{1,5})?)*$/u;

export type LogicalCustomRuleType = "AND" | "OR" | "NOT";

export function isCustomRuleType(value: string): value is CustomRule["type"] {
  return customRuleTypeSet.has(value);
}

export function isLogicalRuleType(value: string): value is LogicalCustomRuleType {
  return LOGICAL_RULE_TYPES.has(value);
}

export type SplitRuleLineResult =
  | { ok: true; parts: string[] }
  | { ok: false; error: string };

/** 按顶层逗号切分单行规则，忽略双引号和圆括号内的逗号。 */
export function splitRuleLine(rawLine: string): SplitRuleLineResult {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  let parenDepth = 0;

  for (let index = 0; index < rawLine.length; index += 1) {
    const char = rawLine[index];
    if (char === "\"") {
      if (quoted && rawLine[index + 1] === "\"") {
        current += parenDepth > 0 ? "\"\"" : "\"";
        index += 1;
        continue;
      }
      if (parenDepth > 0) {
        current += char;
      }
      quoted = !quoted;
      continue;
    }
    if (!quoted) {
      if (char === "(") {
        parenDepth += 1;
      } else if (char === ")") {
        if (parenDepth === 0) {
          return { ok: false, error: "括号未闭合" };
        }
        parenDepth -= 1;
      } else if (char === "," && parenDepth === 0) {
        parts.push(current.trim());
        current = "";
        continue;
      }
    }
    current += char;
  }

  if (quoted) {
    return { ok: false, error: "引号未闭合" };
  }
  if (parenDepth !== 0) {
    return { ok: false, error: "括号未闭合" };
  }

  parts.push(current.trim());
  return { ok: true, parts };
}

export function parseIpv4ToUint32(value: string): number | null {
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

export function parseIpv6ToBigInt(value: string): bigint | null {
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

export function isValidPortSpec(value: string): boolean {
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

function hasOuterParens(value: string): boolean {
  if (!value.startsWith("(") || !value.endsWith(")")) return false;
  let depth = 0;
  let quoted = false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === "\"") {
      if (quoted && value[index + 1] === "\"") {
        index += 1;
        continue;
      }
      quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
      if (depth < 0) return false;
      if (depth === 0 && index < value.length - 1) return false;
    }
  }
  return !quoted && depth === 0;
}

function validateLogicalSubCondition(rawItem: string): string | null {
  const item = rawItem.trim();
  if (!hasOuterParens(item)) {
    return "复合规则的每个子条件需用括号包裹，例如 (NETWORK,UDP)";
  }
  const inner = item.slice(1, -1).trim();
  if (!inner) return "复合规则存在空子条件";
  const split = splitRuleLine(inner);
  if (!split.ok) return split.error;

  const parts = split.parts;
  if (parts.length < 2 || parts.length > 3) {
    return "子条件格式应为 (类型,值)，例如 (NETWORK,UDP)";
  }

  const subType = parts[0]?.trim() ?? "";
  const subValue = parts[1]?.trim() ?? "";
  if (!/^[A-Z][A-Z0-9-]*$/u.test(subType)) {
    return `复合规则子条件类型无效：${subType || "空"}`;
  }
  if (!subValue) {
    return `子条件 ${subType} 的匹配值不能为空`;
  }
  if (isLogicalRuleType(subType)) {
    if (parts.length > 2) return `子条件 ${subType} 不支持附加参数`;
    return validateLogicalRuleExpression(subType, subValue);
  }
  if (parts.length === 3 && parts[2]?.trim().toLowerCase() !== "no-resolve") {
    return `不支持的子条件尾列：${parts[2]}`;
  }
  if (isCustomRuleType(subType)) {
    return validateCustomRuleValue(subType, subValue);
  }
  return null;
}

function validateLogicalRuleExpression(op: LogicalCustomRuleType, value: string): string | null {
  if (/[\r\n]/u.test(value)) return "规则值不能包含换行";
  if (!hasOuterParens(value)) {
    return "复合规则需用外层括号包裹，例如 ((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP))";
  }
  const inner = value.slice(1, -1).trim();
  if (!inner) return "复合规则括号内不能为空";

  const split = splitRuleLine(inner);
  if (!split.ok) return split.error;
  const items = split.parts;

  if (op === "NOT") {
    if (items.length === 1 && items[0]?.trim().startsWith("(")) {
      return validateLogicalSubCondition(items[0]);
    }
    if (items.length >= 2 && !items[0]?.trim().startsWith("(")) {
      return validateLogicalSubCondition(value);
    }
    return "NOT 复合规则只能包含 1 个子条件，例如 ((GEOIP,CN))";
  }

  if (items.length < 2) {
    return `${op} 复合规则至少需要 2 个括号子条件，例如 ((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP))`;
  }
  for (const item of items) {
    const error = validateLogicalSubCondition(item);
    if (error) return error;
  }
  return null;
}

/** 校验自定义规则匹配值；前后端共用同一套语义约束。 */
export function validateCustomRuleValue(
  type: CustomRule["type"],
  rawValue: string,
  options: { emptyMessage?: string } = {}
): string | null {
  const value = rawValue.trim();
  if (!value) return options.emptyMessage ?? "规则值不能为空";

  if (isLogicalRuleType(type)) {
    return validateLogicalRuleExpression(type, value);
  }

  if (value.includes(",")) return "规则值不能包含逗号";
  // 进程名允许包含空格（如 Google Chrome），其余单条规则不允许空白或换行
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
  if (type === "NETWORK") {
    const lower = value.toLowerCase();
    if (lower !== "tcp" && lower !== "udp") {
      return "NETWORK 仅支持 tcp 或 udp";
    }
  }
  return null;
}

function toTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function toSlug(value: string): string {
  const parts: string[] = [];
  let pendingDash = false;
  for (const char of value.toLowerCase()) {
    const isAsciiLetterOrDigit = (char >= "a" && char <= "z") || (char >= "0" && char <= "9");
    if (isAsciiLetterOrDigit) {
      if (pendingDash && parts.length > 0) parts.push("-");
      parts.push(char);
      pendingDash = false;
    } else {
      pendingDash = true;
    }
  }
  return parts.length > 0 ? parts.join("") : "item";
}

function customRuleTargetToString(target: CustomRule["target"]): string {
  if (typeof target === "string") return target;
  return `${target.kind}:${target.id}`;
}

function buildDeterministicCustomRuleId(rule: Pick<CustomRule, "type" | "value" | "target">, index: number): string {
  return [
    "custom-rule",
    toSlug(rule.type),
    toSlug(rule.value).slice(0, 24),
    toSlug(customRuleTargetToString(rule.target)).slice(0, 24),
    String(index + 1),
  ].join("-");
}

export function createCustomRuleId(): string {
  return `custom-rule-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function ensureCustomRuleId(
  rule: Omit<CustomRule, "id"> & Partial<Pick<CustomRule, "id">>,
  index = 0
): CustomRule {
  const id = toTrimmedString(rule.id) || buildDeterministicCustomRuleId(rule, index);
  return {
    ...rule,
    id,
  };
}

export function ensureCustomRulesHaveIds(rules: CustomRule[] | Array<Omit<CustomRule, "id"> & Partial<Pick<CustomRule, "id">>>): CustomRule[] {
  return Array.isArray(rules) ? rules.map((rule, index) => ensureCustomRuleId(rule, index)) : [];
}

export function getCustomRuleOrderKey(ruleId: string): string {
  return `custom-rule:${ruleId}`;
}

export function getCustomRuleSetOrderKey(ruleSetId: string): string {
  return `custom-rule-set:${ruleSetId}`;
}

export function listEditableRuleOrderKeys(customRules: CustomRule[], customRuleSets: CustomRuleSet[] = []): string[] {
  const keys: string[] = [];
  for (const rule of ensureCustomRulesHaveIds(customRules)) {
    keys.push(getCustomRuleOrderKey(rule.id));
  }
  for (const ruleSet of customRuleSets) {
    const ruleSetId = toTrimmedString(ruleSet?.id);
    if (!ruleSetId) continue;
    keys.push(getCustomRuleSetOrderKey(ruleSetId));
  }
  return keys;
}
