import { describe, expect, it } from "vitest";
import {
  applyNodeNameTemplate,
  extractNodeDomain,
  extractNodeFlag,
  extractNodeIp,
  extractNodeRegionCode,
  nodeNameTemplateValues,
  regionCodeToFlag,
  renderNodeNameTemplate,
  resolveNodeFlag,
  resolveNodeRegion,
  validateNodeNameTemplate,
} from "./node-name-template";
import { isSubscriptionInfoNodeName } from "./subscription/info-node-name";

type Node = {
  name: string;
  type?: string;
  server?: string;
  port?: number | string;
};

function node(overrides: Partial<Node> = {}): Node {
  return {
    name: "香港 01",
    type: "vless",
    server: "198.51.100.10",
    port: 443,
    ...overrides,
  };
}

const keyOf = (value: Node) => value.name;

describe("extractNodeIp", () => {
  it("accepts IPv4 and IPv6 but not domains", () => {
    expect(extractNodeIp("198.51.100.10")).toBe("198.51.100.10");
    expect(extractNodeIp("2001:db8::1")).toBe("2001:db8::1");
    expect(extractNodeIp("::1")).toBe("::1");
    expect(extractNodeIp("[2001:db8::1]")).toBe("2001:db8::1");
    expect(extractNodeIp("example.org")).toBe("");
    expect(extractNodeIp("")).toBe("");
  });

  it("rejects out-of-range IPv4 octets", () => {
    expect(extractNodeIp("999.1.1.1")).toBe("");
  });

  it("rejects values that merely contain a colon", () => {
    expect(extractNodeIp("example.org:443")).toBe("");
    expect(extractNodeIp("dead:beef")).toBe("");
  });
});

describe("nodeNameTemplateValues", () => {
  it("exposes every template variable", () => {
    expect(nodeNameTemplateValues(node(), "机场 A")).toEqual({
      name: "香港 01",
      protocol: "vless",
      ip: "198.51.100.10",
      domain: "",
      server: "198.51.100.10",
      port: "443",
      sourceName: "机场 A",
      flag: "",
      region: "",
      regionCode: "",
      monitorName: "",
      monitorUsed: "",
      monitorTotal: "",
      monitorLeft: "",
      monitorPercent: "",
      index: "",
    });
  });
  it("leaves {ip} empty for a domain but keeps {server}", () => {
    const values = nodeNameTemplateValues(node({ server: "example.org" }));
    expect(values.ip).toBe("");
    expect(values.server).toBe("example.org");
  });

  it("stringifies numeric ports and drops non-numeric ones", () => {
    expect(nodeNameTemplateValues(node({ port: 8080 })).port).toBe("8080");
    expect(nodeNameTemplateValues(node({ port: "8443" })).port).toBe("8443");
    expect(nodeNameTemplateValues(node({ port: "http" })).port).toBe("");
    expect(nodeNameTemplateValues(node({ port: undefined })).port).toBe("");
  });
});

describe("renderNodeNameTemplate", () => {
  it("returns the origin name when the template is blank", () => {
    expect(renderNodeNameTemplate(node(), "")).toEqual({ name: "香港 01", missing: [], applied: false });
    expect(renderNodeNameTemplate(node(), undefined)).toEqual({
      name: "香港 01",
      missing: [],
      applied: false,
    });
  });

  it("substitutes every variable", () => {
    const result = renderNodeNameTemplate(
      node(),
      "{protocol}-{ip}:{port} {name} ({server})"
    );
    expect(result.name).toBe("vless-198.51.100.10:443 香港 01 (198.51.100.10)");
    expect(result.missing).toEqual([]);
    expect(result.applied).toBe(true);
  });

  it("reports variables that resolved to an empty value", () => {
    const result = renderNodeNameTemplate(node({ server: "example.org" }), "{ip} {name}");
    expect(result.name).toBe("香港 01");
    expect(result.missing).toEqual(["ip"]);
  });

  it("falls back to the origin name when everything renders empty", () => {
    const result = renderNodeNameTemplate({ name: "原名" }, "{ip}{port}{server}");
    expect(result.name).toBe("原名");
    expect(result.missing).toEqual(["ip", "port", "server"]);
    expect(result.applied).toBe(false);
  });

  it("treats a template equal to the origin name as unchanged", () => {
    const result = renderNodeNameTemplate(node(), "{name}");
    expect(result).toEqual({ name: "香港 01", missing: [], applied: false });
  });

  it("keeps unknown variables literal rather than dropping them", () => {
    // 校验会在保存前拦下未知变量；这里只保证求值不会把它们吞成空串
    expect(renderNodeNameTemplate(node(), "{protocl} {name}").name).toBe("{protocl} 香港 01");
  });

  it("clamps the rendered name to the node-name length limit", () => {
    const result = renderNodeNameTemplate(node({ name: "x".repeat(200) }), "{name}");
    expect(result.name).toHaveLength(120);
  });
});

describe("validateNodeNameTemplate", () => {
  it("treats blank input as not enabled", () => {
    expect(validateNodeNameTemplate(undefined)).toEqual({ ok: true });
    expect(validateNodeNameTemplate("   ")).toEqual({ ok: true });
  });

  it("trims and accepts a valid template", () => {
    expect(validateNodeNameTemplate("  {protocol} {name}  ")).toEqual({
      ok: true,
      template: "{protocol} {name}",
    });
  });

  it("rejects unknown variables and names the allowed ones", () => {
    const result = validateNodeNameTemplate("{protocol} {protocl}");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("{protocl}");
    expect(result.message).toContain("{protocol}");
  });

  it("rejects non-text and over-long templates", () => {
    expect(validateNodeNameTemplate(42).ok).toBe(false);
    expect(validateNodeNameTemplate("{name}".repeat(50)).ok).toBe(false);
  });
});

describe("applyNodeNameTemplate", () => {
  it("renames every node that the template changes", () => {
    const nodes = [node({ name: "A" }), node({ name: "B", port: 8443 })];
    const result = applyNodeNameTemplate(nodes, "{name}:{port}", keyOf);
    expect(result.nodes.map((item) => item.name)).toEqual(["A:443", "B:8443"]);
    expect(result.hitCount).toBe(2);
  });

  it("leaves info nodes untouched so their prefix keeps them recognised", () => {
    // `剩余流量：…` 的语义就写在前缀里：被模板改成 `[HK]剩余流量：…` 之后，
    // isSubscriptionInfoNodeName 不再命中，节点会从「只留在节点选择」变成可用代理。
    const infoNode = node({ name: "剩余流量：香港 01 700 GB / 1000 GB" });
    const nodes = [infoNode, node({ name: "A" })];
    const result = applyNodeNameTemplate(nodes, "[{protocol}]{name}", keyOf);

    expect(result.nodes[0].name).toBe("剩余流量：香港 01 700 GB / 1000 GB");
    expect(result.nodes[0]).toBe(infoNode);
    expect(result.nodes[1].name).toBe("[vless]A");
    // 信息节点不算「被模板改过名」
    expect(result.hitCount).toBe(1);
    expect(result.hits.has(keyOf(infoNode))).toBe(false);
  });

  it("does not let info nodes reserve template names", () => {
    // 信息节点原样输出，不参与 usedNames 占位：模板产物仍然从第一个可用后缀开始
    const nodes = [node({ name: "剩余流量：X" }), node({ name: "A" })];
    const result = applyNodeNameTemplate(nodes, "{protocol}", keyOf);
    expect(result.nodes.map((item) => item.name)).toEqual(["剩余流量：X", "vless"]);
  });

  it("returns the input untouched when the template is blank", () => {
    const nodes = [node()];
    const result = applyNodeNameTemplate(nodes, undefined, keyOf);
    expect(result.nodes).toEqual(nodes);
    expect(result.hitCount).toBe(0);
  });

  it("adds a source-local suffix when the template produces duplicates", () => {
    const nodes = [node({ name: "A" }), node({ name: "B" })];
    const result = applyNodeNameTemplate(nodes, "{protocol}", keyOf);
    expect(result.nodes.map((item) => item.name)).toEqual(["vless", "vless (2)"]);
  });

  it("does not steal a name reserved by a manual rename", () => {
    const nodes = [node({ name: "A" }), node({ name: "B" })];
    const result = applyNodeNameTemplate(nodes, "{protocol}", keyOf, ["vless"]);
    expect(result.nodes.map((item) => item.name)).toEqual(["vless (2)", "vless (3)"]);
  });

  it("records before/after and missing variables per key", () => {
    const nodes = [node({ name: "A", server: "example.org" })];
    const result = applyNodeNameTemplate(nodes, "{ip}{name}", keyOf);
    expect(result.hits.get("A")).toEqual({
      before: "A",
      after: "A",
      missing: ["ip"],
      applied: false,
    });
  });

  it("keeps the original node object when the deduped name equals its own name", () => {
    const first = node({ name: "vless" });
    const second = node({ name: "vless (2)" });
    const result = applyNodeNameTemplate([first, second], "{protocol}", keyOf);
    // 第一个节点的产物与原名相同、不算改名；第二个补完重名后缀正好等于它自己的原名
    expect(result.nodes[0]).toBe(first);
    expect(result.nodes[1]).toBe(second);
    expect(result.hits.get("vless (2)")).toEqual({
      before: "vless (2)",
      after: "vless (2)",
      missing: [],
      applied: true,
    });
  });
});

describe("extractNodeFlag", () => {
  it("prefers an existing flag emoji", () => {
    expect(extractNodeFlag("🇯🇵 东京 01")).toBe("🇯🇵");
    expect(extractNodeFlag("香港 01 🇭🇰")).toBe("🇭🇰");
  });

  it("converts a standalone two-letter region code to a flag", () => {
    expect(extractNodeFlag("JP 东京 01")).toBe("🇯🇵");
    expect(extractNodeFlag("HK-01")).toBe("🇭🇰");
    expect(extractNodeFlag("[US] 洛杉矶")).toBe("🇺🇸");
  });

  it("returns empty when neither a flag nor a code is present", () => {
    expect(extractNodeFlag("东京 01")).toBe("");
    expect(extractNodeFlag("")).toBe("");
  });

  it("maps both letters independently", () => {
    expect(regionCodeToFlag("jp")).toBe("🇯🇵");
    expect(regionCodeToFlag("A")).toBe("");
    expect(regionCodeToFlag("JPN")).toBe("");
  });
});

describe("{sourceName} 与 {flag}", () => {
  it("renders the source name passed in", () => {
    const result = renderNodeNameTemplate(node({ name: "JP 东京 01" }), "{sourceName} | {flag} | {name}", "机场 A");
    expect(result.name).toBe("机场 A | 🇯🇵 | JP 东京 01");
    expect(result.missing).toEqual([]);
  });

  it("marks both variables missing when no source name and no flag exist", () => {
    const result = renderNodeNameTemplate(node({ name: "东京 01" }), "{sourceName}{flag}{name}");
    expect(result.name).toBe("东京 01");
    expect(result.missing).toEqual(["sourceName", "flag"]);
  });

  it("accepts the camel-case variable written in any case", () => {
    expect(renderNodeNameTemplate(node(), "{sourcename}", "机场 A").name).toBe("机场 A");
    expect(renderNodeNameTemplate(node(), "{SourceName}", "机场 A").name).toBe("机场 A");
  });

  it("validates the two new variables and rejects typos", () => {
    expect(validateNodeNameTemplate("{sourceName} {flag}")).toEqual({
      ok: true,
      template: "{sourceName} {flag}",
    });
    expect(validateNodeNameTemplate("{flags}").ok).toBe(false);
  });

  it("passes the source name through applyNodeNameTemplate", () => {
    const nodes = [node({ name: "香港 01" })];
    const result = applyNodeNameTemplate(nodes, "{sourceName}-{name}", keyOf, [], "机场 A");
    expect(result.nodes[0].name).toBe("机场 A-香港 01");
  });
});

describe("{flag} 按 IP 归属地判断", () => {
  /** 伪造的 IP 库：把保留地址段映射到国家码，避免用例里出现真实公网 IP */
  const ipCountry = (ip: string) => (ip === "198.51.100.10" ? "JP" : ip === "10.0.0.1" ? "HK" : "");

  it("takes the country from the injected lookup", () => {
    const result = renderNodeNameTemplate(node({ name: "东京 01" }), "{flag} {name}", undefined, ipCountry);
    expect(result.name).toBe("🇯🇵 东京 01");
    expect(result.missing).toEqual([]);
  });

  it("prefers the IP result over a region code in the name", () => {
    const result = renderNodeNameTemplate(
      node({ name: "US 洛杉矶 01" }),
      "{flag}{name}",
      undefined,
      ipCountry
    );
    expect(result.name).toBe("🇯🇵US 洛杉矶 01");
  });

  it("falls back to the name when the lookup has no answer", () => {
    const result = renderNodeNameTemplate(
      node({ name: "HK 香港 01", server: "example.org" }),
      "{flag}{name}",
      undefined,
      ipCountry
    );
    expect(result.name).toBe("🇭🇰HK 香港 01");
  });

  it("marks {flag} missing when neither the IP nor the name yields a region", () => {
    const result = renderNodeNameTemplate(
      node({ name: "东京 01", server: "2001:db8::1" }),
      "{flag}{name}",
      undefined,
      ipCountry
    );
    expect(result.name).toBe("东京 01");
    expect(result.missing).toEqual(["flag"]);
  });

  it("keeps name-based inference when no lookup is injected", () => {
    const result = renderNodeNameTemplate(node({ name: "JP 东京 01" }), "{flag} {name}");
    expect(result.name).toBe("🇯🇵 JP 东京 01");
  });

  it("threads the lookup through applyNodeNameTemplate", () => {
    const nodes = [
      node({ name: "一号", server: "198.51.100.10" }),
      node({ name: "二号", server: "10.0.0.1", port: 8443 }),
    ];
    const result = applyNodeNameTemplate(nodes, "{flag}{name}", keyOf, [], undefined, ipCountry);
    expect(result.nodes.map((item) => item.name)).toEqual(["🇯🇵一号", "🇭🇰二号"]);
    expect(result.hitCount).toBe(2);
  });
});

describe("{region} 输出中文地区名", () => {
  const ipCountry = (ip: string) => (ip === "198.51.100.10" ? "JP" : ip === "10.0.0.1" ? "HK" : "");

  it("maps the IP country to a Chinese name", () => {
    const result = renderNodeNameTemplate(
      node({ name: "东京 01" }),
      "{region}-{name}",
      undefined,
      ipCountry
    );
    expect(result.name).toBe("日本-东京 01");
    expect(result.missing).toEqual([]);
  });

  it("falls back to the region code in the node name", () => {
    expect(
      renderNodeNameTemplate(node({ name: "HK 香港 01", server: "example.org" }), "{region}{name}")
        .name
    ).toBe("香港HK 香港 01");
    expect(renderNodeNameTemplate(node({ name: "🇭🇰 香港 01", server: "example.org" }), "{region}").name).toBe(
      "香港"
    );
  });

  it("prefers the IP over the name", () => {
    const result = renderNodeNameTemplate(
      node({ name: "US 洛杉矶 01" }),
      "{region}{name}",
      undefined,
      ipCountry
    );
    expect(result.name).toBe("日本US 洛杉矶 01");
  });

  it("stays empty and reports missing when nothing yields a code", () => {
    const result = renderNodeNameTemplate(
      node({ name: "东京 01", server: "2001:db8::1" }),
      "{region}{name}",
      undefined,
      ipCountry
    );
    expect(result.name).toBe("东京 01");
    expect(result.missing).toEqual(["region"]);
  });

  it("converts flag emoji in the name back to a code", () => {
    expect(extractNodeRegionCode("🇯🇵 东京 01")).toBe("JP");
    expect(extractNodeRegionCode("JP 东京 01")).toBe("JP");
    expect(extractNodeRegionCode("东京 01")).toBe("");
    expect(extractNodeRegionCode("")).toBe("");
  });

  it("ignores a lookup that returns nothing usable", () => {
    // 数据源异常时查表可能返回 undefined / 小写 / 非两位码，都不该让模板抛错
    const broken = () => undefined as unknown as string;
    expect(resolveNodeFlag({ ip: "198.51.100.10", name: "HK 香港 01" }, broken)).toBe("🇭🇰");
    expect(resolveNodeRegion({ ip: "198.51.100.10", name: "HK 香港 01" }, broken)).toBe("香港");

    const lower = () => "jp";
    expect(resolveNodeRegion({ ip: "198.51.100.10", name: "" }, lower)).toBe("日本");
    expect(resolveNodeRegion({ ip: "198.51.100.10", name: "" }, () => "JPN")).toBe("");
  });

  it("treats a missing node object as empty values", () => {
    expect(nodeNameTemplateValues(undefined)).toMatchObject({ name: "", ip: "", region: "", flag: "" });
    expect(renderNodeNameTemplate(null, "{region}{name}").name).toBe("");
  });
});

describe("{domain} 与 {regionCode}", () => {
  const ipCountry = (ip: string) => (ip === "198.51.100.10" ? "JP" : "");

  it("takes the domain only from a hostname, never from an IP", () => {
    expect(extractNodeDomain("example.org")).toBe("example.org");
    expect(extractNodeDomain("198.51.100.10")).toBe("");
    expect(extractNodeDomain("[2001:db8::1]")).toBe("");
    expect(extractNodeDomain("example.org:443")).toBe("");
    expect(extractNodeDomain("")).toBe("");
  });

  it("renders {domain} on domain nodes and reports it missing on IP nodes", () => {
    expect(renderNodeNameTemplate(node({ server: "example.org" }), "{domain}").name).toBe("example.org");
    expect(nodeNameTemplateValues(node({ server: "example.org" })).domain).toBe("example.org");
    expect(nodeNameTemplateValues(node()).domain).toBe("");

    const domainNode = renderNodeNameTemplate(node({ server: "example.org" }), "{ip}{name}");
    expect(domainNode.name).toBe("香港 01");
    expect(domainNode.missing).toEqual(["ip"]);

    const ipNode = renderNodeNameTemplate(node(), "{domain}{name}");
    expect(ipNode.name).toBe("香港 01");
    expect(ipNode.missing).toEqual(["domain"]);
  });

  it("derives {regionCode} from the IP first, then from the node name", () => {
    expect(
      renderNodeNameTemplate(node({ name: "香港 01" }), "{regionCode}", undefined, ipCountry).name
    ).toBe("JP");
    expect(
      renderNodeNameTemplate(node({ name: "HK 香港 01", server: "example.org" }), "{regionCode}").name
    ).toBe("HK");
    expect(
      renderNodeNameTemplate(node({ name: "🇸🇬 新加坡 01", server: "example.org" }), "{regionCode}")
        .name
    ).toBe("SG");

    const missing = renderNodeNameTemplate(
      node({ name: "东京 01", server: "example.org" }),
      "{regionCode}{name}"
    );
    expect(missing.name).toBe("东京 01");
    expect(missing.missing).toEqual(["regionCode"]);
  });

  it("keeps {flag} / {region} / {regionCode} on the same region code", () => {
    const values = nodeNameTemplateValues(node({ name: "东京 01" }), undefined, ipCountry);
    expect(values.regionCode).toBe("JP");
    expect(values.region).toBe("日本");
    expect(values.flag).toBe("🇯🇵");
  });
});

describe("{index} 源内序号", () => {
  it("numbers nodes from 1 in the batch order", () => {
    const nodes = [node({ name: "A" }), node({ name: "B" }), node({ name: "C" })];
    const result = applyNodeNameTemplate(nodes, "{index}-{name}", keyOf);
    expect(result.nodes.map((item) => item.name)).toEqual(["1-A", "2-B", "3-C"]);
  });

  it("pads the number to the requested width", () => {
    expect(renderNodeNameTemplate(node(), "{index:2}", undefined, undefined, 7).name).toBe("07");
    expect(renderNodeNameTemplate(node(), "{index:3}", undefined, undefined, 7).name).toBe("007");
    expect(renderNodeNameTemplate(node(), "{index:1}", undefined, undefined, 7).name).toBe("7");
  });

  it("prefers the numbering map over the batch position", () => {
    const nodes = [node({ name: "A" }), node({ name: "B" }), node({ name: "C" })];
    const result = applyNodeNameTemplate(
      nodes,
      "{index}",
      keyOf,
      [],
      undefined,
      undefined,
      new Map([["A", 5]])
    );
    expect(result.nodes.map((item) => item.name)).toEqual(["5", "2", "3"]);
  });

  it("reports {index} missing when no caller supplied a number", () => {
    const result = renderNodeNameTemplate(node(), "{index}{name}");
    expect(result.name).toBe("香港 01");
    expect(result.missing).toEqual(["index"]);
  });

  it("validates the padding width and who may use it", () => {
    expect(validateNodeNameTemplate("{index:2}")).toEqual({ ok: true, template: "{index:2}" });
    expect(validateNodeNameTemplate("{index:0}").ok).toBe(false);
    expect(validateNodeNameTemplate("{index:7}").ok).toBe(false);
    expect(validateNodeNameTemplate("{index:}").ok).toBe(false);
    expect(validateNodeNameTemplate("{name:2}").ok).toBe(false);
  });
});

describe("监控源专属变量", () => {
  const monitorNode = (overrides: Record<string, unknown> = {}) => ({
    name: "🇸🇬 SG 新加坡 01 ｜ 67.7G/250G",
    type: "direct",
    _monitorServerId: "srv-1",
    _monitorName: "新加坡 01",
    _monitorUsed: "67.7G",
    _monitorTotal: "250G",
    _monitorLeft: "182.3G",
    _monitorPercent: "27%",
    _monitorTrafficTail: "67.7G/250G",
    ...overrides,
  });
  const keyOfName = (value: { name: string }) => value.name;

  it("exposes the probe values as variables", () => {
    const values = nodeNameTemplateValues(monitorNode());
    expect(values.monitorName).toBe("新加坡 01");
    expect(values.monitorUsed).toBe("67.7G");
    expect(values.monitorTotal).toBe("250G");
    expect(values.monitorLeft).toBe("182.3G");
    expect(values.monitorPercent).toBe("27%");
  });

  it("keeps {flag} / {regionCode} working off the original name", () => {
    // 监控节点没有 server，地区只能从节点名里取；不能让新变量把旧变量挤掉
    const result = renderNodeNameTemplate(monitorNode(), "{flag} {regionCode} {monitorName}");
    expect(result.name).toBe("🇸🇬 SG 新加坡 01");
  });

  it("re-appends the traffic tail when the template drops it", () => {
    const result = applyNodeNameTemplate(
      [monitorNode()],
      "{regionCode}{index:2} {monitorName}",
      keyOfName
    );
    expect(result.nodes[0].name).toBe("SG01 新加坡 01 ｜ 67.7G/250G");
    expect(result.hitCount).toBe(1);
    // 尾巴还在，所以它仍然是「信息节点」，不会变成可连接代理
    expect(isSubscriptionInfoNodeName(result.nodes[0].name)).toBe(true);
  });

  it("honours a tail the template wrote itself", () => {
    const result = applyNodeNameTemplate(
      [monitorNode()],
      "{monitorName} ｜ {monitorUsed}",
      keyOfName
    );
    expect(result.nodes[0].name).toBe("新加坡 01 ｜ 67.7G");
    expect(isSubscriptionInfoNodeName(result.nodes[0].name)).toBe(true);
  });

  it("puts the duplicate suffix before the tail", () => {
    const first = monitorNode();
    const second = monitorNode({
      name: "🇸🇬 SG 新加坡 01 ｜ 10G/250G",
      _monitorServerId: "srv-2",
      _monitorTrafficTail: "10G/250G",
    });
    const result = applyNodeNameTemplate([first, second], "{monitorName}", keyOfName);
    expect(result.nodes.map((item) => item.name)).toEqual([
      "新加坡 01 ｜ 67.7G/250G",
      "新加坡 01 (2) ｜ 10G/250G",
    ]);
    expect(result.nodes.every((item) => isSubscriptionInfoNodeName(item.name))).toBe(true);
  });

  it("stops instead of spinning when the body is too long to hold a suffix", () => {
    // 主体超过长度上限时 ` (2)` 会被一起截掉：`composed` 不再变化，去重循环会空转。
    // 两个节点的尾巴相同、主体又被截到同一段前缀，才踩得到这个分支。
    const longBody = "X".repeat(110);
    const first = monitorNode({
      name: "srv-1 ｜ 5G/10G",
      _monitorServerId: "srv-1",
      _monitorTrafficTail: "5G/10G",
    });
    const second = monitorNode({
      name: "srv-2 ｜ 5G/10G",
      _monitorServerId: "srv-2",
      _monitorTrafficTail: "5G/10G",
    });

    const result = applyNodeNameTemplate([first, second], longBody, keyOfName);

    // 第二个节点补不出唯一名字就保留原名：既不挂死，也不产出重名或非信息节点
    expect(result.nodes).toHaveLength(2);
    expect(result.nodes[1].name).toBe("srv-2 ｜ 5G/10G");
    expect(new Set(result.nodes.map((item) => item.name)).size).toBe(2);
    expect(result.nodes.every((item) => isSubscriptionInfoNodeName(item.name))).toBe(true);
  });

  it("keeps the node unchanged when no traffic tail is available", () => {
    // 没有尾巴数据就补不出「｜ 已用/总量」，改名会把它变成可连接代理，宁可不动
    const bare = {
      name: "🇸🇬 SG 新加坡 01",
      type: "direct",
      _monitorServerId: "srv-3",
      _monitorName: "新加坡 01",
    };
    const result = applyNodeNameTemplate([bare], "{monitorName} 改名", keyOfName);
    expect(result.nodes[0].name).toBe("🇸🇬 SG 新加坡 01");
    expect(result.hitCount).toBe(0);
  });
});

describe("升级前的监控快照", () => {
  it("takes the tail from the original name when the internal keys are missing", () => {
    // 旧快照没有 `_monitorTrafficTail`：尾巴从原名里拆出来，改完仍是信息节点
    const legacy = {
      name: "🇸🇬 SG 新加坡 01 ｜ 67.7G/250G",
      type: "direct",
      _monitorServerId: "srv-9",
    };
    const result = applyNodeNameTemplate([legacy], "{regionCode}01 改名", (value) => value.name);
    expect(result.nodes[0].name).toBe("SG01 改名 ｜ 67.7G/250G");
    expect(isSubscriptionInfoNodeName(result.nodes[0].name)).toBe(true);
  });
});
