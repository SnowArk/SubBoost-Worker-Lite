import type { PageId } from "./types";

/**
 * 管理页的 hash 路由。
 *
 * 顶层是五个页面（`#/sources`）；「生成配置」再分子页（`#/config/rules`、`#/config/nodes`、
 * `#/config/chains`、`#/config/base`、`#/config/json`），子页共用同一份草稿，切换子页不是换页面，因此单独解析。
 *
 * 生成配置页还可以指定编辑对象：`#/config/rules/<subscriptionId>` 编辑这条订阅自己的配置，
 * 不带这一段就是默认配置。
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
  /** 只对 config 页有意义：正在编辑哪条订阅的生成配置；空串表示默认配置 */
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
