import { describe, expect, it } from "vitest";
import yaml from "js-yaml";
import type { ParsedNode } from "@subboost/core/types/node";
import { isMihomoSupportedProxyNode } from "../mihomo/proxy-sanitizer";
import { generateClashYaml } from "../generator";
import { buildBase64Subscription, buildNodeShareLink } from "./share-links";
import {
  createInfoNodePlaceholder,
  INFO_NODE_PLACEHOLDER_CIPHER,
  INFO_NODE_PLACEHOLDER_PORT,
  INFO_NODE_PLACEHOLDER_SERVER,
  isInfoNodePlaceholder,
  toClientCompatibleInfoNode,
} from "./info-node-placeholder";

describe("createInfoNodePlaceholder", () => {
  it("生成所有客户端都能解析的固定占位 ss 节点", () => {
    const node = createInfoNodePlaceholder("🇸🇬 SG 演示 01 ｜ 67.7G/250G");
    expect(node).toMatchObject({
      name: "🇸🇬 SG 演示 01 ｜ 67.7G/250G",
      type: "ss",
      server: INFO_NODE_PLACEHOLDER_SERVER,
      port: INFO_NODE_PLACEHOLDER_PORT,
      cipher: INFO_NODE_PLACEHOLDER_CIPHER,
    });
    expect(typeof node.password).toBe("string");
    expect(node.password.length).toBeGreaterThan(0);
    expect(isInfoNodePlaceholder(node)).toBe(true);
    expect(isMihomoSupportedProxyNode(node)).toBe(true);
  });
});

describe("toClientCompatibleInfoNode", () => {
  it("把旧快照里的 direct 信息节点换成占位 ss，保留名称与内部字段", () => {
    const legacy = {
      name: "剩余流量：演示 100 GB",
      type: "direct",
      _monitorServerId: "srv-1",
      _monitorUsed: "1G",
      _originName: "源里的原名",
    } as unknown as ParsedNode;

    const converted = toClientCompatibleInfoNode(legacy);
    expect(converted).toMatchObject({
      name: "剩余流量：演示 100 GB",
      type: "ss",
      server: "127.0.0.1",
      port: 1,
      cipher: "aes-128-gcm",
      _monitorServerId: "srv-1",
      _monitorUsed: "1G",
      _originName: "源里的原名",
    });
    expect(isInfoNodePlaceholder(converted)).toBe(true);
    expect(isMihomoSupportedProxyNode(converted)).toBe(true);
  });

  it("不改写普通 direct 节点与已经兼容的节点", () => {
    const realDirect = { name: "演示 DIRECT", type: "direct" } as ParsedNode;
    expect(toClientCompatibleInfoNode(realDirect)).toBe(realDirect);

    const ss = {
      name: "演示 SS",
      type: "ss",
      server: "192.0.2.10",
      port: 8388,
      cipher: "aes-256-gcm",
      password: "demo-password",
    } as ParsedNode;
    expect(toClientCompatibleInfoNode(ss)).toBe(ss);
  });
});

describe("生成的 Clash 配置", () => {
  it("信息节点输出为占位 ss，不再出现 type: direct", () => {
    const yamlText = generateClashYaml({
      nodes: [
        {
          name: "🇸🇬 SG 演示 01 ｜ 67.7G/250G",
          type: "direct",
          _monitorServerId: "srv-1",
        } as unknown as ParsedNode,
      ],
    });
    const config = yaml.load(yamlText) as {
      proxies: Array<Record<string, unknown>>;
      "proxy-groups": Array<{ name: string; proxies: string[] }>;
    };
    const [proxy] = config.proxies;
    expect(proxy).toMatchObject({
      name: "🇸🇬 SG 演示 01 ｜ 67.7G/250G",
      type: "ss",
      server: "127.0.0.1",
      port: 1,
      cipher: "aes-128-gcm",
    });
    // 内部字段与标记都不写进 YAML
    expect(Object.keys(proxy).some((key) => key.startsWith("_"))).toBe(false);
    expect(yamlText).not.toContain("type: direct");
    // 仍然只在「🚀 节点选择」里可见，不参与测速/业务组
    const select = config["proxy-groups"].find((group) => group.name === "🚀 节点选择");
    expect(select?.proxies).toContain("🇸🇬 SG 演示 01 ｜ 67.7G/250G");
    for (const group of config["proxy-groups"]) {
      if (group.name === "🚀 节点选择") continue;
      expect(group.proxies).not.toContain("🇸🇬 SG 演示 01 ｜ 67.7G/250G");
    }
  });
});

describe("分享链接输出", () => {
  it("跳过占位信息节点，不编造假 ss 链接", () => {
    const placeholder = createInfoNodePlaceholder("当前订阅暂无绑定源");
    expect(buildNodeShareLink(placeholder)).toBeNull();
    expect(buildBase64Subscription([placeholder])).toMatchObject({ links: [], skipped: 1, body: "" });
  });
});
