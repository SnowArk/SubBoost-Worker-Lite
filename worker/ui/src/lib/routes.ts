import type { PageId } from "./types";

/**
 * 管理页的 hash 路由。
 *
 * 顶层主导航为 3 个核心页面：`#/dashboard`（概览）、`#/sources`（数据源）、`#/subscriptions`（订阅）；
 * 单条订阅工作台挂载在 `#/subscriptions/<subscriptionId>/<section>`（同时兼容旧的 `#/config/<section>/<subscriptionId>`）；
 * 旧的 `#/status` 平滑映射到概览页的「刷新明细」视图。
 */
export const PAGE_IDS: PageId[] = ["dashboard", "sources", "subscriptions", "status", "config"];
export const DEFAULT_PAGE: PageId = "dashboard";

export const CONFIG_SECTIONS = ["sources", "groups", "rules", "nodes", "chains", "advanced"] as const;
export type ConfigSection = (typeof CONFIG_SECTIONS)[number];
export const DEFAULT_CONFIG_SECTION: ConfigSection = "groups";

export type AdvancedSubTab = "base" | "json";

export type AppRoute = {
  page: PageId;
  /** 仅对订阅工作台（config 页）有意义；其他页面恒为默认值 */
  configSection: ConfigSection;
  /** 仅对订阅工作台（config 页）有意义：正在编辑哪条订阅 */
  configSubscriptionId: string;
  /** 仅当高级配置需要定位到基础 YAML 或原始 JSON 时有意义 */
  advancedSubTab?: AdvancedSubTab;
  /** 从 `#/status` 进入概览页时定位到刷新明细区 */
  focusRefresh?: boolean;
};

export function isPageId(value: string): value is PageId {
  return (PAGE_IDS as string[]).includes(value);
}

export function isConfigSection(value: string): value is ConfigSection {
  return (CONFIG_SECTIONS as readonly string[]).includes(value);
}

function normalizeSection(raw: string): { section: ConfigSection; advancedSubTab?: AdvancedSubTab } {
  if (isConfigSection(raw)) return { section: raw };
  if (raw === "base") return { section: "advanced", advancedSubTab: "base" };
  if (raw === "json") return { section: "advanced", advancedSubTab: "json" };
  return { section: DEFAULT_CONFIG_SECTION };
}

export function parseAppHash(hash: string): AppRoute {
  const parts = hash
    .replace(/^#\/?/, "")
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
  const [rawPage = "", part1 = "", part2 = ""] = parts;

  // 旧的 #/status 平滑映射到概览页并高亮刷新明细
  if (rawPage === "status") {
    return {
      page: "dashboard",
      configSection: DEFAULT_CONFIG_SECTION,
      configSubscriptionId: "",
      focusRefresh: true,
    };
  }

  // 新版订阅工作台路由：#/subscriptions/<subscriptionId>/<section?>
  if (rawPage === "subscriptions" && part1) {
    const normalized = normalizeSection(part2);
    return {
      page: "config",
      configSection: normalized.section,
      configSubscriptionId: part1,
      ...(normalized.advancedSubTab ? { advancedSubTab: normalized.advancedSubTab } : {}),
    };
  }

  // 兼容旧版输出配置路由：#/config/<section>/<subscriptionId?>
  if (rawPage === "config") {
    const normalized = normalizeSection(part1);
    return {
      page: "config",
      configSection: normalized.section,
      configSubscriptionId: part2,
      ...(normalized.advancedSubTab ? { advancedSubTab: normalized.advancedSubTab } : {}),
    };
  }

  const page = isPageId(rawPage) ? rawPage : DEFAULT_PAGE;
  return {
    page,
    configSection: DEFAULT_CONFIG_SECTION,
    configSubscriptionId: "",
  };
}

export function formatAppHash(route: AppRoute): string {
  if (route.page === "status") return "#/dashboard";
  if (route.page !== "config") return `#/${route.page}`;
  if (route.configSubscriptionId) {
    return `#/subscriptions/${route.configSubscriptionId}/${route.configSection}`;
  }
  return `#/config/${route.configSection}`;
}
