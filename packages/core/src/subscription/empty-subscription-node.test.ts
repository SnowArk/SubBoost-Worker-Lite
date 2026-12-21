import { describe, expect, it } from "vitest";
import { isMihomoSupportedProxyNode } from "../mihomo/proxy-sanitizer";
import { createEmptySubscriptionNode, EMPTY_SUBSCRIPTION_NODE_NAME } from "./empty-subscription-node";
import { isInfoNodePlaceholder } from "./info-node-placeholder";

describe("createEmptySubscriptionNode", () => {
  it("输出一个客户端都能识别的占位 ss 节点", () => {
    const node = createEmptySubscriptionNode();
    expect(node.name).toBe(EMPTY_SUBSCRIPTION_NODE_NAME);
    expect(node.name).toBe("当前订阅暂无绑定源");
    expect(node.type).toBe("ss");
    expect(isInfoNodePlaceholder(node)).toBe(true);
    expect(isMihomoSupportedProxyNode(node)).toBe(true);
  });

  it("每次返回新对象，调用方改字段不会污染后续生成", () => {
    const first = createEmptySubscriptionNode();
    first.name = "被改过了";
    expect(createEmptySubscriptionNode().name).toBe(EMPTY_SUBSCRIPTION_NODE_NAME);
  });
});
