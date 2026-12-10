import * as React from "react";
import { ArrowDownWideNarrow, ArrowLeftRight, Lock, RotateCcw, Search, Sparkles } from "lucide-react";
import { Badge } from "@subboost/ui/components/ui/badge";
import { Button } from "@subboost/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@subboost/ui/components/ui/card";
import { confirmDialog } from "@subboost/ui/components/ui/confirm-dialog";
import { EmptyState } from "@subboost/ui/components/ui/empty-state";
import { Icon } from "@subboost/ui/components/ui/icon";
import { InlineNote } from "@subboost/ui/components/ui/inline-note";
import { Input } from "@subboost/ui/components/ui/input";
import { ProtocolBadge } from "@subboost/ui/components/ui/protocol-badge";
import { SortableGrid } from "@subboost/ui/components/ui/sortable-grid";
import { SortableItem } from "@subboost/ui/components/ui/sortable-list";
import { cn } from "@subboost/ui/lib/utils";
import { SegmentedControl } from "@subboost/ui/motion/segmented-control";
import {
  CANVAS_HEAVY_THRESHOLD,
  GRID_COLUMN_PRESETS,
  applyVisibleOrder,
  autoOrderByRegion,
  canvasNodeId,
  canvasOrderToEntries,
  filterCanvasNodes,
  mergeOrderWithCanvas,
  readGridColumns,
  readAutoFill,
  readNodeOrder,
  readSelectedSubscription,
  rebuildCanvasOrder,
  saveGridColumns,
  saveAutoFill,
  saveSelectedSubscription,
  summarizeCanvasCoverage,
  writeNodeOrder,
  type GridColumns,
} from "../lib/node-order-editor";
import type { ConfigRecord } from "../lib/rule-editor";
import type { CanvasNodeSummary, SubscriptionDto, SubscriptionNodesResponse } from "../lib/types";

export type ConfigNodesSectionProps = {
  config: ConfigRecord;
  /** 全部订阅：一次只加载其中一条（不改变订阅包含的源） */
  subscriptions: SubscriptionDto[];
  /**
   * 固定只排这一条订阅：编辑某条订阅自己的配置时没有订阅可选，
   * 也不读写「上次选的订阅」这段记忆，免得把默认配置那边的记忆改掉。
   */
  fixedSubscriptionId?: string;
  /** 读取所选订阅合并后的节点；`order: "source"` 用于「重置为源顺序」 */
  onLoadSubscriptionNodes?: (
    subscriptionId: string,
    options?: { order?: "saved" | "source" }
  ) => Promise<SubscriptionNodesResponse>;
  onChange: (next: ConfigRecord) => void;
};

type LoadState =
  | { status: "loading" }
  | { status: "ready"; data: SubscriptionNodesResponse }
  | { status: "error"; message: string };

const COLUMN_OPTIONS = GRID_COLUMN_PRESETS.map((value) => ({ id: String(value), label: `${value} 列` }));

/** 记忆恢复：丢掉已删除的订阅；没记住（首次进页）就默认选第一条 */
function initialSelection(subscriptions: SubscriptionDto[]): string | null {
  const remembered = readSelectedSubscription();
  if (remembered && subscriptions.some((item) => item.id === remembered)) return remembered;
  return subscriptions[0]?.id ?? null;
}

/** 窄屏只放两列：三列以上时卡片里的名称会被压成一两个字 */
function useNarrowLayout(): boolean {
  const [narrow, setNarrow] = React.useState(false);
  React.useEffect(() => {
    // jsdom 与部分老环境没有 matchMedia：拿不到就按宽屏处理，不影响排序本身
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(max-width: 639px)");
    const sync = () => setNarrow(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  return narrow;
}

/**
 * 「节点排序」画布。
 *
 * 排序结果写进 `config.nodeOrder`（顺序条目数组：普通节点是内容指纹，监控信息节点是
 * 「名称 + 指纹」），保存后作用于订阅输出：`proxies:` 段与各组内节点的先后同时按它排列。
 *
 * 订阅是**单选**：一次只铺一条订阅的节点。选中的订阅只决定加载范围，
 * 不改变订阅本身包含的源——不同订阅的节点集合本来就不同，这一点不能靠画布决定。
 * 默认配置里的顺序是所有跟随默认配置的订阅共用的一条：其它订阅的节点按源顺序排在已排序节点之后。
 * 编辑某条订阅自己的配置时画布固定为它，顺序也只作用于它。
 */
export function ConfigNodesSection({
  config,
  subscriptions,
  fixedSubscriptionId,
  onLoadSubscriptionNodes,
  onChange,
}: ConfigNodesSectionProps) {
  const fixed = Boolean(fixedSubscriptionId);
  const savedOrder = React.useMemo(() => readNodeOrder(config), [config]);
  const savedSignature = savedOrder.join(",");

  const [selectedId, setSelectedId] = React.useState<string | null>(
    () => fixedSubscriptionId ?? initialSelection(subscriptions)
  );
  const [columns, setColumns] = React.useState<GridColumns>(() => readGridColumns());
  // 「自动补位」是交互偏好，跟浏览器走、不进配置；没存过按开启处理
  const [autoFill, setAutoFill] = React.useState(() => readAutoFill());
  // 交换模式没有位移预览，靠这条状态给落点卡片描边
  const [swapTargetKey, setSwapTargetKey] = React.useState<string | null>(null);
  // 锁定是画布内的临时编辑辅助：不写进配置，只在本次会话里挡住重排
  const [lockedKeys, setLockedKeys] = React.useState<ReadonlySet<string>>(() => new Set<string>());
  const toggleLock = (key: string) => {
    setLockedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const [query, setQuery] = React.useState("");
  const [highlightSourceId, setHighlightSourceId] = React.useState<string | null>(null);
  const [loads, setLoads] = React.useState<Record<string, LoadState>>({});
  const [canvasOrder, setCanvasOrder] = React.useState<string[]>([]);
  const requested = React.useRef(new Set<string>());
  const narrow = useNarrowLayout();

  // 订阅被删掉后同步选择与记忆；固定某条订阅时选择不随列表变化
  React.useEffect(() => {
    if (fixedSubscriptionId) return;
    setSelectedId((current) => {
      if (current && subscriptions.some((item) => item.id === current)) return current;
      return subscriptions[0]?.id ?? null;
    });
  }, [subscriptions, fixedSubscriptionId]);

  React.useEffect(() => {
    if (fixedSubscriptionId) return;
    saveSelectedSubscription(selectedId);
  }, [selectedId, fixedSubscriptionId]);

  const loadOne = React.useCallback(
    async (subscriptionId: string, options?: { order?: "saved" | "source" }) => {
      if (!onLoadSubscriptionNodes) return;
      requested.current.add(subscriptionId);
      setLoads((current) => ({ ...current, [subscriptionId]: { status: "loading" } }));
      try {
        const data = await onLoadSubscriptionNodes(subscriptionId, options);
        setLoads((current) => ({ ...current, [subscriptionId]: { status: "ready", data } }));
      } catch (error) {
        const message = error instanceof Error ? error.message : "读取节点失败";
        setLoads((current) => ({ ...current, [subscriptionId]: { status: "error", message } }));
      }
    },
    [onLoadSubscriptionNodes]
  );

  // 选择变化时补拉还没拉过的那条订阅，来回切换不重复请求
  React.useEffect(() => {
    if (!selectedId) return;
    if (requested.current.has(selectedId)) return;
    void loadOne(selectedId).catch(() => {});
  }, [selectedId, loadOne]);

  const state = selectedId ? loads[selectedId] : undefined;
  const response = state?.status === "ready" ? state.data : null;
  const loadedNodes = React.useMemo(() => response?.nodes ?? [], [response]);
  // 画布身份不等于内容指纹：监控信息节点指纹相同，一台服务器一张卡（见 canvasNodeId）
  const loadedRefs = React.useMemo(
    () => loadedNodes.map((node) => ({ id: canvasNodeId(node), key: node.key })),
    [loadedNodes]
  );
  const loadedSignature = loadedRefs.map((ref) => ref.id).join(",");

  // 数据到了或已保存顺序变了，重建画布顺序：已保存的在前，用户拖过但没保存的段落保留
  React.useEffect(() => {
    setCanvasOrder((current) => rebuildCanvasOrder(current, loadedRefs, savedOrder));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadedRefs/savedOrder 用签名比较足够，避免数组身份抖动导致的重建
  }, [loadedSignature, savedSignature]);

  const nodeById = React.useMemo(
    () => new Map(loadedNodes.map((node) => [canvasNodeId(node), node])),
    [loadedNodes]
  );
  const displayNodes = React.useMemo(
    () => canvasOrder.map((id) => nodeById.get(id)).filter((node): node is CanvasNodeSummary => Boolean(node)),
    [canvasOrder, nodeById]
  );
  // 渲染前建一次 id → 序号索引：1000 个节点时不能再让每张卡片做 O(n) 的 indexOf
  const orderIndexById = React.useMemo(() => {
    const indexById = new Map<string, number>();
    canvasOrder.forEach((id, index) => indexById.set(id, index));
    return indexById;
  }, [canvasOrder]);
  const visibleNodes = React.useMemo(() => filterCanvasNodes(displayNodes, query), [displayNodes, query]);
  const visibleIds = React.useMemo(() => visibleNodes.map((node) => canvasNodeId(node)), [visibleNodes]);

  const coverage = summarizeCanvasCoverage(response);
  const missingSnapshots = response?.sources.filter((source) => source.missingSnapshot).map((source) => source.name) ?? [];

  const commitOrder = React.useCallback(
    (nextDisplayOrder: string[]) => {
      const nextCanvas = rebuildCanvasOrder(nextDisplayOrder, loadedRefs, []);
      setCanvasOrder(nextCanvas);
      // 画布卡片身份就是顺序条目：普通节点是指纹，信息节点是「名称 + 指纹」。
      // 逐卡位置都要写进 nodeOrder —— 再按指纹折叠的话，同一监控源的几台服务器
      // 只剩一个条目，重新加载会整组回到源顺序，拖动等于白做。
      onChange(
        writeNodeOrder(
          config,
          mergeOrderWithCanvas(savedOrder, canvasOrderToEntries(nextCanvas), loadedRefs)
        )
      );
    },
    [config, loadedRefs, onChange, savedOrder]
  );

  const handleReorder = (nextVisible: string[]) => {
    commitOrder(
      applyVisibleOrder(displayNodes.map((node) => canvasNodeId(node)), visibleIds, nextVisible)
    );
  };

  const handleAutoRegion = () => {
    commitOrder(autoOrderByRegion(displayNodes));
  };

  const handleReset = async () => {
    // 旧格式的纯指纹条目在画布上表现为「该指纹对应的卡片」，同样算已显示
    const loadedEntries = new Set(loadedRefs.map((ref) => ref.id));
    const loadedKeys = new Set(loadedRefs.map((ref) => ref.key));
    const hiddenSaved = savedOrder.filter(
      (entry) => !loadedEntries.has(entry) && !loadedKeys.has(entry)
    ).length;
    const confirmed = await confirmDialog({
      title: "清除全部自定义顺序？",
      description:
        hiddenSaved > 0
          ? `画布当前加载 ${loadedRefs.length} 个节点，另有 ${hiddenSaved} 个已保存的排序条目不在画布中。重置会把它们一起清掉，全部回到按源顺序，需要点保存才生效。`
          : "所有节点会回到按源顺序排列，需要点保存才生效。",
      confirmText: "重置",
      variant: "warning",
    });
    if (!confirmed) return;
    onChange(writeNodeOrder(config, []));
    setCanvasOrder([]);
    if (!selectedId) return;
    requested.current.clear();
    setLoads({});
    void loadOne(selectedId, { order: "source" }).catch(() => {});
  };

  const changeColumns = (id: string) => {
    const next = Number.parseInt(id, 10) as GridColumns;
    setColumns(next);
    saveGridColumns(next);
  };

  const changeAutoFill = (checked: boolean) => {
    setAutoFill(checked);
    saveAutoFill(checked);
    // 切语义时上一轮的落点高亮必须清掉，否则会留在一个已经交换过的卡片上
    setSwapTargetKey(null);
  };

  /** 单选但仍是 roving 语义：方向键在订阅之间移动选择，Tab 只落一次 */
  const handleRadioKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (subscriptions.length === 0) return;
    const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
    const backward = event.key === "ArrowLeft" || event.key === "ArrowUp";
    if (!forward && !backward) return;
    event.preventDefault();
    const currentIndex = subscriptions.findIndex((item) => item.id === selectedId);
    const from = currentIndex >= 0 ? currentIndex : 0;
    const nextIndex = (from + (forward ? 1 : -1) + subscriptions.length) % subscriptions.length;
    setSelectedId(subscriptions[nextIndex].id);
  };

  const effectiveColumns = narrow ? 2 : columns;
  const heavy = loadedRefs.length > CANVAS_HEAVY_THRESHOLD;
  const selectedSubscription = subscriptions.find((item) => item.id === selectedId) ?? null;

  return (
    <div className="space-y-4 sm:space-y-6">
      <Card>
        <CardHeader className="space-y-1">
          <CardTitle>节点排序</CardTitle>
          <p className="text-xs leading-relaxed text-fg-45">
            拖拽卡片决定节点的先后，保存后写进 <span className="font-mono text-2xs">proxies</span> 段与各组内的节点顺序，
            客户端「排序=默认」看到的就是这份顺序。
            {fixed
              ? "这里只排当前订阅的节点，顺序也只作用于它。"
              : "一次只排一条订阅的节点，其它订阅的节点按源顺序排在已排序节点之后。"}
          </p>
        </CardHeader>
        <CardContent className="space-y-3">
          {fixed ? null : (
            <div
              role="radiogroup"
              aria-label="选择订阅"
              tabIndex={-1}
              onKeyDown={handleRadioKeyDown}
              className="flex flex-wrap items-center gap-2"
            >
              {subscriptions.length === 0 ? (
                <p className="text-xs text-fg-45">还没有订阅，先去「订阅链接」建一条。</p>
              ) : (
                subscriptions.map((subscription) => {
                  const active = subscription.id === selectedId;
                  return (
                    <Button
                      key={subscription.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      tabIndex={active || !selectedId ? 0 : -1}
                      size="sm"
                      variant={active ? "secondary" : "ghost"}
                      onClick={() => setSelectedId(subscription.id)}
                      className={cn("max-w-full", active && "border-focus-ring")}
                    >
                      <span className="truncate">{subscription.name}</span>
                    </Button>
                  );
                })
              )}
            </div>
          )}

          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <SegmentedControl
                label="每行显示几个节点"
                layoutGroupId="node-canvas-columns"
                options={COLUMN_OPTIONS}
                activeId={String(columns)}
                onSelect={changeColumns}
              />
              <span className="text-2xs text-fg-35">
                {narrow ? "窄屏固定 2 列" : "只影响显示，不影响保存的顺序"}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-0">
                <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-35">
                  <Icon icon={Search} size="sm" />
                </span>
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜索节点名或协议"
                  aria-label="搜索节点"
                  className="h-9 pl-8 text-xs sm:h-9"
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleAutoRegion}
                disabled={displayNodes.length === 0 || lockedKeys.size > 0}
                title={lockedKeys.size > 0 ? "已锁定节点的位置，先点开锁再整批排序" : undefined}
              >
                <Icon icon={Sparkles} />
                按地区排序
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void handleReset().catch(() => {})}
                disabled={displayNodes.length === 0 || lockedKeys.size > 0}
                title={lockedKeys.size > 0 ? "已锁定节点的位置，先点开锁再重置" : undefined}
              >
                <Icon icon={RotateCcw} />
                重置为源顺序
              </Button>
            </div>
          </div>

          {response && response.sources.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="按源高亮">
              <span className="text-2xs text-fg-35">按源高亮</span>
              {response.sources.map((source) => {
                const active = highlightSourceId === source.id;
                return (
                  <Button
                    key={source.id}
                    type="button"
                    size="sm"
                    variant={active ? "secondary" : "ghost"}
                    aria-pressed={active}
                    onClick={() => setHighlightSourceId(active ? null : source.id)}
                  >
                    {source.name}
                    <span className="text-2xs tabular-nums text-fg-35">{source.nodeCount}</span>
                  </Button>
                );
              })}
            </div>
          ) : null}

          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-45" role="status">
            <Icon icon={ArrowDownWideNarrow} size="sm" className="text-fg-35" />
            <span className="tabular-nums">已加载 {coverage.loaded} 个节点</span>
            {coverage.truncated > 0 ? (
              <span className="tabular-nums text-warning-note-fg">
                · 另有 {coverage.truncated} 个超出画布上限，按源顺序排在末尾
              </span>
            ) : fixed ? null : (
              <span>· 其它订阅的节点不在画布中，输出时按源顺序排在末尾</span>
            )}
          </p>

          {heavy ? (
            <InlineNote tone="warning">
              画布上有 {loadedRefs.length} 个节点，拖拽可能掉帧；建议拆成多条订阅分别排。
            </InlineNote>
          ) : null}
          {missingSnapshots.length > 0 ? (
            <InlineNote tone="warning">
              {missingSnapshots.join("、")} 还没有节点快照，画布与订阅输出都会缺这些节点，去「源管理」刷新一次。
            </InlineNote>
          ) : null}
          {state?.status === "error" ? (
            <InlineNote tone="danger" alert>
              <span className="break-all">{state.message}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mt-1 h-7 px-2"
                onClick={() => {
                  if (!selectedId) return;
                  requested.current.delete(selectedId);
                  void loadOne(selectedId).catch(() => {});
                }}
              >
                重试
              </Button>
            </InlineNote>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
          <CardTitle className="text-sm">
            画布{selectedSubscription ? ` · ${selectedSubscription.name}` : ""}
          </CardTitle>
          <div className="flex shrink-0 items-center gap-2">
            <p className="hidden text-2xs text-fg-35 sm:block">
              {autoFill
                ? "拖到某个位置时沿途卡片依次让位；点击卡片锁定位置"
                : "拖到另一张卡片上直接交换位置；点击卡片锁定位置"}
            </p>
            <Button
              type="button"
              size="sm"
              variant={autoFill ? "secondary" : "ghost"}
              aria-pressed={autoFill}
              title={
                autoFill
                  ? "自动补位已开启：拖到某个位置时沿途卡片依次让位"
                  : "自动补位已关闭：拖到另一张卡片上直接交换位置"
              }
              onClick={() => changeAutoFill(!autoFill)}
              className="h-7 gap-1.5 px-2"
            >
              <Icon icon={ArrowLeftRight} />
              自动补位
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {!selectedId ? (
            <EmptyState>选一条订阅后，这里会铺出它的节点卡片。</EmptyState>
          ) : state?.status === "loading" || !state ? (
            <p className="py-6 text-center text-xs text-fg-45">正在读取节点…</p>
          ) : state.status === "error" ? (
            <EmptyState>读取节点失败，按上面的提示重试。</EmptyState>
          ) : loadedNodes.length === 0 ? (
            <EmptyState>这条订阅还没有可排序的节点快照。先去「源管理」刷新源，再回到这里。</EmptyState>
          ) : visibleNodes.length === 0 ? (
            <EmptyState>没有匹配「{query}」的节点。</EmptyState>
          ) : (
            <SortableGrid
              ids={visibleIds}
              onReorder={handleReorder}
              mode={autoFill ? "insert" : "swap"}
              locked={lockedKeys}
              onOverChange={autoFill ? undefined : setSwapTargetKey}
              labelOf={(id) => nodeById.get(id)?.name ?? id}
              className="gap-2.5"
              style={{ gridTemplateColumns: `repeat(${effectiveColumns}, minmax(0, 1fr))` }}
            >
              {visibleNodes.map((node) => {
                const id = canvasNodeId(node);
                const index = orderIndexById.get(id) ?? -1;
                const highlighted = highlightSourceId !== null && highlightSourceId === node.sourceId;
                const locked = lockedKeys.has(id);
                // 锁定的卡片不参与交换，别用落点描边暗示它能换
                const swapTarget = !autoFill && !locked && swapTargetKey === id;
                return (
                  <SortableItem
                    key={id}
                    id={id}
                    label={node.name}
                    activator="card"
                    disabled={locked}
                    onTap={() => toggleLock(id)}
                  >
                    <div
                      data-locked={locked ? "true" : undefined}
                      title={locked ? "已锁定位置：点击解锁" : "点击锁定位置（按住拖动仍是排序）"}
                      className={cn(
                        "group relative flex h-full flex-col gap-1.5 rounded-xl border bg-surface px-3 py-2.5",
                        "transition-colors duration-200 hover:border-card-border-hover",
                        swapTarget
                          ? "border-focus-ring bg-ink/5"
                          : locked
                            ? "border-dashed border-card-border-hover bg-ink/5"
                            : highlighted
                              ? "border-card-border-hover bg-ink/5"
                              : "border-card-border"
                      )}
                    >
                      <div className="flex items-start gap-1.5">
                        <span
                          className="min-w-0 flex-1 truncate text-xs font-medium text-fg"
                          title={node.renamed ? `${node.name}（原名：${node.originName}）` : node.name}
                        >
                          {node.name}
                        </span>
                        {locked ? (
                          <span className="shrink-0 text-fg-45" aria-hidden="true">
                            <Icon icon={Lock} size="xs" />
                          </span>
                        ) : null}
                        <span className="shrink-0 text-2xs tabular-nums text-fg-35">{index + 1}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <ProtocolBadge type={node.type} />
                        {node.sourceName ? <span className="truncate text-2xs text-fg-45">{node.sourceName}</span> : null}
                        {locked ? <Badge variant="secondary">锁定</Badge> : null}
                        {node.renamed ? <Badge variant="secondary">改名</Badge> : null}
                        {node.infoNode ? <Badge variant="outline">信息</Badge> : null}
                        {node.chainLanding ? <Badge variant="outline">链落地</Badge> : null}
                      </div>
                    </div>
                  </SortableItem>
                );
              })}
            </SortableGrid>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
