import { concatBytes, isAllZero, randomBytes, utf8Encode } from "./bytes";
import {
  MLKEM768_CT_BYTES,
  MLKEM768_EK_BYTES,
  type MlKem768KeyPair,
  mlkem768DecapsInternal,
  mlkem768Encaps,
  mlkem768EncapsInternal,
  mlkem768KeyPairFromSeed,
  validateMlKem768EncapsulationKey,
} from "./mlkem768";
import { createShake256, sha3_256 } from "./sha3";
import { x25519, x25519PublicKeyFromSecret } from "./x25519";

/**
 * X-Wing（MLKEM768-X25519，HPKE KEM ID 0x647a）。
 *
 * 将 ML-KEM-768（FIPS 203）与 X25519（RFC 7748）通过 SHA3-256 组合器混成单一 32 字节共享密钥：
 *   ss = SHA3-256(ssPQ || ssX || ctX || pkX || "\\.//^\\")
 */

export const XWING_KEM_ID = 0x647a;
export const XWING_PK_BYTES = MLKEM768_EK_BYTES + 32; // 1216
export const XWING_CT_BYTES = MLKEM768_CT_BYTES + 32; // 1120
export const XWING_SEED_BYTES = 32;

const XWING_LABEL = utf8Encode("\\.//^\\");

export type XWingKeyPair = {
  seed: Uint8Array;
  mlkem: MlKem768KeyPair;
  skX: Uint8Array;
  pkX: Uint8Array;
  publicKey: Uint8Array;
};

/** 校验 X-Wing 公钥长度（1216 字节）以及内部 ML-KEM-768 系数范围 */
export function validateXWingPublicKey(pk: Uint8Array): void {
  if (pk.byteLength !== XWING_PK_BYTES) {
    throw new Error(`X-Wing 公钥长度必须是 ${XWING_PK_BYTES} 字节`);
  }
  validateMlKem768EncapsulationKey(pk.subarray(0, MLKEM768_EK_BYTES));
}

/** 由 32 字节种子派生 X-Wing 密钥对（SHAKE256 展开为 64 字节 ML-KEM 种子 + X25519 标量） */
export function xwingKeyPairFromSeed(seed: Uint8Array): XWingKeyPair {
  if (seed.byteLength !== XWING_SEED_BYTES) {
    throw new Error(`X-Wing 私钥种子必须是 ${XWING_SEED_BYTES} 字节`);
  }
  const xof = createShake256().update(seed);
  const mlkemSeed = xof.squeeze(64);
  const mlkem = mlkem768KeyPairFromSeed(mlkemSeed);

  let skX = xof.squeeze(32);
  let pkX = x25519PublicKeyFromSecret(skX);
  // 与 draft-ietf-hpke-pq 一致：极低概率出现全零公钥时继续从流中取下一段
  while (isAllZero(pkX)) {
    skX = xof.squeeze(32);
    pkX = x25519PublicKeyFromSecret(skX);
  }

  return {
    seed: seed.slice(),
    mlkem,
    skX,
    pkX,
    publicKey: concatBytes(mlkem.encapsulationKey, pkX),
  };
}

function combineSharedSecret(
  ssPq: Uint8Array,
  ssX: Uint8Array,
  ctX: Uint8Array,
  pkX: Uint8Array
): Uint8Array {
  return sha3_256(ssPq, ssX, ctX, pkX, XWING_LABEL);
}

/** X-Wing 封装：产出 32 字节共享密钥与 1120 字节密文（ctPQ || ctX） */
export function xwingEncaps(
  pk: Uint8Array,
  testingRandomness?: Uint8Array
): { sharedSecret: Uint8Array; ciphertext: Uint8Array } {
  validateXWingPublicKey(pk);
  const ekPq = pk.subarray(0, MLKEM768_EK_BYTES);
  const pkX = pk.subarray(MLKEM768_EK_BYTES);

  let ssPq: Uint8Array;
  let ctPq: Uint8Array;
  let skE: Uint8Array;
  if (testingRandomness) {
    if (testingRandomness.byteLength < 64) {
      throw new Error("X-Wing 确定性封装随机输入不足 64 字节");
    }
    ({ sharedSecret: ssPq, ciphertext: ctPq } = mlkem768EncapsInternal(
      ekPq,
      testingRandomness.subarray(0, 32)
    ));
    skE = testingRandomness.subarray(32, 64);
  } else {
    ({ sharedSecret: ssPq, ciphertext: ctPq } = mlkem768Encaps(ekPq));
    skE = randomBytes(32);
  }

  const ctX = x25519PublicKeyFromSecret(skE);
  const ssX = x25519(skE, pkX);
  if (isAllZero(ssX)) throw new Error("X-Wing X25519 共享密钥为全零");

  return {
    sharedSecret: combineSharedSecret(ssPq, ssX, ctX, pkX),
    ciphertext: concatBytes(ctPq, ctX),
  };
}

/** X-Wing 解封：输入 32 字节种子（或派生好的密钥对）与 1120 字节密文，返回 32 字节共享密钥 */
export function xwingDecaps(
  keyPairOrSeed: XWingKeyPair | Uint8Array,
  ciphertext: Uint8Array
): Uint8Array {
  if (ciphertext.byteLength !== XWING_CT_BYTES) {
    throw new Error(`X-Wing 密文长度必须是 ${XWING_CT_BYTES} 字节`);
  }
  const kp =
    keyPairOrSeed instanceof Uint8Array ? xwingKeyPairFromSeed(keyPairOrSeed) : keyPairOrSeed;
  const ctPq = ciphertext.subarray(0, MLKEM768_CT_BYTES);
  const ctX = ciphertext.subarray(MLKEM768_CT_BYTES);

  const ssPq = mlkem768DecapsInternal(kp.mlkem, ctPq);
  const ssX = x25519(kp.skX, ctX);
  if (isAllZero(ssX)) throw new Error("X-Wing X25519 共享密钥为全零");

  return combineSharedSecret(ssPq, ssX, ctX, kp.pkX);
}
