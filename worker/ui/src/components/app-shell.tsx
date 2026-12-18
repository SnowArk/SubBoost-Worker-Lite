import * as React from "react";
import {
  ExternalLink,
  History,
  LogOut,
  Moon,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Waves,
} from "lucide-react";
import { ActionMenu, ActionMenuItem, ActionMenuSeparator } from "@subboost/ui/components/ui/action-menu";
import { Badge } from "@subboost/ui/components/ui/badge";
import { BrandMark } from "@subboost/ui/components/ui/brand-mark";
import { Icon } from "@subboost/ui/components/ui/icon";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import { LoadingButton } from "@subboost/ui/motion/loading-button";
import { SegmentedControl } from "@subboost/ui/motion/segmented-control";
import { cn } from "@subboost/ui/lib/utils";
import { applyTheme, getCurrentTheme, persistTheme, type ThemeName } from "@subboost/ui/theme/theme";
import { REPOSITORY_URL } from "../lib/docs-links";
import { readTopologyPreference, writeTopologyPreference } from "../lib/topology-preference";
import type { UpdateNotice } from "../lib/update-notice";
import { prefersReducedMotion } from "../lib/view-transition";
import { ChangelogDialog } from "./changelog-dialog";
import { TopologyBackground } from "./topology-background";
import { UpdateNoticeDialog } from "./version-badge";

export type AppNavItem = {
  id: string;
  label: string;
  icon?: React.ReactNode;
  /** 右侧数量徽标 */
  badge?: number;
};

export type AppShellProps = {
  title: string;
  version: string;
  /** 演示构建没有登录态可退，不传就不渲染退出入口 */
  onLogout?: () => void;
  children?: React.ReactNode;
  navItems?: AppNavItem[];
  activeNav?: string;
  /** 页面容器过渡 key：子路由与主导航高亮同一项时，用于区分切页动画 */
  pageKey?: string;
  /** 返回 false（或 resolve 为 false）表示没有换页，例如离开前的确认框里选了留下 */
  onNavigate?: (id: string) => void | boolean | Promise<boolean>;
  onRefresh?: () => void;
  refreshing?: boolean;
  /** 检测到新版本时传入；系统菜单按钮据此点亮红点 */
  updateNotice?: UpdateNotice | null;
  /** 用户在版本更新弹窗里点了「忽略此版本」 */
  onDismissUpdate?: (latestVersion: string) => void;
};

const NAV_PILL_GROUP = "app-nav";

export function AppShell({
  title,
  version,
  onLogout,
  children,
  navItems,
  activeNav,
  pageKey,
  onNavigate,
  onRefresh,
  refreshing = false,
  updateNotice,
  onDismissUpdate,
}: AppShellProps) {
  const [theme, setTheme] = React.useState<ThemeName>(() => getCurrentTheme());
  const [topologyEnabled, setTopologyEnabled] = React.useState<boolean>(() =>
    readTopologyPreference()
  );
  const [changelogOpen, setChangelogOpen] = React.useState(false);
  const [updateDialogOpen, setUpdateDialogOpen] = React.useState(false);

  const toggleTopology = () => {
    const next = !topologyEnabled;
    setTopologyEnabled(next);
    writeTopologyPreference(next);
  };

  const toggleTheme = () => {
    const next: ThemeName = theme === "dark" ? "light" : "dark";
    setTheme(next);
    applyTheme(next);
    persistTheme(next);
  };

  const navOptions = React.useMemo(
    () =>
      (navItems ?? []).map((item) => ({
        id: item.id,
        label: item.label,
        ...(item.icon ? { icon: item.icon } : {}),
        ...(typeof item.badge === "number" && item.badge > 0 ? { badge: item.badge } : {}),
      })),
    [navItems]
  );

  const activeId = activeNav ?? navOptions[0]?.id ?? "";

  const selectNav = (id: string) => {
    const scrollToTop = () => {
      if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "auto" });
    };
    const result = onNavigate?.(id);
    if (result instanceof Promise) {
      void result
        .then((navigated) => {
          if (navigated) scrollToTop();
        })
        .catch(() => {});
      return;
    }
    if (result !== false) scrollToTop();
  };

  const handleBrandClick = () => {
    const firstNav = navOptions[0]?.id;
    if (firstNav && activeId !== firstNav) {
      selectNav(firstNav);
      return;
    }
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
    }
  };

  return (
    <div className="min-h-dvh bg-page text-fg">
      <a
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("main-content")?.focus();
        }}
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:border focus:border-ink/10 focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:text-fg focus:shadow-(--popover-shadow)"
      >
        跳到主内容
      </a>
      {topologyEnabled ? <TopologyBackground /> : null}

      {/* 单行固定 56px 实心顶栏：不做位移或过渡，避免滚动时产生合成层文字发虚 */}
      <header className="fixed inset-x-0 top-0 z-30 h-14 border-b border-card-border bg-header">
        <div className="mx-auto flex h-full max-w-6xl items-center justify-between gap-2 px-3 sm:gap-4 sm:px-6">
          <button
            type="button"
            onClick={handleBrandClick}
            aria-label={`${title}，返回概览或回到顶部`}
            className="flex min-w-0 shrink-0 items-center gap-2 rounded-lg py-1 pl-0.5 pr-2 text-left transition-colors hover:bg-ink/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <BrandMark className="h-7 w-7 shrink-0 shadow-(--btn-primary-shadow)" />
            <span className="max-w-[9.5rem] truncate text-sm font-semibold text-fg sm:max-w-[12rem] sm:text-base">
              {title}
            </span>
          </button>

          {navOptions.length > 0 ? (
            <div className="hidden min-w-0 flex-1 justify-center sm:flex">
              <SegmentedControl
                label="主导航"
                layoutGroupId={NAV_PILL_GROUP}
                options={navOptions}
                activeId={activeId}
                onSelect={selectNav}
                className="w-auto"
                optionClassName="px-3 py-1.5"
              />
            </div>
          ) : null}

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {onRefresh ? (
              <>
                <IconButton
                  label="立即刷新"
                  variant="secondary"
                  onClick={onRefresh}
                  disabled={refreshing}
                  className="min-h-9 min-w-9 sm:hidden"
                >
                  <Icon icon={RefreshCw} className={cn(refreshing && "animate-spin")} />
                </IconButton>
                <LoadingButton
                  variant="secondary"
                  size="sm"
                  onClick={onRefresh}
                  loading={refreshing}
                  loadingLabel="刷新中…"
                  className="hidden sm:inline-flex"
                >
                  <Icon icon={RefreshCw} />
                  立即刷新
                </LoadingButton>
              </>
            ) : null}

            <ActionMenu
              label="系统菜单"
              panelClassName="min-w-[15rem]"
              trigger={({ ref, open, menuId, onClick }) => (
                <IconButton
                  ref={ref}
                  label={updateNotice ? `系统菜单（发现新版本 v${updateNotice.latestVersion}）` : "系统菜单"}
                  variant="ghost"
                  aria-haspopup="menu"
                  aria-expanded={open}
                  aria-controls={open ? menuId : undefined}
                  onClick={onClick}
                  className="relative min-h-9 min-w-9"
                >
                  <Icon icon={SlidersHorizontal} />
                  {updateNotice ? (
                    <span
                      aria-hidden="true"
                      className="absolute right-1.5 top-1.5 size-2 rounded-full bg-update-dot ring-2 ring-header"
                    />
                  ) : null}
                </IconButton>
              )}
            >
              <ActionMenuItem closeOnSelect={false} onSelect={toggleTheme}>
                <Icon icon={theme === "dark" ? Sun : Moon} size="sm" className="text-fg-60" />
                <span className="flex-1">外观主题</span>
                <span className="text-xs text-fg-45">{theme === "dark" ? "深色" : "浅色"}</span>
              </ActionMenuItem>
              <ActionMenuItem closeOnSelect={false} onSelect={toggleTopology}>
                <Icon
                  icon={Waves}
                  size="sm"
                  className={topologyEnabled ? "text-primary-400" : "text-fg-60"}
                />
                <span className="flex-1">拓扑背景</span>
                <span className="text-xs text-fg-45">{topologyEnabled ? "开启" : "关闭"}</span>
              </ActionMenuItem>

              <ActionMenuSeparator />

              <ActionMenuItem onSelect={() => setChangelogOpen(true)}>
                <Icon icon={History} size="sm" className="text-fg-60" />
                <span className="flex-1">更新日志</span>
              </ActionMenuItem>

              {version ? (
                updateNotice ? (
                  <ActionMenuItem onSelect={() => setUpdateDialogOpen(true)}>
                    <Icon icon={Sparkles} size="sm" className="text-primary-400" />
                    <span className="flex-1">当前版本 v{version}</span>
                    <Badge variant="destructive" className="text-2xs">
                      新 v{updateNotice.latestVersion}
                    </Badge>
                  </ActionMenuItem>
                ) : (
                  <div className="flex items-center justify-between px-2.5 py-1.5 text-xs text-fg-45">
                    <span>当前版本</span>
                    <span className="font-mono tabular-nums">v{version}</span>
                  </div>
                )
              ) : null}

              <a
                href={REPOSITORY_URL}
                target="_blank"
                rel="noreferrer noopener"
                role="menuitem"
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-fg-80 transition-colors duration-150 hover:bg-ink/5 hover:text-fg focus-visible:bg-ink/10 focus-visible:text-fg focus-visible:outline-none sm:py-1.5"
              >
                <Icon icon={ExternalLink} size="sm" className="text-fg-60" />
                <span className="flex-1">GitHub 仓库</span>
              </a>

              {onLogout ? (
                <>
                  <ActionMenuSeparator />
                  <ActionMenuItem tone="danger" onSelect={onLogout}>
                    <Icon icon={LogOut} size="sm" />
                    <span className="flex-1">退出登录</span>
                  </ActionMenuItem>
                </>
              ) : null}
            </ActionMenu>
          </div>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="relative z-20 mx-auto max-w-6xl px-3 pb-28 pt-[4.5rem] focus:outline-none sm:px-6 sm:pb-8 sm:pt-20"
      >
        <div key={pageKey ?? activeNav ?? "page"} className={cn("page-content animate-page-in space-y-4 sm:space-y-6")}>
          {children}
        </div>
      </main>

      <footer className="relative z-10 mx-auto max-w-6xl px-4 pb-24 text-center text-xs text-fg-35 sm:px-6 sm:pb-8">
        {version ? `SubBoost Lite v${version} · Cloudflare Workers + KV` : "SubBoost Lite · Cloudflare Workers + KV"}
      </footer>

      {navOptions.length > 0 ? (
        <nav
          aria-label="主导航"
          className="fixed inset-x-0 bottom-0 z-40 border-t border-card-border bg-header pb-[env(safe-area-inset-bottom)] sm:hidden"
        >
          <ul role="tablist" aria-orientation="horizontal" className="flex items-stretch">
            {navOptions.map((option) => {
              const active = option.id === activeId;
              return (
                <li key={option.id} role="presentation" className="min-w-0 flex-1">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => selectNav(option.id)}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex min-h-14 w-full flex-col items-center justify-center gap-1 px-1 pb-2 pt-2 text-2xs font-medium transition-colors",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-inset",
                      active ? "text-primary-200" : "text-fg-45 active:text-fg-70"
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "relative flex h-5 w-5 items-center justify-center [&_svg]:h-5 [&_svg]:w-5",
                        active ? "text-primary-300" : undefined
                      )}
                    >
                      {option.icon}
                      {typeof option.badge === "number" ? (
                        <span className="absolute -right-2.5 -top-1.5 min-w-4 rounded-full bg-primary-500/25 px-1 text-center text-2xs leading-4 tabular-nums text-primary-200">
                          {option.badge}
                        </span>
                      ) : null}
                    </span>
                    <span className="w-full truncate text-center">{option.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}

      <ChangelogDialog open={changelogOpen} onOpenChange={setChangelogOpen} currentVersion={version} />
      <UpdateNoticeDialog
        open={updateDialogOpen}
        onOpenChange={setUpdateDialogOpen}
        version={version}
        update={updateNotice ?? null}
        onDismiss={onDismissUpdate}
      />
    </div>
  );
}
