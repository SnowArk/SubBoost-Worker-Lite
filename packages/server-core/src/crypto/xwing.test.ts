import { describe, expect, it } from "vitest";
import { bytesEqual } from "./bytes";
import {
  XWING_CT_BYTES,
  XWING_PK_BYTES,
  validateXWingPublicKey,
  xwingDecaps,
  xwingEncaps,
  xwingKeyPairFromSeed,
} from "./xwing";

describe("xwing", () => {
  it("密钥派生、封装与解封往返一致", () => {
    const seed = new Uint8Array(32).map((_, i) => (i + 1) & 0xff);
    const kp = xwingKeyPairFromSeed(seed);
    expect(kp.publicKey.byteLength).toBe(XWING_PK_BYTES);

    const { sharedSecret, ciphertext } = xwingEncaps(kp.publicKey);
    expect(ciphertext.byteLength).toBe(XWING_CT_BYTES);
    expect(sharedSecret.byteLength).toBe(32);

    expect(bytesEqual(xwingDecaps(kp, ciphertext), sharedSecret)).toBe(true);
    expect(bytesEqual(xwingDecaps(seed, ciphertext), sharedSecret)).toBe(true);
  });

  it("低阶 X25519 密文或公钥产生全零共享密钥时拒绝", () => {
    const seed = new Uint8Array(32).fill(0x2a);
    const kp = xwingKeyPairFromSeed(seed);
    const { ciphertext } = xwingEncaps(kp.publicKey);

    // 把 ctX（最后 32 字节）替换为全零低阶点
    const lowOrderCt = ciphertext.slice();
    lowOrderCt.fill(0, XWING_CT_BYTES - 32);
    expect(() => xwingDecaps(kp, lowOrderCt)).toThrow(/全零/);

    // 把 pkX 替换为全零低阶点
    const lowOrderPk = kp.publicKey.slice();
    lowOrderPk.fill(0, XWING_PK_BYTES - 32);
    expect(() => xwingEncaps(lowOrderPk)).toThrow(/全零/);
  });

  it("篡改 ML-KEM 密文段后隐式拒绝导致共享密钥不一致", () => {
    const kp = xwingKeyPairFromSeed(new Uint8Array(32).fill(0x09));
    const { sharedSecret, ciphertext } = xwingEncaps(kp.publicKey);
    const tampered = ciphertext.slice();
    tampered[10] ^= 0x01;
    expect(bytesEqual(xwingDecaps(kp, tampered), sharedSecret)).toBe(false);
  });

  it("拒绝非法公钥长度", () => {
    expect(() => validateXWingPublicKey(new Uint8Array(32))).toThrow(/长度/);
  });
});
