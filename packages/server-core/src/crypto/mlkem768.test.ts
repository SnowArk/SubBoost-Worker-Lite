import { describe, expect, it } from "vitest";
import { bytesEqual, fromHex } from "./bytes";
import {
  MLKEM768_CT_BYTES,
  MLKEM768_DK_BYTES,
  MLKEM768_EK_BYTES,
  MLKEM768_SS_BYTES,
  mlkem768DecapsInternal,
  mlkem768Encaps,
  mlkem768EncapsInternal,
  mlkem768KeyGenInternal,
  mlkem768KeyPairFromSeed,
  validateMlKem768EncapsulationKey,
} from "./mlkem768";

describe("mlkem768", () => {
  it("密钥生成、封装与解封往返得到一致共享密钥", () => {
    const seed = new Uint8Array(64).map((_, i) => (i * 7 + 1) & 0xff);
    const kp = mlkem768KeyPairFromSeed(seed);
    expect(kp.encapsulationKey.byteLength).toBe(MLKEM768_EK_BYTES);
    expect(kp.decapsulationKey.byteLength).toBe(MLKEM768_DK_BYTES);

    const { sharedSecret, ciphertext } = mlkem768Encaps(kp.encapsulationKey);
    expect(sharedSecret.byteLength).toBe(MLKEM768_SS_BYTES);
    expect(ciphertext.byteLength).toBe(MLKEM768_CT_BYTES);

    // 分别用 KeyPair 对象与完整字节形式解封，均应得到同一共享密钥
    expect(bytesEqual(mlkem768DecapsInternal(kp, ciphertext), sharedSecret)).toBe(true);
    expect(bytesEqual(mlkem768DecapsInternal(kp.decapsulationKey, ciphertext), sharedSecret)).toBe(
      true
    );
  });

  it("确定性封装在不同随机种子下产出确定结果，篡改密文触发隐式拒绝", () => {
    const d = new Uint8Array(32).fill(0x11);
    const z = new Uint8Array(32).fill(0x22);
    const m = new Uint8Array(32).fill(0x33);
    const kp = mlkem768KeyGenInternal(d, z);

    const a = mlkem768EncapsInternal(kp.encapsulationKey, m);
    const b = mlkem768EncapsInternal(kp.encapsulationKey, m);
    expect(bytesEqual(a.ciphertext, b.ciphertext)).toBe(true);
    expect(bytesEqual(a.sharedSecret, b.sharedSecret)).toBe(true);

    const tampered = a.ciphertext.slice();
    tampered[0] ^= 0x01;
    const rejected = mlkem768DecapsInternal(kp, tampered);
    expect(rejected.byteLength).toBe(MLKEM768_SS_BYTES);
    expect(bytesEqual(rejected, a.sharedSecret)).toBe(false);
    // 隐式拒绝应是确定性的（SHAKE256(z || c')），而不是随机值
    expect(bytesEqual(mlkem768DecapsInternal(kp, tampered), rejected)).toBe(true);
  });

  it("FIPS 203 模数检查拒绝越界系数 (>= 3329) 与错误长度", () => {
    const kp = mlkem768KeyPairFromSeed(new Uint8Array(64).fill(0x42));
    expect(() => validateMlKem768EncapsulationKey(kp.encapsulationKey)).not.toThrow();
    expect(() => validateMlKem768EncapsulationKey(new Uint8Array(100))).toThrow(/长度/);

    const invalid = kp.encapsulationKey.slice();
    // 把第 0 个 12 位系数设为 3329 (0x0d01)：低 8 位 0x01，高 4 位 0x0d
    invalid[0] = 0x01;
    invalid[1] = (invalid[1] & 0xf0) | 0x0d;
    expect(() => validateMlKem768EncapsulationKey(invalid)).toThrow(/越界/);
    expect(() => mlkem768Encaps(invalid)).toThrow(/越界/);

    // 边界值 3328 (0x0d00) 是合法的最大系数
    const maxValid = kp.encapsulationKey.slice();
    maxValid[0] = 0x00;
    maxValid[1] = (maxValid[1] & 0xf0) | 0x0d;
    expect(() => validateMlKem768EncapsulationKey(maxValid)).not.toThrow();
  });

  it("拒绝损坏的密文长度与不一致的 H(ek)", () => {
    const kp = mlkem768KeyPairFromSeed(new Uint8Array(64).fill(0x55));
    expect(() => mlkem768DecapsInternal(kp, new Uint8Array(100))).toThrow(/长度/);

    const badDk = kp.decapsulationKey.slice();
    badDk[badDk.byteLength - 40] ^= 0x80; // 篡改 H(ek)
    const { ciphertext } = mlkem768Encaps(kp.encapsulationKey);
    expect(() => mlkem768DecapsInternal(badDk, ciphertext)).toThrow(/H\(ek\)/);
    expect(fromHex("00").byteLength).toBe(1);
  });
});
