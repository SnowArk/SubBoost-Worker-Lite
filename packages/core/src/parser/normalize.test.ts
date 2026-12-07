import { describe, expect, it } from "vitest";
import {
  dedupeParsedNodes,
  inferParseErrorCategory,
  normalizeParseErrors,
  normalizeParseResult,
} from "./normalize";
import type { ParsedNode } from "@subboost/core/types/node";

function node(name: string, server = "ss.example.com"): ParsedNode {
  return {
    name,
    type: "ss",
    server,
    port: 8388,
    cipher: "aes-128-gcm",
    password: "secret",
  } as ParsedNode;
}

describe("parse result normalization", () => {
  it("categorizes and dedupes parse errors", () => {
    expect(inferParseErrorCategory("不能为空")).toBe("empty");
    expect(inferParseErrorCategory("检测到 HTML 错误页")).toBe("html");
    expect(inferParseErrorCategory("YAML 解析错误")).toBe("yaml");
    expect(inferParseErrorCategory("客户端更新提示占位")).toBe("placeholder");
    expect(inferParseErrorCategory("不支持的协议: ftp")).toBe("unsupported-scheme");
    expect(inferParseErrorCategory("无法识别格式")).toBe("unsupported-format");
    expect(inferParseErrorCategory("")).toBe("unknown");
    expect(normalizeParseErrors([" a ", "", "a", "b"])).toEqual(["a", "b"]);
  });

  it("dedupes identical nodes but keeps distinct-named nodes sharing server and credentials", () => {
    expect(dedupeParsedNodes([node("A"), node("A"), node("B", "b.example.com")])).toMatchObject({
      dedupedCount: 1,
      nodes: [{ name: "A" }, { name: "B" }],
    });

    const sameEndpointDifferentNames = dedupeParsedNodes([
      node("Traffic: 46 GB | 150 GB"),
      node("Expired: 2026-12-31"),
      node("🇭🇰 香港实验性 IEPL 专线 1"),
    ]);
    expect(sameEndpointDifferentNames.dedupedCount).toBe(0);
    expect(sameEndpointDifferentNames.nodes.map((item) => item.name)).toEqual([
      "Traffic: 46 GB | 150 GB",
      "Expired: 2026-12-31",
      "🇭🇰 香港实验性 IEPL 专线 1",
    ]);

    const result = normalizeParseResult(
      {
        nodes: [node("A"), node("A"), node("B", "b.example.com")],
        errors: [" current "],
        totalParsed: 3,
        totalFailed: 1,
      },
      ["prior", "current"]
    );

    expect(result.nodes).toHaveLength(2);
    expect(result.errors).toEqual(["prior", "current"]);
    expect(result.totalParsed).toBe(2);
    expect(result.totalFailed).toBe(2);
  });
});
