#!/usr/bin/env node
/**
 * 生成「IPv4 → 国家/地区」离线查表数据（packages/core/src/geo/ip-country-data.ts）。
 *
 * 为什么需要这个脚本：
 * 节点命名模板的 `{flag}` / `{region}` 要按 IP 归属地判断，而 Workers 里没有任何
 * GeoIP 能力，只能把数据随代码一起发布。上游 CSV 有 9MB、30 万行，直接提交不可读；
 * 生成逻辑（解析、合并、编码、渲染模块）在 `scripts/lib/ip-country-data.cjs`，
 * 这里只负责取数据、写盘与退出码。
 *
 * 用法：
 *   node scripts/build-ip-country-data.cjs                 # 下载最新数据并写入仓库
 *   node scripts/build-ip-country-data.cjs --input x.csv   # 用本地 CSV（离线/固定版本）
 *   node scripts/build-ip-country-data.cjs --check         # 只校验仓库里的数据是否最新
 */
const { createHash } = require("node:crypto");
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { gzipSync } = require("node:zlib");

const {
  SOURCE_URL,
  buildModule,
  stripGeneratedDate,
} = require("./lib/ip-country-data.cjs");

const ROOT = resolve(__dirname, "..");
const OUTPUT_PATH = join(ROOT, "packages/core/src/geo/ip-country-data.ts");

function formatBytes(size) {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(2)} MB`;
  return `${(size / 1024).toFixed(1)} KB`;
}

async function loadSource(inputPath) {
  if (inputPath) {
    if (!existsSync(inputPath)) throw new Error(`找不到输入文件：${inputPath}`);
    return readFileSync(inputPath, "utf8");
  }
  const response = await fetch(SOURCE_URL);
  if (!response.ok) throw new Error(`下载失败：HTTP ${response.status} ${SOURCE_URL}`);
  return response.text();
}

async function main() {
  const argv = process.argv.slice(2);
  const inputIndex = argv.findIndex((arg) => arg === "--input");
  const inputPath = inputIndex >= 0 ? resolve(argv[inputIndex + 1] ?? "") : "";
  const checkOnly = argv.includes("--check");

  const text = await loadSource(inputPath);
  const sha256 = createHash("sha256").update(text).digest("hex").toUpperCase();
  const { content, stats } = buildModule(text, { sha256 });

  console.log(`源区间：${stats.sourceRanges}`);
  console.log(`分区段：${stats.runs}`);
  console.log(`国家/地区码：${stats.codes}`);
  if (stats.skipped > 0) console.log(`跳过非法行：${stats.skipped}`);
  if (stats.overlaps > 0) console.log(`截断重叠区间：${stats.overlaps}`);
  console.log(
    `段表：${formatBytes(stats.payloadBytes)}（gzip ${formatBytes(stats.gzipBytes)}，base64 字面量 ${formatBytes(
      stats.base64Bytes
    )}）`
  );
  console.log(
    `生成文件：${formatBytes(stats.contentBytes)}（gzip ${formatBytes(
      gzipSync(Buffer.from(content, "utf8"), { level: 9 }).length
    )}）`
  );

  if (checkOnly) {
    const current = existsSync(OUTPUT_PATH) ? readFileSync(OUTPUT_PATH, "utf8") : "";
    const same = stripGeneratedDate(current) === stripGeneratedDate(content);
    console.log(same ? `校验通过：${OUTPUT_PATH} 与源数据一致` : "校验失败：仓库里的数据需要重新生成");
    process.exit(same ? 0 : 1);
  }

  writeFileSync(OUTPUT_PATH, content, "utf8");
  console.log(`已写入：${OUTPUT_PATH}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`生成失败：${error.message}`);
    process.exit(1);
  });
}

module.exports = { main, OUTPUT_PATH };
