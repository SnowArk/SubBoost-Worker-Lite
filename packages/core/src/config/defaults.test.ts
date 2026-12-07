import { describe, expect, it } from "vitest";
import { SUBBOOST_TEMPLATE_CONFIG_SCHEMA } from "../templates/config-template";
import {
  DEFAULT_BASE_CONFIG_YAML,
  DEFAULT_SUBBOOST_CONFIG,
  buildDefaultBaseConfigPatch,
  buildDefaultSubBoostTemplateConfig,
  buildDefaultUserConfig,
} from "./defaults";

describe("default config builders", () => {
  it("builds user config from the requested template and default runtime knobs", () => {
    const config = buildDefaultUserConfig("minimal");

    expect(config).toMatchObject({
      autoSelectStrategy: "url-test",
      testUrl: DEFAULT_SUBBOOST_CONFIG.testUrl,
      testInterval: DEFAULT_SUBBOOST_CONFIG.testInterval,
      ruleProviderBaseUrl: DEFAULT_SUBBOOST_CONFIG.ruleProviderBaseUrl,
      cnIpNoResolve: true,
      experimentalCnUseCnRuleSet: true,
      dnsMode: "clash-meta",
      dnsYaml: "",
      mixedPort: 7897,
      allowLan: true,
    });
    expect(config.enabledGroups).toContain("select");
    expect(config.enabledRules).toEqual(config.enabledGroups);
    expect(config.customRules).not.toBe(DEFAULT_SUBBOOST_CONFIG.customRules);
    expect(config.ruleOrder).not.toBe(DEFAULT_SUBBOOST_CONFIG.ruleOrder);
  });

  it("通用模式的基础补丁不带任何 mihomo 专属段", () => {
    const patch = buildDefaultBaseConfigPatch({
      mixedPort: 12345,
      allowLan: false,
      dnsMode: "generic",
    });

    expect(patch).toMatchObject({
      "mixed-port": 12345,
      "allow-lan": false,
      mode: "rule",
      "log-level": "info",
      profile: {
        "store-selected": true,
        "store-fake-ip": false,
      },
      sniffer: {
        enable: true,
        "parse-pure-ip": true,
      },
    });
    // 通用模式：dns、find-process-mode、geodata-*、geox-url 一律不输出
    expect(patch.dns).toBeUndefined();
    expect(patch["find-process-mode"]).toBeUndefined();
    expect(patch["geodata-mode"]).toBeUndefined();
    expect(patch["geox-url"]).toBeUndefined();
    // sniffer 是 Clash 通用字段，两种模式都保留
    expect(patch.sniffer).toBeDefined();

    const defaultPatch = buildDefaultBaseConfigPatch();
    expect(defaultPatch).toMatchObject({
      "mixed-port": DEFAULT_SUBBOOST_CONFIG.mixedPort,
      "allow-lan": DEFAULT_SUBBOOST_CONFIG.allowLan,
    });
  });

  it("Clash 专用模式补回 mihomo 专属段", () => {
    const patch = buildDefaultBaseConfigPatch({ dnsMode: "clash-meta" });

    expect(patch.dns?.enable).toBe(true);
    expect(patch["find-process-mode"]).toBe("strict");
    expect(patch["geodata-mode"]).toBe(true);
    expect(patch["geox-url"]?.geoip).toContain("MetaCubeX");
  });

  it("builds the full SubBoost template config with empty user customization fields", () => {
    const config = buildDefaultSubBoostTemplateConfig("full");

    expect(config).toMatchObject({
      schema: SUBBOOST_TEMPLATE_CONFIG_SCHEMA,
      template: "full",
      hiddenProxyGroups: [],
      customProxyGroups: [],
      proxyGroupAdvanced: {},
      proxyGroupAdvancedModeEnabled: false,
      customRuleSets: [],
      builtinRuleEdits: {},
      customRules: [],
      ruleOrder: [],
      dialerProxyGroups: [],
      proxyGroupNameOverrides: {},
      mixedPort: DEFAULT_SUBBOOST_CONFIG.mixedPort,
      allowLan: DEFAULT_SUBBOOST_CONFIG.allowLan,
      testUrl: DEFAULT_SUBBOOST_CONFIG.testUrl,
      testInterval: DEFAULT_SUBBOOST_CONFIG.testInterval,
      ruleProviderBaseUrl: DEFAULT_SUBBOOST_CONFIG.ruleProviderBaseUrl,
    });
    expect(config.enabledProxyGroups.length).toBeGreaterThan(0);
  });

  it("keeps the default YAML example aligned with important base defaults", () => {
    expect(DEFAULT_BASE_CONFIG_YAML).toContain(`mixed-port: ${DEFAULT_SUBBOOST_CONFIG.mixedPort}`);
    expect(DEFAULT_BASE_CONFIG_YAML).toContain(`allow-lan: ${DEFAULT_SUBBOOST_CONFIG.allowLan}`);
    expect(DEFAULT_BASE_CONFIG_YAML).toContain("sniffer:");
    expect(DEFAULT_BASE_CONFIG_YAML).toContain("QUIC: {ports: [443, 8443]}");
  });

  it("示例里的 mihomo 专属段默认被注释掉，不会被当成生效配置", () => {
    // 只有注释行里出现，说明通用模式下不会输出这些字段
    for (const line of DEFAULT_BASE_CONFIG_YAML.split("\n")) {
      if (!/^(?:find-process-mode|geodata-mode|geo-auto-update|geodata-loader|geo-update-interval|geox-url|dns):/u.test(line)) {
        continue;
      }
      throw new Error(`通用模式示例不应包含生效的 mihomo 字段：${line}`);
    }
    expect(DEFAULT_BASE_CONFIG_YAML).toContain("# dns:");
    expect(DEFAULT_BASE_CONFIG_YAML).toContain("# find-process-mode: strict");
  });
});
