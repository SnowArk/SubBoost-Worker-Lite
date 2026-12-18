import { describe, expect, it } from "vitest";
import { formatAppHash, parseAppHash } from "./routes";

describe("app hash routes", () => {
  it("parses top-level pages and maps legacy status to dashboard refresh focus", () => {
    expect(parseAppHash("#/sources")).toEqual({
      page: "sources",
      configSection: "groups",
      configSubscriptionId: "",
    });
    expect(parseAppHash("#sources")).toEqual({
      page: "sources",
      configSection: "groups",
      configSubscriptionId: "",
    });
    expect(parseAppHash("")).toEqual({
      page: "dashboard",
      configSection: "groups",
      configSubscriptionId: "",
    });
    expect(parseAppHash("#/unknown")).toEqual({
      page: "dashboard",
      configSection: "groups",
      configSubscriptionId: "",
    });
    expect(parseAppHash("#/status")).toEqual({
      page: "dashboard",
      configSection: "groups",
      configSubscriptionId: "",
      focusRefresh: true,
    });
  });

  it("parses workbench routes and keeps legacy config sub-pages compatible", () => {
    expect(parseAppHash("#/subscriptions/sub-1/groups")).toEqual({
      page: "config",
      configSection: "groups",
      configSubscriptionId: "sub-1",
    });
    expect(parseAppHash("#/subscriptions/sub-1/sources")).toEqual({
      page: "config",
      configSection: "sources",
      configSubscriptionId: "sub-1",
    });
    expect(parseAppHash("#/subscriptions/sub-1")).toEqual({
      page: "config",
      configSection: "groups",
      configSubscriptionId: "sub-1",
    });
    expect(parseAppHash("#/config")).toEqual({
      page: "config",
      configSection: "groups",
      configSubscriptionId: "",
    });
    expect(parseAppHash("#/config/json")).toEqual({
      page: "config",
      configSection: "advanced",
      configSubscriptionId: "",
      advancedSubTab: "json",
    });
    expect(parseAppHash("#/config/base")).toEqual({
      page: "config",
      configSection: "advanced",
      configSubscriptionId: "",
      advancedSubTab: "base",
    });
    expect(parseAppHash("#/config/rules")).toEqual({
      page: "config",
      configSection: "rules",
      configSubscriptionId: "",
    });
    expect(parseAppHash("#/config/chains/sub-1")).toEqual({
      page: "config",
      configSection: "chains",
      configSubscriptionId: "sub-1",
    });
    expect(parseAppHash("#/config/unknown/sub-1")).toEqual({
      page: "config",
      configSection: "groups",
      configSubscriptionId: "sub-1",
    });
    expect(parseAppHash("#/sources/json")).toEqual({
      page: "sources",
      configSection: "groups",
      configSubscriptionId: "",
    });
  });

  it("formats routes back into canonical hashes", () => {
    expect(formatAppHash({ page: "status", configSection: "advanced", configSubscriptionId: "" })).toBe(
      "#/dashboard"
    );
    expect(formatAppHash({ page: "config", configSection: "advanced", configSubscriptionId: "" })).toBe(
      "#/config/advanced"
    );
    expect(formatAppHash({ page: "config", configSection: "chains", configSubscriptionId: "" })).toBe(
      "#/config/chains"
    );
    expect(formatAppHash({ page: "config", configSection: "groups", configSubscriptionId: "sub-1" })).toBe(
      "#/subscriptions/sub-1/groups"
    );
    expect(formatAppHash(parseAppHash("#/config"))).toBe("#/config/groups");
    expect(formatAppHash(parseAppHash("#/config/nodes/sub-1"))).toBe("#/subscriptions/sub-1/nodes");
  });
});
