import { describe, expect, it } from "vitest";
import { isSubscriptionInfoNodeName, monitorNameCore } from "./info-node-name";
import { isInfoNodePlaceholder } from "./info-node-placeholder";
import { isMihomoSupportedProxyNode } from "../mihomo/proxy-sanitizer";
import {
  buildMonitorTrafficNodes,
  computeTrafficUsageBytes,
  formatMonitorTrafficNodeName,
  formatTrafficBytes,
  formatTrafficBytesCompact,
  GB,
  MAX_MONITOR_NODES,
  MONITOR_SERVER_ID_KEY,
  parseTrafficLimitGb,
  normalizeRegionCode,
  regionFlag,
} from "./monitor-traffic-nodes";

/**
 * 上游 CF-Server-Monitor 的 `src/utils/traffic.js` 是这套算法的唯一依据，
 * 这里逐条对齐它的 `getTrafficUsageBytes`，避免两边算出不同的剩余量。
 */
describe("computeTrafficUsageBytes", () => {
  it("matches the upstream total/dl/ul/max semantics", () => {
    // total（缺省）取上下行之和
    expect(computeTrafficUsageBytes(300, 200, "total")).toBe(500);
    expect(computeTrafficUsageBytes(300, 200, undefined)).toBe(500);
    expect(computeTrafficUsageBytes(300, 200, "unknown")).toBe(500);
    // dl 只取下行，ul 只取上行
    expect(computeTrafficUsageBytes(300, 200, "dl")).toBe(300);
    expect(computeTrafficUsageBytes(300, 200, "ul")).toBe(200);
    // max 取较大值
    expect(computeTrafficUsageBytes(300, 200, "max")).toBe(300);
    expect(computeTrafficUsageBytes(200, 300, "max")).toBe(300);
  });

  it("accepts numeric strings and treats junk as zero", () => {
    expect(computeTrafficUsageBytes("300", "200", "total")).toBe(500);
    expect(computeTrafficUsageBytes(" 300 ", 200, "dl")).toBe(300);
    expect(computeTrafficUsageBytes(null, undefined, "total")).toBe(0);
    expect(computeTrafficUsageBytes("bad", "NaN", "total")).toBe(0);
    // 负数不该把总量抵消掉
    expect(computeTrafficUsageBytes(-100, 200, "total")).toBe(200);
    expect(computeTrafficUsageBytes(-100, -200, "max")).toBe(0);
  });
});

describe("parseTrafficLimitGb", () => {
  it("accepts plain GB numbers only", () => {
    expect(parseTrafficLimitGb("1000")).toBe(1000);
    expect(parseTrafficLimitGb("1000.5")).toBe(1000.5);
    expect(parseTrafficLimitGb(1000)).toBe(1000);
  });

  it("rejects unit-suffixed values instead of silently misreading them", () => {
    // 上游是 parseFloat("1TB") → 1 GB，跟着算会差三个数量级，宁可判为无效
    expect(parseTrafficLimitGb("1TB")).toBeUndefined();
    expect(parseTrafficLimitGb("500GB")).toBeUndefined();
    expect(parseTrafficLimitGb("1e3")).toBeUndefined();
    expect(parseTrafficLimitGb("-100")).toBeUndefined();
    expect(parseTrafficLimitGb("")).toBeUndefined();
    expect(parseTrafficLimitGb("0")).toBeUndefined();
    expect(parseTrafficLimitGb(0)).toBeUndefined();
    expect(parseTrafficLimitGb(null)).toBeUndefined();
  });
});

describe("formatTrafficBytes", () => {
  it("formats with 1024-based units", () => {
    expect(formatTrafficBytes(0)).toBe("0 B");
    expect(formatTrafficBytes(512)).toBe("512 B");
    expect(formatTrafficBytes(1024)).toBe("1.0 KB");
    expect(formatTrafficBytes(GB)).toBe("1.0 GB");
    expect(formatTrafficBytes(1024 * GB)).toBe("1.0 TB");
    expect(formatTrafficBytes("bad")).toBe("0 B");
  });
});

describe("formatTrafficBytesCompact", () => {
  it("drops spaces, shortens units and trims useless decimals", () => {
    expect(formatTrafficBytesCompact(0)).toBe("0");
    expect(formatTrafficBytesCompact(800 * 1024 ** 2)).toBe("800M");
    expect(formatTrafficBytesCompact(GB)).toBe("1G");
    // 100 以上不留小数：250.0 GB → 250G
    expect(formatTrafficBytesCompact(250 * GB)).toBe("250G");
    // 100 以下保留 1 位
    expect(formatTrafficBytesCompact(67.6 * GB)).toBe("67.6G");
    // 进位阈值放宽到 1000：1000G 与 1024G 都显示成 1T
    expect(formatTrafficBytesCompact(999 * GB)).toBe("999G");
    expect(formatTrafficBytesCompact(1000 * GB)).toBe("1T");
    expect(formatTrafficBytesCompact(1023 * GB)).toBe("1T");
    expect(formatTrafficBytesCompact(1024 * GB)).toBe("1T");
    expect(formatTrafficBytesCompact(1500 * GB)).toBe("1.5T");
    expect(formatTrafficBytesCompact(2000 * GB)).toBe("2T");
    expect(formatTrafficBytesCompact("bad")).toBe("0");
  });
});

describe("regionFlag", () => {
  it("maps two-letter codes to regional-indicator flags", () => {
    expect(regionFlag("SG")).toBe("🇸🇬");
    expect(regionFlag("hk")).toBe("🇭🇰");
    expect(regionFlag("US")).toBe("🇺🇸");
  });

  it("returns nothing for unrecognised values instead of a placeholder", () => {
    expect(regionFlag("")).toBe("");
    expect(regionFlag("SGP")).toBe("");
    expect(regionFlag("Default")).toBe("");
    expect(regionFlag(null)).toBe("");
    expect(regionFlag(undefined)).toBe("");
  });
});

describe("normalizeRegionCode", () => {
  it("uppercases valid codes and rejects everything else", () => {
    expect(normalizeRegionCode("sg")).toBe("SG");
    expect(normalizeRegionCode(" hk ")).toBe("HK");
    expect(normalizeRegionCode("US")).toBe("US");
    expect(normalizeRegionCode("SGP")).toBe("");
    expect(normalizeRegionCode("1A")).toBe("");
    expect(normalizeRegionCode(null)).toBe("");
    expect(normalizeRegionCode(undefined)).toBe("");
  });
});

describe("formatMonitorTrafficNodeName", () => {
  it("puts region and name first, traffic last", () => {
    const name = formatMonitorTrafficNodeName(
      {
        name: "香港 01",
        region: "HK",
        traffic_limit: "1000",
        traffic_calc_type: "total",
        // 已用 300 GB（下行 200 + 上行 100）
        net_rx_monthly: 200 * GB,
        net_tx_monthly: 100 * GB,
      },
      0
    );
    expect(name).not.toBeNull();
    expect(isSubscriptionInfoNodeName(name!)).toBe(true);
    // 1000 GB 的上限现在按 1T 显示（进位阈值放宽到 1000）
    expect(name).toBe("🇭🇰 HK 香港 01 ｜ 300G/1T");
  });

  it("keeps the used amount even when over quota", () => {
    const name = formatMonitorTrafficNodeName(
      {
        name: "超量",
        traffic_limit: "100",
        net_rx_monthly: 150 * GB,
        net_tx_monthly: 0,
      },
      0
    );
    // 超量时不再显示剩余，如实给出已用
    expect(name).toBe("超量 ｜ 150G/100G");
  });

  it("falls back to usage-only text when the limit is unusable", () => {
    const name = formatMonitorTrafficNodeName(
      { name: "无上限", traffic_limit: "1TB", net_rx_monthly: 10 * GB },
      0
    );
    expect(name).toBe("无上限 ｜ 10G");
    expect(isSubscriptionInfoNodeName(name!)).toBe(true);
  });

  it("skips servers with neither a usable limit nor any usage", () => {
    expect(formatMonitorTrafficNodeName({ name: "空" }, 0)).toBeNull();
  });

  it("uses a fallback name and strips newlines", () => {
    const name = formatMonitorTrafficNodeName(
      { name: "  多行\n名称\t ", traffic_limit: "10", net_rx_monthly: 0 },
      2,
      "源名"
    );
    expect(name).toBe("多行 名称 ｜ 0/10G");
    expect(formatMonitorTrafficNodeName({ traffic_limit: "10" }, 2, "源名")).toBe(
      "源名 3 ｜ 0/10G"
    );
  });

  it("omits the flag when the region is missing or unknown", () => {
    const name = formatMonitorTrafficNodeName(
      { name: "无地区", traffic_limit: "100", net_rx_monthly: 0 },
      0
    );
    expect(name).toBe("无地区 ｜ 0/100G");
    expect(name).not.toContain("🇺");
  });

  it("keeps a single space when only the flag or only the code is usable", () => {
    // 认不出地区码时不该留下多余空格
    expect(
      formatMonitorTrafficNodeName(
        { name: "某机器", region: "Default", traffic_limit: "10", net_rx_monthly: 0 },
        0
      )
    ).toBe("某机器 ｜ 0/10G");
  });
});

describe("info node recognition", () => {
  it("recognises the monitor format but not ordinary names with a pipe", () => {
    expect(isSubscriptionInfoNodeName("🇸🇬 SG 新加坡 01 ｜ 67.7G/250G")).toBe(true);
    expect(isSubscriptionInfoNodeName("某机器 ｜ 10G")).toBe(true);
    // 名字里带竖线但不是流量尾巴：不能误判成信息节点
    expect(isSubscriptionInfoNodeName("HK 01 ｜ 专线")).toBe(false);
    expect(isSubscriptionInfoNodeName("HK 01 ｜ 200Mbps")).toBe(false);
    expect(isSubscriptionInfoNodeName("HK 01 ｜ 2x")).toBe(false);
    // 旧前缀仍然识别
    expect(isSubscriptionInfoNodeName("剩余流量：10 GB")).toBe(true);
    expect(isSubscriptionInfoNodeName("流量：67.6G/250G 🇸🇬名称")).toBe(true);
  });

  it("strips the traffic tail so old whitelist values survive a refresh", () => {
    expect(monitorNameCore("🇸🇬 SG 演示 01 ｜ 69.9G/250G")).toBe("🇸🇬 SG 演示 01");
    expect(monitorNameCore("HK 01 ｜ 专线")).toBe("HK 01");
    expect(monitorNameCore("  没有尾巴  ")).toBe("没有尾巴");
  });
});

describe("buildMonitorTrafficNodes", () => {
  const servers = [
    { id: "a", name: "服务器 A", traffic_limit: "100", net_rx_monthly: 10 * GB },
    { id: "b", name: "服务器 B", traffic_limit: "200", net_rx_monthly: 20 * GB },
    { id: "c", name: "无数据" },
  ];

  it("emits one compatible ss placeholder node per server, in upstream order", () => {
    const nodes = buildMonitorTrafficNodes(servers);
    expect(nodes).toHaveLength(2);
    expect(nodes.map((node) => node.type)).toEqual(["ss", "ss"]);
    expect(nodes[0].name).toContain("服务器 A");
    expect(nodes[1].name).toContain("服务器 B");
    for (const node of nodes) {
      expect(isSubscriptionInfoNodeName(node.name)).toBe(true);
      expect(isMihomoSupportedProxyNode(node)).toBe(true);
      expect(isInfoNodePlaceholder(node)).toBe(true);
      expect(node).toMatchObject({ server: "127.0.0.1", port: 1, cipher: "aes-128-gcm" });
    }
  });

  it("filters by serverIds", () => {
    const nodes = buildMonitorTrafficNodes(servers, { serverIds: ["b"] });
    expect(nodes).toHaveLength(1);
    expect(nodes[0].name).toContain("服务器 B");
  });

  it("carries the upstream server id so rename/order identity survives traffic refreshes", () => {
    const nodes = buildMonitorTrafficNodes(servers);
    expect((nodes[0] as unknown as Record<string, unknown>)[MONITOR_SERVER_ID_KEY]).toBe("a");
    expect((nodes[1] as unknown as Record<string, unknown>)[MONITOR_SERVER_ID_KEY]).toBe("b");
  });

  it("caps the node count", () => {
    const many = Array.from({ length: MAX_MONITOR_NODES + 10 }, (_, index) => ({
      id: `id-${index}`,
      name: `服务器 ${index}`,
      traffic_limit: "100",
      net_rx_monthly: index * GB,
    }));
    expect(buildMonitorTrafficNodes(many)).toHaveLength(MAX_MONITOR_NODES);
    expect(buildMonitorTrafficNodes(many, { maxNodes: 3 })).toHaveLength(3);
  });

  it("drops duplicate names so Clash proxy names stay unique", () => {
    const nodes = buildMonitorTrafficNodes([
      { id: "x", name: "同名", traffic_limit: "100", net_rx_monthly: 0 },
      { id: "y", name: "同名", traffic_limit: "100", net_rx_monthly: 0 },
    ]);
    expect(nodes).toHaveLength(1);
  });

  it("tolerates malformed entries", () => {
    const nodes = buildMonitorTrafficNodes([
      null as never,
      { name: "正常", traffic_limit: "10", net_rx_monthly: 0 },
    ]);
    expect(nodes).toHaveLength(1);
  });
});

describe("buildMonitorTrafficNodes 的模板取值", () => {
  const raw = (node: unknown) => node as Record<string, unknown>;

  it("attaches the traffic breakdown the naming template reads", () => {
    const [node] = buildMonitorTrafficNodes([
      {
        id: "srv-1",
        name: "新加坡 01",
        region: "SG",
        traffic_limit: "250",
        net_rx_monthly: GB * 60,
        net_tx_monthly: GB * 7.7,
      },
    ]);
    expect(node.name).toBe("🇸🇬 SG 新加坡 01 ｜ 67.7G/250G");
    expect(node).toMatchObject({
      _monitorServerId: "srv-1",
      _monitorName: "新加坡 01",
      _monitorUsed: "67.7G",
      _monitorTotal: "250G",
      _monitorLeft: "182G",
      _monitorPercent: "27%",
      _monitorTrafficTail: "67.7G/250G",
    });
  });

  it("leaves total/left/percent empty when the limit is missing", () => {
    // 没有分母就不编造剩余与百分比，模板里这些变量会按「取不到值」提示
    const [node] = buildMonitorTrafficNodes([
      { id: "srv-2", name: "无上限", net_rx_monthly: GB * 3 },
    ]);
    expect(node.name).toBe("无上限 ｜ 3G");
    expect(raw(node)._monitorUsed).toBe("3G");
    expect(raw(node)._monitorTrafficTail).toBe("3G");
    expect(raw(node)._monitorTotal).toBeUndefined();
    expect(raw(node)._monitorLeft).toBeUndefined();
    expect(raw(node)._monitorPercent).toBeUndefined();
  });
});
