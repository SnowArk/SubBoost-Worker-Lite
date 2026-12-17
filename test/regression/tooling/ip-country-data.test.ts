import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  createIpCountryLookup,
  decodeGzipIpCountryTable,
  decodeIpCountryTable,
} from "../../../packages/core/src/geo/ip-country";

/*
 * 生成脚本的纯逻辑（`scripts/lib/ip-country-data.cjs`）在这里守护：
 * 解析 → 补全连续分区 → 编码，最后用运行时解码器做一次往返校验，
 * 保证「生成的数据」和「Worker 里查表的数据」始终是同一套格式。
 *
 * 用例地址只用保留段：10/8 与 RFC 5737 的 192.0.2.0/24。
 */
const requireCjs = createRequire(import.meta.url);
const lib = requireCjs("../../../scripts/lib/ip-country-data.cjs") as {
  IPV4_MAX: number;
  SOURCE_URL: string;
  SOURCE_LICENSE: string;
  parseIpv4: (value: unknown) => number | null;
  parseRanges: (text: string) => {
    ranges: Array<[number, number, string]>;
    skipped: number;
    overlaps: number;
  };
  buildPartition: (ranges: Array<[number, number, string]>) => Array<[number, number, string]>;
  buildCodeTable: (runs: Array<[number, number, string]>) => {
    codes: string[];
    codeIndex: Map<string, number>;
  };
  encodeRuns: (runs: Array<[number, number, string]>, codeIndex: Map<string, number>) => Buffer;
  renderModule: (input: {
    sourceLabel: string;
    sha256: string;
    runs: Array<[number, number, string]>;
    codes: string[];
    payload: Buffer;
  }) => string;
  sourceLabelFor: (date: Date | string) => string;
  buildModule: (
    csv: string,
    options?: { date?: Date | string; sha256?: string }
  ) => {
    content: string;
    stats: {
      sourceRanges: number;
      runs: number;
      codes: number;
      skipped: number;
      overlaps: number;
      payloadBytes: number;
      gzipBytes: number;
      base64Bytes: number;
      contentBytes: number;
    };
  };
  stripGeneratedDate: (content: string) => string;
};

/** 故意混入非法行与空洞：空行、坏 IP、起止倒置、非法国家码 */
const CSV = [
  "10.0.0.0,10.0.0.255,HK",
  "10.0.1.0,10.0.1.255,JP",
  "",
  "not-an-ip,10.0.2.255,JP",
  "10.0.3.0,10.0.2.0,HK",
  "10.0.4.0,10.0.4.255,jp",
  "10.0.5.0,10.0.5.255,JPN",
].join("\n");

describe("parseIpv4", () => {
  it("converts dotted quads and rejects everything else", () => {
    expect(lib.parseIpv4("10.0.0.1")).toBe(167772161);
    expect(lib.parseIpv4("255.255.255.255")).toBe(4294967295);
    expect(lib.parseIpv4("256.0.0.1")).toBeNull();
    expect(lib.parseIpv4("10.0.0")).toBeNull();
    expect(lib.parseIpv4("10.0.0.01a")).toBeNull();
    expect(lib.parseIpv4("")).toBeNull();
    expect(lib.parseIpv4(undefined)).toBeNull();
  });
});

describe("parseRanges", () => {
  it("keeps valid rows and counts the invalid ones", () => {
    const { ranges, skipped, overlaps } = lib.parseRanges(CSV);
    expect(skipped).toBe(3);
    expect(overlaps).toBe(0);
    expect(ranges).toEqual([
      [167772160, 167772415, "HK"],
      [167772416, 167772671, "JP"],
      [167773184, 167773439, "JP"],
    ]);
  });

  it("sorts by start and truncates overlapping ranges", () => {
    const { ranges, overlaps } = lib.parseRanges(
      ["10.0.1.0,10.0.1.255,JP", "10.0.0.0,10.0.1.255,HK", "10.0.1.128,10.0.2.255,HK"].join("\n")
    );
    // 第二行覆盖到 10.0.1.255，把它整段吞掉；第三行从被覆盖处截断
    expect(ranges).toEqual([
      [167772160, 167772671, "HK"],
      [167772672, 167772927, "HK"],
    ]);
    expect(overlaps).toBe(2);
  });
});

describe("buildPartition", () => {
  it("fills gaps with unknown runs and clamps the tail", () => {
    const { ranges } = lib.parseRanges(CSV);
    const runs = lib.buildPartition(ranges);
    expect(runs).toEqual([
      [0, 167772159, ""],
      [167772160, 167772415, "HK"],
      [167772416, 167772671, "JP"],
      [167772672, 167773183, ""],
      [167773184, 167773439, "JP"],
      [167773440, lib.IPV4_MAX, ""],
    ]);
  });

  it("merges neighbouring runs with the same country", () => {
    const runs = lib.buildPartition([
      [167772160, 167772415, "HK"],
      [167772416, 167772671, "HK"],
    ]);
    expect(runs).toEqual([
      [0, 167772159, ""],
      [167772160, 167772671, "HK"],
      [167772672, lib.IPV4_MAX, ""],
    ]);
  });
});

describe("buildCodeTable / encodeRuns", () => {
  it("indexes codes from 1 so 0 can mean unknown", () => {
    const { ranges } = lib.parseRanges(CSV);
    const { codes, codeIndex } = lib.buildCodeTable(lib.buildPartition(ranges));
    expect(codes).toEqual(["HK", "JP"]);
    expect(codeIndex.get("HK")).toBe(1);
    expect(codeIndex.get("JP")).toBe(2);
    expect(codeIndex.get("")).toBeUndefined();
  });

  it("agrees with the runtime decoder", () => {
    const { ranges } = lib.parseRanges(CSV);
    const runs = lib.buildPartition(ranges);
    const { codes, codeIndex } = lib.buildCodeTable(runs);
    const payload = lib.encodeRuns(runs, codeIndex);

    const decoded = decodeIpCountryTable({
      codes: codes.join(""),
      runs: payload.toString("base64"),
    });
    expect([...decoded.starts]).toEqual(runs.map(([start]) => start));
    expect([...decoded.countryIndexes]).toEqual([0, 1, 2, 0, 2, 0]);

    const lookup = createIpCountryLookup({
      codes: codes.join(""),
      runs: payload.toString("base64"),
    });
    expect(lookup("10.0.0.5")).toBe("HK");
    expect(lookup("10.0.1.5")).toBe("JP");
    expect(lookup("10.0.2.5")).toBe("");
    expect(lookup("192.0.2.1")).toBe("");
  });
});

describe("buildModule", () => {
  const date = new Date("2026-01-02T03:04:05Z");

  it("renders a stable module with the source metadata", () => {
    const { content, stats } = lib.buildModule(CSV, { date, sha256: "ABC123" });
    expect(stats).toMatchObject({ sourceRanges: 3, runs: 6, codes: 2, skipped: 3, overlaps: 0 });
    expect(content).toContain("export const IP_COUNTRY_DATA_SOURCE");
    expect(content).toContain(lib.SOURCE_URL);
    expect(content).toContain(`（${lib.SOURCE_LICENSE}）`);
    expect(content).toContain("user-country@2026-01-02");
    expect(content).toContain("源文件 SHA-256：ABC123");
    expect(content).toContain("区间数：6");
    expect(content).toContain("国家/地区码：2 个");
    expect(content.startsWith("/**")).toBe(true);
  });

  it("produces the same module for the same day", () => {
    const first = lib.buildModule(CSV, { date, sha256: "ABC123" });
    const second = lib.buildModule(CSV, { date: "2026-01-02", sha256: "ABC123" });
    expect(second.content).toBe(first.content);
    expect(lib.sourceLabelFor(date)).toBe("user-country@2026-01-02");
  });

  it("ignores the generation date when comparing", () => {
    const first = lib.buildModule(CSV, { date, sha256: "ABC123" });
    const other = lib.buildModule(CSV, { date: new Date("2027-05-06T00:00:00Z"), sha256: "ABC123" });
    expect(other.content).not.toBe(first.content);
    expect(lib.stripGeneratedDate(other.content)).toBe(lib.stripGeneratedDate(first.content));
  });

  it("refuses to generate from data with no valid range", () => {
    expect(() => lib.buildModule("", { date })).toThrow(/没有任何有效区间/);
    expect(() => lib.buildModule("bad,row,XX", { date })).toThrow(/没有任何有效区间/);
  });
});

describe("gzip 往返：生成的数据必须能被运行时解开", () => {
  it("模块里的 gzip 字面量解出来的段表与编码前一致", async () => {
    const { content } = lib.buildModule(CSV, { date: new Date("2026-01-02T03:04:05Z"), sha256: "ABC123" });
    const literal = content.match(/export const IP_COUNTRY_RUNS_GZIP = "([^"]*)";/);
    expect(literal).not.toBeNull();
    if (!literal) return;

    const { ranges } = lib.parseRanges(CSV);
    const runs = lib.buildPartition(ranges);
    const { codes } = lib.buildCodeTable(runs);

    const decoded = await decodeGzipIpCountryTable(literal[1], codes.join(""));
    expect([...decoded.starts]).toEqual(runs.map(([start]) => start));
    expect([...decoded.countryIndexes]).toEqual([0, 1, 2, 0, 2, 0]);
  });

  it("模块里不再有未压缩的段表字面量", () => {
    const { content } = lib.buildModule(CSV, { date: new Date("2026-01-02T03:04:05Z") });
    expect(content).toContain("export const IP_COUNTRY_RUNS_GZIP = ");
    expect(content).not.toMatch(/export const IP_COUNTRY_RUNS = /);
  });
});
