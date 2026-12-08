import { bytesEqual, concatBytes } from "./bytes";
import { createShake128, sha3_256, sha3_512, shake256 } from "./sha3";

/**
 * ML-KEM-768（NIST FIPS 203）。
 *
 * 与 x25519.ts 同理，WebCrypto 对 ML-KEM-768 的支持在 Workers、Node 与浏览器之间并不一致，
 * 因此按 FIPS 203 自行实现，用于支持 age1pq1...（mlkem768x25519）后量子收件人。
 */

const N = 256;
const Q = 3329;
const K = 3;
const ETA = 2;
const DU = 10;
const DV = 4;
const ROOT_OF_UNITY = 17;
const INV_128 = 3303; // 128^-1 mod 3329
const BARRETT_MULTIPLIER = 5039; // floor(2^24 / 3329)
const BARRETT_DIVISOR = 16777216; // 2^24

export const MLKEM768_EK_BYTES = 1184;
export const MLKEM768_DK_BYTES = 2400;
export const MLKEM768_CT_BYTES = 1088;
export const MLKEM768_SS_BYTES = 32;
export const MLKEM768_SEED_BYTES = 64;

const ENCODING_12_BYTES = (N * 12) / 8; // 384
const ENCODING_10_BYTES = (N * DU) / 8; // 320
const ENCODING_4_BYTES = (N * DV) / 8; // 128

/** 预计算 zetas[k] = 17^(BitRev_7(k)) mod 3329（FIPS 203 §4.3） */
const ZETAS = new Uint16Array(128);
{
  const powers = new Uint16Array(128);
  powers[0] = 1;
  for (let i = 1; i < 128; i += 1) {
    powers[i] = (powers[i - 1] * ROOT_OF_UNITY) % Q;
  }
  for (let i = 0; i < 128; i += 1) {
    let rev = 0;
    for (let bit = 0; bit < 7; bit += 1) {
      rev = (rev << 1) | ((i >>> bit) & 1);
    }
    ZETAS[i] = powers[rev];
  }
}

type Poly = Uint16Array;

function fieldReduceOnce(a: number): number {
  const diff = a - Q;
  // a 在 [0, 2q) 时，diff < 0 说明无需减 q
  const mask = diff >> 31;
  return (a & mask) | (diff & ~mask);
}

function fieldAdd(a: number, b: number): number {
  return fieldReduceOnce(a + b);
}

function fieldSub(a: number, b: number): number {
  return fieldReduceOnce(a - b + Q);
}

function fieldReduce(a: number): number {
  // a * 5039 可能超过 32 位，不能用位右移，必须用浮点除法截断
  const quotient = Math.floor((a * BARRETT_MULTIPLIER) / BARRETT_DIVISOR);
  return fieldReduceOnce(a - quotient * Q);
}

function fieldMul(a: number, b: number): number {
  return fieldReduce(a * b);
}

function compress(x: number, d: number): number {
  const dividend = x << d;
  let quotient = Math.floor((dividend * BARRETT_MULTIPLIER) / BARRETT_DIVISOR);
  const remainder = dividend - quotient * Q;
  quotient += ((1664 - remainder) >> 31) & 1;
  quotient += ((Q + 1664 - remainder) >> 31) & 1;
  return quotient & ((1 << d) - 1);
}

function decompress(y: number, d: number): number {
  const dividend = y * Q;
  return (dividend >> d) + ((dividend >> (d - 1)) & 1);
}

function polyAdd(a: Poly, b: Poly): Poly {
  const out = new Uint16Array(N);
  for (let i = 0; i < N; i += 1) out[i] = fieldAdd(a[i], b[i]);
  return out;
}

function polySub(a: Poly, b: Poly): Poly {
  const out = new Uint16Array(N);
  for (let i = 0; i < N; i += 1) out[i] = fieldSub(a[i], b[i]);
  return out;
}

/** ByteEncode_d（FIPS 203 Alg 5）：将 256 个 d 位整数按小端比特序编码为 32*d 字节 */
function byteEncode(f: Poly, d: number): Uint8Array {
  const out = new Uint8Array((N * d) / 8);
  let acc = 0;
  let bits = 0;
  let bytePos = 0;
  const mask = (1 << d) - 1;
  for (let i = 0; i < N; i += 1) {
    acc |= (f[i] & mask) << bits;
    bits += d;
    while (bits >= 8) {
      out[bytePos] = acc & 0xff;
      bytePos += 1;
      acc >>>= 8;
      bits -= 8;
    }
  }
  return out;
}

/** ByteDecode_d（FIPS 203 Alg 6）；d=12 时保留原值供调用方做 < q 校验 */
function byteDecode(bytes: Uint8Array, d: number): Poly {
  const out = new Uint16Array(N);
  let acc = 0;
  let bits = 0;
  let polyPos = 0;
  const mask = (1 << d) - 1;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    acc |= bytes[i] << bits;
    bits += 8;
    while (bits >= d) {
      out[polyPos] = acc & mask;
      polyPos += 1;
      acc >>>= d;
      bits -= d;
    }
  }
  return out;
}

/** NTT（FIPS 203 Alg 9） */
function ntt(input: Poly): Poly {
  const f = input.slice();
  let k = 1;
  for (let len = 128; len >= 2; len >>>= 1) {
    for (let start = 0; start < N; start += 2 * len) {
      const zeta = ZETAS[k];
      k += 1;
      for (let j = start; j < start + len; j += 1) {
        const t = fieldMul(zeta, f[j + len]);
        f[j + len] = fieldSub(f[j], t);
        f[j] = fieldAdd(f[j], t);
      }
    }
  }
  return f;
}

/** 逆 NTT（FIPS 203 Alg 10） */
function inverseNtt(input: Poly): Poly {
  const f = input.slice();
  let k = 127;
  for (let len = 2; len <= 128; len <<= 1) {
    for (let start = 0; start < N; start += 2 * len) {
      const zeta = ZETAS[k];
      k -= 1;
      for (let j = start; j < start + len; j += 1) {
        const t = f[j];
        f[j] = fieldAdd(t, f[j + len]);
        f[j + len] = fieldMul(zeta, f[j + len] - t + Q);
      }
    }
  }
  for (let i = 0; i < N; i += 1) {
    f[i] = fieldMul(f[i], INV_128);
  }
  return f;
}

/** MultiplyNTTs 累加到 acc（FIPS 203 Alg 11 & 12） */
function nttMulAdd(acc: Poly, a: Poly, b: Poly): void {
  for (let i = 0; i < 64; i += 1) {
    const gamma = ZETAS[64 + i];
    const i0 = 4 * i;
    const i1 = i0 + 1;
    const i2 = i0 + 2;
    const i3 = i0 + 3;

    const a0 = a[i0];
    const a1 = a[i1];
    const b0 = b[i0];
    const b1 = b[i1];
    const c0 = fieldAdd(fieldMul(a0, b0), fieldMul(fieldMul(a1, b1), gamma));
    const c1 = fieldAdd(fieldMul(a0, b1), fieldMul(a1, b0));
    acc[i0] = fieldAdd(acc[i0], c0);
    acc[i1] = fieldAdd(acc[i1], c1);

    const a2 = a[i2];
    const a3 = a[i3];
    const b2 = b[i2];
    const b3 = b[i3];
    const negGamma = Q - gamma;
    const c2 = fieldAdd(fieldMul(a2, b2), fieldMul(fieldMul(a3, b3), negGamma));
    const c3 = fieldAdd(fieldMul(a2, b3), fieldMul(a3, b2));
    acc[i2] = fieldAdd(acc[i2], c2);
    acc[i3] = fieldAdd(acc[i3], c3);
  }
}

/** SampleNTT（FIPS 203 Alg 7） */
function sampleNtt(rho: Uint8Array, j: number, i: number): Poly {
  const xof = createShake128().update(rho).update(new Uint8Array([j, i]));
  const out = new Uint16Array(N);
  const block = new Uint8Array(168);
  let count = 0;
  while (count < N) {
    xof.squeezeInto(block);
    for (let pos = 0; pos < block.byteLength && count < N; pos += 3) {
      const b0 = block[pos];
      const b1 = block[pos + 1];
      const b2 = block[pos + 2];
      const d1 = b0 | ((b1 & 0x0f) << 8);
      const d2 = (b1 >>> 4) | (b2 << 4);
      if (d1 < Q) {
        out[count] = d1;
        count += 1;
      }
      if (d2 < Q && count < N) {
        out[count] = d2;
        count += 1;
      }
    }
  }
  return out;
}

function sampleMatrix(rho: Uint8Array): Poly[] {
  const matrix: Poly[] = new Array(K * K);
  for (let i = 0; i < K; i += 1) {
    for (let j = 0; j < K; j += 1) {
      matrix[i * K + j] = sampleNtt(rho, j, i);
    }
  }
  return matrix;
}

/** SamplePolyCBD_2（FIPS 203 Alg 8，ML-KEM-768 的 η₁=η₂=2） */
function samplePolyCbd2(sigma: Uint8Array, nonce: number): Poly {
  const prf = shake256(concatBytes(sigma, new Uint8Array([nonce])), 64 * ETA);
  const out = new Uint16Array(N);
  for (let i = 0; i < prf.byteLength; i += 1) {
    const byte = prf[i];
    const x0 = (byte & 1) + ((byte >>> 1) & 1);
    const y0 = ((byte >>> 2) & 1) + ((byte >>> 3) & 1);
    out[2 * i] = fieldSub(x0, y0);

    const x1 = ((byte >>> 4) & 1) + ((byte >>> 5) & 1);
    const y1 = ((byte >>> 6) & 1) + ((byte >>> 7) & 1);
    out[2 * i + 1] = fieldSub(x1, y1);
  }
  return out;
}

type ParsedEncryptionKey = {
  t: Poly[];
  rho: Uint8Array;
  a: Poly[];
  h: Uint8Array;
};

function parseEncryptionKey(ek: Uint8Array): ParsedEncryptionKey {
  if (ek.byteLength !== MLKEM768_EK_BYTES) {
    throw new Error(`ML-KEM-768 公钥长度必须是 ${MLKEM768_EK_BYTES} 字节`);
  }
  const t: Poly[] = new Array(K);
  for (let i = 0; i < K; i += 1) {
    const poly = byteDecode(
      ek.subarray(i * ENCODING_12_BYTES, (i + 1) * ENCODING_12_BYTES),
      12
    );
    // FIPS 203 §7.2 模数检查：每个 12 位系数必须严格小于 q
    for (let j = 0; j < N; j += 1) {
      if (poly[j] >= Q) throw new Error("ML-KEM-768 公钥包含越界系数");
    }
    t[i] = poly;
  }
  const rho = ek.slice(K * ENCODING_12_BYTES);
  return {
    t,
    rho,
    a: sampleMatrix(rho),
    h: sha3_256(ek),
  };
}

function pkeEncrypt(ex: ParsedEncryptionKey, message: Uint8Array, rnd: Uint8Array): Uint8Array {
  let nonce = 0;
  const r: Poly[] = new Array(K);
  for (let i = 0; i < K; i += 1) {
    r[i] = ntt(samplePolyCbd2(rnd, nonce));
    nonce += 1;
  }
  const e1: Poly[] = new Array(K);
  for (let i = 0; i < K; i += 1) {
    e1[i] = samplePolyCbd2(rnd, nonce);
    nonce += 1;
  }
  const e2 = samplePolyCbd2(rnd, nonce);

  const uParts: Uint8Array[] = new Array(K);
  for (let i = 0; i < K; i += 1) {
    const uHat = new Uint16Array(N);
    for (let j = 0; j < K; j += 1) {
      nttMulAdd(uHat, ex.a[j * K + i], r[j]);
    }
    const uPoly = polyAdd(inverseNtt(uHat), e1[i]);
    const compressed = new Uint16Array(N);
    for (let idx = 0; idx < N; idx += 1) compressed[idx] = compress(uPoly[idx], DU);
    uParts[i] = byteEncode(compressed, DU);
  }

  const mBits = byteDecode(message, 1);
  const mu = new Uint16Array(N);
  for (let idx = 0; idx < N; idx += 1) mu[idx] = decompress(mBits[idx], 1);

  const vHat = new Uint16Array(N);
  for (let i = 0; i < K; i += 1) {
    nttMulAdd(vHat, ex.t[i], r[i]);
  }
  const vPoly = polyAdd(polyAdd(inverseNtt(vHat), e2), mu);
  const vCompressed = new Uint16Array(N);
  for (let idx = 0; idx < N; idx += 1) vCompressed[idx] = compress(vPoly[idx], DV);

  return concatBytes(...uParts, byteEncode(vCompressed, DV));
}

export type MlKem768KeyPair = {
  encapsulationKey: Uint8Array;
  decapsulationKey: Uint8Array;
  s: Poly[];
  ex: ParsedEncryptionKey;
  z: Uint8Array;
};

/** 校验 ML-KEM-768 公钥长度与系数范围（FIPS 203 §7.2） */
export function validateMlKem768EncapsulationKey(ek: Uint8Array): void {
  if (ek.byteLength !== MLKEM768_EK_BYTES) {
    throw new Error(`ML-KEM-768 公钥长度必须是 ${MLKEM768_EK_BYTES} 字节`);
  }
  for (let i = 0; i < K; i += 1) {
    const poly = byteDecode(
      ek.subarray(i * ENCODING_12_BYTES, (i + 1) * ENCODING_12_BYTES),
      12
    );
    for (let j = 0; j < N; j += 1) {
      if (poly[j] >= Q) throw new Error("ML-KEM-768 公钥包含越界系数");
    }
  }
}

/** ML-KEM.KeyGen_internal(d, z)（FIPS 203 Alg 16） */
export function mlkem768KeyGenInternal(d: Uint8Array, z: Uint8Array): MlKem768KeyPair {
  if (d.byteLength !== 32 || z.byteLength !== 32) {
    throw new Error("ML-KEM-768 种子 d 与 z 必须各为 32 字节");
  }
  const g = sha3_512(d, new Uint8Array([K]));
  const rho = g.subarray(0, 32);
  const sigma = g.subarray(32, 64);

  const a = sampleMatrix(rho);
  let nonce = 0;
  const s: Poly[] = new Array(K);
  for (let i = 0; i < K; i += 1) {
    s[i] = ntt(samplePolyCbd2(sigma, nonce));
    nonce += 1;
  }
  const e: Poly[] = new Array(K);
  for (let i = 0; i < K; i += 1) {
    e[i] = ntt(samplePolyCbd2(sigma, nonce));
    nonce += 1;
  }

  const t: Poly[] = new Array(K);
  const tEncoded: Uint8Array[] = new Array(K);
  const sEncoded: Uint8Array[] = new Array(K);
  for (let i = 0; i < K; i += 1) {
    const acc = e[i].slice();
    for (let j = 0; j < K; j += 1) {
      nttMulAdd(acc, a[i * K + j], s[j]);
    }
    t[i] = acc;
    tEncoded[i] = byteEncode(acc, 12);
    sEncoded[i] = byteEncode(s[i], 12);
  }

  const ek = concatBytes(...tEncoded, rho);
  const h = sha3_256(ek);
  const dk = concatBytes(...sEncoded, ek, h, z);

  return {
    encapsulationKey: ek,
    decapsulationKey: dk,
    s,
    ex: { t, rho: rho.slice(), a, h },
    z: z.slice(),
  };
}

/** 由 64 字节种子 `d || z` 生成 ML-KEM-768 密钥对 */
export function mlkem768KeyPairFromSeed(seed: Uint8Array): MlKem768KeyPair {
  if (seed.byteLength !== MLKEM768_SEED_BYTES) {
    throw new Error(`ML-KEM-768 种子必须是 ${MLKEM768_SEED_BYTES} 字节`);
  }
  return mlkem768KeyGenInternal(seed.subarray(0, 32), seed.subarray(32, 64));
}

/** ML-KEM.Encaps_internal(ek, m)（FIPS 203 Alg 17） */
export function mlkem768EncapsInternal(
  ek: Uint8Array,
  m: Uint8Array
): { sharedSecret: Uint8Array; ciphertext: Uint8Array } {
  if (m.byteLength !== 32) throw new Error("ML-KEM-768 随机消息 m 必须是 32 字节");
  const parsed = parseEncryptionKey(ek);
  const g = sha3_512(m, parsed.h);
  const sharedSecret = g.subarray(0, MLKEM768_SS_BYTES);
  const rnd = g.subarray(MLKEM768_SS_BYTES, 64);
  const ciphertext = pkeEncrypt(parsed, m, rnd);
  return { sharedSecret, ciphertext };
}

/** ML-KEM.Encaps(ek)（FIPS 203 Alg 20） */
export function mlkem768Encaps(ek: Uint8Array): {
  sharedSecret: Uint8Array;
  ciphertext: Uint8Array;
} {
  const m = new Uint8Array(32);
  crypto.getRandomValues(m);
  return mlkem768EncapsInternal(ek, m);
}

/** ML-KEM.Decaps_internal(dk, c)（FIPS 203 Alg 18，含隐式拒绝） */
export function mlkem768DecapsInternal(
  keyPairOrDk: MlKem768KeyPair | Uint8Array,
  ciphertext: Uint8Array
): Uint8Array {
  if (ciphertext.byteLength !== MLKEM768_CT_BYTES) {
    throw new Error(`ML-KEM-768 密文长度必须是 ${MLKEM768_CT_BYTES} 字节`);
  }

  let s: Poly[];
  let ex: ParsedEncryptionKey;
  let z: Uint8Array;
  if (keyPairOrDk instanceof Uint8Array) {
    if (keyPairOrDk.byteLength !== MLKEM768_DK_BYTES) {
      throw new Error(`ML-KEM-768 私钥长度必须是 ${MLKEM768_DK_BYTES} 字节`);
    }
    s = new Array(K);
    for (let i = 0; i < K; i += 1) {
      s[i] = byteDecode(
        keyPairOrDk.subarray(i * ENCODING_12_BYTES, (i + 1) * ENCODING_12_BYTES),
        12
      );
    }
    const ekOffset = K * ENCODING_12_BYTES;
    const ekBytes = keyPairOrDk.subarray(ekOffset, ekOffset + MLKEM768_EK_BYTES);
    ex = parseEncryptionKey(ekBytes);
    const hOffset = ekOffset + MLKEM768_EK_BYTES;
    if (!bytesEqual(ex.h, keyPairOrDk.subarray(hOffset, hOffset + 32))) {
      throw new Error("ML-KEM-768 私钥中的 H(ek) 校验不一致");
    }
    z = keyPairOrDk.subarray(hOffset + 32, hOffset + 64);
  } else {
    s = keyPairOrDk.s;
    ex = keyPairOrDk.ex;
    z = keyPairOrDk.z;
  }

  // K-PKE.Decrypt（FIPS 203 Alg 15）
  const mask = new Uint16Array(N);
  for (let i = 0; i < K; i += 1) {
    const uCompressed = byteDecode(
      ciphertext.subarray(i * ENCODING_10_BYTES, (i + 1) * ENCODING_10_BYTES),
      DU
    );
    const uPoly = new Uint16Array(N);
    for (let idx = 0; idx < N; idx += 1) uPoly[idx] = decompress(uCompressed[idx], DU);
    nttMulAdd(mask, s[i], ntt(uPoly));
  }
  const vCompressed = byteDecode(ciphertext.subarray(K * ENCODING_10_BYTES), DV);
  const vPoly = new Uint16Array(N);
  for (let idx = 0; idx < N; idx += 1) vPoly[idx] = decompress(vCompressed[idx], DV);
  const wPoly = polySub(vPoly, inverseNtt(mask));

  const wBits = new Uint16Array(N);
  for (let idx = 0; idx < N; idx += 1) wBits[idx] = compress(wPoly[idx], 1);
  const mPrime = byteEncode(wBits, 1);

  const g = sha3_512(mPrime, ex.h);
  const kPrime = g.subarray(0, MLKEM768_SS_BYTES);
  const rPrime = g.subarray(MLKEM768_SS_BYTES, 64);
  const kReject = shake256(concatBytes(z, ciphertext), MLKEM768_SS_BYTES);
  const cPrime = pkeEncrypt(ex, mPrime, rPrime);

  // 常数时间选择：c === c' 取 kPrime，否则取隐式拒绝密钥 kReject
  const match = bytesEqual(ciphertext, cPrime) ? 0xff : 0x00;
  const out = new Uint8Array(MLKEM768_SS_BYTES);
  for (let i = 0; i < MLKEM768_SS_BYTES; i += 1) {
    out[i] = (kPrime[i] & match) | (kReject[i] & ~match);
  }
  return out;
}
