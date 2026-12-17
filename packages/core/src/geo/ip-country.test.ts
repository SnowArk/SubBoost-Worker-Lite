import { describe, expect, it, vi } from "vitest";
import {
  IP_COUNTRY_CODES,
  IP_COUNTRY_RUN_COUNT,
  IP_COUNTRY_RUNS_GZIP,
} from "./ip-country-data";
import {
  createGzipIpCountryLookup,
  createIpCountryLookup,
  decodeGzipIpCountryTable,
  decodeIpCountryTable,
  ensureIpCountryReady,
  lookupIpCountry,
  parseIpv4ToNumber,
  type IpCountryTable,
} from "./ip-country";
import { zhCountryName } from "../country-names-zh";

/*
 * 用例里的地址只用「保留地址」：10/8、127/8、RFC 5737 的 192.0.2.0/24 等。
 * 查表算法用伪造的连续分区验证；仓库内置的真数据只做结构断言 + 「保留地址查不到」，
 * 这样测试既不会把真实公网 IP 写进仓库，也不会因为上游数据更新而红。
 */

/** 每段只需要起点与国家码：段与段首尾相接，末段延伸到 255.255.255.255 */
type RunSpec = [start: string, code: string];

/** 按生成脚本的格式编码：起点差值 varint + 国家码索引（0 = 未知） */
function encodeTable(spec: RunSpec[]): IpCountryTable {
  const codes = [...new Set(spec.map(([, code]) => code).filter(Boolean))].sort();
  const codeIndex = new Map(codes.map((code, index) => [code, index + 1]));

  const bytes: number[] = [];
  const writeVarint = (value: number) => {
    let rest = value;
    while (rest >= 128) {
      bytes.push((rest % 128) | 128);
      rest = Math.floor(rest / 128);
    }
    bytes.push(rest);
  };

  let previousStart = 0;
  for (const [start, code] of spec) {
    const value = parseIpv4ToNumber(start);
    expect(value).not.toBeNull();
    writeVarint((value as number) - previousStart);
    bytes.push(codeIndex.get(code) ?? 0);
    previousStart = value as number;
  }

  return { codes: codes.join(""), runs: btoa(String.fromCharCode(...bytes)) };
}

describe("parseIpv4ToNumber", () => {
  it("converts dotted quads and rejects everything else", () => {
    expect(parseIpv4ToNumber("10.0.0.1")).toBe(167772161);
    expect(parseIpv4ToNumber(" 10.0.0.1 ")).toBe(167772161);
    expect(parseIpv4ToNumber("255.255.255.255")).toBe(4294967295);
    expect(parseIpv4ToNumber("256.0.0.1")).toBeNull();
    expect(parseIpv4ToNumber("10.0.0")).toBeNull();
    expect(parseIpv4ToNumber("10.0.0.01a")).toBeNull();
    expect(parseIpv4ToNumber("example.org")).toBeNull();
    expect(parseIpv4ToNumber("2001:db8::1")).toBeNull();
    expect(parseIpv4ToNumber("")).toBeNull();
  });
});

describe("createIpCountryLookup", () => {
  // 全部落在保留地址段内，只用来验证「二分 + 连续分区」的算法
  const table = encodeTable([
    ["0.0.0.0", ""],
    ["10.0.0.0", "HK"],
    ["11.0.0.0", ""],
    ["127.0.0.0", "JP"],
    ["128.0.0.0", ""],
    ["198.51.100.0", "US"],
    ["198.51.101.0", ""],
  ]);

  it("returns the country of the surrounding run", () => {
    const lookup = createIpCountryLookup(table);
    expect(lookup("10.0.0.1")).toBe("HK");
    expect(lookup("10.255.255.255")).toBe("HK");
    expect(lookup("127.0.0.1")).toBe("JP");
    expect(lookup("198.51.100.7")).toBe("US");
  });

  it("returns an empty string for unknown runs and non-IPv4 input", () => {
    const lookup = createIpCountryLookup(table);
    expect(lookup("0.0.0.0")).toBe("");
    expect(lookup("192.0.2.1")).toBe("");
    expect(lookup("255.255.255.255")).toBe("");
    expect(lookup("example.org")).toBe("");
    expect(lookup("2001:db8::1")).toBe("");
  });

  it("decodes run starts from the base64 payload", () => {
    expect([...decodeIpCountryTable(table).starts]).toEqual([
      0, 167772160, 184549376, 2130706432, 2147483648, 3325256704, 3325256960,
    ]);
  });
});

describe("查表的边界情况", () => {
  /** 按生成脚本的格式拼一段 base64（只用于构造异常数据） */
  const encode = (records: Array<[delta: number, countryIndex: number]>): string => {
    const bytes: number[] = [];
    for (const [delta, countryIndex] of records) {
      let rest = delta;
      while (rest >= 128) {
        bytes.push((rest % 128) | 128);
        rest = Math.floor(rest / 128);
      }
      bytes.push(rest);
      bytes.push(countryIndex);
    }
    return btoa(String.fromCharCode(...bytes));
  };

  it("rejects dotted quads with empty or over-long octets", () => {
    expect(parseIpv4ToNumber("10.0.0.")).toBeNull();
    expect(parseIpv4ToNumber("10.0.0.1234")).toBeNull();
    expect(parseIpv4ToNumber(".10.0.0")).toBeNull();
  });

  it("returns an empty string when the table has no runs", () => {
    const lookup = createIpCountryLookup({ codes: "HK", runs: "" });
    expect(lookup("10.0.0.1")).toBe("");
  });

  it("returns an empty string when the queried IP is before the first run", () => {
    // 首段从 10.0.0.0 开始，0.0.0.1 落在第一段之前，二分找不到可用段
    const lookup = createIpCountryLookup({ codes: "HK", runs: encode([[167772160, 1]]) });
    expect(lookup("0.0.0.1")).toBe("");
    expect(lookup("10.0.0.1")).toBe("HK");
  });

  it("treats a truncated run as an unknown tail instead of throwing", () => {
    // 变长整数只有续位、没有后续字节：解码要停在末尾，国家码按「未知」处理
    const truncated = btoa(String.fromCharCode(0x80 | 1));
    const decoded = decodeIpCountryTable({ codes: "HK", runs: truncated });
    expect([...decoded.starts]).toEqual([1]);
    expect([...decoded.countryIndexes]).toEqual([0]);
  });

  it("stops decoding once the cursor passes the IPv4 space", () => {
    const decoded = decodeIpCountryTable({
      codes: "HK",
      // 首段起点就是 255.255.255.255，再来一段差值 1 就溢出 32 位地址空间
      runs: encode([
        [4294967295, 1],
        [1, 1],
      ]),
    });
    expect([...decoded.starts]).toEqual([4294967295]);
  });
});

describe("内置 IP 库", () => {
  it("国家码表是合法的两位码且不重复", () => {
    expect(IP_COUNTRY_CODES.length % 2).toBe(0);
    expect(IP_COUNTRY_CODES.length).toBeGreaterThan(2);
    const codes = IP_COUNTRY_CODES.match(/.{2}/g) ?? [];
    expect(codes.every((code) => /^[A-Z]{2}$/.test(code))).toBe(true);
    expect(new Set(codes).size).toBe(codes.length);
  });

  // 全量并发执行时该用例要解码整张段表，负载下会超过默认 5 秒超时
  it("段表严格升序，段数与生成文件记录一致", async () => {
    const { starts, countryIndexes } = await decodeGzipIpCountryTable(
      IP_COUNTRY_RUNS_GZIP,
      IP_COUNTRY_CODES
    );
    expect(starts.length).toBe(IP_COUNTRY_RUN_COUNT);
    expect(countryIndexes.length).toBe(starts.length);
    for (let index = 1; index < starts.length; index += 1) {
      expect(starts[index]).toBeGreaterThan(starts[index - 1]);
    }
  }, 20000);

  it("保留地址与域名查不到国家", async () => {
    await ensureIpCountryReady();
    expect(lookupIpCountry("10.0.0.1")).toBe("");
    expect(lookupIpCountry("127.0.0.1")).toBe("");
    expect(lookupIpCountry("192.0.2.1")).toBe("");
    expect(lookupIpCountry("198.51.100.1")).toBe("");
    expect(lookupIpCountry("203.0.113.1")).toBe("");
    expect(lookupIpCountry("example.org")).toBe("");
    expect(lookupIpCountry("")).toBe("");
  });

  it("解开后能查到公网地址，且只认两位码", async () => {
    await ensureIpCountryReady();
    expect(lookupIpCountry("1.1.1.1")).toMatch(/^[A-Z]{2}$/);
  });

  it("每个码位都有中文地区名，{region} 不会因为缺表而空掉", () => {
    const codes = IP_COUNTRY_CODES.match(/.{2}/g) ?? [];
    const missing = codes.filter((code) => zhCountryName(code) === "");
    expect(missing).toEqual([]);
  });

  it("格式合法但表里没有的码位返回空串", () => {
    expect(zhCountryName("ZZ")).toBe("");
    expect(zhCountryName("z")).toBe("");
    expect(zhCountryName("jp")).toBe("日本");
  });
});

describe("gzip 数据的失败退化", () => {
  it("坏字面量：解码抛错，但查表函数退化为空串而不是把异常抛给调用方", async () => {
    const broken = "bm90LWd6aXA=";
    await expect(decodeGzipIpCountryTable(broken, "HK")).rejects.toThrow();
    const lookup = await createGzipIpCountryLookup(broken, "HK");
    expect(lookup("10.0.0.1")).toBe("");
    expect(lookup("1.1.1.1")).toBe("");
  });

  it("运行时没有 DecompressionStream 时同样退化，不抛", async () => {
    vi.stubGlobal("DecompressionStream", undefined);
    try {
      const lookup = await createGzipIpCountryLookup(IP_COUNTRY_RUNS_GZIP, IP_COUNTRY_CODES);
      expect(lookup("1.1.1.1")).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
