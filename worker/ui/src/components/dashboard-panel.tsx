import * as React from "react";
import {
  Activity,
  ArrowRight,
  Boxes,
  CircleAlert,
  CircleCheck,
  Clock,
  Gauge,
  Link2,
  Pencil,
  RefreshCw,
  Server,
  Sparkles,
  TriangleAlert,
  Waypoints,
} from "lucide-react";
import { Icon } from "@subboost/ui/components/ui/icon";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { ProtocolBadge } from "@subboost/ui/components/ui/protocol-badge";
import { DisclosureChevron } from "@subboost/ui/motion/disclosure-chevron";
import { GrowBar } from "@subboost/ui/motion/grow-bar";
import { LoadingButton } from "@subboost/ui/motion/loading-button";
import { MotionItem, MotionList, MotionReveal } from "@subboost/ui/motion/motion-list";
import { SegmentedControl } from "@subboost/ui/motion/segmented-control";
import { SpotlightCard } from "@subboost/ui/motion/spotlight-card";
import { cn } from "@subboost/ui/lib/utils";
import {
  describeSourceErrorHint,
  formatCount,
  formatDuration,
  formatPercent,
  formatRelativeTime,
} from "../lib/format";
import { orderRefreshEntries } from "../lib/order-entries";
import { buildRefreshBoard, type RefreshEntry } from "../lib/refresh-board";
import type { ConfigSection } from "../lib/routes";
import { describeStatusStaleness } from "../lib/status-staleness";
import { useAnimatedNumber } from "../lib/use-animated-number";
import type {
  AppState,
  DashboardSourceStat,
  DashboardStats,
  PageId,
  ProtocolCount,
  SourceNodesResponse,
} from "../lib/types";
import type { RefreshTarget } from "./status-panel";
import { SourceNodesInline, type SourceNodesLoadState } from "./source-nodes-inline";

export type DashboardNavigateOptions = {
  sourceFilter?: "all" | "remote" | "manual" | "monitor" | "failed";
  editSourceId?: string;
  configSubscriptionId?: string;
  configSection?: ConfigSection;
};

export type DashboardPanelProps = {
  state: AppState;
  stats: DashboardStats | null;
  statsLoading?: boolean;
  refreshing?: boolean;
  refreshingTarget?: RefreshTarget | null;
  /** 从 `#/status` 进入时自动将视图滚动到刷新明细区 */
  focusRefresh?: boolean;
  onRefresh: () => Promise<void>;
  onRefreshSource?: (sourceId: string) => Promise<void>;
  onRefreshSubscription?: (subscriptionId: string) => Promise<void>;
  onNavigate: (page: PageId, options?: DashboardNavigateOptions) => void;
  /** 展开刷新明细中的源行时读取该源的节点列表 */
  onLoadNodes?: (sourceId: string) => Promise<SourceNodesResponse>;
};

function AnimatedCount({ value, className }: { value: number; className?: string }) {
  const [attachNumber, display] = useAnimatedNumber(value);
  return (
    <span ref={attachNumber} className={cn("tabular-nums", className)}>
      {formatCount(display)}
    </span>
  );
}

function StatCard({
  label,
  value,
  hint,
  icon,
  accent,
  onClick,
  className,
}: {
  label: string;
  value: number;
  hint: React.ReactNode;
  icon: React.ReactNode;
  accent: string;
  onClick?: () => void;
  className?: string;
}) {
  const content = (
    <>
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs font-medium text-fg-45">{label}</p>
        <span aria-hidden="true" className={cn("shrink-0", accent)}>
          {icon}
        </span>
      </div>
      <p className="mt-2.5 text-2xl font-semibold leading-none text-fg sm:mt-3 sm:text-3xl">
        <AnimatedCount value={value} />
      </p>
      <p className="mt-1.5 text-2xs text-fg-45 sm:mt-2">{hint}</p>
    </>
  );

  return (
    <SpotlightCard className={cn("p-3.5 sm:p-4", className)} data-testid="dashboard-stat-card">
      {onClick ? (
        <button
          type="button"
          onClick={onClick}
          className="w-full rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          {content}
        </button>
      ) : (
        content
      )}
    </SpotlightCard>
  );
}

function protocolWidth(item: ProtocolCount, total: number): string {
  if (total <= 0) return "0%";
  return `${Math.max(2, Math.round((item.count / total) * 100))}%`;
}

function buildFallbackSourceStats(state: AppState): DashboardSourceStat[] {
  const statusById = new Map((state.status?.sources ?? []).map((item) => [item.sourceId, item]));
  return state.sources.map((source) => {
    const status = statusById.get(source.id);
    return {
      sourceId: source.id,
      name: source.name,
      kind: source.kind,
      enabled: source.enabled,
      refreshEnabled: source.refreshEnabled ?? source.enabled,
      nodeCount: status?.nodeCount ?? 0,
      renamedCount: Object.keys(source.nodeRenames ?? {}).length,
      fetchedAt: null,
      ok: status ? status.ok : null,
      ...(status?.error ? { error: status.error } : {}),
      protocols: [],
    };
  });
}

function mergePendingEntries(
  recorded: RefreshEntry[],
  entities: ReadonlyArray<{ id: string; name: string }>,
  kind: RefreshEntry["kind"]
): RefreshEntry[] {
  const recordedIds = new Set(recorded.map((item) => item.id));
  const extras: RefreshEntry[] = entities
    .filter((entity) => !recordedIds.has(entity.id))
    .map((entity) => ({
      id: entity.id,
      name: entity.name,
      kind,
      ok: true,
      pending: true,
      nodeCount: 0,
    }));
  return orderRefreshEntries(
    [...recorded, ...extras],
    entities.map((entity) => entity.id)
  );
}

function kindLabel(kind: string): string {
  return kind === "remote" ? "远程" : kind === "monitor" ? "监控" : "手动";
}

export function DashboardPanel({
  state,
  stats,
  statsLoading = false,
  refreshing = false,
  refreshingTarget = null,
  focusRefresh = false,
  onRefresh,
  onRefreshSource,
  onRefreshSubscription,
  onNavigate,
  onLoadNodes,
}: DashboardPanelProps) {
  const refreshSectionRef = React.useRef<HTMLDivElement | null>(null);
  const [refreshTab, setRefreshTab] = React.useState<"sources" | "subscriptions">("sources");
  const [expandedSourceId, setExpandedSourceId] = React.useState<string | null>(null);
  const [sourceNodes, setSourceNodes] = React.useState<Record<string, SourceNodesLoadState>>({});

  React.useEffect(() => {
    if (!focusRefresh) return;
    if (typeof refreshSectionRef.current?.scrollIntoView === "function") {
      refreshSectionRef.current.scrollIntoView({ block: "start", behavior: "auto" });
    }
  }, [focusRefresh]);

  const sourceById = React.useMemo(
    () => new Map(state.sources.map((source) => [source.id, source])),
    [state.sources]
  );
  const knownSourceIds = React.useMemo(
    () => new Set(state.sources.map((source) => source.id)),
    [state.sources]
  );
  const knownSubscriptionIds = React.useMemo(
    () => new Set(state.subscriptions.map((sub) => sub.id)),
    [state.subscriptions]
  );

  const sourceStats = React.useMemo(
    () => stats?.sourceStats ?? buildFallbackSourceStats(state),
    [stats, state]
  );
  const sourceStatById = React.useMemo(
    () => new Map(sourceStats.map((item) => [item.sourceId, item])),
    [sourceStats]
  );

  // 刷新记录只保留现存的数据源与订阅，避免已删除项造成「2/1 订阅已生成」或页签计数虚高
  const activeStatus = React.useMemo(() => {
    if (!state.status) return null;
    return {
      ...state.status,
      sources: state.status.sources.filter((item) => knownSourceIds.has(item.sourceId)),
      subscriptions: state.status.subscriptions.filter((item) =>
        knownSubscriptionIds.has(item.subscriptionId)
      ),
    };
  }, [state.status, knownSourceIds, knownSubscriptionIds]);

  const board = React.useMemo(() => {
    const sourceNames = new Map(state.sources.map((source) => [source.id, source.name]));
    const subscriptionNames = new Map(state.subscriptions.map((sub) => [sub.id, sub.name]));
    return buildRefreshBoard(activeStatus, {
      source: (id) => sourceNames.get(id),
      subscription: (id) => subscriptionNames.get(id),
    });
  }, [activeStatus, state.sources, state.subscriptions]);

  const orderedSources = React.useMemo(
    () => mergePendingEntries(board?.sources ?? [], state.sources, "source"),
    [board, state.sources]
  );
  const orderedSubscriptions = React.useMemo(
    () => mergePendingEntries(board?.subscriptions ?? [], state.subscriptions, "subscription"),
    [board, state.subscriptions]
  );

  const staleness = React.useMemo(
    () => describeStatusStaleness(state.status, state.statusStaleAfterMs),
    [state.status, state.statusStaleAfterMs]
  );

  const loadSourceNodes = React.useCallback(
    async (sourceId: string) => {
      if (!onLoadNodes) {
        setSourceNodes((current) => ({
          ...current,
          [sourceId]: { status: "error", message: "当前版本不支持读取节点列表。" },
        }));
        return;
      }
      setSourceNodes((current) => ({ ...current, [sourceId]: { status: "loading" } }));
      try {
        const data = await onLoadNodes(sourceId);
        setSourceNodes((current) => ({ ...current, [sourceId]: { status: "ready", data } }));
      } catch (err) {
        setSourceNodes((current) => ({
          ...current,
          [sourceId]: {
            status: "error",
            message: err instanceof Error ? err.message : "加载节点失败",
          },
        }));
      }
    },
    [onLoadNodes]
  );

  const toggleSourceNodes = (sourceId: string) => {
    if (expandedSourceId === sourceId) {
      setExpandedSourceId(null);
      return;
    }
    setExpandedSourceId(sourceId);
    if (!sourceNodes[sourceId]) void loadSourceNodes(sourceId);
  };

  /** 单源刷新完成后，如该源节点已加载或处于展开态，自动同步重拉节点预览 */
  const handleRefreshSourceAndSync = React.useCallback(
    async (sourceId: string) => {
      if (!onRefreshSource) return;
      await onRefreshSource(sourceId);
      if (expandedSourceId === sourceId || sourceNodes[sourceId]) {
        void loadSourceNodes(sourceId);
      }
    },
    [onRefreshSource, expandedSourceId, sourceNodes, loadSourceNodes]
  );

  const enabledSources = stats?.sources.enabled ?? state.sources.filter((item) => item.enabled).length;
  const totalSources = stats?.sources.total ?? state.sources.length;
  const remoteSources = stats?.sources.remote ?? state.sources.filter((item) => item.kind === "remote").length;
  const manualSources = stats?.sources.manual ?? state.sources.filter((item) => item.kind === "manual").length;
  const monitorSources = state.sources.filter((item) => item.kind === "monitor").length;
  const totalSubscriptions = stats?.subscriptions.total ?? state.subscriptions.length;
  const allSourceSubscriptions =
    stats?.subscriptions.allSources ??
    state.subscriptions.filter((item) => item.sourceMode === "all").length;
  const totalNodes =
    stats?.nodes.total ??
    (activeStatus?.sources.reduce((sum, item) => sum + (item.nodeCount ?? 0), 0) ?? 0);
  const rawTotalNodes =
    stats?.nodes.rawTotal ??
    Math.max(
      totalNodes,
      activeStatus?.sources.reduce((sum, item) => sum + (item.nodeCount ?? 0), 0) ?? totalNodes
    );
  const excludedNodes = stats?.nodes.excluded ?? Math.max(0, rawTotalNodes - totalNodes);
  const infoNodes = stats?.nodes.info ?? 0;
  const proxyNodes = Math.max(0, totalNodes - infoNodes);
  const renamedNodes = stats?.nodes.renamed ?? 0;
  const protocols = stats?.nodes.protocols ?? [];
  const warnings = stats?.warnings ?? [];

  const failedSourceEntries = orderedSources.filter(
    (entry) => !entry.pending && !entry.skipped && !entry.ok && knownSourceIds.has(entry.id)
  );
  const emptyBindingSubscriptions = state.subscriptions.filter(
    (sub) => sub.sourceMode === "explicit" && sub.sourceIds.every((id) => !knownSourceIds.has(id))
  );
  const failedSources = Math.max(stats?.lastRun?.sourceFailed ?? 0, failedSourceEntries.length);

  const lastRunAt = stats?.lastRun?.at ?? state.status?.lastRunAt ?? null;
  const lastRunTrigger = stats?.lastRun?.trigger ?? state.status?.lastTrigger ?? null;
  const lastRunDuration = stats?.lastRun?.durationMs ?? state.status?.durationMs ?? null;
  const lastSuccessAt = state.status?.lastSuccessAt ?? null;
  const anyRefreshing = refreshing || refreshingTarget !== null;

  const issueCount = failedSourceEntries.length + emptyBindingSubscriptions.length;

  const health =
    failedSources > 0 || warnings.some((item) => item.level === "error")
      ? { label: issueCount > 0 ? `有 ${issueCount} 项需处理` : "需要处理", variant: "destructive" as const }
      : emptyBindingSubscriptions.length > 0 || warnings.length > 0 || staleness !== null
        ? { label: "有提醒", variant: "warning" as const }
        : totalSources === 0
          ? { label: "待配置", variant: "outline" as const }
          : { label: "运行正常", variant: "success" as const };

  const sourceOkCount = orderedSources.filter((item) => !item.pending && !item.skipped && item.ok).length;
  const subscriptionOkCount = orderedSubscriptions.filter((item) => !item.pending && item.ok).length;
  const skippedSourceCount = orderedSources.filter((item) => item.skipped).length;
  const pendingObjectCount =
    orderedSources.filter((item) => item.pending).length +
    orderedSubscriptions.filter((item) => item.pending).length;
  const successPercent = board && board.total > 0 ? Math.round((board.okCount / board.total) * 100) : 0;

  const excludedScopeParts = [
    ...(skippedSourceCount > 0 ? [`${skippedSourceCount} 个跳过刷新`] : []),
    ...(pendingObjectCount > 0 ? [`${pendingObjectCount} 个尚未刷新`] : []),
  ];
  const excludedScopeSuffix =
    excludedScopeParts.length > 0 ? `（不含 ${excludedScopeParts.join("、")}）` : "";

  const nodeCountExplain =
    excludedNodes > 0
      ? `抓取 ${formatCount(rawTotalNodes)} 个，过滤 ${formatCount(excludedNodes)} 个后可用 ${formatCount(proxyNodes)} 个代理${infoNodes > 0 ? `（另有 ${formatCount(infoNodes)} 个信息节点）` : ""}`
      : infoNodes > 0
        ? `可用 ${formatCount(proxyNodes)} 个代理节点（另有 ${formatCount(infoNodes)} 个信息/公告节点）`
        : `当前快照可用 ${formatCount(proxyNodes)} 个代理节点`;
  const protocolTotal = protocols.reduce((sum, item) => sum + item.count, 0);
  const refreshHeadline = React.useMemo(() => {
    if (!board) return "最近一次抓取数据源与生成订阅的逐项结果";
    if (board.tone === "ok") {
      const activeSourceCount = orderedSources.filter((item) => !item.pending && !item.skipped).length;
      if (activeSourceCount > 0) {
        const base =
          excludedNodes > 0
            ? `全部成功 · ${activeSourceCount} 个源抓取 ${formatCount(rawTotalNodes)} 个，过滤 ${formatCount(excludedNodes)} 个后可用 ${formatCount(totalNodes)} 个`
            : `全部成功 · ${activeSourceCount} 个源聚合 ${formatCount(totalNodes)} 个节点`;
        return `${base}${excludedScopeSuffix}`;
      }
    }
    return `${board.headline}${excludedScopeSuffix}`;
  }, [board, orderedSources, excludedNodes, rawTotalNodes, totalNodes, excludedScopeSuffix]);

  return (
    <div className="space-y-4 sm:space-y-6">
      <SpotlightCard className="animate-rise p-4 sm:p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={health.variant} className="gap-1">
                {health.variant === "success" ? (
                  <Icon icon={CircleCheck} size="xs" />
                ) : health.variant === "destructive" ? (
                  <Icon icon={CircleAlert} size="xs" />
                ) : (
                  <Icon icon={Sparkles} size="xs" />
                )}
                {health.label}
              </Badge>
              <span className="text-xs text-fg-45">{state.app.name}</span>
            </div>
            <h2 className="text-lg font-semibold text-fg sm:text-2xl">
              {totalSources === 0
                ? "先添加一个数据源开始聚合"
                : failedSources > 0
                  ? `${formatCount(Math.max(0, enabledSources - failedSources))} 个源正常运行，${formatCount(failedSources)} 个源刷新失败`
                  : `${formatCount(enabledSources)} 个源正在供节点`}
            </h2>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-45">
              <span className="inline-flex items-center gap-1">
                <Icon icon={Clock} size="sm" />
                最近刷新 {formatRelativeTime(lastRunAt)}
              </span>
              {lastRunTrigger ? (
                <span>触发方式：{lastRunTrigger === "cron" ? "定时" : "手动"}</span>
              ) : null}
              <span>耗时 {formatDuration(lastRunDuration)}</span>
              <span>自动刷新：每 12 小时</span>
            </p>
          </div>

          <div className="flex flex-col gap-2 sm:items-end">
            {totalSources === 0 ? (
              <Button onClick={() => onNavigate("sources")} className="w-full sm:w-auto">
                添加数据源
                <Icon icon={ArrowRight} />
              </Button>
            ) : (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-ink/10 bg-ink/5 px-3 py-2 text-xs text-fg-60">
                <span className="tabular-nums">
                  上次成功 {lastSuccessAt ? formatRelativeTime(lastSuccessAt) : formatRelativeTime(lastRunAt)}
                </span>
                <span aria-hidden="true" className="text-fg-35">·</span>
                <span className="tabular-nums">{sourceOkCount}/{totalSources} 源成功</span>
                <span aria-hidden="true" className="text-fg-35">·</span>
                <span className="tabular-nums">{subscriptionOkCount}/{totalSubscriptions} 订阅已生成</span>
              </div>
            )}
          </div>
        </div>
      </SpotlightCard>

      {staleness ? (
        <InlineNote tone={staleness.tone} alert>
          {staleness.message}
        </InlineNote>
      ) : null}

      {/* 可直接操作的异常告警区：点击单源重试或直达编辑修复 */}
      {failedSourceEntries.length > 0 || emptyBindingSubscriptions.length > 0 ? (
        <div className="space-y-2">
          {failedSourceEntries.map((entry) => {
            const isTargetRefreshing =
              refreshingTarget?.kind === "source" && refreshingTarget.id === entry.id;
            return (
              <div
                key={`alert-source-${entry.id}`}
                className="flex flex-col gap-3 rounded-xl border border-danger-note-border bg-danger-note-bg px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-start gap-2.5 text-danger-note-fg">
                  <Icon icon={CircleAlert} size="md" className="mt-0.5 shrink-0" />
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-sm font-medium text-fg">
                      {`「${entry.name}」刷新失败`}
                    </p>
                    <p className="break-words text-xs text-danger-note-fg">
                      {entry.error || "抓取上游失败"}
                    </p>
                    <p className="text-2xs text-fg-60">
                      {describeSourceErrorHint(entry.error)}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2 self-end sm:self-auto">
                  {onRefreshSource ? (
                    <LoadingButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      loading={isTargetRefreshing}
                      disabled={anyRefreshing}
                      loadingLabel="重试中…"
                      onClick={() => void onRefreshSource(entry.id)}
                    >
                      <Icon icon={RefreshCw} />
                      单源重试
                    </LoadingButton>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => onNavigate("sources", { editSourceId: entry.id, sourceFilter: "failed" })}
                  >
                    前往修复
                    <Icon icon={ArrowRight} />
                  </Button>
                </div>
              </div>
            );
          })}

          {emptyBindingSubscriptions.map((sub) => (
            <div
              key={`alert-sub-${sub.id}`}
              className="flex flex-col gap-3 rounded-xl border border-warning-note-border bg-warning-note-bg px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 items-start gap-2.5 text-warning-note-fg">
                <Icon icon={TriangleAlert} size="md" className="mt-0.5 shrink-0" />
                <div className="min-w-0 space-y-0.5">
                  <p className="text-sm font-medium text-fg">{`订阅「${sub.name}」未绑定任何有效源`}</p>
                  <p className="text-xs text-warning-note-fg">
                    当前仅输出空订阅提示节点，请重新勾选数据源。
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="shrink-0 self-end sm:self-auto"
                onClick={() =>
                  onNavigate("config", { configSubscriptionId: sub.id, configSection: "sources" })
                }
              >
                前往绑定源
                <Icon icon={ArrowRight} />
              </Button>
            </div>
          ))}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard
          className="animate-rise stagger-1"
          label="数据源"
          value={totalSources}
          icon={<Icon icon={Server} size="md" />}
          accent="text-fg-45"
          hint={`${enabledSources} 启用 · ${remoteSources} 远程 / ${manualSources} 手动${monitorSources > 0 ? ` / ${monitorSources} 监控` : ""}`}
          onClick={() => onNavigate("sources")}
        />
        <StatCard
          className="animate-rise stagger-2"
          label="订阅"
          value={totalSubscriptions}
          icon={<Icon icon={Link2} size="md" />}
          accent="text-fg-45"
          hint={`${allSourceSubscriptions} 条使用全部启用源`}
          onClick={() => onNavigate("subscriptions")}
        />
        <StatCard
          className="animate-rise stagger-3"
          label="可用节点"
          value={proxyNodes}
          icon={<Icon icon={Boxes} size="md" />}
          accent="text-fg-45"
          hint={(() => {
            const parts: string[] = [];
            if (infoNodes > 0) {
              parts.push(`另有 ${formatCount(infoNodes)} 个信息/公告节点`);
            }
            if (excludedNodes > 0) {
              parts.push(`已过滤 ${formatCount(excludedNodes)} 个`);
            }
            if (renamedNodes > 0) {
              parts.push(`改名 ${formatCount(renamedNodes)}`);
            }
            return parts.length > 0 ? parts.join(" · ") : "来自启用源的真实代理节点";
          })()}
          onClick={() => onNavigate("sources")}
        />
        <StatCard
          className="animate-rise stagger-4"
          label="刷新异常"
          value={failedSources}
          icon={<Icon icon={Gauge} size="md" />}
          accent={failedSources > 0 ? "text-danger-note-fg" : "text-fg-45"}
          hint={failedSources > 0 ? "点击定位异常数据源" : "上次刷新全部成功"}
          onClick={() =>
            failedSources > 0
              ? onNavigate("sources", { sourceFilter: "failed" })
              : refreshSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
          }
        />
      </div>

      <div ref={refreshSectionRef} className="grid gap-4 sm:gap-6 lg:grid-cols-12 lg:items-start">
        {/* 左侧（7 列）：整合原刷新状态页 + 源健康展开 */}
        <SpotlightCard className="animate-rise p-4 sm:p-6 lg:col-span-7">
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2 text-base">
                <Icon icon={Activity} size="md" className="text-fg-60" />
                最近刷新明细
              </CardTitle>
              <p className="text-xs text-fg-45">{refreshHeadline}</p>
            </div>
            <SegmentedControl
              label="刷新明细分类"
              layoutGroupId="dashboard-refresh-tab"
              options={[
                { id: "sources", label: `数据源 (${orderedSources.length})` },
                { id: "subscriptions", label: `订阅 (${orderedSubscriptions.length})` },
              ]}
              activeId={refreshTab}
              onSelect={(id) => setRefreshTab(id === "subscriptions" ? "subscriptions" : "sources")}
              className="self-start sm:self-auto"
              optionClassName="px-2.5 py-1 text-xs"
            />
          </CardHeader>

          <CardContent className="space-y-4">
            {board ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-fg-60 tabular-nums">{nodeCountExplain}</span>
                  <span
                    className={cn(
                      "font-medium tabular-nums",
                      board.tone === "error"
                        ? "text-danger-note-fg"
                        : board.tone === "warn"
                          ? "text-warning-note-fg"
                          : "text-success-note-fg"
                    )}
                  >
                    {successPercent}% 成功
                  </span>
                </div>
                <GrowBar
                  percent={successPercent}
                  count={proxyNodes}
                  fillClassName={
                    board.tone === "error"
                      ? "bg-bar-error"
                      : board.tone === "warn"
                        ? "bg-gradient-to-r from-bar-warn to-bar-warn-accent"
                        : "bg-gradient-to-r from-bar-ok to-bar-ok-accent"
                  }
                />
              </div>
            ) : (
              <EmptyState
                action={
                  <LoadingButton
                    type="button"
                    size="sm"
                    loading={refreshing}
                    disabled={anyRefreshing}
                    loadingLabel="刷新中…"
                    onClick={() => void onRefresh()}
                  >
                    <Icon icon={RefreshCw} />
                    立即刷新
                  </LoadingButton>
                }
              >
                还没有刷新记录，点击刷新抓取上游节点。
              </EmptyState>
            )}

            {refreshTab === "sources" ? (
              orderedSources.length === 0 ? (
                <EmptyState>还没有数据源。</EmptyState>
              ) : (
                <ul className="space-y-2">
                  {orderedSources.map((entry) => {
                    const source = sourceById.get(entry.id);
                    const stat = sourceStatById.get(entry.id);
                    const effectiveNodeCount =
                      stats && stat ? stat.nodeCount : entry.nodeCount;
                    const excludedForSource =
                      stats && stat
                        ? (stat.excludedCount ?? Math.max(0, entry.nodeCount - stat.nodeCount))
                        : 0;
                    const infoForSource = stats && stat ? (stat.infoNodeCount ?? 0) : 0;
                    const canRefresh = Boolean(onRefreshSource) && knownSourceIds.has(entry.id);
                    const isEntryRefreshing =
                      refreshingTarget?.kind === "source" && refreshingTarget.id === entry.id;
                    const expanded = expandedSourceId === entry.id;
                    const panelId = `dashboard-source-nodes-${entry.id}`;

                    return (
                      <li
                        key={`source-${entry.id}`}
                        className={cn(
                          "rounded-xl border transition-[border-color,background-color] duration-200",
                          !entry.pending && !entry.skipped && !entry.ok
                            ? "border-danger-note-border bg-danger-note-bg"
                            : expanded
                              ? "border-primary-500/40 bg-primary-500/10"
                              : "border-ink/10 bg-ink/[0.03] hover:border-ink/20"
                        )}
                      >
                        <div className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-2.5">
                          <button
                            type="button"
                            onClick={() => source && toggleSourceNodes(entry.id)}
                            disabled={!source}
                            aria-expanded={source ? expanded : undefined}
                            aria-controls={source && expanded ? panelId : undefined}
                            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                          >
                            <span
                              aria-hidden="true"
                              className={cn(
                                "h-2 w-2 shrink-0 rounded-full",
                                entry.pending || entry.skipped
                                  ? "bg-fg-35"
                                  : entry.ok
                                    ? "bg-success-note-fg"
                                    : "animate-badge-pulse bg-danger-note-fg"
                              )}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                <span className="truncate text-sm font-medium text-fg-80">
                                  {entry.name}
                                </span>
                                {source ? (
                                  <span className="text-2xs text-fg-45">
                                    {kindLabel(source.kind)}
                                  </span>
                                ) : null}
                                {stat && stat.renamedCount > 0 ? (
                                  <span className="text-2xs text-fg-45">
                                    · 改名 {stat.renamedCount}
                                  </span>
                                ) : null}
                              </span>
                            </span>
                            {source ? (
                              <DisclosureChevron
                                open={expanded}
                                size="sm"
                                className={cn("shrink-0 text-fg-45", expanded && "text-primary-200")}
                              />
                            ) : null}
                          </button>

                          <div className="flex shrink-0 items-center justify-end gap-1.5">
                            {entry.pending ? (
                              <span className="text-xs text-fg-45">尚未刷新</span>
                            ) : entry.skipped ? (
                              <span className="text-xs text-fg-45">跳过</span>
                            ) : entry.ok ? (
                              <span className="text-xs tabular-nums text-fg-45">
                                {(() => {
                                  const sourceProxyCount = Math.max(0, effectiveNodeCount - infoForSource);
                                  if (infoForSource > 0) {
                                    const suffix =
                                      excludedForSource > 0
                                        ? ` · 过滤 ${formatCount(excludedForSource)}`
                                        : "";
                                    return `${formatCount(sourceProxyCount)} 代理 · ${formatCount(infoForSource)} 信息${suffix}`;
                                  }
                                  return excludedForSource > 0
                                    ? `${formatCount(effectiveNodeCount)} 节点（过滤 ${formatCount(excludedForSource)}）`
                                    : `${formatCount(effectiveNodeCount)} 节点`;
                                })()}
                              </span>
                            ) : (
                              <Badge variant="destructive">刷新失败</Badge>
                            )}
                            {canRefresh && onRefreshSource ? (
                              <IconButton
                                label={`刷新源 ${entry.name}`}
                                variant="ghost"
                                disabled={anyRefreshing}
                                aria-busy={isEntryRefreshing || undefined}
                                onClick={() => void handleRefreshSourceAndSync(entry.id)}
                                className="h-8 w-8"
                              >
                                <Icon
                                  icon={RefreshCw}
                                  className={cn(isEntryRefreshing && "animate-spin")}
                                />
                              </IconButton>
                            ) : null}
                            {source ? (
                              <IconButton
                                label={`编辑源 ${entry.name}`}
                                variant="ghost"
                                onClick={() => onNavigate("sources", { editSourceId: entry.id })}
                                className="h-8 w-8"
                              >
                                <Icon icon={Pencil} />
                              </IconButton>
                            ) : null}
                          </div>
                        </div>

                        {entry.error ? (
                          <p className="break-words px-3 pb-2.5 text-2xs leading-relaxed text-danger-note-fg">
                            {entry.error}
                          </p>
                        ) : null}

                        {source ? (
                          <MotionReveal open={expanded} id={panelId}>
                            <div className="border-t border-ink/10 p-3">
                              <SourceNodesInline
                                state={sourceNodes[entry.id] ?? { status: "loading" }}
                                showReload={false}
                                onRetry={() => void loadSourceNodes(entry.id)}
                                onOpenSourceManager={() =>
                                  onNavigate("sources", { editSourceId: entry.id })
                                }
                                emptyHint={
                                  !entry.pending && !entry.skipped && !entry.ok
                                    ? `最近一次刷新失败（${entry.error || "抓取异常"}），未能写入节点快照。${describeSourceErrorHint(entry.error)} 请先点击右上角编辑图标检查链接配置后再重试。`
                                    : source.kind === "manual"
                                      ? "该源还没有可解析的节点文本。"
                                      : "还没有节点快照，先刷新一次即可看到节点。"
                                }
                              />
                            </div>
                          </MotionReveal>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )
            ) : orderedSubscriptions.length === 0 ? (
              <EmptyState>还没有订阅。</EmptyState>
            ) : (
              <ul className="space-y-2">
                {orderedSubscriptions.map((entry) => {
                  const alive = knownSubscriptionIds.has(entry.id);
                  const canRefresh = Boolean(onRefreshSubscription) && alive;
                  const isEntryRefreshing =
                    refreshingTarget?.kind === "subscription" && refreshingTarget.id === entry.id;

                  return (
                    <li
                      key={`sub-${entry.id}`}
                      className={cn(
                        "rounded-xl border px-3 py-2.5 transition-[border-color,background-color] duration-200",
                        !entry.pending && !entry.ok
                          ? "border-danger-note-border bg-danger-note-bg"
                          : "border-ink/10 bg-ink/[0.03] hover:border-ink/20"
                      )}
                    >
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-2.5">
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <span
                            aria-hidden="true"
                            className={cn(
                              "h-2 w-2 shrink-0 rounded-full",
                              entry.pending
                                ? "bg-fg-35"
                                : entry.ok
                                  ? "bg-success-note-fg"
                                  : "bg-danger-note-fg"
                            )}
                          />
                          <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg-80">
                            {entry.name}
                          </span>
                        </div>

                        <div className="flex shrink-0 items-center justify-end gap-1.5">
                          {entry.pending ? (
                            <span className="text-xs text-fg-45">尚未刷新</span>
                          ) : entry.ok ? (
                            <span className="text-xs tabular-nums text-fg-45">
                              {staleness
                                ? `历史写入 ${entry.nodeCount} 节点（${formatRelativeTime(lastSuccessAt ?? lastRunAt)}缓存${entry.filteredCount && entry.filteredCount > 0 ? ` · 过滤 ${entry.filteredCount}` : ""}）`
                                : entry.filteredCount && entry.filteredCount > 0
                                  ? `已写入 ${entry.nodeCount} 节点（过滤 ${entry.filteredCount}）`
                                  : `已写入 ${entry.nodeCount} 节点（缓存）`}
                            </span>
                          ) : (
                            <Badge variant="destructive">生成失败</Badge>
                          )}
                          {canRefresh && onRefreshSubscription ? (
                            <IconButton
                              label={`刷新订阅 ${entry.name}`}
                              variant="ghost"
                              disabled={anyRefreshing}
                              aria-busy={isEntryRefreshing || undefined}
                              onClick={() => void onRefreshSubscription(entry.id)}
                              className="h-8 w-8"
                            >
                              <Icon
                                icon={RefreshCw}
                                className={cn(isEntryRefreshing && "animate-spin")}
                              />
                            </IconButton>
                          ) : null}
                          {alive ? (
                            <IconButton
                              label={`打开订阅 ${entry.name} 工作台`}
                              variant="ghost"
                              onClick={() =>
                                onNavigate("config", { configSubscriptionId: entry.id })
                              }
                              className="h-8 w-8"
                            >
                              <Icon icon={ArrowRight} />
                            </IconButton>
                          ) : null}
                        </div>
                      </div>
                      {entry.error ? (
                        <p className="mt-1.5 break-words text-2xs leading-relaxed text-danger-note-fg">
                          {entry.error}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </SpotlightCard>

        {/* 右侧（5 列）：协议分布 */}
        <SpotlightCard className="animate-rise p-4 sm:p-6 lg:col-span-5">
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2 text-base">
                <Icon icon={Waypoints} size="md" className="text-fg-60" />
                协议分布
              </CardTitle>
              <p className="text-xs text-fg-45">
                {infoNodes > 0
                  ? `仅统计真实代理节点（不含 ${formatCount(infoNodes)} 个信息/公告节点）`
                  : "按启用源过滤后的真实代理节点统计"}
              </p>
            </div>
            <span className="text-xs tabular-nums text-fg-45">{protocols.length} 种</span>
          </CardHeader>
          <CardContent>
            {statsLoading && protocols.length === 0 ? (
              <div className="space-y-3">
                {[0, 1, 2, 3].map((index) => (
                  <div key={index} className="skeleton h-8 w-full animate-shimmer" aria-hidden="true" />
                ))}
              </div>
            ) : protocols.length === 0 ? (
              <EmptyState>还没有节点数据，刷新一次或等待定时任务抓取。</EmptyState>
            ) : protocols.length === 1 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-ink/10 bg-ink/[0.03] px-3.5 py-3">
                <div className="flex items-center gap-2.5">
                  <ProtocolBadge type={protocols[0]!.type} />
                  <span className="text-sm font-medium tabular-nums text-fg">
                    {formatCount(protocols[0]!.count)} 个代理节点
                  </span>
                </div>
                <span className="text-xs tabular-nums text-fg-45">占比 100%</span>
              </div>
            ) : (
              <MotionList as="ul" className="space-y-3" animateOnMount>
                {protocols.map((item) => (
                  <MotionItem key={item.type} itemKey={item.type} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="flex items-center gap-2">
                        <ProtocolBadge type={item.type} />
                        <span className="text-fg-60 tabular-nums">{formatCount(item.count)} 个节点</span>
                      </span>
                      <span className="tabular-nums text-fg-45">
                        {formatPercent(item.count, protocolTotal || proxyNodes)}
                      </span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-ink/10">
                      <div
                        className="bar-fill animate-bar-grow h-full rounded-full bg-gradient-to-r from-primary-500 to-indigo-400"
                        style={{ width: protocolWidth(item, protocolTotal || proxyNodes) }}
                      />
                    </div>
                  </MotionItem>
                ))}
              </MotionList>
            )}
          </CardContent>
        </SpotlightCard>
      </div>

      {/* 其余非源失败类的提醒（如有） */}
      {warnings.length > 0 && failedSourceEntries.length === 0 ? (
        <SpotlightCard
          className="animate-rise border-warning-note-border/70 p-4 hover:border-warning-note-border sm:p-6"
          glowColor="var(--glow-warning)"
        >
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <CardTitle className="flex items-center gap-2 text-base">
              <Icon icon={TriangleAlert} size="md" className="text-warning-note-fg" />
              提醒
            </CardTitle>
            <Badge variant="warning">{warnings.length}</Badge>
          </CardHeader>
          <CardContent>
            <MotionList as="ul" className="space-y-2" animateOnMount>
              {warnings.map((item, index) => (
                <MotionItem
                  key={`${item.level}-${index}`}
                  itemKey={`${item.level}-${index}`}
                  className={cn(
                    "flex items-start gap-2 rounded-xl border px-3 py-2 text-xs",
                    item.level === "error"
                      ? "border-danger-note-border bg-danger-note-bg text-danger-note-fg"
                      : "border-warning-note-border bg-warning-note-bg text-warning-note-fg"
                  )}
                >
                  <Icon icon={CircleAlert} size="sm" className="mt-0.5 shrink-0" />
                  <span className="break-words">{item.message}</span>
                </MotionItem>
              ))}
            </MotionList>
          </CardContent>
        </SpotlightCard>
      ) : null}
    </div>
  );
}
