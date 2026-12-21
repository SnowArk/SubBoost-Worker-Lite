import { describe, expect, it } from "vitest";
import { infoNodeKeyCore, isSubscriptionInfoNodeName, monitorNameCore } from "./info-node-name";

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

describe("infoNodeKeyCore", () => {
  it("returns an empty core for blank names", () => {
    expect(infoNodeKeyCore("")).toBe("");
    expect(infoNodeKeyCore("   ")).toBe("");
  });

  it("drops the full-width pipe traffic tail and keeps the server name", () => {
    expect(infoNodeKeyCore("🇸🇬 SG 演示 01 ｜ 67.7G/250G")).toBe("🇸🇬 SG 演示 01");
    expect(monitorNameCore("🇸🇬 SG 演示 01 ｜ 67.7G/250G")).toBe("🇸🇬 SG 演示 01");
  });

  it("strips traffic ratios, single amounts, percents and day counts", () => {
    expect(infoNodeKeyCore("剩余流量：111.52GB")).toBe("剩余流量");
    expect(infoNodeKeyCore("剩余流量：| 1.5T/2T 800M")).toBe("剩余流量");
    expect(infoNodeKeyCore("已用 45% ｜ 9.9G/1T")).toBe("已用");
    expect(infoNodeKeyCore("距离下次重置剩余：3天")).toBe("距离下次重置剩余");
    expect(infoNodeKeyCore("剩余 12 日")).toBe("剩余");
  });

  it("keeps the core stable when traffic and remaining days change", () => {
    const names = [
      "GreenCloud-日本软银-300G-年付 | 📊111.52GB|⏳343D",
      "GreenCloud-日本软银-300G-年付 | 📊113.02GB|⏳342D",
      "GreenCloud-日本软银-300G-年付 | 📊99.9GB|⏳1D",
    ];
    const cores = names.map(infoNodeKeyCore);
    expect(new Set(cores).size).toBe(1);
    expect(infoNodeKeyCore("剩余流量：67.7G/250G")).toBe(infoNodeKeyCore("剩余流量：70.1G/250G"));
    expect(infoNodeKeyCore("距离下次重置剩余：3天")).toBe(infoNodeKeyCore("距离下次重置剩余：2天"));
  });

  it("keeps stable numbers and dates that are not traffic or days", () => {
    expect(infoNodeKeyCore("日本 01")).toBe("日本 01");
    expect(infoNodeKeyCore("套餐到期：2027-01-01")).toBe("套餐到期：2027-01-01");
  });

  it("falls back to the body or original name when everything got stripped", () => {
    expect(infoNodeKeyCore("300G")).toBe("300G");
    expect(infoNodeKeyCore("｜ 111.52GB")).toBe("｜ 111.52GB");
  });

  it("still recognizes the names it normalizes", () => {
    expect(isSubscriptionInfoNodeName("剩余流量：111.52GB")).toBe(true);
    expect(isSubscriptionInfoNodeName("🇸🇬 SG 演示 01 ｜ 67.7G/250G")).toBe(true);
  });
});
