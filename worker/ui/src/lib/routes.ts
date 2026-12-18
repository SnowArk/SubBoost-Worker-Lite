import type { PageId } from "./types";

/**
 * 管理页的 hash 路由。
 *
 * 顶层导航为四个页面（`#/dashboard`、`#/sources`、`#/subscriptions`、`#/status`）；
 * 单条订阅的输出配置作为订阅配置的子页挂载在 `#/config/<section>/<subscriptionId>`
 *（`rules`、`nodes`、`chains`、`base`、`json`）。
 */
export const PAGE_IDS: PageId[] = ["dashboard", "sources", "subscriptions", "status", "config"];
export const DEFAULT_PAGE: PageId = "dashboard";

export const CONFIG_SECTIONS = ["rules", "nodes", "chains", "base", "json"] as const;
export type ConfigSection = (typeof CONFIG_SECTIONS)[number];
export const DEFAULT_CONFIG_SECTION: ConfigSection = "rules";

export type AppRoute = {
  page: PageId;
  /** 只对 config 页有意义；其他页面恒为默认值 */
  configSection: ConfigSection;
  /** 只对 config 页有意义：正在编辑哪条订阅的输出配置；空串时由配置页自动选择上次或第一条订阅 */
  configSubscriptionId: string;
};

export function isPageId(value: string): value is PageId {
  return (PAGE_IDS as string[]).includes(value);
}

export function isConfigSection(value: string): value is ConfigSection {
  return (CONFIG_SECTIONS as readonly string[]).includes(value);
}

export function parseAppHash(hash: string): AppRoute {
  const [rawPage = "", rawSection = "", rawSubscriptionId = ""] = hash
    .replace(/^#\/?/, "")
    .split("/")
    .map((part) => part.trim());
  const page = isPageId(rawPage) ? rawPage : DEFAULT_PAGE;
  const isConfig = page === "config";
  const configSection = isConfig && isConfigSection(rawSection) ? rawSection : DEFAULT_CONFIG_SECTION;
  return {
    page,
    configSection,
    configSubscriptionId: isConfig ? rawSubscriptionId : "",
  };
}

export function formatAppHash(route: AppRoute): string {
  if (route.page !== "config") return `#/${route.page}`;
  const target = route.configSubscriptionId ? `/${route.configSubscriptionId}` : "";
  return `#/config/${route.configSection}${target}`;
}
