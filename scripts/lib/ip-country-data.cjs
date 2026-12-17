/**
 * 「IPv4 → 国家/地区」查表数据的生成逻辑。
 *
 * 纯函数集合，不碰网络与文件系统，方便单测；下载、写盘、退出码由
 * `scripts/build-ip-country-data.cjs` 负责。
 *
 * 数据源：sapics/ip-location-db 的 `user-country`（PDDL 1.0，公共领域，无需署名），
 * 由公开路由数据 + geofeed 编制，与 GeoLite2 的国家一致率约 97.5%。
 */
const { gzipSync } = require("node:zlib");

const IPV4_MAX = 0xffffffff;
const COUNTRY_CODE_PATTERN = /^[A-Z]{2}$/;
const SOURCE_URL =
  "https://github.com/sapics/ip-location-db/releases/download/latest/user-country-ipv4.csv";
const SOURCE_LICENSE = "PDDL-1.0";
const SOURCE_NAME = "user-country";

exports.IPV4_MAX = IPV4_MAX;
exports.SOURCE_URL = SOURCE_URL;
exports.SOURCE_LICENSE = SOURCE_LICENSE;
exports.SOURCE_NAME = SOURCE_NAME;

/** 点分十进制转无符号整数；不合法返回 null，由调用方计入跳过数 */
function parseIpv4(value) {
  const parts = String(value).split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    result = result * 256 + octet;
  }
  return result;
}

/**
 * 解析 CSV（无表头 `start_ip,end_ip,country_code`）为按起点排序的区间列表。
 *
 * 上游偶有缺行或重叠，这里只信任「起点升序 + 互不重叠」的部分：重叠区间截断到
 * 前一段结尾，起点早于已覆盖位置的整段丢弃，保证后面构造连续分区时不会出现负长度。
 */
function parseRanges(text) {
  const ranges = [];
  let skipped = 0;
  let overlaps = 0;
  for (const rawLine of String(text).split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const [startText, endText, codeText] = line.split(",");
    const start = parseIpv4(startText ?? "");
    const end = parseIpv4(endText ?? "");
    const code = (codeText ?? "").trim().toUpperCase();
    if (start === null || end === null || start > end || !COUNTRY_CODE_PATTERN.test(code)) {
      skipped += 1;
      continue;
    }
    ranges.push([start, end, code]);
  }
  ranges.sort((a, b) => a[0] - b[0]);

  const normalized = [];
  let covered = 0;
  for (const [start, end, code] of ranges) {
    if (end < covered) {
      overlaps += 1;
      continue;
    }
    if (start >= covered) {
      normalized.push([start, end, code]);
      covered = end + 1;
      continue;
    }
    overlaps += 1;
    normalized.push([covered, end, code]);
    covered = end + 1;
  }
  return { ranges: normalized, skipped, overlaps };
}

/**
 * 把区间补成覆盖整个 IPv4 空间的连续分区。
 *
 * 查表只需要「每段起点 + 国家码」，段尾由下一段起点推出，所以空洞必须显式补成
 * 国家码为空的段；否则空洞里的地址会被算到前一段的国家上。
 */
function buildPartition(ranges) {
  const runs = [];
  let cursor = 0;
  const push = (start, end, code) => {
    const last = runs[runs.length - 1];
    if (last && last[2] === code && last[1] + 1 === start) {
      last[1] = end;
      return;
    }
    runs.push([start, end, code]);
  };
  for (const [start, end, code] of ranges) {
    if (start > cursor) push(cursor, start - 1, "");
    push(start, end, code);
    cursor = end + 1;
  }
  if (cursor <= IPV4_MAX) push(cursor, IPV4_MAX, "");
  return runs;
}

/** 国家码表：按字母序排列，索引 0 保留给「未知」，运行时用 (索引-1)*2 取两位码 */
function buildCodeTable(runs) {
  const codes = [...new Set(runs.map((run) => run[2]).filter(Boolean))].sort();
  return { codes, codeIndex: new Map(codes.map((code, index) => [code, index + 1])) };
}

/** 变长整数：每字节低 7 位存数据，最高位表示「后面还有」 */
function writeVarint(output, value) {
  let rest = value;
  while (rest >= 128) {
    output.push((rest % 128) | 128);
    rest = Math.floor(rest / 128);
  }
  output.push(rest);
}

/** 编码：每段「起点差值（varint）+ 国家码索引（1 字节）」，段与段首尾相接 */
function encodeRuns(runs, codeIndex) {
  const bytes = [];
  let previousStart = 0;
  for (const [start, , code] of runs) {
    writeVarint(bytes, start - previousStart);
    bytes.push(codeIndex.get(code) ?? 0);
    previousStart = start;
  }
  return Buffer.from(bytes);
}

/**
 * 生成数据模块正文。
 *
 * 数据块必须是一行字符串字面量：拆成多个 `+` 会在模块初始化时产生几十万次拼接，
 * Worker 冷启动能明显感觉到。
 */
function renderModule({ sourceLabel, sha256, runs, codes, payload }) {
  const codesText = codes.join("");
  const payloadText = gzipSync(payload, { level: 9 }).toString("base64");
  return `/**
 * 自动生成，请勿手工编辑。
 *
 * 生成命令：node scripts/build-ip-country-data.cjs
 * 数据来源：${SOURCE_URL}
 * 数据集：${sourceLabel}（${SOURCE_LICENSE}）
 * 源文件 SHA-256：${sha256}
 * 区间数：${runs.length}（已补全为覆盖全部 IPv4 的连续分区）
 * 国家/地区码：${codes.length} 个
 *
 * 编码：IP_COUNTRY_RUNS_GZIP 是 gzip 后 base64 的每段起点差值（varint）与国家码索引（1 字节），
 * 段与段首尾相接，最后一段延伸到 255.255.255.255。运行时在查表前用 DecompressionStream 解压一次。
 */
export const IP_COUNTRY_DATA_SOURCE = ${JSON.stringify(SOURCE_URL)};
export const IP_COUNTRY_DATA_LABEL = ${JSON.stringify(sourceLabel)};
export const IP_COUNTRY_DATA_LICENSE = ${JSON.stringify(SOURCE_LICENSE)};
export const IP_COUNTRY_DATA_SHA256 = ${JSON.stringify(sha256)};
export const IP_COUNTRY_RUN_COUNT = ${runs.length};

/** 两位国家/地区码按字母序拼接；索引 i 对应码位 [i*2, i*2+1] */
export const IP_COUNTRY_CODES = ${JSON.stringify(codesText)};

/** gzip 压缩后的段表 base64，解锁见 ./ip-country.ts 的 decodeGzipIpCountryTable */
export const IP_COUNTRY_RUNS_GZIP = ${JSON.stringify(payloadText)};
`;
}

/** 数据标签：上游没有版本号，用抓取日期标注（同一份 CSV 用同一天重跑结果不变） */
function sourceLabelFor(date) {
  const iso = date instanceof Date ? date.toISOString() : String(date);
  return `${SOURCE_NAME}@${iso.slice(0, 10)}`;
}

/**
 * 从源 CSV 生成完整的模块正文与统计信息。
 *
 * `date` 只用于数据标签，方便测试固定输出；真实生成时传当天。
 */
function buildModule(csvText, { date = new Date(), sha256 = "" } = {}) {
  const { ranges, skipped, overlaps } = parseRanges(csvText);
  if (ranges.length === 0) throw new Error("源数据里没有任何有效区间，放弃生成");

  const runs = buildPartition(ranges);
  const { codes, codeIndex } = buildCodeTable(runs);
  const payload = encodeRuns(runs, codeIndex);
  const gzipBytes = gzipSync(payload, { level: 9 }).length;
  const sourceLabel = sourceLabelFor(date);
  const content = renderModule({ sourceLabel, sha256, runs, codes, payload });

  return {
    content,
    stats: {
      sourceRanges: ranges.length,
      runs: runs.length,
      codes: codes.length,
      skipped,
      overlaps,
      payloadBytes: payload.length,
      gzipBytes,
      base64Bytes: Math.ceil(gzipBytes / 3) * 4,
      contentBytes: Buffer.byteLength(content, "utf8"),
    },
  };
}

/** 比较「是否需要重新生成」时忽略每次都会变的生成日期 */
function stripGeneratedDate(content) {
  return String(content).replace(/@\d{4}-\d{2}-\d{2}/g, "@DATE");
}

exports.parseIpv4 = parseIpv4;
exports.parseRanges = parseRanges;
exports.buildPartition = buildPartition;
exports.buildCodeTable = buildCodeTable;
exports.encodeRuns = encodeRuns;
exports.renderModule = renderModule;
exports.sourceLabelFor = sourceLabelFor;
exports.buildModule = buildModule;
exports.stripGeneratedDate = stripGeneratedDate;
