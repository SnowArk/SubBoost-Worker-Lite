import { describe, expect, it } from "vitest";
import {
  buildDefaultBaseConfigYaml,
  parseBaseConfigYaml,
  validateBaseConfigYaml,
} from "./base-yaml";

describe("base-yaml", () => {
  it("builds valid clash-meta default YAML that passes validation", () => {
    const yamlText = buildDefaultBaseConfigYaml({
      mixedPort: 7899,
      allowLan: false,
      ruleMode: "clash-meta",
    });

    expect(validateBaseConfigYaml(yamlText)).toBeNull();
    const parsed = parseBaseConfigYaml(yamlText);
    expect(parsed["mixed-port"]).toBe(7899);
    expect(parsed["allow-lan"]).toBe(false);
    expect(parsed["find-process-mode"]).toBe("strict");
    expect(parsed.dns).toBeDefined();
  });

  it("omits mihomo-only sections when building generic default YAML", () => {
    const yamlText = buildDefaultBaseConfigYaml({
      mixedPort: 7897,
      allowLan: true,
      ruleMode: "generic",
    });

    expect(validateBaseConfigYaml(yamlText)).toBeNull();
    const parsed = parseBaseConfigYaml(yamlText);
    expect(parsed["mixed-port"]).toBe(7897);
    expect(parsed["allow-lan"]).toBe(true);
    expect(parsed.dns).toBeUndefined();
    expect(parsed["find-process-mode"]).toBeUndefined();
  });

  it("validates blank, invalid syntax, non-object roots, and generated section keys", () => {
    expect(validateBaseConfigYaml("")).toBeNull();
    expect(validateBaseConfigYaml("  \n  ")).toBeNull();
    expect(validateBaseConfigYaml("dns: [")).toContain("YAML 解析失败");
    expect(validateBaseConfigYaml("just-a-string")).toContain("YAML 对象");
    expect(validateBaseConfigYaml("proxies: []")).toContain("proxies");
    expect(validateBaseConfigYaml("proxy-groups: []\nrules: []")).toContain("proxy-groups, rules");
    expect(validateBaseConfigYaml("dns: []")).toContain("dns 必须是对象");
    expect(validateBaseConfigYaml("listeners: bad")).toContain("listeners 必须是数组");
    expect(validateBaseConfigYaml("proxy-providers: []")).toContain("proxy-providers 必须是对象");
  });
});
