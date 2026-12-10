import { describe, expect, it } from "vitest";
import { formatAppHash, parseAppHash } from "./routes";

describe("app hash routes", () => {
  it("parses top-level pages and falls back to the dashboard", () => {
    expect(parseAppHash("#/sources")).toEqual({ page: "sources", configSection: "rules", configSubscriptionId: "" });
    expect(parseAppHash("#sources")).toEqual({ page: "sources", configSection: "rules", configSubscriptionId: "" });
    expect(parseAppHash("")).toEqual({ page: "dashboard", configSection: "rules", configSubscriptionId: "" });
    expect(parseAppHash("#/unknown")).toEqual({ page: "dashboard", configSection: "rules", configSubscriptionId: "" });
  });

  it("parses config sub-pages and ignores unknown sections", () => {
    expect(parseAppHash("#/config")).toEqual({ page: "config", configSection: "rules", configSubscriptionId: "" });
    expect(parseAppHash("#/config/json")).toEqual({ page: "config", configSection: "json", configSubscriptionId: "" });
    expect(parseAppHash("#/config/base")).toEqual({ page: "config", configSection: "base", configSubscriptionId: "" });
    expect(parseAppHash("#/config/rules")).toEqual({ page: "config", configSection: "rules", configSubscriptionId: "" });
    expect(parseAppHash("#/config/chains")).toEqual({ page: "config", configSection: "chains", configSubscriptionId: "" });
    // 子页只属于 config：其他页面带上同名后缀也不会被当成子页
    expect(parseAppHash("#/sources/json")).toEqual({ page: "sources", configSection: "rules", configSubscriptionId: "" });
  });

  it("parses the edited subscription behind the section and ignores it on other pages", () => {
    expect(parseAppHash("#/config/rules/sub-1")).toEqual({
      page: "config",
      configSection: "rules",
      configSubscriptionId: "sub-1",
    });
    expect(parseAppHash("#/config/chains/sub-1")).toEqual({
      page: "config",
      configSection: "chains",
      configSubscriptionId: "sub-1",
    });
    // 子页不认识时退回默认子页，编辑对象照常保留
    expect(parseAppHash("#/config/unknown/sub-1")).toEqual({
      page: "config",
      configSection: "rules",
      configSubscriptionId: "sub-1",
    });
    // 只写订阅、不写子页：这一段先按子页解析，解析不到时不能被误当成编辑对象
    expect(parseAppHash("#/config/sub-1")).toEqual({ page: "config", configSection: "rules", configSubscriptionId: "" });
    expect(parseAppHash("#/sources/rules/sub-1")).toEqual({ page: "sources", configSection: "rules", configSubscriptionId: "" });
  });

  it("formats routes back into hashes", () => {
    expect(formatAppHash({ page: "status", configSection: "json", configSubscriptionId: "" })).toBe("#/status");
    expect(formatAppHash({ page: "config", configSection: "json", configSubscriptionId: "" })).toBe("#/config/json");
    expect(formatAppHash({ page: "config", configSection: "base", configSubscriptionId: "" })).toBe("#/config/base");
    expect(formatAppHash({ page: "config", configSection: "chains", configSubscriptionId: "" })).toBe("#/config/chains");
    expect(formatAppHash({ page: "config", configSection: "base", configSubscriptionId: "sub-1" })).toBe("#/config/base/sub-1");
    expect(formatAppHash(parseAppHash("#/config"))).toBe("#/config/rules");
    expect(formatAppHash(parseAppHash("#/config/nodes/sub-1"))).toBe("#/config/nodes/sub-1");
  });
});
