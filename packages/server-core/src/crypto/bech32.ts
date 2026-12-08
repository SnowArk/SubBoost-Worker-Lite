import { validateXWingPublicKey, XWING_PK_BYTES, XWING_SEED_BYTES } from "./xwing";

/**
 * Bech32（BIP173）编解码，age 的 `age1…`、`age1pq1…` recipient 与私钥 identity 都用它。
 *
 * 与 BIP173 的两点差异，按 age 规范处理：
 * 1. data 部分不限制长度（age 的 PQ recipient 为 1216 字节）；
 * 2. 只接受 bech32 常量 1，不接受 bech32m——否则会把 bech32m 串误判成 age 公钥。
 */

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const BECH32_CONST = 1;
const CHECKSUM_VALUES = 6;
/** 纯属防御：age 现有 recipient 最长约 2 KB，超过就没必要再算 */
const MAX_LENGTH = 4096;

export class Bech32Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Bech32Error";
  }
}

function polymod(values: number[]): number {
  let checksum = 1;
  for (const value of values) {
    const top = checksum >>> 25;
    checksum = (((checksum & 0x1ffffff) << 5) ^ value) >>> 0;
    for (let index = 0; index < 5; index += 1) {
      if (((top >>> index) & 1) === 1) checksum = (checksum ^ GENERATOR[index]) >>> 0;
    }
  }
  return checksum >>> 0;
}

function hrpExpand(hrp: string): number[] {
  const codes: number[] = [];
  for (const char of hrp) codes.push(char.charCodeAt(0));
  const expanded: number[] = [];
  for (const code of codes) expanded.push(code >> 5);
  expanded.push(0);
  for (const code of codes) expanded.push(code & 31);
  return expanded;
}

function createChecksum(hrp: string, data: number[]): number[] {
  const values = [...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0];
  const remainder = (polymod(values) ^ BECH32_CONST) >>> 0;
  const checksum: number[] = [];
  for (let index = 0; index < CHECKSUM_VALUES; index += 1) {
    checksum.push((remainder >>> (5 * (CHECKSUM_VALUES - 1 - index))) & 31);
  }
  return checksum;
}

function convertBits(
  data: Uint8Array | number[],
  fromBits: number,
  toBits: number,
  pad: boolean
): number[] {
  let accumulator = 0;
  let bits = 0;
  const out: number[] = [];
  const maxValue = (1 << toBits) - 1;

  for (const value of data) {
    if (value < 0 || value >>> fromBits !== 0) throw new Bech32Error("数据超出位宽范围");
    accumulator = (accumulator << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      out.push((accumulator >>> bits) & maxValue);
    }
  }

  if (pad) {
    if (bits > 0) out.push((accumulator << (toBits - bits)) & maxValue);
  } else if (bits >= fromBits || ((accumulator << (toBits - bits)) & maxValue) !== 0) {
    // 尾部残余比特非零说明不是规范编码
    throw new Bech32Error("填充不合法");
  }
  return out;
}

function normalizeCase(value: string): string {
  const hasLower = /[a-z]/.test(value);
  const hasUpper = /[A-Z]/.test(value);
  if (hasLower && hasUpper) throw new Bech32Error("不能大小写混用");
  return value.toLowerCase();
}

/** 把 8 位字节编码成 bech32 串（hrp 必须是小写） */
export function bech32Encode(hrp: string, payload: Uint8Array): string {
  if (!hrp || hrp !== hrp.toLowerCase()) throw new Bech32Error("hrp 必须是小写非空字符串");
  const data = convertBits(payload, 8, 5, true);
  const combined = [...data, ...createChecksum(hrp, data)];
  let out = `${hrp}1`;
  for (const value of combined) out += CHARSET[value];
  return out;
}

/** 解码 bech32 串，返回 hrp 与还原后的字节；校验和、大小写、填充全部严格校验 */
export function bech32Decode(value: string): { hrp: string; payload: Uint8Array } {
  if (typeof value !== "string") throw new Bech32Error("bech32 值必须是字符串");
  const trimmed = value.trim();
  if (!trimmed) throw new Bech32Error("bech32 值为空");
  if (trimmed.length > MAX_LENGTH) throw new Bech32Error("bech32 值过长");

  for (const char of trimmed) {
    const code = char.charCodeAt(0);
    if (code < 33 || code > 126) throw new Bech32Error("bech32 含不可打印字符");
  }

  const normalized = normalizeCase(trimmed);
  const separator = normalized.lastIndexOf("1");
  if (separator < 1) throw new Bech32Error("缺少分隔符或 hrp 为空");
  if (normalized.length - separator - 1 < CHECKSUM_VALUES) throw new Bech32Error("数据过短");

  const hrp = normalized.slice(0, separator);
  const data: number[] = [];
  for (const char of normalized.slice(separator + 1)) {
    const index = CHARSET.indexOf(char);
    if (index < 0) throw new Bech32Error("含非 bech32 字符");
    data.push(index);
  }

  const polymodResult = polymod([...hrpExpand(hrp), ...data]);
  if (polymodResult !== BECH32_CONST) throw new Bech32Error("校验和错误");

  return {
    hrp,
    payload: new Uint8Array(convertBits(data.slice(0, data.length - CHECKSUM_VALUES), 5, 8, false)),
  };
}

const AGE_RECIPIENT_HRP = "age";
const AGE_PQ_RECIPIENT_HRP = "age1pq";
const AGE_SECRET_KEY_HRP = "age-secret-key-";
const AGE_PQ_SECRET_KEY_HRP = "age-secret-key-pq-";
const AGE_KEY_BYTES = 32;

export type AgeKeyType = "x25519" | "mlkem768x25519";

export type ParsedAgeRecipient = {
  type: AgeKeyType;
  publicKey: Uint8Array;
};

export type ParsedAgeSecretKey = {
  type: AgeKeyType;
  secretKey: Uint8Array;
};

/** 把 32 字节 X25519 公钥编码成 `age1…` */
export function encodeAgeRecipient(publicKey: Uint8Array): string {
  if (publicKey.byteLength !== AGE_KEY_BYTES) throw new Bech32Error("age 公钥必须是 32 字节");
  return bech32Encode(AGE_RECIPIENT_HRP, publicKey);
}

/** 把 1216 字节 X-Wing 公钥编码成 `age1pq1…` */
export function encodeAgePqRecipient(publicKey: Uint8Array): string {
  try {
    validateXWingPublicKey(publicKey);
  } catch (err) {
    throw new Bech32Error(err instanceof Error ? err.message : "age PQ 公钥不合法");
  }
  return bech32Encode(AGE_PQ_RECIPIENT_HRP, publicKey);
}

/** 解析 `age1…` 或 `age1pq1…` 公钥，校验前缀与载荷长度/合法性 */
export function decodeAnyAgeRecipient(recipient: string): ParsedAgeRecipient {
  if (typeof recipient !== "string") throw new Bech32Error("bech32 值必须是字符串");
  // age 自己的前缀检查区分大小写：只认全小写
  if (recipient.trim() !== recipient.trim().toLowerCase()) {
    throw new Bech32Error("age 公钥必须全小写");
  }
  const { hrp, payload } = bech32Decode(recipient);
  if (hrp === AGE_RECIPIENT_HRP) {
    if (payload.byteLength !== AGE_KEY_BYTES) throw new Bech32Error("age 公钥长度必须是 32 字节");
    return { type: "x25519", publicKey: payload };
  }
  if (hrp === AGE_PQ_RECIPIENT_HRP) {
    if (payload.byteLength !== XWING_PK_BYTES) {
      throw new Bech32Error(`age PQ 公钥长度必须是 ${XWING_PK_BYTES} 字节`);
    }
    try {
      validateXWingPublicKey(payload);
    } catch (err) {
      throw new Bech32Error(err instanceof Error ? err.message : "age PQ 公钥不合法");
    }
    return { type: "mlkem768x25519", publicKey: payload };
  }
  throw new Bech32Error("不是 age 公钥（hrp 必须是 age 或 age1pq）");
}

/** 解析 `age1…`，返回 32 字节 X25519 公钥 */
export function decodeAgeRecipient(recipient: string): Uint8Array {
  const parsed = decodeAnyAgeRecipient(recipient);
  if (parsed.type !== "x25519") {
    throw new Bech32Error("不是传统 X25519 age 公钥（hrp 必须是 age）");
  }
  return parsed.publicKey;
}

/** 解析 `age1pq1…`，返回 1216 字节 MLKEM768-X25519 公钥 */
export function decodeAgePqRecipient(recipient: string): Uint8Array {
  const parsed = decodeAnyAgeRecipient(recipient);
  if (parsed.type !== "mlkem768x25519") {
    throw new Bech32Error("不是后量子 age 公钥（hrp 必须是 age1pq）");
  }
  return parsed.publicKey;
}

/** 解析 `AGE-SECRET-KEY-1…` 或 `AGE-SECRET-KEY-PQ-1…` 私钥 */
export function decodeAnyAgeSecretKey(secretKey: string): ParsedAgeSecretKey {
  if (typeof secretKey !== "string") throw new Bech32Error("bech32 值必须是字符串");
  // age 只认全大写的私钥前缀
  if (secretKey.trim() !== secretKey.trim().toUpperCase()) {
    throw new Bech32Error("age 私钥必须全大写");
  }
  const { hrp, payload } = bech32Decode(secretKey);
  if (hrp === AGE_SECRET_KEY_HRP) {
    if (payload.byteLength !== AGE_KEY_BYTES) throw new Bech32Error("age 私钥长度必须是 32 字节");
    return { type: "x25519", secretKey: payload };
  }
  if (hrp === AGE_PQ_SECRET_KEY_HRP) {
    if (payload.byteLength !== XWING_SEED_BYTES) {
      throw new Bech32Error(`age PQ 私钥种子长度必须是 ${XWING_SEED_BYTES} 字节`);
    }
    return { type: "mlkem768x25519", secretKey: payload };
  }
  throw new Bech32Error("不是 age 私钥（hrp 必须是 AGE-SECRET-KEY- 或 AGE-SECRET-KEY-PQ-）");
}

/** 解析 `AGE-SECRET-KEY-1…`，返回 32 字节 X25519 私钥（仅测试与本地解密用） */
export function decodeAgeSecretKey(secretKey: string): Uint8Array {
  const parsed = decodeAnyAgeSecretKey(secretKey);
  if (parsed.type !== "x25519") {
    throw new Bech32Error("不是传统 X25519 age 私钥（hrp 必须是 AGE-SECRET-KEY-）");
  }
  return parsed.secretKey;
}

/** 解析 `AGE-SECRET-KEY-PQ-1…`，返回 32 字节 X-Wing 种子（仅测试与本地解密用） */
export function decodeAgePqSecretKey(secretKey: string): Uint8Array {
  const parsed = decodeAnyAgeSecretKey(secretKey);
  if (parsed.type !== "mlkem768x25519") {
    throw new Bech32Error("不是后量子 age 私钥（hrp 必须是 AGE-SECRET-KEY-PQ-）");
  }
  return parsed.secretKey;
}
