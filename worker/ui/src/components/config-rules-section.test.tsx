// @vitest-environment jsdom
import * as React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildDefaultUserConfig } from "@subboost/core/config/defaults";
import { ConfigGroupsSection } from "./config-groups-section";
import { ConfigRulesSection } from "./config-rules-section";
import type { SourceDto, SourceNodesResponse } from "../lib/types";

const BASE = buildDefaultUserConfig("standard") as unknown as Record<string, unknown>;

type Config = Record<string, unknown>;

/** 受控包装：按分区分别渲染策略组或分流规则，支持连续交互 */
function Harness({
  initial,
  section = "rules",
  sources,
  onLoadNodes,
  onChange,
}: {
  initial: Config;
  section?: "groups" | "rules";
  sources?: SourceDto[];
  onLoadNodes?: (sourceId: string) => Promise<SourceNodesResponse>;
  onChange: (next: Config) => void;
}) {
  const [config, setConfig] = React.useState(initial);
  const handleChange = (next: Config) => {
    setConfig(next);
    onChange(next);
  };
  return section === "groups" ? (
    <ConfigGroupsSection
      config={config}
      sources={sources}
      onLoadNodes={onLoadNodes}
      onChange={handleChange}
    />
  ) : (
    <ConfigRulesSection
      config={config}
      sources={sources}
      onLoadNodes={onLoadNodes}
      onChange={handleChange}
    />
  );
}

function renderSection(
  overrides: Config = {},
  extras: {
    section?: "groups" | "rules";
    sources?: SourceDto[];
    onLoadNodes?: (sourceId: string) => Promise<SourceNodesResponse>;
  } = {}
) {
  const onChange = vi.fn<(next: Config) => void>();
  const view = render(
    <Harness
      initial={{ ...BASE, ...overrides }}
      section={extras.section ?? "rules"}
      sources={extras.sources}
      onLoadNodes={extras.onLoadNodes}
      onChange={onChange}
    />
  );
  return { ...view, onChange };
}

function lastConfig(onChange: ReturnType<typeof vi.fn>): Config {
  const calls = onChange.mock.calls as Array<[Config]>;
  expect(calls.length).toBeGreaterThan(0);
  return calls[calls.length - 1]![0];
}

beforeEach(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("规则模式与规则集基础设置", () => {
  it("默认开启 Clash 专用模式，切换到通用规则会更新 ruleMode 并禁用专属开关，同时兼容旧 dnsMode", () => {
    const { onChange } = renderSection();
    const tabs = screen.getByRole("tablist", { name: "规则模式" });
    const [clash, generic] = within(tabs).getAllByRole("tab");
    expect(clash!.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText(/当前是 Clash 专用/u)).toBeTruthy();

    fireEvent.click(generic!);
    expect(lastConfig(onChange).ruleMode).toBe("generic");
    expect(screen.getByText(/当前是通用规则/u)).toBeTruthy();
    expect(screen.getByRole("switch", { name: "国内 IP 规则跳过 DNS 解析（no-resolve）" })).toHaveProperty(
      "disabled",
      true
    );

    cleanup();
    const legacy = renderSection({ ruleMode: undefined, dnsMode: "generic" });
    const legacyTabs = within(screen.getByRole("tablist", { name: "规则模式" })).getAllByRole("tab");
    expect(legacyTabs[1]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(legacyTabs[0]!);
    expect(lastConfig(legacy.onChange).ruleMode).toBe("clash-meta");
    expect(lastConfig(legacy.onChange)).not.toHaveProperty("dnsMode");
  });

  it("支持修改并恢复 ruleProviderBaseUrl", () => {
    const { onChange } = renderSection();
    const input = screen.getByLabelText("规则集 URL") as HTMLInputElement;
    const resetBtn = screen.getByRole("button", { name: "恢复默认" }) as HTMLButtonElement;
    expect(resetBtn.disabled).toBe(true);

    fireEvent.change(input, { target: { value: "https://mirror.example.com/rules" } });
    expect(lastConfig(onChange).ruleProviderBaseUrl).toBe("https://mirror.example.com/rules");
    expect(resetBtn.disabled).toBe(false);

    fireEvent.click(resetBtn);
    expect(lastConfig(onChange)).not.toHaveProperty("ruleProviderBaseUrl");
  });

  it("国内规则增强开关可直接写回布尔配置", () => {
    const { onChange } = renderSection();
    fireEvent.click(screen.getByRole("switch", { name: "国内 IP 规则跳过 DNS 解析（no-resolve）" }));
    expect(lastConfig(onChange).cnIpNoResolve).toBe(false);

    fireEvent.click(screen.getByRole("switch", { name: "国内服务追加完整 cn 规则集" }));
    expect(lastConfig(onChange).experimentalCnUseCnRuleSet).toBe(false);
  });

  it("测速分组按需测速默认关闭，打开后写入 urlTestLazy", () => {
    const { onChange } = renderSection({}, { section: "groups" });
    const switchControl = screen.getByRole("switch", { name: "测速分组只在被使用时测速（lazy）" });
    expect(switchControl.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(switchControl);
    expect(lastConfig(onChange).urlTestLazy).toBe(true);
  });

  it("测速切换容差默认不写入，输入正整数后写入，清空或填 0 时删除该字段", () => {
    const { onChange } = renderSection({}, { section: "groups" });
    const input = screen.getByLabelText("测速切换容差") as HTMLInputElement;
    expect(input.value).toBe("");

    fireEvent.change(input, { target: { value: "50" } });
    expect(lastConfig(onChange).urlTestTolerance).toBe(50);

    fireEvent.change(input, { target: { value: "12a" } });
    expect(lastConfig(onChange).urlTestTolerance).toBe(12);

    fireEvent.change(input, { target: { value: "0" } });
    expect(lastConfig(onChange)).not.toHaveProperty("urlTestTolerance");
  });

  it("已保存的测速切换容差会回显在输入框里", () => {
    renderSection({ urlTestTolerance: 50 }, { section: "groups" });
    expect((screen.getByLabelText("测速切换容差") as HTMLInputElement).value).toBe("50");
  });

  it("规则集下载代理默认直连，可以改成走某个分流组，也可以改回直连", () => {
    const { onChange } = renderSection();
    const trigger = screen.getByRole("combobox", { name: "规则集下载代理" });

    fireEvent.click(trigger);
    // 下拉列表里没有「拒绝」：规则集下载没有拒绝一说
    expect(screen.queryByRole("option", { name: /REJECT/u })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "🚀 节点选择" }));
    expect(lastConfig(onChange).ruleProviderProxy).toEqual({ kind: "module", id: "select" });

    cleanup();
    const selected = renderSection({ ruleProviderProxy: { kind: "module", id: "select" } });

    fireEvent.click(screen.getByRole("combobox", { name: "规则集下载代理" }));
    fireEvent.click(screen.getByRole("option", { name: "直连下载（不指定）" }));
    expect(lastConfig(selected.onChange)).not.toHaveProperty("ruleProviderProxy");
  });

  it("规则集下载代理指向的分组已停用时保留当前取值并说明下载会直连", () => {
    renderSection({ enabledGroups: ["select", "auto", "final"], ruleProviderProxy: { kind: "module", id: "cn" } });
    fireEvent.click(screen.getByRole("combobox", { name: "规则集下载代理" }));
    expect(screen.getByRole("option", { name: "module:cn（当前未生成，下载时直连）" })).toBeTruthy();
  });
});

describe("36 个分流代理组与模板预设", () => {
  it("支持通过「应用模板」套用精简/标准/完整模板、启停分组及查看并修改内置规则", () => {
    const { onChange } = renderSection({}, { section: "groups" });
    expect(screen.getByText("已启用 14/36")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "应用模板" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /精简版 \(7 组\)/ }));
    expect((lastConfig(onChange).enabledGroups as string[])).toHaveLength(7);
    expect(screen.getByText("已启用 7/36")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "应用模板" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /完整版 \(33 组\)/ }));
    expect((lastConfig(onChange).enabledGroups as string[])).toHaveLength(33);
    expect(screen.getByText("已启用 33/36")).toBeTruthy();

    // 锁定节点选择与漏网之鱼
    expect(screen.getByRole("switch", { name: "启用 🚀 节点选择" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("switch", { name: "启用 🐟 漏网之鱼" })).toHaveProperty("disabled", true);

    // 开关单个业务组
    fireEvent.click(screen.getByRole("switch", { name: "启用 📹 油管视频" }));
    expect(lastConfig(onChange).enabledGroups).not.toContain("youtube");

    // 类型徽标使用中文（如「拦截优先」）
    expect(screen.getByText("拦截优先")).toBeTruthy();

    // 展开 🛑 广告拦截 的规则管理并停用其中一条，确认展示中文类型、完整 RULE-SET 语句，且不提供改派下拉框
    fireEvent.click(screen.getAllByRole("button", { name: "管理规则" })[0]!);
    expect(screen.getByText("域名规则")).toBeTruthy();
    expect(screen.getByText(/RULE-SET,category-ads-all,🛑 广告拦截/u)).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "广告域名 目标分组" })).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "启用规则 广告域名" }));
    expect(lastConfig(onChange).builtinRuleEdits).toEqual({
      "module:ad:category-ads-all": { enabled: false },
    });
  });

  it("通过编辑弹窗修改内置分流组名称与筛选正则", async () => {
    const { onChange } = renderSection({}, { section: "groups" });
    fireEvent.click(screen.getByRole("button", { name: "编辑分流组 🛑 广告拦截" }));
    const dialog = await screen.findByRole("dialog");

    fireEvent.change(within(dialog).getByLabelText("分组名称"), { target: { value: "广告清理" } });
    fireEvent.change(within(dialog).getByLabelText("排除节点正则"), { target: { value: "test" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));

    const saved = lastConfig(onChange);
    expect(saved.proxyGroupNameOverrides).toEqual({ ad: "广告清理" });
    expect(saved.proxyGroupAdvanced).toMatchObject({ ad: { excludeRegex: "test" } });
  });

  it("支持在编辑弹窗中显示已启用成员与未启用成员，并手动排除、添加、排序与限定导入源", async () => {
    const sources: SourceDto[] = [
      { id: "src-1", name: "主力机场", kind: "remote", enabled: true, createdAt: "", updatedAt: "" },
    ];
    const onLoadNodes = vi.fn(async (sourceId: string): Promise<SourceNodesResponse> => ({
      source: { id: sourceId, name: "主力机场", kind: "remote", enabled: true, nodeRenames: {} },
      fetchedAt: null,
      nodeCount: 2,
      renamedCount: 0,
      parseErrors: [],
      nodes: [
        { key: "k1", name: "香港 01", originName: "HK 01", type: "ss", renamed: false },
        { key: "k2", name: "日本 01", originName: "JP 01", type: "ss", renamed: false },
      ],
    }));

    const { onChange } = renderSection({}, { section: "groups", sources, onLoadNodes });
    fireEvent.click(screen.getByRole("button", { name: "编辑分流组 🤖 AI 服务" }));
    const dialog = await screen.findByRole("dialog");

    await waitFor(() => expect(onLoadNodes).toHaveBeenCalledWith("src-1"));
    const includedList = within(dialog).getByRole("list", { name: "已启用成员" });
    await waitFor(() => expect(within(includedList).getByText("香港 01")).toBeTruthy());
    expect(within(includedList).getByText("日本 01")).toBeTruthy();

    // 勾选导入源限定
    fireEvent.click(within(dialog).getByLabelText("主力机场"));

    // 排除单个节点后进入未启用成员区，再点 + 加回
    fireEvent.click(within(dialog).getByRole("button", { name: "排除成员 香港 01" }));
    expect(within(includedList).queryByText("香港 01")).toBeNull();
    const excludedContainer = dialog.querySelector('[aria-label="未启用成员"]') as HTMLElement;
    expect(within(excludedContainer).getByRole("button", { name: "香港 01" })).toBeTruthy();

    fireEvent.click(within(excludedContainer).getByRole("button", { name: "香港 01" }));
    expect(within(includedList).getByText("香港 01")).toBeTruthy();

    // 排除「日本 01」并保存，确认写入 sourceIds 与 excludedMembers
    fireEvent.click(within(dialog).getByRole("button", { name: "排除成员 日本 01" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));

    const saved = lastConfig(onChange);
    expect(saved.proxyGroupAdvanced).toMatchObject({
      ai: {
        sourceIds: ["src-1"],
        excludedMembers: [{ kind: "node", name: "日本 01" }],
      },
    });
    expect(screen.getByText("已选成员")).toBeTruthy();
  });
});

describe("自定义代理组", () => {
  it("支持新建、独立节点组自动排除 DIRECT/REJECT、开关与删除", async () => {
    const { onChange } = renderSection({}, { section: "groups" });
    fireEvent.click(screen.getByRole("button", { name: "新建代理组" }));
    const dialog = await screen.findByRole("dialog");

    fireEvent.change(within(dialog).getByLabelText("分组名称"), { target: { value: "💰 低倍率" } });
    fireEvent.change(within(dialog).getByLabelText("包含节点正则"), { target: { value: "0\\.1|0\\.2" } });

    const includedList = within(dialog).getByRole("list", { name: "已启用成员" });
    expect(within(includedList).getByText("DIRECT")).toBeTruthy();
    expect(within(includedList).getByText("REJECT")).toBeTruthy();

    // 勾选独立节点组后，已启用成员里自动移除 DIRECT 和 REJECT
    fireEvent.click(within(dialog).getByRole("switch", { name: /仅包含筛选出的节点/u }));
    expect(within(dialog).queryByRole("list", { name: "已启用成员" })).toBeNull();
    const excluded = dialog.querySelector('[aria-label="未启用成员"]') as HTMLElement;
    expect(within(excluded).getByRole("button", { name: "DIRECT" })).toBeTruthy();
    expect(within(excluded).getByRole("button", { name: "REJECT" })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));

    const created = lastConfig(onChange).customProxyGroups as Array<{
      id: string;
      name: string;
      memberSource?: string;
      advanced?: { excludedMembers?: unknown[] };
      enabled?: boolean;
    }>;
    expect(created).toHaveLength(1);
    expect(created[0]?.name).toBe("💰 低倍率");
    expect(created[0]?.memberSource).toBe("filtered-nodes");
    expect(created[0]?.advanced?.excludedMembers).toEqual([{ kind: "direct" }, { kind: "reject" }]);

    fireEvent.click(screen.getByRole("switch", { name: "启用自定义代理组 💰 低倍率" }));
    expect((lastConfig(onChange).customProxyGroups as Array<{ enabled?: boolean }>)[0]?.enabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "删除自定义代理组 💰 低倍率" }));
    expect(lastConfig(onChange)).not.toHaveProperty("customProxyGroups");
  });
});

describe("自定义规则集与精选规则库", () => {
  it("支持搜索 MetaCubeX 规则库并添加，以及手动添加/校验 .mrs 链接和删除", () => {
    const { onChange } = renderSection();
    const searchInput = screen.getByPlaceholderText(/搜索精选规则库/u);
    fireEvent.change(searchInput, { target: { value: "bilibili" } });

    const results = screen.getByRole("list", { name: "规则库搜索结果" });
    fireEvent.click(within(results).getAllByRole("button", { name: "添加" })[0]!);
    const afterCatalog = lastConfig(onChange).customRuleSets as Array<{ id: string; path: string }>;
    expect(afterCatalog.some((item) => item.id === "bilibili")).toBe(true);

    // 校验错误链接提示
    const linkInput = screen.getByLabelText("自定义规则集 .mrs 链接");
    fireEvent.change(linkInput, { target: { value: "not-a-url" } });
    fireEvent.submit(linkInput.closest("form")!);
    expect(screen.getByRole("alert")).toBeTruthy();

    // 添加有效 .mrs 链接
    fireEvent.change(linkInput, { target: { value: "https://example.com/geosite/custom-set.mrs" } });
    fireEvent.submit(linkInput.closest("form")!);
    const afterManual = lastConfig(onChange).customRuleSets as Array<{ id: string }>;
    expect(afterManual.some((item) => item.id === "custom-set")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "删除规则集 哔哩哔哩" }));
    expect((lastConfig(onChange).customRuleSets as Array<{ id: string }>).some((item) => item.id === "bilibili")).toBe(
      false
    );
  });
});

describe("自定义完整规则", () => {
  it("支持逐行添加、单行修改、调整优先级及校验错误", () => {
    const { onChange } = renderSection();
    const valueInput = screen.getByLabelText("新规则匹配值");
    const addButton = screen.getByRole("button", { name: "添加规则" });

    // 空值提交会显示行内错误，不写入配置
    fireEvent.click(addButton);
    expect(screen.getByText("请填写规则值")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();

    // 添加第一条规则，默认置顶到第 1 行
    fireEvent.change(valueInput, { target: { value: "example.net" } });
    fireEvent.click(addButton);
    expect(lastConfig(onChange).customRules).toEqual([
      { id: expect.any(String), type: "DOMAIN-SUFFIX", value: "example.net", target: { kind: "module", id: "select" } },
    ]);

    // 再添加第二条规则，默认置顶到第一条前面
    fireEvent.change(screen.getByLabelText("新规则匹配值"), { target: { value: "example.org" } });
    fireEvent.click(screen.getByRole("button", { name: "添加规则" }));
    expect(screen.getByLabelText("第 1 条规则值")).toHaveProperty("value", "example.org");
    expect(screen.getByLabelText("第 2 条规则值")).toHaveProperty("value", "example.net");

    // 逐行修改第 1 条规则的匹配值（失焦自动保存）
    const firstRowInput = screen.getByLabelText("第 1 条规则值");
    fireEvent.change(firstRowInput, { target: { value: "api.example.org" } });
    fireEvent.blur(firstRowInput);
    expect(screen.getByLabelText("第 1 条规则值")).toHaveProperty("value", "api.example.org");

    // 下移第 1 条规则，使其与第 2 条互换顺序
    fireEvent.click(screen.getByRole("button", { name: "下移规则 DOMAIN-SUFFIX,api.example.org,🚀 节点选择" }));
    expect(screen.getByLabelText("第 1 条规则值")).toHaveProperty("value", "example.net");
    expect(screen.getByLabelText("第 2 条规则值")).toHaveProperty("value", "api.example.org");
  });

  it("支持主动识别冲突规则、一键去重与批量粘贴导入", () => {
    const { onChange } = renderSection({
      customRules: [
        { id: "r1", type: "DOMAIN-SUFFIX", value: "example.com", target: { kind: "module", id: "select" } },
        { id: "r2", type: "DOMAIN-SUFFIX", value: "example.com", target: "DIRECT" },
        { id: "r3", type: "DOMAIN-SUFFIX", value: "example.com", target: "DIRECT" },
      ],
    });

    // 自动提示重复/冲突并提供一键去重
    expect(screen.getByText(/检测到 2 条重复或冲突规则/u)).toBeTruthy();
    expect(screen.getByText("被第 1 条遮蔽")).toBeTruthy();
    expect(screen.getByText("与第 2 条重复")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "仅清完全重复（1）" }));
    expect((lastConfig(onChange).customRules as unknown[])).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "一键去重（移除 1 条）" }));
    expect(lastConfig(onChange).customRules).toEqual([
      { id: "r1", type: "DOMAIN-SUFFIX", value: "example.com", target: { kind: "module", id: "select" } },
    ]);

    // 添加相同规则会被拦住，填入不同目标时会转为「覆盖已有规则」
    const newValue = screen.getByLabelText("新规则匹配值");
    fireEvent.change(newValue, { target: { value: "example.com" } });
    expect(screen.getByText(/第 1 条已是相同规则/u)).toBeTruthy();
    expect((screen.getByRole("button", { name: "添加规则" }) as HTMLButtonElement).disabled).toBe(true);

    // 折叠式批量粘贴导入，支持错误校验和去重导入
    fireEvent.click(screen.getByRole("button", { name: "批量导入" }));
    const batchBox = screen.getByLabelText("批量导入规则文本");
    fireEvent.change(batchBox, { target: { value: "DOMAIN-SUFFIX,bad.example,不存在的分组" } });
    expect(screen.getByText(/第 1 行：未知目标：不存在的分组/u)).toBeTruthy();

    fireEvent.change(batchBox, {
      target: {
        value: "DOMAIN-SUFFIX,example.com,DIRECT\nIP-CIDR,192.0.2.0/24,DIRECT,no-resolve\nIP-CIDR,192.0.2.0/24,DIRECT,no-resolve",
      },
    });
    expect(screen.getByText(/可新增 1 条 · 可覆盖 1 条 · 自动跳过重复 1 条/u)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认导入（2 条）" }));
    expect(lastConfig(onChange).customRules).toEqual([
      { id: expect.any(String), type: "IP-CIDR", value: "192.0.2.0/24", target: "DIRECT", noResolve: true },
      { id: "r1", type: "DOMAIN-SUFFIX", value: "example.com", target: "DIRECT" },
    ]);
  });

  it("已有规则可以逐条删除，不显示第几行并支持按规则类型分类筛选", () => {
    const { onChange } = renderSection({
      customRules: [
        { id: "mine-1", type: "DOMAIN-SUFFIX", value: "example.com", target: "DIRECT" },
        { id: "mine-2", type: "DOMAIN", value: "api.example.org", target: "DIRECT" },
        { id: "mine-3", type: "IP-CIDR", value: "192.0.2.0/24", target: "REJECT", noResolve: true },
      ],
    });
    expect(screen.queryByText(/^第 \d+ 行$/u)).toBeNull();

    const filterGroup = screen.getByRole("group", { name: "按规则类型筛选" });
    expect(within(filterGroup).getByRole("button", { name: "全部 (3)" })).toBeTruthy();
    expect(within(filterGroup).getByRole("button", { name: "DOMAIN (1)" })).toBeTruthy();
    expect(within(filterGroup).getByRole("button", { name: "DOMAIN-SUFFIX (1)" })).toBeTruthy();
    expect(within(filterGroup).getByRole("button", { name: "IP-CIDR (1)" })).toBeTruthy();

    fireEvent.click(within(filterGroup).getByRole("button", { name: "DOMAIN (1)" }));
    const rulesList = screen.getByRole("list", { name: "现有自定义规则" });
    expect(within(rulesList).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("#2")).toBeTruthy();
    expect(screen.queryByLabelText("第 1 条规则值")).toBeNull();
    expect(screen.getByLabelText("第 2 条规则值")).toHaveProperty("value", "api.example.org");

    fireEvent.click(within(filterGroup).getByRole("button", { name: "全部 (3)" }));
    expect(within(rulesList).getAllByRole("listitem")).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "删除规则 DOMAIN-SUFFIX,example.com,DIRECT" }));
    expect((lastConfig(onChange).customRules as Array<{ id: string }>).map((r) => r.id)).toEqual(["mine-2", "mine-3"]);
  });

  it("支持通过单行表单与批量导入添加 AND 复合规则并在通用模式提示仅 Clash 专用", () => {
    const { onChange } = renderSection();

    fireEvent.click(screen.getByRole("combobox", { name: "新规则类型" }));
    fireEvent.click(screen.getByRole("option", { name: "AND · 全部满足（复合）" }));
    expect(screen.getByText(/复合规则填写带外层括号的条件表达式/u)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("新规则匹配值"), {
      target: { value: "((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP))" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加规则" }));

    expect(lastConfig(onChange).customRules).toEqual([
      {
        id: expect.any(String),
        type: "AND",
        value: "((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP))",
        target: { kind: "module", id: "select" },
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: "批量导入" }));
    const batchBox = screen.getByLabelText("批量导入规则文本");
    fireEvent.change(batchBox, {
      target: { value: "- AND,((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP)),DIRECT" },
    });
    expect(screen.getByText(/可覆盖 1 条/u)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认导入（1 条）" }));
    expect(lastConfig(onChange).customRules).toEqual([
      {
        id: expect.any(String),
        type: "AND",
        value: "((PROCESS-NAME,tailscaled.exe),(NETWORK,UDP))",
        target: "DIRECT",
      },
    ]);

    fireEvent.click(within(screen.getByRole("tablist", { name: "规则模式" })).getAllByRole("tab")[1]!);
    expect(screen.getByText("仅 Clash 专用")).toBeTruthy();
  });
});

describe("最终规则预览", () => {
  it("内置规则可以上移下移，MATCH 没有排序按钮", () => {
    const { onChange } = renderSection();
    fireEvent.click(screen.getByRole("button", { name: "展开预览" }));

    fireEvent.click(screen.getByRole("button", { name: "下移规则 RULE-SET,cn-ip,🔒 国内服务,no-resolve" }));
    const order = lastConfig(onChange).ruleOrder as string[];
    expect(order.indexOf("module:cn:cn-ip")).toBe(order.indexOf("module:cn:geolocation-cn") + 2);

    cleanup();
    renderSection({ ruleMode: "generic" });
    fireEvent.click(screen.getByRole("button", { name: "展开预览" }));
    expect(screen.queryByRole("button", { name: /^上移规则 MATCH/u })).toBeNull();
    expect(screen.queryByRole("button", { name: /^下移规则 MATCH/u })).toBeNull();
  });

  it("Clash 专用模式默认收起，展开后列出内置 .mrs RULE-SET 与 MATCH", () => {
    renderSection();
    const toggle = screen.getByRole("button", { name: "展开预览" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByLabelText("最终规则预览")).toBeNull();

    fireEvent.click(toggle);
    const list = screen.getByRole("list", { name: "最终规则预览" });
    const rows = within(list)
      .getAllByRole("listitem")
      .map((row) => row.textContent ?? "");

    expect(rows.some((row) => row.includes("RULE-SET,category-ads-all,🛑 广告拦截"))).toBe(true);
    expect(rows[rows.length - 1]).toContain("MATCH,🐟 漏网之鱼");
    expect(screen.queryByText(/另有 \d+ 条 Clash 专用规则不在这个列表里/u)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "收起预览" }));
  });

  it("通用模式下隐藏 RULE-SET 并提示被跳过的 Clash 专用条数", () => {
    renderSection({ ruleMode: "generic" });
    fireEvent.click(screen.getByRole("button", { name: "展开预览" }));
    const rows = within(screen.getByRole("list", { name: "最终规则预览" }))
      .getAllByRole("listitem")
      .map((row) => row.textContent ?? "");

    expect(rows.some((row) => row.includes("RULE-SET"))).toBe(false);
    expect(rows[rows.length - 1]).toContain("MATCH,🐟 漏网之鱼");
    expect(screen.getByText(/另有 \d+ 条 Clash 专用规则当前不生成/u)).toBeTruthy();
  });
});
