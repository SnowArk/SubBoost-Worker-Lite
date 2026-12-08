import { describe, expect, it } from "vitest";
import { bytesEqual, utf8Encode } from "./bytes";
import { hpkeOpenBaseXWing, hpkeSealBaseXWing } from "./hpke";
import { xwingKeyPairFromSeed } from "./xwing";

describe("hpke", () => {
  it("SealBase 与 OpenBase 往返一致，错误 info 或密文均认证失败", async () => {
    const kp = xwingKeyPairFromSeed(new Uint8Array(32).fill(0x31));
    const info = utf8Encode("age-encryption.org/mlkem768x25519");
    const plaintext = utf8Encode("0123456789abcdef");

    const { enc, ciphertext } = await hpkeSealBaseXWing(kp.publicKey, info, plaintext);
    expect(enc.byteLength).toBe(1120);
    expect(ciphertext.byteLength).toBe(plaintext.byteLength + 16);

    const opened = await hpkeOpenBaseXWing(kp, enc, info, ciphertext);
    expect(opened).not.toBeNull();
    expect(bytesEqual(opened!, plaintext)).toBe(true);

    expect(
      await hpkeOpenBaseXWing(kp, enc, utf8Encode("wrong-info"), ciphertext)
    ).toBeNull();

    const tampered = ciphertext.slice();
    tampered[0] ^= 1;
    expect(await hpkeOpenBaseXWing(kp, enc, info, tampered)).toBeNull();
  });
});
