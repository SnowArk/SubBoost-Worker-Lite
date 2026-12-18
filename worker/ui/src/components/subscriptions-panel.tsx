import * as React from "react";
import {
  ArrowRight,
  Check,
  Copy,
  Ellipsis,
  Eye,
  EyeOff,
  Link2,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Settings,
  Trash2,
} from "lucide-react";
import { ActionMenu, ActionMenuItem, ActionMenuSeparator } from "@subboost/ui/components/ui/action-menu";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { confirmDialog } from "@subboost/ui/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@subboost/ui/components/ui/dialog";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { FormField } from "@subboost/ui/components/ui/form-field";
import { Icon } from "@subboost/ui/components/ui/icon";
import { IconButton } from "@subboost/ui/components/ui/icon-button";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { Input } from "@subboost/ui/components/ui/input";
import { SortableHandle, SortableItem, SortableList } from "@subboost/ui/components/ui/sortable-list";
import { SwitchField } from "@subboost/ui/components/ui/switch-field";
import { useToast } from "@subboost/ui/components/ui/toaster";
import { copyTextToClipboard } from "@subboost/ui/lib/clipboard";
import { cn } from "@subboost/ui/lib/utils";
import { LoadingButton } from "@subboost/ui/motion/loading-button";
import { MotionItem, MotionList } from "@subboost/ui/motion/motion-list";
import { EMPTY_SUBSCRIPTION_NODE_NAME } from "@subboost/core/subscription/empty-subscription-node";
import { formatRelativeTime, maskSensitiveUrl } from "../lib/format";
import type { ConfigSection } from "../lib/routes";
import { describeStatusStaleness } from "../lib/status-staleness";
import type {
  AppState,
  SubscriptionDto,
  SubscriptionMonitorNodesResponse,
  SubscriptionSourceMode,
} from "../lib/types";

const SubscriptionShareDialog = React.lazy(() =>
  import("./subscription-share-dialog").then((m) => ({ default: m.SubscriptionShareDialog }))
);

type SubscriptionFilterKey = "all" | "all-sources" | "explicit" | "issue";

export type SubscriptionUpdatePatch = {
  name?: string;
  sourceIds?: string[];
  sourceMode?: SubscriptionSourceMode;
  monitorNodeIds?: string[];
};

export type SubscriptionsPanelProps = {
  state: AppState;
  onCreate: (input: {
    name: string;
    sourceIds: string[];
    sourceMode: SubscriptionSourceMode;
    monitorNodeIds?: string[];
  }) => Promise<void>;
  onReorder?: (ids: string[]) => Promise<void>;
  onRotate: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  /** 单独刷新单条订阅 */
  onRefreshSubscription?: (subscriptionId: string) => Promise<void>;
  refreshingSubscriptionId?: string | null;
  refreshDisabled?: boolean;
  /** 修改已创建订阅的名称、所含源与监控节点白名单（保留兼容） */
  onUpdate?: (id: string, patch: SubscriptionUpdatePatch) => Promise<void>;
  /** 进入某条订阅工作台（可选指定初始分区） */
  onEditConfig?: (subscriptionId: string, section?: ConfigSection) => void;
  /** 分享弹窗内的短链操作 */
  onCreateShortLink?: (id: string) => Promise<void>;
  onRevokeShortLink?: (id: string) => Promise<void>;
  onRotateShortLink?: (id: string) => Promise<void>;
  /** 保留属性以兼容旧调用 */
  onLoadMonitorNodes?: (subscriptionId: string) => Promise<SubscriptionMonitorNodesResponse>;
};

function isSourceBindingEmpty(subscription: SubscriptionDto, knownIds: Set<string>): boolean {
  if (subscription.sourceMode !== "explicit") return false;
  return subscription.sourceIds.every((id) => !knownIds.has(id));
}

function SourceToggleCard({
  name,
  kindLabel,
  enabled,
  checked,
  onToggle,
}: {
  name: string;
  kindLabel: string;
  enabled: boolean;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={checked}
      className={cn(
        "flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left text-sm transition-[border-color,background-color,color] duration-200",
        checked
          ? "border-primary-500/50 bg-primary-500/20 text-fg"
          : "border-ink/10 bg-ink/5 text-fg-70 hover:border-ink/20 hover:bg-ink/10"
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          className={cn(
            "flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors",
            checked ? "border-primary-500 bg-primary-500/70" : "border-ink/25"
          )}
        >
          {checked ? <Icon icon={Check} size="xs" className="text-fg" /> : null}
        </span>
        <span className="min-w-0 truncate">{name}</span>
      </span>
      <span className="shrink-0 text-xs text-fg-45">
        {kindLabel}
        {enabled ? "" : " · 不进订阅"}
      </span>
    </button>
  );
}

export function SubscriptionsPanel({
  state,
  onCreate,
  onReorder,
  onRotate,
  onDelete,
  onRefreshSubscription,
  refreshingSubscriptionId = null,
  refreshDisabled = false,
  onCreateShortLink,
  onRevokeShortLink,
  onRotateShortLink,
  onEditConfig,
}: SubscriptionsPanelProps) {
  const { toast } = useToast();
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState("");
  const [selected, setSelected] = React.useState<string[]>([]);
  const [saving, setSaving] = React.useState(false);
  const [bindAllSources, setBindAllSources] = React.useState(true);
  const [error, setError] = React.useState("");
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [revealedIds, setRevealedIds] = React.useState<Record<string, boolean>>({});
  const [sharingId, setSharingId] = React.useState<string | null>(null);
  const [shareMounted, setShareMounted] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<SubscriptionFilterKey>("all");

  const openShare = (id: string) => {
    setShareMounted(true);
    setSharingId(id);
  };

  const [reordering, setReordering] = React.useState(false);
  const [orderedIds, setOrderedIds] = React.useState<string[] | null>(null);
  const subscriptionIds = state.subscriptions.map((sub) => sub.id);
  const subscriptionById = React.useMemo(
    () => new Map(state.subscriptions.map((sub) => [sub.id, sub])),
    [state.subscriptions]
  );
  const visibleAllIds =
    orderedIds &&
    orderedIds.length === subscriptionIds.length &&
    orderedIds.every((id) => subscriptionIds.includes(id))
      ? orderedIds
      : subscriptionIds;
  const orderedSubscriptions = visibleAllIds.map((id) => subscriptionById.get(id)!);

  const sharing = React.useMemo(
    () => state.subscriptions.find((item) => item.id === sharingId) ?? null,
    [state.subscriptions, sharingId]
  );

  const sourceNameById = React.useMemo(
    () => new Map(state.sources.map((source) => [source.id, source.name])),
    [state.sources]
  );
  const knownSourceIds = React.useMemo(
    () => new Set(state.sources.map((source) => source.id)),
    [state.sources]
  );
  const statusBySub = React.useMemo(
    () => new Map((state.status?.subscriptions ?? []).map((item) => [item.subscriptionId, item])),
    [state.status]
  );
  const staleness = React.useMemo(
    () => describeStatusStaleness(state.status, state.statusStaleAfterMs),
    [state.status, state.statusStaleAfterMs]
  );
  const lastSuccessAt = state.status?.lastSuccessAt ?? state.status?.lastRunAt ?? null;

  const boundNormalSources = React.useMemo(
    () => state.sources.filter((source) => source.kind !== "monitor"),
    [state.sources]
  );
  const boundMonitorSources = React.useMemo(
    () => state.sources.filter((source) => source.kind === "monitor"),
    [state.sources]
  );

  const counts = React.useMemo(() => {
    let allSources = 0;
    let explicit = 0;
    let issue = 0;
    for (const sub of orderedSubscriptions) {
      if (sub.sourceMode === "all") allSources += 1;
      else explicit += 1;
      const st = statusBySub.get(sub.id);
      if (isSourceBindingEmpty(sub, knownSourceIds) || st?.ok === false) issue += 1;
    }
    return { total: orderedSubscriptions.length, allSources, explicit, issue };
  }, [orderedSubscriptions, knownSourceIds, statusBySub]);

  const normalizedQuery = query.trim().toLowerCase();
  const isFiltered = filter !== "all" || normalizedQuery.length > 0;

  const filteredSubscriptions = React.useMemo(() => {
    return orderedSubscriptions.filter((sub) => {
      if (filter === "all-sources" && sub.sourceMode !== "all") return false;
      if (filter === "explicit" && sub.sourceMode !== "explicit") return false;
      if (filter === "issue") {
        const st = statusBySub.get(sub.id);
        if (!isSourceBindingEmpty(sub, knownSourceIds) && st?.ok !== false) return false;
      }
      if (normalizedQuery && !sub.name.toLowerCase().includes(normalizedQuery)) return false;
      return true;
    });
  }, [orderedSubscriptions, filter, normalizedQuery, knownSourceIds, statusBySub]);

  const reorder = async (ids: string[]) => {
    if (!onReorder || reordering || isFiltered) return;
    setOrderedIds(ids);
    setReordering(true);
    try {
      await onReorder(ids);
    } catch (err) {
      setOrderedIds(null);
      toast({
        variant: "destructive",
        title: "排序保存失败",
        description: err instanceof Error ? err.message : "请重试",
      });
    } finally {
      setReordering(false);
    }
  };

  const openCreate = () => {
    setName("");
    setSelected([]);
    setBindAllSources(true);
    setError("");
    setOpen(true);
  };

  const toggleSource = (id: string) => {
    setSelected((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    );
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (!name.trim()) {
      setError("请填写订阅名称");
      return;
    }
    setSaving(true);
    const sourceMode: SubscriptionSourceMode = bindAllSources ? "all" : "explicit";
    const sourceIds = bindAllSources ? [] : selected.filter((id) => knownSourceIds.has(id));
    try {
      await onCreate({ name: name.trim(), sourceIds, sourceMode });
      toast({ variant: "success", title: "已创建订阅" });
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const ageCapabilities = state.capabilities?.age;
  const encryptedOnly = Boolean(ageCapabilities?.enabled && ageCapabilities?.only);

  const handleCopy = async (subscription: SubscriptionDto) => {
    const targetLink = encryptedOnly
      ? subscription.ageLink
      : (subscription.shortLink ?? subscription.link);
    const ok = await copyTextToClipboard(targetLink);
    if (!ok) {
      toast({ variant: "warning", title: "复制失败", description: "请手动选择链接复制。" });
      return;
    }
    setCopiedId(subscription.id);
    window.setTimeout(
      () => setCopiedId((current) => (current === subscription.id ? null : current)),
      1500
    );
  };

  const handleRotate = async (subscription: SubscriptionDto) => {
    const confirmed = await confirmDialog({
      title: "轮换订阅 token？",
      description: `「${subscription.name}」的普通链接、短链与 age 加密链接会立即失效，需要把新链接重新导入客户端。`,
      confirmText: "轮换",
      variant: "warning",
    });
    if (!confirmed) return;
    try {
      await onRotate(subscription.id);
      toast({ variant: "success", title: "已轮换 token" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "轮换失败",
        description: err instanceof Error ? err.message : "轮换失败",
      });
    }
  };

  const handleDelete = async (subscription: SubscriptionDto) => {
    const confirmed = await confirmDialog({
      title: "删除订阅？",
      description: `删除「${subscription.name}」后其订阅链接立即失效，且不可恢复。`,
      confirmText: "删除",
      variant: "destructive",
    });
    if (!confirmed) return;
    try {
      await onDelete(subscription.id);
      toast({ variant: "success", title: "已删除订阅" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "删除失败",
        description: err instanceof Error ? err.message : "删除失败",
      });
    }
  };

  const formatBoundSources = (subscription: SubscriptionDto): string | null => {
    if (isSourceBindingEmpty(subscription, knownSourceIds)) return null;
    if (subscription.sourceMode === "all") return "全部启用源";
    const names = subscription.sourceIds.map((id) => sourceNameById.get(id) ?? "已删除的源");
    const visible = names.slice(0, 2);
    return names.length > visible.length
      ? `${visible.join("、")} 等 ${names.length} 个源`
      : visible.join("、");
  };

  const filterButtons: Array<{
    id: SubscriptionFilterKey;
    label: string;
    count: number;
    danger?: boolean;
  }> = [
    { id: "all", label: "全部", count: counts.total },
    ...(counts.allSources > 0
      ? [{ id: "all-sources" as const, label: "全部启用源", count: counts.allSources }]
      : []),
    ...(counts.explicit > 0
      ? [{ id: "explicit" as const, label: "指定源", count: counts.explicit }]
      : []),
    ...(counts.issue > 0
      ? [{ id: "issue" as const, label: "异常", count: counts.issue, danger: true }]
      : []),
  ];

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="space-y-1">
          <CardTitle>订阅</CardTitle>
          <p className="text-xs text-fg-45">
            管理每条订阅的绑定源、输出配置与分发链接；拖拽左侧手柄可调整顺序。
          </p>
        </div>
        <Button
          onClick={openCreate}
          disabled={state.sources.length === 0}
          className="w-full shrink-0 sm:w-auto"
        >
          <Icon icon={Plus} />
          创建订阅
        </Button>
      </CardHeader>

      <CardContent className="space-y-4">
        {state.subscriptions.length > 0 ? (
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative min-w-0 sm:w-64">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-35"
              >
                <Icon icon={Search} size="sm" />
              </span>
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索订阅名称…"
                aria-label="搜索订阅"
                className="h-9 pl-8 text-base sm:text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="筛选订阅">
              {filterButtons.map((item) => {
                const active = filter === item.id;
                return (
                  <Button
                    key={item.id}
                    type="button"
                    size="sm"
                    variant={active ? "secondary" : "ghost"}
                    aria-pressed={active}
                    onClick={() => setFilter(item.id)}
                    className="h-8 gap-1.5 px-2.5 text-xs"
                  >
                    {item.danger ? (
                      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-danger-note-fg" />
                    ) : null}
                    <span>{item.label}</span>
                    <span className="text-2xs tabular-nums text-fg-45">{item.count}</span>
                  </Button>
                );
              })}
            </div>
          </div>
        ) : null}

        {state.subscriptions.length === 0 ? (
          state.sources.length === 0 ? (
            <EmptyState className="animate-fade-in-up" icon={<Icon icon={Link2} size="xl" />}>
              请先添加数据源，再创建订阅。
            </EmptyState>
          ) : (
            <EmptyState>还没有订阅，点击「创建订阅」新增一条订阅。</EmptyState>
          )
        ) : filteredSubscriptions.length === 0 ? (
          <EmptyState
            action={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                }}
              >
                清除筛选条件
              </Button>
            }
          >
            没有符合当前筛选条件的订阅。
          </EmptyState>
        ) : (
          <SortableList
            ids={filteredSubscriptions.map((sub) => sub.id)}
            onReorder={(ids) => void reorder(ids).catch(() => {})}
            labelOf={(id) => subscriptionById.get(id)?.name ?? id}
            disabled={reordering || !onReorder || isFiltered}
            className="space-y-2.5"
          >
            {filteredSubscriptions.map((subscription) => {
              const subStatus = statusBySub.get(subscription.id);
              const emptyBinding = isSourceBindingEmpty(subscription, knownSourceIds);
              const failed = subStatus?.ok === false;
              const ungenerated = !subStatus && state.status !== null;
              const staleCache = Boolean(subStatus?.ok && staleness !== null);
              const isRefreshingThis = refreshingSubscriptionId === subscription.id;
              const displayLink = encryptedOnly
                ? subscription.ageLink
                : (subscription.shortLink ?? subscription.link);

              return (
                <SortableItem
                  key={subscription.id}
                  id={subscription.id}
                  label={subscription.name}
                  disabled={reordering || !onReorder || isFiltered}
                >
                  <div
                    className={cn(
                      "group flex flex-col gap-2.5 rounded-xl border bg-surface py-3 pl-9 pr-3 transition-[border-color,background-color] duration-200 sm:flex-row sm:items-center sm:gap-3 sm:pr-4",
                      emptyBinding || failed
                        ? "border-danger-note-border/50 hover:border-danger-note-border hover:bg-ink/[0.03]"
                        : staleCache
                          ? "border-warning-note-border/50 hover:border-warning-note-border hover:bg-ink/[0.03]"
                          : "border-card-border hover:border-card-border-hover hover:bg-ink/[0.03]"
                    )}
                  >
                    <SortableHandle />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="min-w-0 max-w-full truncate text-sm font-medium text-fg">
                          {subscription.name}
                        </span>
                        {emptyBinding ? <Badge variant="destructive">未绑定源</Badge> : null}
                        {failed ? <Badge variant="destructive">生成失败</Badge> : null}
                        {!failed && !emptyBinding && ungenerated ? (
                          <Badge variant="outline">尚未生成</Badge>
                        ) : null}
                        {!failed && !emptyBinding && staleCache ? (
                          <Badge variant="warning">缓存已过期</Badge>
                        ) : null}
                      </div>
                      {(() => {
                        const boundLabel = formatBoundSources(subscription);
                        const extraItems: string[] = [];
                        if (subStatus?.ok) {
                          extraItems.push(
                            staleCache && lastSuccessAt
                              ? `历史写入 ${subStatus.nodeCount ?? 0} 节点（${formatRelativeTime(lastSuccessAt)}缓存）`
                              : `上次写入 ${subStatus.nodeCount ?? 0} 节点（缓存）`
                          );
                        } else if (ungenerated) {
                          extraItems.push("尚未生成缓存，拉取时将按需生成");
                        }
                        if (!encryptedOnly && subscription.shortLink) extraItems.push("已启短链");
                        if (!boundLabel && extraItems.length === 0) return null;
                        return (
                          <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-2xs tabular-nums text-fg-45">
                            {boundLabel ? (
                              <span
                                title={boundLabel}
                                className="min-w-0 max-w-[min(100%,18rem)] truncate"
                              >
                                {boundLabel}
                              </span>
                            ) : null}
                            {extraItems.map((item, index) => (
                              <React.Fragment key={`${subscription.id}-meta-${index}`}>
                                {boundLabel || index > 0 ? <span aria-hidden="true">·</span> : null}
                                <span className="shrink-0">{item}</span>
                              </React.Fragment>
                            ))}
                          </p>
                        );
                      })()}
                      <div className="flex min-w-0 items-center gap-1">
                        <p
                          className="min-w-0 truncate font-mono text-2xs text-fg-45"
                          title={revealedIds[subscription.id] ? displayLink : "点击右侧眼睛图标查看完整链接"}
                        >
                          {revealedIds[subscription.id] ? displayLink : maskSensitiveUrl(displayLink)}
                        </p>
                        <IconButton
                          label={revealedIds[subscription.id] ? `隐藏 ${subscription.name} 链接` : `显示 ${subscription.name} 完整链接`}
                          variant="ghost"
                          onClick={() =>
                            setRevealedIds((current) => ({
                              ...current,
                              [subscription.id]: !current[subscription.id],
                            }))
                          }
                          className="h-6 w-6 shrink-0 rounded-md text-fg-45 hover:text-fg"
                        >
                          <Icon icon={revealedIds[subscription.id] ? EyeOff : Eye} size="xs" />
                        </IconButton>
                      </div>
                      {emptyBinding ? (
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5">
                          <InlineNote tone="danger" variant="plain">
                            绑定的源已被删除，订阅里只会有一个「{EMPTY_SUBSCRIPTION_NODE_NAME}」提示节点。
                          </InlineNote>
                          {onEditConfig ? (
                            <button
                              type="button"
                              onClick={() => onEditConfig(subscription.id, "sources")}
                              className="inline-flex items-center gap-0.5 text-xs font-medium text-primary-300 transition-colors hover:text-primary-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                            >
                              前往绑定源
                              <Icon icon={ArrowRight} size="xs" />
                            </button>
                          ) : null}
                        </div>
                      ) : failed ? (
                        <InlineNote tone="danger" variant="plain">
                          {subStatus.error || "最近一次生成失败，请检查订阅配置或重试。"}
                        </InlineNote>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 self-end sm:self-auto">
                      {(failed || ungenerated) && onRefreshSubscription ? (
                        <LoadingButton
                          type="button"
                          variant="secondary"
                          size="sm"
                          loading={isRefreshingThis}
                          disabled={refreshDisabled || isRefreshingThis}
                          loadingLabel={failed ? "重试中…" : "生成中…"}
                          onClick={() => void onRefreshSubscription(subscription.id)}
                        >
                          <Icon icon={RefreshCw} />
                          {failed ? "重试" : "立即生成"}
                        </LoadingButton>
                      ) : null}
                      {onEditConfig ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`编辑 ${subscription.name} 的输出配置`}
                          onClick={() => onEditConfig(subscription.id)}
                        >
                          <Icon icon={Settings} />
                          配置
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`分享 ${subscription.name} 二维码`}
                        onClick={() => openShare(subscription.id)}
                      >
                        <Icon icon={QrCode} />
                        分享
                      </Button>
                      <Button
                        type="button"
                        variant={failed || (ungenerated && Boolean(onRefreshSubscription)) ? "ghost" : "secondary"}
                        size="sm"
                        aria-label={`复制 ${subscription.name} 链接`}
                        onClick={() => void handleCopy(subscription)}
                      >
                        <Icon
                          icon={Check}
                          className={cn(
                            copiedId === subscription.id
                              ? "animate-icon-pop text-success-note-fg"
                              : "hidden"
                          )}
                        />
                        <Icon
                          icon={Copy}
                          className={cn(copiedId === subscription.id ? "hidden" : undefined)}
                        />
                        {copiedId === subscription.id ? "已复制" : "复制"}
                      </Button>
                      <ActionMenu
                        label={`${subscription.name} 更多操作`}
                        trigger={({ ref, open: menuOpen, menuId, onClick }) => (
                          <IconButton
                            ref={ref}
                            label={`更多操作（${subscription.name}）`}
                            variant="ghost"
                            aria-haspopup="menu"
                            aria-expanded={menuOpen}
                            aria-controls={menuOpen ? menuId : undefined}
                            onClick={onClick}
                            className="h-8 w-8 rounded-lg"
                          >
                            <Icon icon={Ellipsis} />
                          </IconButton>
                        )}
                      >
                        {onEditConfig ? (
                          <ActionMenuItem onSelect={() => onEditConfig(subscription.id, "sources")}>
                            <Icon icon={Pencil} size="sm" className="text-fg-60" />
                            修改名称与绑定源
                          </ActionMenuItem>
                        ) : null}
                        {onRefreshSubscription ? (
                          <ActionMenuItem
                            disabled={refreshDisabled || isRefreshingThis}
                            onSelect={() => void onRefreshSubscription(subscription.id)}
                          >
                            <Icon
                              icon={RefreshCw}
                              size="sm"
                              className={cn("text-fg-60", isRefreshingThis && "animate-spin")}
                            />
                            立即重生成此订阅
                          </ActionMenuItem>
                        ) : null}
                        <ActionMenuSeparator />
                        <ActionMenuItem onSelect={() => void handleRotate(subscription)}>
                          <Icon icon={RefreshCw} size="sm" className="text-fg-60" />
                          轮换 Token
                        </ActionMenuItem>
                        <ActionMenuItem tone="danger" onSelect={() => void handleDelete(subscription)}>
                          <Icon icon={Trash2} size="sm" />
                          删除订阅
                        </ActionMenuItem>
                      </ActionMenu>
                    </div>
                  </div>
                </SortableItem>
              );
            })}
          </SortableList>
        )}

        {state.subscriptions.length > 0 && state.subscriptions.length <= 2 && !isFiltered ? (
          <div className="flex flex-col gap-2 rounded-xl border border-dashed border-ink/15 bg-ink/[0.02] px-4 py-3 text-xs text-fg-45 sm:flex-row sm:items-center sm:justify-between">
            <p className="leading-relaxed">
              每条订阅都维护独立策略组、分流规则、节点管理与链式代理；可按设备或场景再建一条订阅，链接默认脱敏以防截图泄露。
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={state.sources.length === 0}
              onClick={openCreate}
              className="shrink-0 self-start sm:self-auto"
            >
              <Icon icon={Plus} />
              新建场景订阅
            </Button>
          </div>
        ) : null}
      </CardContent>

      {shareMounted ? (
        <React.Suspense fallback={null}>
          <SubscriptionShareDialog
            subscription={sharing}
            onClose={() => setSharingId(null)}
            onCreateShortLink={
              onCreateShortLink && sharing ? () => onCreateShortLink(sharing.id) : undefined
            }
            onRevokeShortLink={
              onRevokeShortLink && sharing ? () => onRevokeShortLink(sharing.id) : undefined
            }
            onRotateShortLink={
              onRotateShortLink && sharing ? () => onRotateShortLink(sharing.id) : undefined
            }
            age={state.capabilities?.age}
          />
        </React.Suspense>
      ) : null}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>创建订阅</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-4">
            <FormField label="名称" required>
              <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="例如：默认订阅"
              />
            </FormField>

            <div className="space-y-2">
              <p className="text-sm font-medium text-fg-80">绑定源</p>
              <SwitchField
                checked={bindAllSources}
                onCheckedChange={setBindAllSources}
                label="聚合全部启用源"
                description="打开时聚合所有启用的源；关掉可以逐个勾选，创建后可在订阅工作台的「绑定源」中随时调整。"
              />
              {bindAllSources ? (
                <p className="text-xs text-fg-45">
                  当前 {state.sources.length} 个源，其中{" "}
                  {state.sources.filter((source) => source.enabled).length} 个参与订阅。
                </p>
              ) : (
                <>
                  {selected.length === 0 ? (
                    <InlineNote tone="danger">
                      没有勾选任何源：订阅里只会有一个「{EMPTY_SUBSCRIPTION_NODE_NAME}」提示节点。
                    </InlineNote>
                  ) : null}
                  {boundNormalSources.length > 0 ? (
                    <MotionList as="div" className="grid gap-2" mode="sync">
                      {boundNormalSources.map((source) => (
                        <MotionItem as="div" key={source.id} itemKey={source.id}>
                          <SourceToggleCard
                            name={source.name}
                            kindLabel={source.kind === "remote" ? "远程" : "手动"}
                            enabled={source.enabled}
                            checked={selected.includes(source.id)}
                            onToggle={() => toggleSource(source.id)}
                          />
                        </MotionItem>
                      ))}
                    </MotionList>
                  ) : null}

                  {boundMonitorSources.length > 0 ? (
                    <div className="space-y-2">
                      <div
                        role="separator"
                        aria-orientation="horizontal"
                        className="flex items-center gap-3 pt-1"
                      >
                        <span aria-hidden="true" className="h-px flex-1 bg-ink/10" />
                        <span className="shrink-0 text-2xs font-medium text-fg-45">监控源</span>
                        <span aria-hidden="true" className="h-px flex-1 bg-ink/10" />
                      </div>
                      <MotionList as="div" className="grid gap-2" mode="sync">
                        {boundMonitorSources.map((source) => (
                          <MotionItem as="div" key={source.id} itemKey={source.id}>
                            <SourceToggleCard
                              name={source.name}
                              kindLabel="监控"
                              enabled={source.enabled}
                              checked={selected.includes(source.id)}
                              onToggle={() => toggleSource(source.id)}
                            />
                          </MotionItem>
                        ))}
                      </MotionList>
                    </div>
                  ) : null}
                </>
              )}
            </div>

            {error ? (
              <p className="text-sm text-danger-note-fg" role="alert">
                {error}
              </p>
            ) : null}

            <DialogFooter className="gap-2">
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                取消
              </Button>
              <LoadingButton type="submit" loading={saving} loadingLabel="创建中…">
                创建
              </LoadingButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
