import { describe, expect, it } from "vitest";
import type { ParsedNode } from "./types/node";
import { buildNodeContentKey, isRealityIdentity, stableJsonStringify } from "./node-identity";

// 测试数据全部为虚构，不包含任何真实订阅信息
function realityNode(name: string, uuid: string, spiderX: string, patch: Record<string, unknown> = {}): ParsedNode {
  return {
    name,
    type: "vless",
    server: "reality.example.com",
    port: 443,
    uuid,
    tls: true,
    "client-fingerprint": "chrome",
    flow: "xtls-rprx-vision",
    network: "tcp",
    "reality-opts": {
      "public-key": "FAKE_PUBLIC_KEY_AAAAAAAAAAAAAAAA",
      "short-id": "0000",
      "_spider-x": spiderX,
    },
    ...patch,
  } as unknown as ParsedNode;
}

const UUID_A = "11111111-1111-1111-1111-111111111111";
const UUID_B = "22222222-2222-2222-2222-222222222222";

describe("stableJsonStringify", () => {
  it("preserves nested underscore-prefixed keys for generic serialization", () => {
    const first = stableJsonStringify({ nested: { _nonce: "a", value: 1 } });
    const second = stableJsonStringify({ nested: { _nonce: "b", value: 1 } });

    expect(first).toBe('{"nested":{"_nonce":"a","value":1}}');
    expect(second).not.toBe(first);
  });
});

describe("buildNodeContentKey", () => {
  it("ignores nested internal underscore fields such as reality-opts._spider-x", () => {
    const stored = realityNode("Reality Node A (v1)", UUID_A, "/spider-old");
    const fresh = realityNode("Reality Node A (v2)", UUID_A, "/spider-new");

    // spider-x 轮换 + 显示名动态变化，不应改变内容指纹
    expect(buildNodeContentKey(fresh)).toBe(buildNodeContentKey(stored));
  });

  it("still distinguishes nodes whose real identity fields differ", () => {
    const nodeA = realityNode("Node A", UUID_A, "/spider-a");
    const nodeB = realityNode("Node B", UUID_B, "/spider-a");

    expect(buildNodeContentKey(nodeB)).not.toBe(buildNodeContentKey(nodeA));
  });

  it("keeps ignoring top-level internal fields (existing behavior)", () => {
    const base = realityNode("Same Node", UUID_A, "/spider");
    const withMeta = {
      ...base,
      _sourceIds: ["source-a"],
      _originName: "origin-a",
      _meta: { importedAt: 1 },
    };

    expect(buildNodeContentKey(withMeta)).toBe(buildNodeContentKey(base));
  });

/**
 * 2S-UI 风格的 VLESS + Reality 节点：机场会在每次刷新时轮换
 * `servername` / `sni` / `short-id` / `spider-x`（Issue #120）。
 */
function rotationNode(patch: Record<string, unknown> = {}): ParsedNode {
  return {
    name: "Reality 演示节点 | 12.3G",
    type: "vless",
    server: "203.0.113.10",
    port: 443,
    uuid: UUID_A,
    tls: true,
    servername: "sni-a.example.com",
    sni: "sni-a.example.com",
    "client-fingerprint": "chrome",
    flow: "xtls-rprx-vision",
    network: "tcp",
    "reality-opts": {
      "public-key": "FAKE_PUBLIC_KEY_AAAAAAAAAAAAAAAA",
      "short-id": "0a1b",
      "spider-x": "/spider-a",
    },
    ...patch,
  } as unknown as ParsedNode;
}

describe("isRealityIdentity", () => {
  it("accepts a plain object carrying a public key or a short id", () => {
    expect(isRealityIdentity({ "public-key": "abc" })).toBe(true);
    expect(isRealityIdentity({ "public-key": "  abc  " })).toBe(true);
    expect(isRealityIdentity({ "public-key": "   " })).toBe(false);
    expect(isRealityIdentity({ "public-key": 42 })).toBe(false);
    // 没有公钥但有 short-id：`security=reality&sid=…` 的真实形态，同样要算 Reality 身份
    expect(isRealityIdentity({ "short-id": "abcd" })).toBe(true);
    expect(isRealityIdentity({ "short-id": "   " })).toBe(false);
    expect(isRealityIdentity({})).toBe(false);
    expect(isRealityIdentity([{ "public-key": "abc" }])).toBe(false);
    expect(isRealityIdentity(null)).toBe(false);
    expect(isRealityIdentity("public-key")).toBe(false);
  });
});

describe("buildNodeContentKey / Reality 轮换（Issue #120）", () => {
  it("ignores servername and sni rotation", () => {
    const before = rotationNode();
    const after = rotationNode({ servername: "sni-b.example.com", sni: "sni-b.example.com" });
    expect(buildNodeContentKey(after)).toBe(buildNodeContentKey(before));
  });

  it("ignores short-id and spider-x rotation", () => {
    const before = rotationNode();
    const after = rotationNode({
      "reality-opts": {
        "public-key": "FAKE_PUBLIC_KEY_AAAAAAAAAAAAAAAA",
        "short-id": "ffee",
        "spider-x": "/spider-b",
      },
    });
    expect(buildNodeContentKey(after)).toBe(buildNodeContentKey(before));
  });

  it("ignores spider-x when the source omits short-id entirely", () => {
    const opts = { "public-key": "FAKE_PUBLIC_KEY_AAAAAAAAAAAAAAAA", "spider-x": "/spider-a" };
    const before = rotationNode({ "reality-opts": opts });
    const after = rotationNode({
      "reality-opts": { "public-key": "FAKE_PUBLIC_KEY_AAAAAAAAAAAAAAAA", "spider-x": "/spider-b" },
    });
    expect(buildNodeContentKey(after)).toBe(buildNodeContentKey(before));
  });

  it("survives a combined rotation of every volatile field at once", () => {
    const before = rotationNode();
    const after = rotationNode({
      name: "Reality 演示节点 | 12.4G",
      servername: "sni-c.example.com",
      sni: "sni-c.example.com",
      "reality-opts": {
        "public-key": "FAKE_PUBLIC_KEY_AAAAAAAAAAAAAAAA",
        "short-id": "1234",
        "spider-x": "/spider-c",
        "_spider-x": "/spider-c",
      },
    });
    expect(buildNodeContentKey(after)).toBe(buildNodeContentKey(before));
  });

  it("still distinguishes real identity fields", () => {
    const base = buildNodeContentKey(rotationNode());
    expect(buildNodeContentKey(rotationNode({ uuid: UUID_B }))).not.toBe(base);
    expect(
      buildNodeContentKey(
        rotationNode({
          "reality-opts": {
            "public-key": "OTHER_ADWBRW_PAG_HFUJBOLMRUYCOHAI",
            "short-id": "0a1b",
            "spider-x": "/spider-a",
          },
        })
      )
    ).not.toBe(base);
    expect(buildNodeContentKey(rotationNode({ server: "198.51.100.10" }))).not.toBe(base);
    expect(buildNodeContentKey(rotationNode({ port: 8443 }))).not.toBe(base);
    expect(buildNodeContentKey(rotationNode({ flow: "xtls-rprx-direct" }))).not.toBe(base);
  });

  it("keeps servername meaningful for a non-Reality VLESS + TLS node", () => {
    const tlsNode = (servername: string): ParsedNode =>
      ({
        name: "TLS 演示节点",
        type: "vless",
        server: "tls.example.com",
        port: 443,
        uuid: UUID_A,
        tls: true,
        servername,
        network: "ws",
      }) as unknown as ParsedNode;

    expect(buildNodeContentKey(tlsNode("a.example.com"))).not.toBe(
      buildNodeContentKey(tlsNode("b.example.com"))
    );
    // sni 也照旧参与指纹
    expect(buildNodeContentKey(tlsNode("a.example.com"))).not.toBe(
      buildNodeContentKey({ ...tlsNode("a.example.com"), sni: "c.example.com" } as ParsedNode)
    );
  });

  it("applies the same rule to a nested Reality block under xhttp-opts", () => {
    const xhttpNode = (servername: string, shortId: string): ParsedNode =>
      ({
        name: "XHTTP 演示节点",
        type: "vless",
        server: "203.0.113.20",
        port: 443,
        uuid: UUID_A,
        tls: true,
        network: "xhttp",
        "xhttp-opts": {
          path: "/demo",
          "download-settings": {
            server: "203.0.113.20",
            port: 443,
            servername,
            "reality-opts": {
              "public-key": "FAKE_DOWNLOAD_PUBLIC_KEY",
              "short-id": shortId,
            },
          },
        },
      }) as unknown as ParsedNode;

    expect(buildNodeContentKey(xhttpNode("dl-a.example.com", "0a1b"))).toBe(
      buildNodeContentKey(xhttpNode("dl-b.example.com", "ffee"))
    );
    // 下载设置里的公钥换了就是另一台机器
    const rotatedKey: ParsedNode = {
      ...xhttpNode("dl-a.example.com", "0a1b"),
      "xhttp-opts": {
        path: "/demo",
        "download-settings": {
          servername: "dl-a.example.com",
          "reality-opts": { "public-key": "OTHER_DOWNLOAD_PUBLIC_KEY", "short-id": "0a1b" },
        },
      },
    } as unknown as ParsedNode;
    expect(buildNodeContentKey(rotatedKey)).not.toBe(
      buildNodeContentKey(xhttpNode("dl-a.example.com", "0a1b"))
    );
  });

  it("keeps the pre-1.13.20 behavior when includeRealityRotation is on", () => {
    const before = rotationNode();
    const after = rotationNode({
      servername: "sni-b.example.com",
      sni: "sni-b.example.com",
      "reality-opts": {
        "public-key": "FAKE_PUBLIC_KEY_AAAAAAAAAAAAAAAA",
        "short-id": "ffee",
        "spider-x": "/spider-b",
      },
    });
    expect(buildNodeContentKey(after, { includeRealityRotation: true })).not.toBe(
      buildNodeContentKey(before, { includeRealityRotation: true })
    );
    // 同一份内容下，旧口径与新口径必须给出不同指纹，否则 legacyNodeRenameKey 无从回退
    expect(buildNodeContentKey(before, { includeRealityRotation: true })).not.toBe(
      buildNodeContentKey(before)
    );
  });

  it("keeps ignore* options working together with the Reality rule", () => {
    const before = rotationNode();
    const after = rotationNode({ server: "198.51.100.10" });
    expect(buildNodeContentKey(after, { ignoreServer: true })).toBe(
      buildNodeContentKey(before, { ignoreServer: true })
    );
  });

  it("ignores short-id rotation even when the node carries no public key", () => {
    // `security=reality&sid=…` 没有 pbk：reality-opts 只有 short-id / spider-x，
    // 机场照样会轮换，这些节点同样不能在刷新后换指纹（Issue #120）。
    const node = (shortId: string): ParsedNode =>
      ({
        name: "无公钥 Reality 演示节点",
        type: "vless",
        server: "203.0.113.30",
        port: 443,
        uuid: UUID_A,
        tls: true,
        servername: "sni-a.example.com",
        "reality-opts": { "short-id": shortId, "spider-x": "/spider-a" },
      }) as unknown as ParsedNode;

    expect(buildNodeContentKey(node("ffee"))).toBe(buildNodeContentKey(node("0a1b")));
  });
});
});
