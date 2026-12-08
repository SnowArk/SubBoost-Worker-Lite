import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { toHex, utf8Encode } from "./bytes";
import { createShake128, createShake256, sha3_256, sha3_512, shake128, shake256 } from "./sha3";

describe("sha3", () => {
  it("SHA3-256 与 SHA3-512 在空串与多块输入下与 node:crypto 一致", () => {
    const samples = [
      new Uint8Array(0),
      utf8Encode("abc"),
      new Uint8Array(136).fill(0xab),
      new Uint8Array(500).map((_, index) => (index * 31) & 0xff),
    ];

    for (const sample of samples) {
      expect(toHex(sha3_256(sample))).toBe(createHash("sha3-256").update(sample).digest("hex"));
      expect(toHex(sha3_512(sample))).toBe(createHash("sha3-512").update(sample).digest("hex"));
    }
  });

  it("SHA3-256 分段输入与整段输入结果一致", () => {
    const full = new Uint8Array(300).map((_, index) => index & 0xff);
    expect(toHex(sha3_256(full.subarray(0, 73), full.subarray(73, 210), full.subarray(210)))).toBe(
      toHex(sha3_256(full))
    );
  });

  it("SHAKE128 与 SHAKE256 在流式与多块挤出下与 node:crypto 一致", () => {
    const input = new Uint8Array(210).map((_, index) => (index * 17 + 3) & 0xff);

    expect(toHex(shake128(input, 512))).toBe(
      createHash("shake128", { outputLength: 512 }).update(input).digest("hex")
    );
    expect(toHex(shake256(input, 512))).toBe(
      createHash("shake256", { outputLength: 512 }).update(input).digest("hex")
    );

    // 多次连续 squeeze 拼接应等同于一次性挤出
    const s128 = createShake128().update(input.subarray(0, 100)).update(input.subarray(100));
    const partA = s128.squeeze(168);
    const partB = s128.squeeze(100);
    const partC = s128.squeeze(244);
    expect(toHex(new Uint8Array([...partA, ...partB, ...partC]))).toBe(toHex(shake128(input, 512)));

    const s256 = createShake256().update(input);
    const p1 = s256.squeeze(64);
    const p2 = s256.squeeze(32);
    expect(toHex(new Uint8Array([...p1, ...p2]))).toBe(toHex(shake256(input, 96)));
  });
});
