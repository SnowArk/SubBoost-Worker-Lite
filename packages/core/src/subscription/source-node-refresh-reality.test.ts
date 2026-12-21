import { describe, expect, it } from "vitest";
import type { ParsedNode } from "../types/node";
import { ORIGIN_NAME_KEY, SOURCE_IDS_KEY } from "./node-source-state";
import { mergeParsedSourceNodes, prepareSourceParsedNodes } from "./source-node-refresh";

const REALITY_UUID = "11111111-1111-1111-1111-111111111111";

function realityNode(name: string, spiderX: string, patch: Record<string, unknown> = {}): ParsedNode {
  return {
    name,
    type: "vless",
    server: "reality.example.com",
    port: 443,
    uuid: REALITY_UUID,
    tls: true,
    "client-fingerprint": "chrome",
    flow: "xtls-rprx-vision",
    network: "tcp",
    udp: true,
    "reality-opts": {
      "public-key": "FAKE_PUBLIC_KEY_AAAAAAAAAAAAAAAA",
      "short-id": "0000",
      "_spider-x": spiderX,
    },
    ...patch,
  } as ParsedNode;
}

function ssNode(name: string): ParsedNode {
  return {
    name,
    type: "ss",
    server: `${name.toLowerCase()}.example.com`,
    port: 8388,
    cipher: "aes-128-gcm",
    password: "secret",
  } as ParsedNode;
}

describe("source node refresh reality identity", () => {
  it("keeps matching a reality node when spider-x rotates and updates its automatic name", () => {
    const state = [
      ssNode("before"),
      realityNode("Reality Node A (v1)", "/spider-old", {
        [ORIGIN_NAME_KEY]: "Reality Node A (v1)",
        [SOURCE_IDS_KEY]: ["source-a"],
      }),
      ssNode("after"),
    ];
    const parsed = prepareSourceParsedNodes([realityNode("Reality Node A (v2)", "/spider-new")], {});

    const result = mergeParsedSourceNodes(state, parsed, [], { sourceId: "source-a" });

    expect(result.nodes.map((node) => node.name)).toEqual(["before", "Reality Node A (v2)", "after"]);
    expect(result.nodes[1]).toMatchObject({
      uuid: REALITY_UUID,
      [ORIGIN_NAME_KEY]: "Reality Node A (v2)",
      [SOURCE_IDS_KEY]: ["source-a"],
    });
    expect(
      (result.nodes[1] as unknown as { "reality-opts"?: { "_spider-x"?: string } })["reality-opts"]?.["_spider-x"]
    ).toBe("/spider-new");
  });

  it("preserves a manual name while refreshing the origin and spider-x", () => {
    const state = [
      realityNode("Pinned Reality Name", "/spider-old", {
        [ORIGIN_NAME_KEY]: "Reality Node A (v1)",
        [SOURCE_IDS_KEY]: ["source-a"],
      }),
    ];
    const parsed = prepareSourceParsedNodes([realityNode("Reality Node A (v2)", "/spider-new")], {});

    const result = mergeParsedSourceNodes(state, parsed, [], { sourceId: "source-a" });

    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0]).toMatchObject({
      name: "Pinned Reality Name",
      uuid: REALITY_UUID,
      [ORIGIN_NAME_KEY]: "Reality Node A (v2)",
      [SOURCE_IDS_KEY]: ["source-a"],
    });
    expect(
      (result.nodes[0] as unknown as { "reality-opts"?: { "_spider-x"?: string } })["reality-opts"]?.["_spider-x"]
    ).toBe("/spider-new");
  });
});

describe("source node refresh: 2S-UI Reality 轮换（Issue #120）", () => {
  /** 2S-UI 每次刷新都会轮换这些字段：名称里的流量数字、servername/sni、short-id、_spider-x */
  function rotatingRealityNode(patch: Record<string, unknown> = {}): ParsedNode {
    return {
      name: "Reality 演示节点 | 12.3G",
      type: "vless",
      server: "203.0.113.10",
      port: 443,
      uuid: REALITY_UUID,
      tls: true,
      servername: "sni-a.example.com",
      sni: "sni-a.example.com",
      "client-fingerprint": "chrome",
      flow: "xtls-rprx-vision",
      network: "tcp",
      udp: true,
      "reality-opts": {
        "public-key": "FAKE_PUBLIC_KEY_AAAAAAAAAAAAAAAA",
        "short-id": "0a1b",
        "_spider-x": "/spider-a",
      },
      ...patch,
    } as unknown as ParsedNode;
  }

  it("matches the refreshed node even when every volatile field rotates at once", () => {
    const stored = rotatingRealityNode({
      [ORIGIN_NAME_KEY]: "Reality 演示节点 | 12.3G",
      [SOURCE_IDS_KEY]: ["source-a"],
    });
    const state = [ssNode("before"), stored, ssNode("after")];
    const fresh = rotatingRealityNode({
      name: "Reality 演示节点 | 13.8G",
      servername: "sni-b.example.com",
      sni: "sni-b.example.com",
      "reality-opts": {
        "public-key": "FAKE_PUBLIC_KEY_AAAAAAAAAAAAAAAA",
        "short-id": "ffee",
        "_spider-x": "/spider-b",
      },
    });

    const result = mergeParsedSourceNodes(state, prepareSourceParsedNodes([fresh], {}), [], {
      sourceId: "source-a",
    });

    // 没有变成「旧节点消失 + 新节点出现」：仍然只有三个节点，位置也不变
    expect(result.nodes.map((node) => node.name)).toEqual([
      "before",
      "Reality 演示节点 | 13.8G",
      "after",
    ]);
    expect(result.nodes[1]).toMatchObject({
      uuid: REALITY_UUID,
      servername: "sni-b.example.com",
      sni: "sni-b.example.com",
      [ORIGIN_NAME_KEY]: "Reality 演示节点 | 13.8G",
      [SOURCE_IDS_KEY]: ["source-a"],
    });
    expect(
      (result.nodes[1] as unknown as { "reality-opts"?: { "short-id"?: string } })["reality-opts"]?.[
        "short-id"
      ]
    ).toBe("ffee");
  });

  it("keeps a manual display name while refreshing the rotated values", () => {
    const stored = rotatingRealityNode({
      name: "我的落地机",
      [ORIGIN_NAME_KEY]: "Reality 演示节点 | 12.3G",
      [SOURCE_IDS_KEY]: ["source-a"],
    });
    const fresh = rotatingRealityNode({
      name: "Reality 演示节点 | 13.8G",
      servername: "sni-b.example.com",
      "reality-opts": {
        "public-key": "FAKE_PUBLIC_KEY_AAAAAAAAAAAAAAAA",
        "short-id": "ffee",
        "_spider-x": "/spider-b",
      },
    });

    const result = mergeParsedSourceNodes([stored], prepareSourceParsedNodes([fresh], {}), [], {
      sourceId: "source-a",
    });

    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0]).toMatchObject({
      name: "我的落地机",
      servername: "sni-b.example.com",
      [ORIGIN_NAME_KEY]: "Reality 演示节点 | 13.8G",
      [SOURCE_IDS_KEY]: ["source-a"],
    });
  });
});
