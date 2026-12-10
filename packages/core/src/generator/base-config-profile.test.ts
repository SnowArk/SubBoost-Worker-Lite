import { describe, expect, it } from "vitest";
import type { ParsedNode } from "@subboost/core/types/node";
import { generateClashConfig } from "./index";

function ssNode(name: string): ParsedNode {
  return {
    name,
    type: "ss",
    server: "ss.example.com",
    port: 8388,
    cipher: "aes-128-gcm",
    password: "secret",
  } as ParsedNode;
}

function buildProfile(dnsYaml: string) {
  const config = generateClashConfig({
    nodes: [ssNode("Node A")],
    userConfig: { dnsYaml },
  });
  return config.profile;
}

describe("自定义基础配置时的 profile", () => {
  it("用户 YAML 没写 profile 时沿用默认值", () => {
    expect(buildProfile("mixed-port: 7897\n")).toEqual({ "store-selected": true, "store-fake-ip": false });
  });

  it("用户 YAML 写了 profile 时以用户为准", () => {
    expect(
      buildProfile("mixed-port: 7897\nprofile:\n  store-selected: false\n  store-fake-ip: true\n")
    ).toEqual({ "store-selected": false, "store-fake-ip": true });
  });
});
