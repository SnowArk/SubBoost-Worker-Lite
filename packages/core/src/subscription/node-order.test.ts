import { describe, expect, it } from "vitest";
import { legacyNodeRenameKey, nodeRenameKey } from "../node-rename-key";
import type { ParsedNode } from "../types/node";
import {
  MAX_NODE_ORDER_ENTRIES,
  applyNodeOrder,
  filterDisabledNodes,
  normalizeNodeOrder,
  nodeOrderEntry,
  isNodeOrderEntry,
  NODE_ORDER_ENTRY_SEPARATOR,
} from "./node-order";

function node(name: string, patch: Record<string, unknown> = {}): ParsedNode {
  return {
    name,
    type: "ss",
    server: "ss.example.com",
    port: 8388,
    cipher: "aes-128-gcm",
    password: "secret",
    ...patch,
  } as ParsedNode;
}

const KEY_A = "0".repeat(16);
const KEY_B = "f".repeat(16);

describe("normalizeNodeOrder", () => {
  it("keeps only rename keys, drops duplicates and non-string noise", () => {
    expect(
      normalizeNodeOrder([KEY_A, ` ${KEY_A} `, KEY_B, KEY_B, "not-a-key", 42, null, "", "ABCDEF0123456789"])
    ).toEqual([KEY_A, KEY_B]);
  });

  it("returns an empty list for non-array input", () => {
    expect(normalizeNodeOrder(undefined)).toEqual([]);
    expect(normalizeNodeOrder("abc")).toEqual([]);
    expect(normalizeNodeOrder({ 0: KEY_A })).toEqual([]);
  });

  it("caps the entry count", () => {
    const many = Array.from({ length: MAX_NODE_ORDER_ENTRIES + 10 }, (_, index) =>
      index.toString(16).padStart(16, "0")
    );
    expect(normalizeNodeOrder(many)).toHaveLength(MAX_NODE_ORDER_ENTRIES);
  });

  it("keeps information-node entries and rejects malformed ones", () => {
    const sg = `🇸🇬 SG 演示 01 ｜ 67.7G/250G${NODE_ORDER_ENTRY_SEPARATOR}${KEY_A}`;
    expect(normalizeNodeOrder([sg, sg, `${NODE_ORDER_ENTRY_SEPARATOR}${KEY_A}`, `name${NODE_ORDER_ENTRY_SEPARATOR}bad`, KEY_B]))
      .toEqual([sg, KEY_B]);
  });
});

describe("isNodeOrderEntry", () => {
  it("accepts rename keys and information-node entries", () => {
    expect(isNodeOrderEntry(KEY_A)).toBe(true);
    expect(isNodeOrderEntry(`🇸🇬 SG 演示 ｜ 1G/2G${NODE_ORDER_ENTRY_SEPARATOR}${KEY_A}`)).toBe(true);
    expect(isNodeOrderEntry(`${NODE_ORDER_ENTRY_SEPARATOR}${KEY_A}`)).toBe(false);
    expect(isNodeOrderEntry(`name${NODE_ORDER_ENTRY_SEPARATOR}not-a-key`)).toBe(false);
    expect(isNodeOrderEntry("")).toBe(false);
    expect(isNodeOrderEntry(42)).toBe(false);
  });
});

describe("nodeOrderEntry", () => {
  it("uses the content key for proxy nodes and name core + key for information nodes", () => {
    expect(nodeOrderEntry(node("香港 01"))).toBe(nodeRenameKey(node("香港 01")));
    const info = { name: "🇸🇬 SG 演示 ｜ 67.7G/250G", type: "direct" } as ParsedNode;
    expect(nodeOrderEntry(info)).toBe(
      `🇸🇬 SG 演示${NODE_ORDER_ENTRY_SEPARATOR}${nodeRenameKey(info)}`
    );
  });

  it("keeps the entry stable after a rename by using the origin name", () => {
    const renamed = {
      name: "🇸🇬 新加坡 01 ｜ 67.7G/250G",
      type: "direct",
      _originName: "🇸🇬 SG 演示 ｜ 67.7G/250G",
    } as unknown as ParsedNode;
    expect(nodeOrderEntry(renamed)).toBe(
      `🇸🇬 SG 演示${NODE_ORDER_ENTRY_SEPARATOR}${nodeRenameKey(renamed)}`
    );
  });

  it("ignores traffic and remaining-day numbers so refresh keeps the same entry", () => {
    const first = {
      name: "GreenCloud-日本软银-300G-年付 | 📊111.52GB|⏳343D",
      type: "direct",
    } as unknown as ParsedNode;
    const refreshed = {
      name: "GreenCloud-日本软银-300G-年付 | 📊113.02GB|⏳342D",
      type: "direct",
    } as unknown as ParsedNode;
    expect(nodeOrderEntry(refreshed)).toBe(nodeOrderEntry(first));

    const sg = { name: "🇸🇬 SG 演示 01 ｜ 67.7G/250G", type: "direct" } as ParsedNode;
    const hk = { name: "🇭🇰 HK 演示 02 ｜ 9.4G/1T", type: "direct" } as ParsedNode;
    expect(nodeOrderEntry(sg)).not.toBe(nodeOrderEntry(hk));
  });

  it("prefers the monitor server id, which survives traffic refreshes", () => {
    const first = {
      name: "🇸🇬 SG 演示 ｜ 67.7G/250G",
      type: "direct",
      _monitorServerId: "srv-1",
    } as unknown as ParsedNode;
    const refreshed = {
      name: "🇸🇬 SG 演示 ｜ 70.1G/250G",
      type: "direct",
      _monitorServerId: "srv-1",
    } as unknown as ParsedNode;
    expect(nodeOrderEntry(first)).toBe("monitor:srv-1");
    expect(nodeOrderEntry(refreshed)).toBe(nodeOrderEntry(first));
    expect(isNodeOrderEntry("monitor:srv-1")).toBe(true);
    expect(isNodeOrderEntry("monitor:")).toBe(false);
  });
});

describe("applyNodeOrder", () => {
  const a = node("A");
  const b = node("B", { port: 8389 });
  const c = node("C", { port: 8390 });
  const nodes = [a, b, c];

  it("puts ordered nodes first and appends the rest in their original order", () => {
    const next = applyNodeOrder(nodes, [nodeRenameKey(c), nodeRenameKey(a)]);
    expect(next.map((item) => item.name)).toEqual(["C", "A", "B"]);
  });

  it("keeps entries for missing nodes without disturbing anything", () => {
    const next = applyNodeOrder(nodes, [KEY_A, nodeRenameKey(b)]);
    expect(next.map((item) => item.name)).toEqual(["B", "A", "C"]);
  });

  it("returns the input untouched when no entry matches", () => {
    expect(applyNodeOrder(nodes, [KEY_A, KEY_B])).toBe(nodes);
    expect(applyNodeOrder(nodes, [])).toBe(nodes);
    expect(applyNodeOrder([], [KEY_A])).toEqual([]);
  });

  it("survives renamed nodes because the key ignores the display name", () => {
    const renamed = node("B 改名后", { port: 8389 });
    const next = applyNodeOrder([a, renamed, c], [nodeRenameKey(renamed)]);
    expect(next.map((item) => item.name)).toEqual(["B 改名后", "A", "C"]);
  });

  it("keeps distinct-named nodes sharing one server/port key during reordering", () => {
    const twin = node("A2");
    const next = applyNodeOrder([a, twin, b], [nodeRenameKey(b), nodeRenameKey(a)]);
    expect(next.map((item) => item.name)).toEqual(["B", "A", "A2"]);
  });

  it("keeps every information node sharing one key, grouped where the order points", () => {
    // 监控源产出的流量节点节点体都是 {type:"direct"}，内容指纹完全一致
    const info = (name: string) => ({ name, type: "direct" }) as ParsedNode;
    const sg = info("🇸🇬 SG 演示 01 ｜ 67.7G/250G");
    const hk = info("🇭🇰 HK 演示 02 ｜ 9.4G/1T");
    const next = applyNodeOrder([a, sg, hk, b], [nodeRenameKey(b), nodeRenameKey(sg)]);
    expect(next.map((item) => item.name)).toEqual([
      "B",
      "🇸🇬 SG 演示 01 ｜ 67.7G/250G",
      "🇭🇰 HK 演示 02 ｜ 9.4G/1T",
      "A",
    ]);
  });

  it("sorts information nodes one card at a time", () => {
    // 画布逐卡拖动的结果：带服务器 id 的三台服务器可以任意换位，不再整组绑在一起
    const info = (name: string, id: string) =>
      ({ name, type: "direct", _monitorServerId: id }) as unknown as ParsedNode;
    const sg = info("🇸🇬 SG 演示 01 ｜ 67.7G/250G", "sg");
    const hk = info("🇭🇰 HK 演示 02 ｜ 9.4G/1T", "hk");
    const us = info("🇺🇸 US 演示 03 ｜ 1.5G/500G", "us");
    const next = applyNodeOrder([a, sg, hk, us, b], [nodeOrderEntry(us), nodeOrderEntry(sg)]);
    expect(next.map((item) => item.name)).toEqual([us.name, sg.name, "A", hk.name, "B"]);
  });

  it("falls back to the fingerprint for legacy name+key entries", () => {
    // 1.12.9~1.12.10 存的是「名称 + NUL + 指纹」：升级后不能整段失效
    const info = (name: string) => ({ name, type: "direct" }) as ParsedNode;
    const sg = info("🇸🇬 SG 演示 01 ｜ 67.7G/250G");
    const hk = info("🇭🇰 HK 演示 02 ｜ 9.4G/1T");
    const legacy = `旧名字${NODE_ORDER_ENTRY_SEPARATOR}${nodeRenameKey(sg)}`;
    const next = applyNodeOrder([a, sg, hk, b], [legacy]);
    expect(next.map((item) => item.name)).toEqual([sg.name, hk.name, "A", "B"]);
  });

  it("keeps information nodes the order table does not mention", () => {
    const info = (name: string) => ({ name, type: "direct" }) as ParsedNode;
    const sg = info("🇸🇬 SG 演示 01 ｜ 67.7G/250G");
    const hk = info("🇭🇰 HK 演示 02 ｜ 9.4G/1T");
    const next = applyNodeOrder([a, sg, hk, b], [nodeRenameKey(b)]);
    expect(next.map((item) => item.name)).toEqual([
      "B",
      "A",
      "🇸🇬 SG 演示 01 ｜ 67.7G/250G",
      "🇭🇰 HK 演示 02 ｜ 9.4G/1T",
    ]);
  });

  it("matches Reality nodes via legacy fingerprint and survives rotation", () => {
    const reality = {
      name: "日本 Reality",
      type: "vless",
      server: "198.51.100.10",
      port: 443,
      uuid: "11111111-2222-3333-4444-555555555555",
      servername: "a.example.com",
      "reality-opts": { "public-key": "pubkey-demo-123", "short-id": "aa11" },
    } as unknown as ParsedNode;
    const rotated = {
      ...reality,
      servername: "b.example.com",
      "reality-opts": { "public-key": "pubkey-demo-123", "short-id": "bb22" },
    } as unknown as ParsedNode;
    const legacy = legacyNodeRenameKey(reality);
    expect(legacy).not.toBeNull();
    expect(applyNodeOrder([a, reality, b], [legacy!]).map((item) => item.name)).toEqual([
      "日本 Reality",
      "A",
      "B",
    ]);
    expect(applyNodeOrder([a, rotated, b], [nodeRenameKey(reality)]).map((item) => item.name)).toEqual([
      "日本 Reality",
      "A",
      "B",
    ]);
  });
});

describe("filterDisabledNodes", () => {
  it("keeps disabled Reality nodes and info nodes disabled via legacy keys", () => {
    const reality = {
      name: "日本 Reality",
      type: "vless",
      server: "198.51.100.10",
      port: 443,
      uuid: "11111111-2222-3333-4444-555555555555",
      servername: "a.example.com",
      "reality-opts": { "public-key": "pubkey-demo-123", "short-id": "aa11" },
    } as unknown as ParsedNode;
    const infoOld = { name: "剩余流量：111.52GB", type: "direct" } as ParsedNode;
    const infoNew = { name: "剩余流量：99.10GB", type: "direct" } as ParsedNode;
    const keep = node("香港 01");
    const legacyRealityKey = legacyNodeRenameKey(reality)!;
    const legacyInfoKey = `${infoOld.name}${NODE_ORDER_ENTRY_SEPARATOR}${nodeRenameKey(infoOld)}`;

    const filtered = filterDisabledNodes([keep, reality, infoNew], [legacyRealityKey, legacyInfoKey]);
    expect(filtered.map((item) => item.name)).toEqual(["香港 01"]);
  });
});
