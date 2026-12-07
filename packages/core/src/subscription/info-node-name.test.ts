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
});
