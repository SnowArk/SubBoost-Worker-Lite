import { describe, expect, it } from "vitest";
import { isSubscriptionInfoNodeName } from "./info-node-name";

describe("isSubscriptionInfoNodeName", () => {
  it("recognizes Chinese and English account status nodes with or without source prefix", () => {
    expect(isSubscriptionInfoNodeName("剩余流量：120 GB")).toBe(true);
    expect(isSubscriptionInfoNodeName("Traffic: 46.06 GB | 150 GB")).toBe(true);
    expect(isSubscriptionInfoNodeName("Expire: 2026-12-31")).toBe(true);
    expect(isSubscriptionInfoNodeName("Expired: 2026-12-31")).toBe(true);
    expect(isSubscriptionInfoNodeName("[花云] Traffic: 46.06 GB | 150 GB")).toBe(true);
    expect(isSubscriptionInfoNodeName("[花云] 🇭🇰 香港实验性 IEPL 专线 1")).toBe(false);
    expect(isSubscriptionInfoNodeName("🇭🇰 香港实验性 IEPL 专线 1")).toBe(false);
  });

  it("recognizes airport advice and official-website notice pseudo-nodes", () => {
    expect(isSubscriptionInfoNodeName("建议：感到卡顿请切换到专线节点")).toBe(true);
    expect(isSubscriptionInfoNodeName("防丢失官网:https://example.com")).toBe(true);
    expect(isSubscriptionInfoNodeName("放丢失官网2:https://example.org")).toBe(true);
    expect(isSubscriptionInfoNodeName("公告：节点维护通知")).toBe(true);
    expect(isSubscriptionInfoNodeName("🇭🇰【亚洲】香港01丨直连")).toBe(false);
  });
});
