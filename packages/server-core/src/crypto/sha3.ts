/**
 * SHA-3 与 SHAKE（FIPS 202）：SHA3-256、SHA3-512、SHAKE128、SHAKE256。
 *
 * Workers、Node 与浏览器对 SHA-3 / SHAKE 的 WebCrypto 支持不统一，
 * 因此基于 Keccak-f[1600] 自行实现，全部使用 32 位整数组装 64 位状态通道，
 * 避免 BigInt 在循环中分配对象。
 */

const LANE_COUNT = 25;
const ROUNDS = 24;

/** Keccak 旋转偏移表（按 y * 5 + x 排列，FIPS 202 §3.2.2） */
const RHO_OFFSETS = new Uint8Array([
  0, 1, 62, 28, 27,
  36, 44, 6, 55, 20,
  3, 10, 43, 25, 39,
  41, 45, 15, 21, 8,
  18, 2, 61, 56, 14,
]);

/** π 置换索引表：lane[(x, y)] -> lane[(y, (2x + 3y) mod 5)] */
const PI_DEST = new Uint8Array(LANE_COUNT);
for (let x = 0; x < 5; x += 1) {
  for (let y = 0; y < 5; y += 1) {
    PI_DEST[y * 5 + x] = ((2 * x + 3 * y) % 5) * 5 + y;
  }
}

/** 24 轮轮常数（由标准 LFSR 生成，拆成低/高 32 位） */
const RC_LO = new Uint32Array(ROUNDS);
const RC_HI = new Uint32Array(ROUNDS);
{
  let lfsr = 0x01;
  for (let round = 0; round < ROUNDS; round += 1) {
    let lo = 0;
    let hi = 0;
    for (let j = 0; j < 7; j += 1) {
      const bitPos = (1 << j) - 1;
      if ((lfsr & 1) !== 0) {
        if (bitPos < 32) lo |= 1 << bitPos;
        else hi |= 1 << (bitPos - 32);
      }
      lfsr = (lfsr << 1) ^ ((lfsr & 0x80) !== 0 ? 0x71 : 0);
      lfsr &= 0xff;
    }
    RC_LO[round] = lo >>> 0;
    RC_HI[round] = hi >>> 0;
  }
}

/** Keccak-f[1600] 置换；state 按 [lo0, hi0, lo1, hi1, ...] 存放 25 个 64 位通道 */
function keccakF1600(state: Uint32Array): void {
  const cLo = new Uint32Array(5);
  const cHi = new Uint32Array(5);
  const dLo = new Uint32Array(5);
  const dHi = new Uint32Array(5);
  const bLo = new Uint32Array(LANE_COUNT);
  const bHi = new Uint32Array(LANE_COUNT);

  for (let round = 0; round < ROUNDS; round += 1) {
    // θ 步
    for (let x = 0; x < 5; x += 1) {
      cLo[x] =
        state[x * 2] ^
        state[(5 + x) * 2] ^
        state[(10 + x) * 2] ^
        state[(15 + x) * 2] ^
        state[(20 + x) * 2];
      cHi[x] =
        state[x * 2 + 1] ^
        state[(5 + x) * 2 + 1] ^
        state[(10 + x) * 2 + 1] ^
        state[(15 + x) * 2 + 1] ^
        state[(20 + x) * 2 + 1];
    }

    for (let x = 0; x < 5; x += 1) {
      const prev = (x + 4) % 5;
      const next = (x + 1) % 5;
      const rLo = ((cLo[next] << 1) | (cHi[next] >>> 31)) >>> 0;
      const rHi = ((cHi[next] << 1) | (cLo[next] >>> 31)) >>> 0;
      dLo[x] = cLo[prev] ^ rLo;
      dHi[x] = cHi[prev] ^ rHi;
    }

    // ρ 与 π 步
    for (let lane = 0; lane < LANE_COUNT; lane += 1) {
      const x = lane % 5;
      const lo = state[lane * 2] ^ dLo[x];
      const hi = state[lane * 2 + 1] ^ dHi[x];
      const offset = RHO_OFFSETS[lane];
      const dest = PI_DEST[lane];
      if (offset === 0) {
        bLo[dest] = lo;
        bHi[dest] = hi;
      } else if (offset < 32) {
        bLo[dest] = ((lo << offset) | (hi >>> (32 - offset))) >>> 0;
        bHi[dest] = ((hi << offset) | (lo >>> (32 - offset))) >>> 0;
      } else if (offset === 32) {
        bLo[dest] = hi;
        bHi[dest] = lo;
      } else {
        const shift = offset - 32;
        bLo[dest] = ((hi << shift) | (lo >>> (32 - shift))) >>> 0;
        bHi[dest] = ((lo << shift) | (hi >>> (32 - shift))) >>> 0;
      }
    }

    // χ 步
    for (let y = 0; y < 5; y += 1) {
      const row = y * 5;
      for (let x = 0; x < 5; x += 1) {
        const cur = row + x;
        const n1 = row + ((x + 1) % 5);
        const n2 = row + ((x + 2) % 5);
        state[cur * 2] = (bLo[cur] ^ (~bLo[n1] & bLo[n2])) >>> 0;
        state[cur * 2 + 1] = (bHi[cur] ^ (~bHi[n1] & bHi[n2])) >>> 0;
      }
    }

    // ι 步
    state[0] = (state[0] ^ RC_LO[round]) >>> 0;
    state[1] = (state[1] ^ RC_HI[round]) >>> 0;
  }
}

/** 可流式吸收与挤出的 Keccak 海绵状态 */
export class KeccakSponge {
  private readonly state = new Uint32Array(LANE_COUNT * 2);
  private readonly bytes = new Uint8Array(this.state.buffer);
  private pos = 0;
  private finalized = false;

  constructor(
    private readonly rate: number,
    private readonly suffix: number
  ) {}

  update(input: Uint8Array): this {
    if (this.finalized) throw new Error("Keccak 海绵已进入挤出阶段，不能继续写入");
    let offset = 0;
    while (offset < input.byteLength) {
      const take = Math.min(this.rate - this.pos, input.byteLength - offset);
      for (let index = 0; index < take; index += 1) {
        this.bytes[this.pos + index] ^= input[offset + index];
      }
      this.pos += take;
      offset += take;
      if (this.pos === this.rate) {
        keccakF1600(this.state);
        this.pos = 0;
      }
    }
    return this;
  }

  private finalize(): void {
    if (this.finalized) return;
    this.bytes[this.pos] ^= this.suffix;
    this.bytes[this.rate - 1] ^= 0x80;
    keccakF1600(this.state);
    this.pos = 0;
    this.finalized = true;
  }

  squeezeInto(out: Uint8Array): void {
    this.finalize();
    let offset = 0;
    while (offset < out.byteLength) {
      if (this.pos === this.rate) {
        keccakF1600(this.state);
        this.pos = 0;
      }
      const take = Math.min(this.rate - this.pos, out.byteLength - offset);
      out.set(this.bytes.subarray(this.pos, this.pos + take), offset);
      this.pos += take;
      offset += take;
    }
  }

  squeeze(length: number): Uint8Array {
    const out = new Uint8Array(length);
    this.squeezeInto(out);
    return out;
  }
}

const SHA3_SUFFIX = 0x06;
const SHAKE_SUFFIX = 0x1f;
const SHA3_256_RATE = 136;
const SHA3_512_RATE = 72;
const SHAKE128_RATE = 168;
const SHAKE256_RATE = 136;

export function sha3_256(...inputs: Uint8Array[]): Uint8Array {
  const sponge = new KeccakSponge(SHA3_256_RATE, SHA3_SUFFIX);
  for (const input of inputs) sponge.update(input);
  return sponge.squeeze(32);
}

export function sha3_512(...inputs: Uint8Array[]): Uint8Array {
  const sponge = new KeccakSponge(SHA3_512_RATE, SHA3_SUFFIX);
  for (const input of inputs) sponge.update(input);
  return sponge.squeeze(64);
}

export function createShake128(): KeccakSponge {
  return new KeccakSponge(SHAKE128_RATE, SHAKE_SUFFIX);
}

export function createShake256(): KeccakSponge {
  return new KeccakSponge(SHAKE256_RATE, SHAKE_SUFFIX);
}

export function shake128(input: Uint8Array, outputBytes: number): Uint8Array {
  return createShake128().update(input).squeeze(outputBytes);
}

export function shake256(input: Uint8Array, outputBytes: number): Uint8Array {
  return createShake256().update(input).squeeze(outputBytes);
}
