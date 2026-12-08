import { concatBytes, utf8Encode } from "./bytes";
import { open, seal } from "./chacha20-poly1305";
import { hmacSha256 } from "./hkdf";
import { XWING_KEM_ID, type XWingKeyPair, xwingDecaps, xwingEncaps } from "./xwing";

/**
 * HPKE Base 模式（RFC 9180）：
 *   KEM = MLKEM768-X25519 (0x647a)
 *   KDF = HKDF-SHA256 (0x0001)
 *   AEAD = ChaCha20Poly1305 (0x0003)
 *
 * 只实现单次 SealBase / OpenBase（age mlkem768x25519 recipient stanza 专用）。
 */

const KDF_HKDF_SHA256_ID = 0x0001;
const AEAD_CHACHA20_POLY1305_ID = 0x0003;
const AEAD_KEY_BYTES = 32;
const AEAD_NONCE_BYTES = 12;
const SHA256_BYTES = 32;
const MODE_BASE = 0x00;

const EMPTY = new Uint8Array(0);
const HPKE_V1 = utf8Encode("HPKE-v1");
const SUITE_ID = concatBytes(
  utf8Encode("HPKE"),
  be16(XWING_KEM_ID),
  be16(KDF_HKDF_SHA256_ID),
  be16(AEAD_CHACHA20_POLY1305_ID)
);

function be16(value: number): Uint8Array {
  return new Uint8Array([(value >>> 8) & 0xff, value & 0xff]);
}

async function labeledExtract(
  salt: Uint8Array,
  label: string,
  ikm: Uint8Array
): Promise<Uint8Array> {
  const effectiveSalt = salt.byteLength > 0 ? salt : new Uint8Array(SHA256_BYTES);
  return hmacSha256(effectiveSalt, concatBytes(HPKE_V1, SUITE_ID, utf8Encode(label), ikm));
}

async function labeledExpand(
  prk: Uint8Array,
  label: string,
  info: Uint8Array,
  length: number
): Promise<Uint8Array> {
  const labeledInfo = concatBytes(be16(length), HPKE_V1, SUITE_ID, utf8Encode(label), info);
  const blockCount = Math.ceil(length / SHA256_BYTES);
  const blocks: Uint8Array[] = [];
  let previous: Uint8Array = EMPTY;
  for (let index = 1; index <= blockCount; index += 1) {
    previous = await hmacSha256(prk, concatBytes(previous, labeledInfo, new Uint8Array([index])));
    blocks.push(previous);
  }
  return concatBytes(...blocks).subarray(0, length);
}

async function keyScheduleBase(
  sharedSecret: Uint8Array,
  info: Uint8Array
): Promise<{ key: Uint8Array; baseNonce: Uint8Array }> {
  const pskIdHash = await labeledExtract(EMPTY, "psk_id_hash", EMPTY);
  const infoHash = await labeledExtract(EMPTY, "info_hash", info);
  const ksContext = concatBytes(new Uint8Array([MODE_BASE]), pskIdHash, infoHash);

  const secret = await labeledExtract(sharedSecret, "secret", EMPTY);
  const key = await labeledExpand(secret, "key", ksContext, AEAD_KEY_BYTES);
  const baseNonce = await labeledExpand(secret, "base_nonce", ksContext, AEAD_NONCE_BYTES);
  return { key, baseNonce };
}

/** HPKE SealBase（单次加密，seq = 0）：返回 1120 字节 enc 与 AEAD 密文 */
export async function hpkeSealBaseXWing(
  pkR: Uint8Array,
  info: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array = EMPTY,
  testingRandomness?: Uint8Array
): Promise<{ enc: Uint8Array; ciphertext: Uint8Array }> {
  const { sharedSecret, ciphertext: enc } = xwingEncaps(pkR, testingRandomness);
  const { key, baseNonce } = await keyScheduleBase(sharedSecret, info);
  const ciphertext = seal(key, baseNonce, plaintext, aad);
  return { enc, ciphertext };
}

/** HPKE OpenBase（单次解密，seq = 0）：认证失败返回 null；enc 不合法或低阶点抛错 */
export async function hpkeOpenBaseXWing(
  keyPairOrSeed: XWingKeyPair | Uint8Array,
  enc: Uint8Array,
  info: Uint8Array,
  ciphertext: Uint8Array,
  aad: Uint8Array = EMPTY
): Promise<Uint8Array | null> {
  const sharedSecret = xwingDecaps(keyPairOrSeed, enc);
  const { key, baseNonce } = await keyScheduleBase(sharedSecret, info);
  return open(key, baseNonce, ciphertext, aad);
}
