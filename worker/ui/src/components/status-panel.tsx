import * as React from "react";
import { CircleAlert, CircleCheck, Clock, RefreshCw, TriangleAlert } from "lucide-react";
import { Icon } from "@subboost/ui/components/ui/icon";
import { Badge } from "@subboost/ui/components/ui/badge";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { LoadingButton } from "@subboost/ui/motion/loading-button";
import { GrowBar } from "@subboost/ui/motion/grow-bar";
import { cn } from "@subboost/ui/lib/utils";
import { useToast } from "@subboost/ui/components/ui/toaster";
import { SortableHandle, SortableItem, SortableList } from "@subboost/ui/components/ui/sortable-list";
import { isRefreshInProgressError } from "../lib/api-client";
import { mergeReorder, orderRefreshEntries } from "../lib/order-entries";
import { formatDateTime, formatDuration, formatRelativeTime } from "../lib/format";
import { buildRefreshBoard, type RefreshEntry, type RefreshTone } from "../lib/refresh-board";
import { describeStatusStaleness } from "../lib/status-staleness";
import type { AppState } from "../lib/types";

export type RefreshTarget = {
  kind: "source" | "subscription";
  id: string;
};

export type StatusPanelProps = {
  state: AppState;
  onRefresh: () => Promise<void>;
  refreshing: boolean;
  onRefreshSource?: (sourceId: string) => Promise<void>;
  onRefreshSubscription?: (subscriptionId: string) => Promise<void>;
  refreshingTarget?: RefreshTarget | null;
  onReorderSources?: (ids: string[]) => Promise<void>;
  onReorderSubscriptions?: (ids: string[]) => Promise<void>;
};

/** 结论条的外观：颜色全部来自主题令牌，明暗两套都成立 */
const TONE_STYLE: Record<RefreshTone, { box: string; icon: React.ReactNode }> = {
  ok: {
    box: "border-success-note-border bg-success-note-bg",
    icon: <Icon icon={CircleCheck} size="lg" className="text-success-note-fg" />,
  },
  warn: {
    box: "border-warning-note-border bg-warning-note-bg",
    icon: <Icon icon={TriangleAlert} size="lg" className="text-warning-note-fg" />,
  },
  error: {
    box: "border-danger-note-border bg-danger-note-bg",
    icon: <Icon icon={CircleAlert} size="lg" className="text-danger-note-fg" />,
  },
  idle: {
    box: "border-ink/10 bg-ink/5",
    icon: <Icon icon={Clock} size="lg" className="text-fg-45" />,
  },
};

/** 顶部 KPI 小格 */
function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-card-border bg-surface px-3 py-2.5">
      <p className="text-2xs text-fg-45">{label}</p>
      <p className="mt-1 truncate text-base font-semibold leading-none tabular-nums text-fg sm:text-lg">{value}</p>
      {hint ? <p className="mt-1 truncate text-2xs tabular-nums text-fg-45">{hint}</p> : null}
    </div>
  );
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

/**
 * 一条结果：状态点 + 名称 + 结果文字 + 单项刷新按钮。
 *
 * 源行讲「抓到多少」，订阅行讲「写入多少、多少没写进去」，两者都不是占比，
 * 所以行内不再放任何条形；整体成功/失败的结论由顶部汇总条表达。
 */
function EntryRow({
  entry,
  disabled = false,
  canRefresh = false,
  entryRefreshing = false,
  refreshDisabled = false,
  onRefreshEntry,
}: {
  entry: RefreshEntry;
  disabled?: boolean;
  canRefresh?: boolean;
  entryRefreshing?: boolean;
  refreshDisabled?: boolean;
  onRefreshEntry?: () => void;
}) {
  return (
    <SortableItem id={entry.id} label={entry.name} disabled={disabled}>
      <div
        className={cn(
          "group rounded-xl border py-2.5 pl-9 pr-3 transition-[border-color,background-color] duration-200",
          entry.pending || entry.skipped
            ? "border-ink/10 bg-ink/[0.02]"
            : entry.ok
              ? "border-ink/10 bg-ink/[0.03]"
              : "border-danger-note-border bg-danger-note-bg"
        )}
      >
        <SortableHandle />
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span
              aria-hidden="true"
              className={cn(
                "h-1.5 w-1.5 shrink-0 rounded-full",
                entry.pending || entry.skipped
                  ? "bg-fg-35"
                  : entry.ok
                    ? "bg-success-note-fg"
                    : "bg-danger-note-fg"
              )}
            />
            <span className="sr-only">
              {entry.pending ? "尚未刷新" : entry.skipped ? "跳过" : entry.ok ? "成功" : "失败"}
            </span>
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-sm",
                entry.pending || entry.skipped ? "text-fg-45" : "text-fg-80"
              )}
            >
              {entry.name}
            </span>
          </div>
          <div className="flex shrink-0 items-center justify-end gap-2">
            {entry.pending ? (
              <Badge variant="secondary" className="shrink-0">
                尚未刷新
              </Badge>
            ) : entry.skipped ? (
              <Badge variant="secondary" className="shrink-0">
                跳过
              </Badge>
            ) : entry.kind === "subscription" ? (
              <span className="shrink-0 text-xs tabular-nums text-fg-45">
                {entry.ok
                  ? entry.filteredCount !== undefined && entry.filteredCount > 0
                    ? `已写入 ${entry.nodeCount} 个节点，${entry.filteredCount} 个已过滤`
                    : `已写入 ${entry.nodeCount} 个节点`
                  : "生成失败"}
              </span>
            ) : (
              <span className="shrink-0 text-xs tabular-nums text-fg-45">
                {entry.ok ? `已获取到 ${entry.nodeCount} 个节点` : "刷新失败"}
              </span>
            )}
            {canRefresh && onRefreshEntry ? (
              <IconButton
                label={entry.kind === "source" ? `刷新源 ${entry.name}` : `刷新订阅 ${entry.name}`}
                variant="ghost"
                onClick={onRefreshEntry}
                disabled={refreshDisabled}
                aria-busy={entryRefreshing || undefined}
                className="h-8 w-8 shrink-0"
              >
                <Icon icon={RefreshCw} className={cn(entryRefreshing && "animate-spin")} />
              </IconButton>
            ) : null}
          </div>
        </div>

        {entry.error ? (
          <p className="mt-2 break-words text-2xs leading-relaxed text-danger-note-fg">{entry.error}</p>
        ) : null}
      </div>
    </SortableItem>
  );
}

function EntryGroup({
  title,
  entries,
  knownIds,
  refreshingTargetId,
  refreshDisabled,
  onRefreshEntry,
  onReorder,
}: {
  title: string;
  entries: RefreshEntry[];
  knownIds: Set<string>;
  refreshingTargetId?: string | null;
  refreshDisabled: boolean;
  onRefreshEntry?: (id: string) => void;
  onReorder?: (ids: string[]) => Promise<void>;
}) {
  const { toast } = useToast();
  const [saving, setSaving] = React.useState(false);
  const [orderedIds, setOrderedIds] = React.useState<string[] | null>(null);
  const entryIds = entries.map((entry) => entry.id);
  const entryById = React.useMemo(
    () => new Map(entries.map((entry) => [entry.id, entry])),
    [entries]
  );
  const visibleIds = orderedIds && orderedIds.length === entryIds.length && orderedIds.every((id) => entryIds.includes(id))
    ? orderedIds : entryIds;
  const visibleEntries = visibleIds.map((id) => entryById.get(id)!);
  const reorder = async (ids: string[]) => {
    if (!onReorder || saving) return;
    setOrderedIds(ids);
    setSaving(true);
    try {
      await onReorder(ids);
    } catch (err) {
      setOrderedIds(null);
      toast({ variant: "destructive", title: "排序保存失败", description: err instanceof Error ? err.message : "请重试" });
    } finally {
      setSaving(false);
    }
  };
  if (entries.length === 0) return null;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-fg-60">{title}</p>
        <span className="text-2xs tabular-nums text-fg-45">{entries.length} 项</span>
      </div>
      <SortableList ids={visibleIds} onReorder={(ids) => void reorder(ids).catch(() => {})} labelOf={(id) => entryById.get(id)?.name ?? id} disabled={saving || !onReorder} className="space-y-2">
        {visibleEntries.map((entry) => {
          const canRefresh = Boolean(onRefreshEntry) && knownIds.has(entry.id);
          return (
            <EntryRow
              key={`${entry.kind}-${entry.id}`}
              entry={entry}
              disabled={saving || !onReorder || !entryById.has(entry.id)}
              canRefresh={canRefresh}
              entryRefreshing={refreshingTargetId === entry.id}
              refreshDisabled={refreshDisabled}
              onRefreshEntry={canRefresh && onRefreshEntry ? () => onRefreshEntry(entry.id) : undefined}
            />
          );
        })}
      </SortableList>
    </div>
  );
}


export function StatusPanel({
  state,
  onRefresh,
  refreshing,
  onRefreshSource,
  onRefreshSubscription,
  refreshingTarget,
  onReorderSources,
  onReorderSubscriptions,
}: StatusPanelProps) {
  const { toast } = useToast();
  const [localTarget, setLocalTarget] = React.useState<RefreshTarget | null>(null);
  const activeTarget = refreshingTarget ?? localTarget;
  const anyRefreshing = refreshing || activeTarget !== null;
  const status = state.status;
  const staleness = React.useMemo(
    () => describeStatusStaleness(status, state.statusStaleAfterMs),
    [status, state.statusStaleAfterMs]
  );

  const knownSourceIds = React.useMemo(
    () => new Set(state.sources.map((source) => source.id)),
    [state.sources]
  );
  const knownSubscriptionIds = React.useMemo(
    () => new Set(state.subscriptions.map((sub) => sub.id)),
    [state.subscriptions]
  );

  const board = React.useMemo(() => {
    const sourceNames = new Map(state.sources.map((source) => [source.id, source.name]));
    const subscriptionNames = new Map(state.subscriptions.map((sub) => [sub.id, sub.name]));
    return buildRefreshBoard(status, {
      source: (id) => sourceNames.get(id),
      subscription: (id) => subscriptionNames.get(id),
    });
  }, [status, state.sources, state.subscriptions]);
  const orderedSources = React.useMemo(
    () => mergePendingEntries(board?.sources ?? [], state.sources, "source"),
    [board, state.sources]
  );
  const orderedSubscriptions = React.useMemo(
    () => mergePendingEntries(board?.subscriptions ?? [], state.subscriptions, "subscription"),
    [board, state.subscriptions]
  );
  // 「节点总数」的副行按对象类型分开数：源讲抓取结果，订阅讲重新生成结果，不再混成一个总数
  const sourceOkCount = orderedSources.filter((item) => !item.pending && !item.skipped && item.ok).length;
  const sourceFailedCount = orderedSources.filter((item) => !item.pending && !item.skipped && !item.ok).length;
  const sourceSkippedCount = orderedSources.filter((item) => item.skipped).length;
  const subscriptionOkCount = orderedSubscriptions.filter((item) => !item.pending && item.ok).length;
  const subscriptionTotal = orderedSubscriptions.filter((item) => !item.pending).length;
  const nodeTotalHint = [
    `${sourceOkCount} 个源成功`,
    ...(sourceFailedCount > 0 ? [`${sourceFailedCount} 个源失败`] : []),
    ...(sourceSkippedCount > 0 ? [`${sourceSkippedCount} 个源跳过`] : []),
    subscriptionOkCount === subscriptionTotal
      ? `${subscriptionTotal} 个订阅已生成`
      : `${subscriptionOkCount}/${subscriptionTotal} 个订阅已生成`,
  ].join(" · ");
  const handleRefresh = async () => {
    try {
      await onRefresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : "刷新失败";
      const refreshLocked = isRefreshInProgressError(err);
      toast({
        variant: refreshLocked ? "warning" : "destructive",
        title: refreshLocked ? "刷新进行中" : "刷新失败",
        description: message,
      });
    }
  };

  const handleRefreshEntry = async (kind: RefreshTarget["kind"], id: string) => {
    const handler = kind === "source" ? onRefreshSource : onRefreshSubscription;
    if (!handler || anyRefreshing) return;
    setLocalTarget({ kind, id });
    try {
      await handler(id);
    } catch (err) {
      const message = err instanceof Error ? err.message : "刷新失败";
      const refreshLocked = isRefreshInProgressError(err);
      toast({
        variant: refreshLocked ? "warning" : "destructive",
        title: refreshLocked ? "刷新进行中" : "刷新失败",
        description: message,
      });
    } finally {
      setLocalTarget(null);
    }
  };

  const sourceGroup = (
    <EntryGroup
      title="源"
      entries={orderedSources}
      knownIds={knownSourceIds}
      refreshingTargetId={activeTarget?.kind === "source" ? activeTarget.id : null}
      refreshDisabled={anyRefreshing}
      onRefreshEntry={onRefreshSource ? (id) => void handleRefreshEntry("source", id) : undefined}
      onReorder={onReorderSources ? (ids) => onReorderSources(mergeReorder(ids, state.sources.map((source) => source.id))) : undefined}
    />
  );

  const subscriptionGroup = (
    <EntryGroup
      title="订阅"
      entries={orderedSubscriptions}
      knownIds={knownSubscriptionIds}
      refreshingTargetId={activeTarget?.kind === "subscription" ? activeTarget.id : null}
      refreshDisabled={anyRefreshing}
      onRefreshEntry={onRefreshSubscription ? (id) => void handleRefreshEntry("subscription", id) : undefined}
      onReorder={onReorderSubscriptions ? (ids) => onReorderSubscriptions(mergeReorder(ids, state.subscriptions.map((sub) => sub.id))) : undefined}
    />
  );

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="space-y-1">
          <CardTitle>刷新状态</CardTitle>
          <p className="text-xs text-fg-45">最近一次刷新各环节的结果与节点占比。</p>
        </div>
        <LoadingButton
          onClick={handleRefresh}
          loading={refreshing}
          disabled={anyRefreshing}
          loadingLabel="刷新中…"
          className="w-full shrink-0 sm:w-auto"
        >
          <Icon icon={RefreshCw} />
          全部刷新
        </LoadingButton>
      </CardHeader>
      <CardContent className="space-y-4">
        {board === null ? (
          <>
            <EmptyState>还没有刷新记录，点击「全部刷新」抓取上游节点。</EmptyState>
            {sourceGroup}
            {subscriptionGroup}
          </>
        ) : (
          <>
            {staleness ? (
              <InlineNote tone={staleness.tone} alert>
                {staleness.message}
              </InlineNote>
            ) : null}
            {/*
              汇总条：结论文字 + 一条按"成功占比"增长的进度条。
              条的百分比 = 成功对象占全部对象的比例，全部成功时满格。
            */}
            <div className={cn("rounded-xl border px-4 py-3", TONE_STYLE[board.tone].box)}>
              <div className="flex items-start gap-3">
                <span className="mt-0.5 shrink-0">{TONE_STYLE[board.tone].icon}</span>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-sm font-medium text-fg">{board.headline}</p>
                  <p className="break-words text-xs text-fg-60">{board.detail}</p>
                </div>
              </div>
              <GrowBar
                className="mt-3"
                percent={board.total !== 0 ? Math.round((board.okCount / board.total) * 100) : 0}
                count={board.totalNodes}
                fillClassName={
                  board.tone === "error"
                    ? "bg-bar-error"
                    : board.tone === "warn"
                      ? "bg-gradient-to-r from-bar-warn to-bar-warn-accent"
                      : "bg-gradient-to-r from-bar-ok to-bar-ok-accent"
                }
              />
            </div>

            {/* 窄屏两列、桌面五列：上次成功单独一格，陈旧与否不用点开详情才看得到 */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              <Metric
                label="最近刷新"
                value={formatRelativeTime(status?.lastRunAt)}
                hint={formatDateTime(status?.lastRunAt)}
              />
              <Metric
                label="上次成功"
                value={formatRelativeTime(status?.lastSuccessAt)}
                hint={status?.lastSuccessAt ? formatDateTime(status.lastSuccessAt) : "暂无记录"}
              />
              <Metric
                label="触发方式"
                value={status?.lastTrigger === "cron" ? "定时" : "手动"}
                hint="自动刷新每 12 小时"
              />
              <Metric label="耗时" value={formatDuration(status?.durationMs)} hint="本轮抓取与生成" />
              <Metric
                label="节点总数"
                value={String(board.totalNodes)}
                hint={nodeTotalHint}
              />
            </div>
            {/* 刷新记录里可能留着已删除对象：提交前用 mergeReorder 剔除并把现存 id 补全 */}
            {sourceGroup}
            {subscriptionGroup}
          </>
        )}
      </CardContent>
    </Card>
  );
}
